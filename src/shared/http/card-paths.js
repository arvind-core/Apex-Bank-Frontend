import { z } from "zod";
import { directions, outcomes } from "./history-paths";
import { calendarDay, decimal, positive, uuid } from "./payment-paths";
import { isCanonicalUuid } from "./paths";

export const debitCardsApi = "/debit-cards";
export const pendingCardsApi = "/customers/me/pending-requests";
export const debitCardApi = (id) =>
  isCanonicalUuid(id) ? debitCardsApi + "/" + id : null;
export const cardTransactionsApi = (id) =>
  isCanonicalUuid(id) ? debitCardApi(id) + "/transactions" : null;
export const limitFields = Object.freeze({
  DOMESTIC_PER_TRANSACTION: "domesticTransactionLimit",
  DOMESTIC_MONTHLY: "domesticMonthlyLimit",
  INTERNATIONAL_PER_TRANSACTION: "internationalTransactionLimit",
  INTERNATIONAL_MONTHLY: "internationalMonthlyLimit",
});
export const blockReasons = [
  "CUSTOMER_REQUEST",
  "SUSPECTED_FRAUD",
  "LOST",
  "STOLEN",
];
export const cardPin = z.string().regex(/^[0-9]{4,12}$/);
export const cardCode = z.string().regex(/^[0-9]{4,8}$/);
export const merchantName = z
  .string()
  .min(1)
  .max(160)
  .refine((value) => value === value.trim() && !/[\p{Cc}\p{Cs}]/u.test(value));
export const merchantCategory = z.string().regex(/^[A-Z][A-Z0-9_]{0,39}$/);
const proof = { verificationChallengeId: uuid.optional() };
const controls = {
  onlineEnabled: z.boolean().optional(),
  internationalEnabled: z.boolean().optional(),
};
const reveal = z.strictObject({ requestId: uuid, ...proof });
const code = z.strictObject({ code: cardCode });
const issue = z.strictObject({ accountId: uuid });
export const purchaseInput = z.strictObject({
  amount: positive,
  merchantName,
  merchantCategory,
  isInternational: z.boolean(),
  onlinePurchase: z.boolean(),
});
export const cardWrites = Object.freeze({
  activate: {
    method: "POST",
    body: z.strictObject(proof),
    challenge: "activation-challenges",
  },
  pin: {
    method: "PUT",
    body: z.strictObject({
      currentPin: cardPin.optional(),
      newPin: cardPin,
      ...proof,
    }),
    challenge: "pin-challenges",
  },
  block: {
    method: "POST",
    body: z.strictObject({ reason: z.enum(blockReasons), ...proof }),
    challenge: "servicing-challenges/block",
  },
  unblock: {
    method: "POST",
    body: z.strictObject(proof),
    challenge: "servicing-challenges/unblock",
  },
  controls: {
    method: "PATCH",
    body: z
      .strictObject({ ...controls, ...proof })
      .refine(
        (body) =>
          body.onlineEnabled !== undefined ||
          body.internationalEnabled !== undefined,
      ),
    challenge: "servicing-challenges/controls",
  },
  "limit-requests": {
    method: "POST",
    body: z.strictObject({
      limitType: z.enum(Object.keys(limitFields)),
      requestedLimit: decimal,
      ...proof,
    }),
    keyed: true,
    challenge: "servicing-challenges/limit-change",
  },
  replacement: {
    method: "POST",
    body: z.strictObject(proof),
    keyed: true,
    challenge: "servicing-challenges/replacement",
  },
  purchases: {
    method: "POST",
    body: purchaseInput.extend({ pin: cardPin, ...proof }),
    keyed: true,
    challenge: "servicing-challenges/purchase",
  },
  "number-reveal": {
    method: "POST",
    body: reveal,
    challenge: "number-reveal/challenges",
    reveal: true,
  },
  "cvv-reveal": {
    method: "POST",
    body: reveal,
    challenge: "cvv-reveal/challenges",
    reveal: true,
  },
});
const keyed = z.strictObject({ "Idempotency-Key": uuid });

export const cardHistoryFilters = z
  .strictObject({
    page: z.int().min(0).max(2147483647),
    pageSize: z.literal(20),
    from: calendarDay.optional(),
    to: calendarDay.optional(),
    direction: z.enum(directions).optional(),
    status: z.enum(outcomes).optional(),
  })
  .refine(({ from, to }) => !from || !to || from <= to);

const pendingFilters = z.strictObject({
  requestType: z.literal("DEBIT_CARD_LIMIT"),
  status: z.literal("PENDING"),
  page: z.int().min(0).max(1000),
  pageSize: z.literal(20),
});

export const isCardApi = (path) =>
  typeof path === "string" &&
  /^\/+(?:(?:api\/v1)\/+)?(?:debit-cards|customers\/+me\/+pending-requests)(?:[^\w-]|$)/i.test(
    path,
  );

function exact(schema, value) {
  return Boolean(
    value &&
    Object.getPrototypeOf(value) === Object.prototype &&
    Reflect.ownKeys(value).every(
      (key) =>
        typeof key === "string" &&
        Object.getOwnPropertyDescriptor(value, key)?.enumerable &&
        Object.getOwnPropertyDescriptor(value, key)?.value !== undefined,
    ) &&
    schema.safeParse(value).success,
  );
}

export function isCardRead({
  path,
  method = "GET",
  params,
  body,
  headers,
  responseMedia,
}) {
  if (
    typeof path !== "string" ||
    method !== "GET" ||
    body !== undefined ||
    headers !== undefined ||
    responseMedia !== undefined
  )
    return false;
  if (path === pendingCardsApi) return exact(pendingFilters, params);
  const id = path?.split("/")[2];
  if (path === cardTransactionsApi(id))
    return exact(cardHistoryFilters, params);
  return (
    (path === debitCardsApi || path === debitCardApi(id)) &&
    params === undefined
  );
}

export function cardWritePath(cardId, operation, challengeId) {
  const base = debitCardApi(cardId);
  const spec = Object.hasOwn(cardWrites, operation) && cardWrites[operation];
  if (!base || !spec) return null;
  if (challengeId === undefined) return base + "/" + operation;
  return isCanonicalUuid(challengeId)
    ? base + "/" + spec.challenge + "/" + challengeId + "/verify"
    : null;
}

export function cardWriteSpec({
  path,
  method,
  params,
  body,
  headers,
  responseMedia,
}) {
  if (params !== undefined || responseMedia !== undefined || !isCardApi(path))
    return null;
  if (path === debitCardsApi)
    return method === "POST" && exact(issue, body) && exact(keyed, headers)
      ? { operation: "issue" }
      : null;
  const cardId = path.split("/")[2];
  if (!isCanonicalUuid(cardId)) return null;
  const challengeId = path.split("/").at(-2);
  for (const [operation, spec] of Object.entries(cardWrites)) {
    if (
      path === cardWritePath(cardId, operation) &&
      method === spec.method &&
      exact(spec.body, body) &&
      (spec.keyed ? exact(keyed, headers) : headers === undefined)
    )
      return { operation, cardId, reveal: spec.reveal };
    if (
      path === cardWritePath(cardId, operation, challengeId) &&
      method === "POST" &&
      headers === undefined &&
      exact(code, body)
    )
      return { operation, cardId, challengeId, reveal: spec.reveal };
  }
  return null;
}

export const cardNumericFields = new Set([
  ...Object.values(limitFields),
  "used",
  "remainingLimit",
  "amount",
  "feeAmount",
  "appliedFeeRate",
  "totalDebit",
  "balanceAfter",
  "previousLimit",
  "requestedLimit",
  "approvedLimit",
]);
