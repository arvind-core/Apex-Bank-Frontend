import { z } from "zod";
import { isReference } from "@/shared/navigation/customer-paths";
import { isCanonicalUuid } from "./paths";
import { calendarDay, uuid } from "./payment-paths";

export const transactions = "/transactions";
export const statements = "/statements";
export const transactionApiPath = (ref) =>
  isReference(ref) ? transactions + "/" + ref : null;
export const accountHistoryApiPath = (id) =>
  isCanonicalUuid(id) ? "/accounts/" + id + transactions : null;
export const statementApiPath = (id) =>
  isCanonicalUuid(id) ? statements + "/" + id : null;
export const statementFilePath = (id) =>
  isCanonicalUuid(id) ? statementApiPath(id) + "/file" : null;
export const resendPath = (id) =>
  isCanonicalUuid(id) ? statementApiPath(id) + "/resend" : null;

export const types = [
  "ACCOUNT_INITIAL_FUNDING",
  "ACCOUNT_TRANSFER",
  "DEBIT_CARD_PURCHASE",
  "CREDIT_CARD_PAYMENT",
  "CREDIT_CARD_CREDIT_SETTLEMENT",
  "LOAN_DISBURSEMENT",
  "LOAN_PAYMENT",
];
export const methods = [
  "ACCOUNT_IFSC",
  "OWN_ACCOUNT",
  "UPI",
  "DEBIT_CARD",
  "CREDIT_CARD_MANUAL_PAYMENT",
  "CREDIT_CARD_AUTOMATIC_PAYMENT",
  "LOAN_EMI_DUE",
  "LOAN_EMI_ADVANCE",
  "LOAN_EMI_AUTOMATIC",
  "LOAN_EARLY_CLOSURE",
];
export const directions = ["INCOMING", "OUTGOING"];
export const outcomes = ["SUCCESS", "FAILED"];
export const formats = ["PDF", "CSV"];
export const statuses = ["REQUESTED", "PROCESSING", "READY", "FAILED"];
export const sorts = ["requestedAt,desc", "requestedAt,asc"];
export const utc = z
  .string()
  .refine(
    (value) =>
      /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?Z$/.test(
        value,
      ) && calendarDay.safeParse(value.slice(0, 10)).success,
  );
export const dayMs = 86400000;
const istOffset = 330 * 60000;
export function businessDay(time) {
  return new Date(
    (typeof time === "string" ? Date.parse(time) : time) + istOffset,
  )
    .toISOString()
    .slice(0, 10);
}
export const nextDay = (day) =>
  new Date(Date.parse(day) + dayMs).toISOString().slice(0, 10);
export const istStart = (day) =>
  new Date(Date.parse(day) - istOffset).toISOString();
// Preserve the bank's fractional seconds when ordering events or testing deadlines.
export const instantKey = (value) =>
  value.slice(0, 19) + value.slice(19, -1).slice(1).padEnd(9, "0");
export const instantMs = (value) =>
  Date.parse(value) + (/[1-9]/.test(instantKey(value).slice(22)) ? 1 : 0);

const paging = {
  page: z.int().min(0).max(2147483647),
  pageSize: z.literal(20),
};
const filters = z.strictObject({
  ...paging,
  direction: z.enum(directions).optional(),
  transferMethod: z.enum(methods).optional(),
  transactionType: z.enum(types).optional(),
  status: z.enum(outcomes).optional(),
  from: calendarDay.optional(),
  to: calendarDay.optional(),
});
const validRange = ({ from, to }) => !from || !to || from <= to;
export const historyFilters = filters
  .extend({ accountId: uuid.optional() })
  .refine(validRange);
const scopedFilters = filters.refine(validRange);
export const statementFilters = z
  .strictObject({
    page: z.int().min(0).max(1000),
    pageSize: z.union([z.literal(20), z.literal(1)]),
    status: z.enum(statuses).optional(),
    format: z.enum(formats).optional(),
    from: utc.optional(),
    until: utc.optional(),
    sort: z.enum(sorts).optional(),
  })
  .refine(
    ({ from, until, pageSize, status, page, format, sort }) =>
      (!from || !until || instantKey(from) < instantKey(until)) &&
      (pageSize === 20 ||
        (page === 0 &&
          status &&
          !format &&
          !from &&
          !until &&
          sort !== sorts[1])),
  );
export const criteria = z
  .strictObject({
    accountIds: z
      .array(uuid)
      .min(1)
      .refine((ids) => new Set(ids).size === ids.length),
    format: z.enum(formats),
    direction: z.enum(["ALL", ...directions]),
    from: calendarDay,
    until: calendarDay,
  })
  .refine(({ from, until }) => from < until);

export const isHistoryApi = (path) =>
  typeof path === "string" &&
  /^\/(?:api\/v1\/)?(?:statements|transactions|accounts\/[^/]+\/transactions)(?:[^\w-]|$)/i.test(
    path,
  );
export function isHistoryRead({
  path,
  method = "GET",
  body,
  headers,
  params,
  responseMedia,
}) {
  if (
    method !== "GET" ||
    body !== undefined ||
    headers !== undefined ||
    responseMedia !== undefined ||
    !isHistoryApi(path)
  )
    return false;
  if (
    params !== undefined &&
    (!params ||
      Object.getPrototypeOf(params) !== Object.prototype ||
      Object.values(params).includes(undefined))
  )
    return false;
  if (path === transactions) return historyFilters.safeParse(params).success;
  if (path === statements) return statementFilters.safeParse(params).success;
  const [, base, id] = path.split("/");
  if (path === accountHistoryApiPath(id))
    return scopedFilters.safeParse(params).success;
  return (
    params === undefined &&
    path ===
      (base === "transactions" ? transactionApiPath(id) : statementApiPath(id))
  );
}
export function isStatementWrite({
  path,
  method,
  body,
  params,
  headers,
  responseMedia,
}) {
  if (
    method !== "POST" ||
    params !== undefined ||
    responseMedia !== undefined ||
    !isHistoryApi(path) ||
    !z.strictObject({ "Idempotency-Key": uuid }).safeParse(headers).success
  )
    return false;
  if (path === statements)
    return Boolean(
      body &&
      Object.getPrototypeOf(body) === Object.prototype &&
      criteria.safeParse(body).success,
    );
  return path === resendPath(path.split("/")[2]) && body === undefined;
}
export const fileMedia = (format) =>
  format === "PDF" ? "application/pdf" : format === "CSV" ? "text/csv" : null;
export function isStatementFile({
  path,
  method = "GET",
  params,
  body,
  headers,
  responseMedia,
}) {
  return (
    isHistoryApi(path) &&
    path === statementFilePath(path.split("/")[2]) &&
    method === "GET" &&
    params === undefined &&
    body === undefined &&
    headers === undefined &&
    Boolean(fileMedia(responseMedia))
  );
}
