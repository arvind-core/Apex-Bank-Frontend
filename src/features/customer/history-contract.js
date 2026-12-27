import { z } from "zod";
import { isReference } from "@/shared/navigation/customer-paths";
import {
  accountNumber,
  uuid,
  remark,
  label,
  positive,
} from "@/shared/http/payment-paths";
import { money, paise } from "@/shared/http/payment-receipt";
import {
  businessDay,
  dayMs,
  instantKey,
  methods,
  types,
  outcomes,
  formats,
  statuses,
  utc,
  sorts,
} from "@/shared/http/history-paths";

const amount = money.refine(
  (value) => positive.safeParse(String(value)).success,
);
const participant = z
  .strictObject({
    accountId: uuid.optional(),
    accountNumber: accountNumber.optional(),
    ifsc: z
      .string()
      .regex(/^APEX0\d{6}$/)
      .optional(),
    accountHolderName: label(160).optional(),
  })
  .transform(({ accountNumber, ...item }) => ({
    ...item,
    ...(accountNumber && {
      maskedAccountNumber: "****" + accountNumber.slice(-4),
    }),
  }));
const effect = z.strictObject({
  accountId: uuid,
  direction: z.enum(["DEBIT", "CREDIT"]),
  amount,
});
const transaction = z
  .strictObject({
    transactionReference: z.string().refine(isReference),
    transactionType: z.enum(types),
    status: z.enum(outcomes),
    transferMethod: z.enum(methods).optional(),
    amount,
    fees: money,
    transactionAt: utc,
    remark: remark.optional(),
    failureReason: z.string().max(500).optional(),
    loanId: uuid.optional(),
    sourceAccount: participant.optional(),
    destination: participant.optional(),
    accountEffects: z.array(effect),
  })
  .refine(
    ({
      sourceAccount,
      destination,
      accountEffects,
      transferMethod,
      status,
      fees,
      failureReason,
      loanId,
      transactionType,
    }) => {
      if (loanId && !transactionType.startsWith("LOAN_")) return false;
      if (
        transferMethod === "UPI" &&
        [sourceAccount, destination].some(
          (p) => p && !p.accountId && (p.maskedAccountNumber || p.ifsc),
        )
      )
        return false;
      if (status === "FAILED")
        return !accountEffects.length && paise(fees) === 0n;
      if (
        transactionType === "ACCOUNT_TRANSFER" &&
        (!accountEffects.length ||
          (sourceAccount?.accountId &&
            sourceAccount.accountId === destination?.accountId))
      )
        return false;
      if (
        failureReason !== undefined ||
        new Set(accountEffects.map((e) => e.accountId)).size !==
          accountEffects.length
      )
        return false;
      return accountEffects.every(({ direction, accountId }) => {
        const own = direction === "DEBIT" ? sourceAccount : destination;
        const other = direction === "DEBIT" ? destination : sourceAccount;
        return (
          (!own?.accountId || own.accountId === accountId) &&
          other?.accountId !== accountId
        );
      });
    },
  )
  .transform(({ loanId: _loanId, failureReason, ...item }) => ({
    ...item,
    ...(item.status === "FAILED" && {
      failureReason:
        failureReason === "INSUFFICIENT_FUNDS"
          ? "Insufficient funds"
          : "The bank could not complete this transaction.",
    }),
  }));

function matchesTransaction(item, filters, scope) {
  const {
    direction,
    from,
    to,
    status,
    transferMethod,
    transactionType,
    accountId = scope,
  } = filters;
  const date = businessDay(item.transactionAt);
  if (
    (from && date < from) ||
    (to && date > to) ||
    (status && item.status !== status) ||
    (transferMethod && item.transferMethod !== transferMethod) ||
    (transactionType && item.transactionType !== transactionType)
  )
    return false;
  const { sourceAccount, destination, accountEffects, status: result } = item;
  if (
    result === "SUCCESS" &&
    item.transactionType === "ACCOUNT_TRANSFER" &&
    !accountId
  ) {
    const own = [sourceAccount?.accountId, destination?.accountId].filter(
      Boolean,
    );
    if (
      own.some(
        (id) => !accountEffects.some((effect) => effect.accountId === id),
      )
    )
      return false;
  }
  if (accountId && accountEffects.some((e) => e.accountId !== accountId))
    return false;
  if (accountEffects.length)
    return (
      !direction ||
      accountEffects.some(
        (e) => e.direction === (direction === "INCOMING" ? "CREDIT" : "DEBIT"),
      )
    );
  const source = sourceAccount?.accountId;
  const target = result === "SUCCESS" && destination?.accountId;
  if (
    accountId &&
    (source || target) &&
    source !== accountId &&
    target !== accountId
  )
    return false;
  if (result === "FAILED" && direction === "INCOMING") return false;
  if (!direction || (!source && !target)) return true;
  const match = direction === "INCOMING" ? target : source;
  return Boolean(match && (!accountId || accountId === match));
}

const metadata = z
  .strictObject({
    statementRequestId: uuid,
    status: z.enum(statuses),
    format: z.enum(formats),
    requestedAt: utc,
    readyAt: utc.nullish(),
    expiresAt: utc.nullish(),
    failureCode: z
      .enum(["STATEMENT_GENERATION_FAILED", "STATEMENT_LIMIT_EXCEEDED"])
      .nullish(),
  })
  .refine(({ status, requestedAt, readyAt, expiresAt, failureCode }) => {
    if (status !== "READY")
      return (
        !readyAt && !expiresAt && Boolean(failureCode) === (status === "FAILED")
      );
    return (
      !failureCode &&
      readyAt &&
      expiresAt &&
      instantKey(requestedAt) <= instantKey(readyAt) &&
      Date.parse(expiresAt) - Date.parse(readyAt) === dayMs &&
      instantKey(readyAt).slice(19) === instantKey(expiresAt).slice(19)
    );
  })
  .transform((item) => ({
    ...item,
    readyAt: item.readyAt ?? null,
    expiresAt: item.expiresAt ?? null,
    failureCode: item.failureCode ?? null,
  }));

const accepted = z.strictObject({
  statementRequestId: uuid,
  format: z.enum(formats),
  requestedAt: utc,
  status: z.literal("REQUESTED"),
});
const resent = z.strictObject({
  statementRequestId: uuid,
  resendRequestId: uuid,
});
export function parseAcceptance(payload, intent) {
  const result = (intent.body ? accepted : resent).safeParse(payload);
  if (!result.success) return null;
  const item = result.data;
  return (
    intent.body
      ? item.format === intent.body.format
      : item.statementRequestId === intent.id
  )
    ? item
    : null;
}
export function parseTransaction(payload, reference) {
  const result = transaction.safeParse(payload);
  return result.success &&
    result.data.transactionReference === reference &&
    matchesTransaction(result.data, {})
    ? result.data
    : null;
}
export function parseStatement(payload, id) {
  const result = metadata.safeParse(payload);
  return result.success && result.data.statementRequestId === id
    ? result.data
    : null;
}

const pageSchema = (item) =>
  z.strictObject({
    items: z.array(item).max(20),
    page: z.int().nonnegative(),
    pageSize: z.int().positive(),
    totalElements: z.int().nonnegative(),
    totalPages: z.int().nonnegative(),
  });
const transactionsPage = pageSchema(transaction);
const statementsPage = pageSchema(metadata);
function matchesStatement(item, { status, format, from, until }) {
  const key = instantKey(item.requestedAt);
  return (
    (!status || item.status === status) &&
    (!format || item.format === format) &&
    (!from || key >= instantKey(from)) &&
    (!until || key < instantKey(until))
  );
}
function order(item) {
  return item.transactionReference
    ? instantKey(item.transactionAt)
    : instantKey(item.requestedAt) + item.statementRequestId;
}
function parsePage(result, params, match, previous) {
  if (!result.success) return null;
  const { items, page, pageSize, totalPages, totalElements } = result.data;
  if (
    page !== params.page ||
    pageSize !== params.pageSize ||
    totalPages !== Math.ceil(totalElements / pageSize) ||
    items.length !==
      Math.min(pageSize, Math.max(0, totalElements - page * pageSize)) ||
    (page > 0 &&
      (!items.length ||
        previous?.page !== page - 1 ||
        previous.totalElements !== totalElements))
  )
    return null;
  const seen = new Set();
  let last = previous?.items.at(-1);
  for (const item of items) {
    const id = item.transactionReference ?? item.statementRequestId;
    if (seen.has(id) || !match(item)) return null;
    if (
      last &&
      (params.sort === sorts[1]
        ? order(last) > order(item)
        : order(last) < order(item))
    )
      return null;
    seen.add(id);
    last = item;
  }
  return result.data;
}
export function parseHistoryPage(data, params, scope, previous) {
  return parsePage(
    transactionsPage.safeParse(data),
    params,
    (item) => matchesTransaction(item, params, scope),
    previous,
  );
}
export function parseStatementPage(data, params, previous) {
  return parsePage(
    statementsPage.safeParse(data),
    params,
    (item) => matchesStatement(item, params),
    previous,
  );
}

export function combinePages(pages) {
  const seen = new Map();
  for (const page of pages)
    for (const item of page.items) {
      const id = item.transactionReference ?? item.statementRequestId;
      const prior = seen.get(id);
      if (
        prior &&
        (!item.transactionReference ||
          JSON.stringify(prior) !== JSON.stringify(item))
      )
        return null;
      seen.set(id, item);
    }
  return [...seen.values()];
}
