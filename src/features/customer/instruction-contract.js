import { z } from "zod";
import {
  accountNumber,
  calendarDay,
  moneyRequests,
  schedules,
  positive,
  remark,
  scheduleStates,
  scheduledTime,
  upiAddress,
  uuid,
} from "@/shared/http/payment-paths";
import {
  holder,
  money,
  paise,
  parseAcceptance,
} from "@/shared/http/payment-receipt";
import { deadline } from "./payment-contract";
import { beforeEnd, clockSample } from "./upi-operation";

export function istTime(date, time) {
  const value = date + "T" + time + ":00+05:30";
  return scheduledTime.safeParse(value).success ? value : null;
}
const timestamp = z.iso
  .datetime({ offset: true })
  .refine(
    (value) =>
      calendarDay.safeParse(value.slice(0, 10)).success &&
      !value.includes("T24:") &&
      !/\.\d{10}/.test(value) &&
      Number.isFinite(Date.parse(value)),
  );
const compare = (a, b) =>
  Date.parse(a) - Date.parse(b) || fraction(a) - fraction(b);
const fraction = (value) =>
  Number((value.split(".")[1]?.split(/[Z+-]/)[0] ?? "").padEnd(9, "0"));
const amount = money.refine(
  (value) => positive.safeParse(String(value)).success,
);
const fields = {
  amount,
  createdAt: timestamp,
  remark: remark.nullish().transform((value) => value ?? undefined),
};
const party = { displayName: holder, upiAddress };
const request = z
  .strictObject({
    ...fields,
    moneyRequestId: uuid,
    status: z.literal("PENDING"),
    direction: z.enum(["INCOMING", "OUTGOING"]),
    validTill: timestamp,
    active: z.boolean(),
    payer: z.strictObject({ ...party, customerId: uuid }),
    receiver: z.strictObject({
      ...party,
      accountNumber: accountNumber.optional(),
    }),
  })
  .refine(
    (item) =>
      (item.direction === "OUTGOING") === !!item.receiver.accountNumber &&
      compare(item.validTill, item.createdAt) > 0 &&
      item.payer.upiAddress !== item.receiver.upiAddress,
  );
const schedule = z
  .strictObject({
    ...fields,
    id: uuid,
    status: z.enum(scheduleStates),
    sourceAccountId: uuid,
    sourceUpiId: upiAddress,
    receiverUpiId: upiAddress,
    receiverAccountId: uuid,
    scheduledAt: timestamp,
    executionDeadline: timestamp,
  })
  .refine(
    (item) =>
      item.receiverAccountId !== item.sourceAccountId &&
      item.sourceUpiId !== item.receiverUpiId &&
      compare(item.scheduledAt, item.createdAt) > 0 &&
      Date.parse(item.executionDeadline) - Date.parse(item.scheduledAt) ===
        600000 &&
      fraction(item.executionDeadline) === fraction(item.scheduledAt) &&
      fraction(item.scheduledAt) % 1000 === 0,
  );
const count = z.int().nonnegative();
const envelope = z.strictObject({
  items: z.array(z.unknown()).max(20),
  page: count,
  pageSize: z.literal(20),
  totalPages: count,
  totalElements: count,
});
export const recordId = (item) => item.moneyRequestId ?? item.id;
export const due = (item) => item.validTill ?? item.executionDeadline;
export const actionable = (item) => item.active ?? item.status === "SCHEDULED";

function readTime(clock) {
  const server = Date.parse(clock.serverDate);
  return Number.isFinite(server) &&
    new Date(server).toUTCString() === clock.serverDate
    ? server
    : clock.wall;
}
export function parseRecord(data, base, clock, id, snapshot = false) {
  const isRequest = base === moneyRequests;
  const result = (isRequest ? request : schedule).safeParse(data);
  if (!result.success) return null;
  const item = result.data;
  const now = readTime(clock);
  const precision =
    typeof clock.serverDate === "string" &&
    new Date(now).toUTCString() === clock.serverDate
      ? 999
      : 0;
  if (
    (id && recordId(item) !== id) ||
    Date.parse(item.createdAt) > now + precision
  )
    return null;
  if (
    isRequest &&
    !snapshot &&
    (item.active
      ? Date.parse(item.validTill) <= now
      : Date.parse(item.validTill) > now + precision)
  )
    return null;
  const end = deadline(due(item), clock, clock.serverDate);
  return { ...item, end };
}
export function parseRecords(data, base, params, clock) {
  const result = envelope.safeParse(data);
  if (!result.success) return null;
  const page = result.data;
  if (
    page.page !== params.page ||
    page.totalPages !== Math.ceil(page.totalElements / 20) ||
    page.items.length !==
      Math.min(20, Math.max(0, page.totalElements - page.page * 20))
  )
    return null;
  const items = [];
  const ids = new Set();
  for (const raw of page.items) {
    const item = parseRecord(raw, base, clock);
    if (!item || ids.has(recordId(item))) return null;
    ids.add(recordId(item));
    const prev = items.at(-1);
    const request = base === moneyRequests;
    if (request) {
      if (
        !item.active ||
        (params.direction && item.direction !== params.direction)
      )
        return null;
    } else {
      const date = new Date(Date.parse(item.scheduledAt) + 19800000)
        .toISOString()
        .slice(0, 10);
      if (
        (params.status && item.status !== params.status) ||
        (params.sourceAccountId &&
          item.sourceAccountId !== params.sourceAccountId) ||
        date < params.fromDate ||
        date > params.toDate
      )
        return null;
    }
    if (prev) {
      const order =
        compare(
          item.scheduledAt ?? item.createdAt,
          prev.scheduledAt ?? prev.createdAt,
        ) || (recordId(item) < recordId(prev) ? -1 : 1);
      if (request ? order > 0 : order < 0) return null;
    }
    items.push(item);
  }
  return { ...page, items };
}

export function sameRecord(a, b) {
  if (!a || !b) return false;
  const { end: oldEnd, ...old } = a;
  const { end: newEnd, ...current } = b;
  return (
    oldEnd.expiry === newEnd.expiry &&
    JSON.stringify(old) === JSON.stringify(current)
  );
}
export function matchResult(response, intent) {
  const { kind, body, recipient, record, upi, accountNumber } = intent;
  const { status, data, started, serverDate } = response;
  if (response.error || !started) return null;
  if (!body)
    return status === 204 && data === null ? { status: "REMOVED" } : null;
  if (kind === "accept") {
    const paid = parseAcceptance(data, status);
    if (
      !paid ||
      paise(paid.amount) !== paise(record.amount) ||
      compare(paid.processedAt, record.createdAt) < 0 ||
      compare(paid.processedAt, record.validTill) >= 0 ||
      Date.parse(paid.processedAt) > readTime({ ...started, serverDate }) + 999
    )
      return null;
    return paid;
  }
  if (status !== 201) return null;
  const item = parseRecord(
    data,
    kind === "request" ? moneyRequests : schedules,
    { ...started, serverDate },
    null,
    true,
  );
  if (
    !item ||
    paise(item.amount) !== paise(body.amount) ||
    item.remark !== body.remark
  )
    return null;
  if (kind === "request") {
    if (
      item.direction !== "OUTGOING" ||
      !item.active ||
      item.receiver.upiAddress !== upi.upiAddress ||
      item.receiver.accountNumber !== accountNumber ||
      item.payer.displayName !== recipient.accountHolderName ||
      (recipient.upiAddress && item.payer.upiAddress !== recipient.upiAddress)
    )
      return null;
  } else if (
    item.status !== "SCHEDULED" ||
    item.sourceAccountId !== body.sourceAccountId ||
    item.sourceUpiId !== body.sourceUpiId ||
    (recipient.upiAddress && recipient.upiAddress !== item.receiverUpiId) ||
    Date.parse(item.scheduledAt) !== Date.parse(body.scheduledAt) ||
    fraction(item.scheduledAt) !== 0
  )
    return null;
  return item;
}
export function currentRecord(item) {
  return actionable(item) && beforeEnd(item.end, clockSample());
}
