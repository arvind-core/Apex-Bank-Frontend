import { z } from "zod";
import { isCanonicalUuid } from "./paths";
import { uuid, positive, calendarDay, remark } from "./payment-paths";
import { utc, instantKey } from "./history-paths";
import {
  cardCode,
  cardPin,
  merchantName,
  merchantCategory,
  exact,
} from "./card-fields";

export const creditCardsApi = "/credit-cards";
export const applicationsApi = "/credit-card-applications";
export const isCreditApi = (path) =>
  /^\/(?:credit-cards|credit-card-applications)(?:\/|$)/.test(path);
export const applicationStates = [
  "APPLICATION",
  "APPROVED",
  "REJECTED",
  "EXPIRED",
];
export const limitStates = [
  "PENDING",
  "APPROVED",
  "REJECTED",
  "EXPIRED",
  "INVALIDATED",
];
export const paymentMethods = [
  "CREDIT_CARD_MANUAL_PAYMENT",
  "CREDIT_CARD_AUTOMATIC_PAYMENT",
];
export const creditCollections = [
  "applications",
  "transactions",
  "billing-cycles",
  "payments",
  "limit-requests",
  "rewards/history",
];
const details = ["applications", "billing-cycles", "limit-requests"];
export function creditReadPath({ kind, cardId, id }) {
  const card = isCanonicalUuid(cardId) ? creditCardsApi + "/" + cardId : null;
  if (kind === "cards")
    return cardId === undefined && id === undefined ? creditCardsApi : null;
  if (kind === "card") return id === undefined ? card : null;
  if (kind === "applications" && cardId !== undefined) return null;
  if (
    kind !== "applications" &&
    (!card ||
      ![...creditCollections, "automatic-payment-account", "rewards"].includes(
        kind,
      ))
  )
    return null;
  const path = kind === "applications" ? applicationsApi : card + "/" + kind;
  if (id === undefined) return path;
  return details.includes(kind) && isCanonicalUuid(id) ? path + "/" + id : null;
}
const paging = {
  page: z.int().min(0).max(2147483647),
  pageSize: z.int().min(1).max(100),
};
const dates = {
  ...paging,
  from: calendarDay.optional(),
  to: calendarDay.optional(),
};
const outcomes = z.enum(["SUCCESS", "FAILED"]).optional();
const requests = {
  ...paging,
  from: utc.optional(),
  until: utc.optional(),
  sort: z
    .enum([
      "createdAt,asc",
      "createdAt,desc",
      "validTill,asc",
      "validTill,desc",
    ])
    .optional(),
};
const filters = {
  applications: z.strictObject({
    ...requests,
    status: z.enum(applicationStates).optional(),
  }),
  "limit-requests": z.strictObject({
    ...requests,
    status: z.enum(limitStates).optional(),
  }),
  transactions: z.strictObject({
    ...dates,
    status: outcomes,
    merchantCategory: merchantCategory.optional(),
  }),
  "billing-cycles": z.strictObject(dates),
  payments: z.strictObject({
    ...dates,
    status: outcomes,
    method: z.enum(paymentMethods).optional(),
    sourceAccountId: uuid.optional(),
  }),
  "rewards/history": z.strictObject(dates),
};
export function creditFilters(kind, params) {
  if (!Object.hasOwn(filters, kind) || !exact(filters[kind], params))
    return false;
  const { from, to, until, page, pageSize } = params;
  return (
    (!from || !to || from <= to) &&
    (!from || !until || instantKey(from) < instantKey(until)) &&
    page * pageSize <= 2147483647
  );
}
export function creditRead(path, params) {
  const parts = path.split("/");
  const application = parts[1] === "credit-card-applications";
  const cardId = application ? undefined : parts[2];
  const kind = application
    ? "applications"
    : !cardId
      ? "cards"
      : parts.length === 3
        ? "card"
        : parts[3] === "rewards" && parts[4] === "history"
          ? "rewards/history"
          : parts[3];
  const id = parts[application ? 2 : 4];
  const detail = kind === "rewards/history" ? undefined : id;
  return (
    path === creditReadPath({ kind, cardId, id: detail }) &&
    (creditCollections.includes(kind) && !detail
      ? creditFilters(kind, params)
      : params === undefined)
  );
}
const proof = { verificationChallengeId: uuid.optional() };
const reveal = z.strictObject({ requestId: uuid, ...proof });
const keyed = z.strictObject({ "Idempotency-Key": uuid });
const code = z.strictObject({ code: cardCode });
export const creditWrites = Object.freeze({
  apply: {
    method: "POST",
    keyed: true,
    body: z.strictObject({ branchId: uuid }),
  },
  activate: { method: "POST", action: "ACTIVATE", body: z.strictObject(proof) },
  block: {
    method: "POST",
    action: "BLOCK",
    required: true,
    body: z.strictObject(proof),
  },
  unblock: {
    method: "POST",
    action: "UNBLOCK",
    required: true,
    body: z.strictObject(proof),
  },
  setPin: {
    method: "PUT",
    path: "pin",
    action: "SET_PIN",
    required: true,
    body: z.strictObject({ newPin: cardPin, ...proof }),
  },
  changePin: {
    method: "PUT",
    path: "pin",
    action: "CHANGE_PIN",
    required: true,
    body: z.strictObject({ currentPin: cardPin, newPin: cardPin, ...proof }),
  },
  controls: {
    method: "PATCH",
    action: "CONTROLS",
    required: true,
    body: z
      .strictObject({
        onlineEnabled: z.boolean().optional(),
        internationalEnabled: z.boolean().optional(),
        ...proof,
      })
      .refine(
        (v) =>
          v.onlineEnabled !== undefined || v.internationalEnabled !== undefined,
      ),
  },
  purchases: {
    method: "POST",
    action: "PURCHASE",
    keyed: true,
    body: z.strictObject({
      amount: positive,
      merchantName,
      merchantCategory,
      isInternational: z.boolean(),
      onlinePurchase: z.boolean(),
      pin: cardPin,
      ...proof,
    }),
  },
  "limit-requests": {
    method: "POST",
    action: "LIMIT",
    required: true,
    keyed: true,
    body: z.strictObject({
      requestedLimit: positive,
      reason: remark.optional(),
      ...proof,
    }),
  },
  payments: {
    method: "POST",
    action: "REPAYMENT",
    keyed: true,
    body: z.strictObject({
      amount: positive,
      sourceAccountId: uuid,
      remark: remark.optional(),
      ...proof,
    }),
  },
  autopay: {
    method: "PUT",
    path: "automatic-payment-account",
    action: "AUTOPAY",
    required: true,
    body: z.strictObject({ accountId: uuid.nullable(), ...proof }),
  },
  redeem: {
    method: "POST",
    path: "rewards/redemptions",
    keyed: true,
    body: z.strictObject({ points: z.int().positive() }),
  },
  settle: {
    method: "POST",
    path: "credit-balance-settlements",
    keyed: true,
    required: true,
    action: "CREDIT_SETTLEMENT",
    body: z.strictObject({
      destinationAccountId: uuid,
      amount: positive,
      ...proof,
    }),
  },
  closure: { method: "POST" },
  "number-reveal": {
    method: "POST",
    reveal: true,
    required: true,
    body: reveal,
  },
  "cvv-reveal": { method: "POST", reveal: true, required: true, body: reveal },
});
export function creditWritePath(cardId, operation, challengeId) {
  if (!Object.hasOwn(creditWrites, operation)) return null;
  if (operation === "apply")
    return cardId === undefined && challengeId === undefined
      ? applicationsApi
      : null;
  const base = creditReadPath({ kind: "card", cardId });
  if (!base) return null;
  const spec = creditWrites[operation];
  if (challengeId === undefined) return base + "/" + (spec.path ?? operation);
  if (!isCanonicalUuid(challengeId) || !(spec.action || spec.reveal))
    return null;
  return (
    base +
    "/" +
    (spec.reveal ? operation + "/challenges" : "challenges/" + spec.action) +
    "/" +
    challengeId +
    "/verify"
  );
}
export function creditWriteSpec({ path, method, body, headers }) {
  const cardId = path.split("/")[2];
  const challengeId = path.split("/").at(-2);
  for (const [operation, spec] of Object.entries(creditWrites)) {
    const info = { credit: true, operation, cardId, reveal: spec.reveal };
    if (
      path === creditWritePath(cardId, operation) &&
      method === spec.method &&
      (spec.body ? exact(spec.body, body) : body === undefined) &&
      (spec.keyed ? exact(keyed, headers) : headers === undefined)
    )
      return info;
    if (
      path === creditWritePath(cardId, operation, challengeId) &&
      method === "POST" &&
      headers === undefined &&
      exact(code, body)
    )
      return { ...info, challengeId };
  }
  return null;
}
export const creditIntegerFields = new Set([
  "points",
  "availablePoints",
  "page",
  "pageSize",
  "totalElements",
  "totalPages",
]);
export const creditNumericFields = new Set([
  ...creditIntegerFields,
  "creditLimit",
  "availableCredit",
  "outstandingAmount",
  "creditBalance",
  "amount",
  "feeAmount",
  "appliedFeeRate",
  "creditBalanceAppliedAmount",
  "previousLimit",
  "requestedLimit",
  "approvedLimit",
  "openingOutstanding",
  "spending",
  "statementAmount",
  "minimumDue",
  "paidAmount",
  "remainingAmount",
  "interest",
  "fees",
  "assessedInterest",
  "assessedLateFee",
  "availableValue",
  "value",
  "inrPerPoint",
  "earningRate",
  "debtReduction",
]);
