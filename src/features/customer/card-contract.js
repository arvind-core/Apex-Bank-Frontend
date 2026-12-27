import { z } from "zod";
import { apiPrefix } from "@/shared/http/paths";
import {
  debitCardApi,
  limitFields,
  merchantCategory,
  merchantName,
} from "@/shared/http/card-paths";
import { businessDay, instantKey, utc } from "@/shared/http/history-paths";
import { uuid } from "@/shared/http/payment-paths";
import { money, paise } from "@/shared/http/payment-receipt";
import { isReference } from "@/shared/navigation/customer-paths";
import { clockSample, beforeEnd } from "./upi-operation";

const read = (schema, payload) => {
  const parsed = schema.safeParse(payload);
  return parsed.success ? parsed.data : null;
};
export const currentCard = (status) =>
  ["ISSUED", "ACTIVE", "BLOCKED"].includes(status);
const lastFour = z
  .string()
  .length(4)
  .regex(/^[0-9]{4}$/);
const mask = z
  .string()
  .length(16)
  .regex(/^\*{12}[0-9]{4}$/);
const cardShape = z.strictObject({
  cardId: uuid,
  accountId: uuid,
  maskedCardNumber: mask,
  lastFour,
  status: z.enum([
    "ISSUED",
    "ACTIVE",
    "BLOCKED",
    "REPLACED",
    "EXPIRED",
    "CLOSED",
    "PERMANENTLY_UNUSABLE",
  ]),
  expiresAt: utc,
  activated: z.boolean(),
  onlineEnabled: z.boolean(),
  internationalEnabled: z.boolean(),
  domesticTransactionLimit: money,
  domesticMonthlyLimit: money,
  internationalTransactionLimit: money,
  internationalMonthlyLimit: money,
});
const validCard = (card) =>
  card.maskedCardNumber.endsWith(card.lastFour) &&
  (card.status !== "ACTIVE" || card.activated) &&
  (card.status !== "ISSUED" || !card.activated);
const view = cardShape.refine(validCard);
const usage = z.strictObject({ used: money, remainingLimit: money.optional() });
const detail = cardShape
  .extend({
    monthlyUsage: z.strictObject({
      month: z
        .string()
        .length(7)
        .regex(/^\d{4}-(?:0[1-9]|1[0-2])$/),
      domestic: usage,
      international: usage,
    }),
    numberRevealAvailable: z.boolean().optional(),
    cvvRevealAvailable: z.boolean().optional(),
  })
  .refine(
    (data) =>
      validCard(data) &&
      [data.monthlyUsage.domestic, data.monthlyUsage.international].every(
        (item) =>
          (item.remainingLimit !== undefined) === currentCard(data.status),
      ),
  );
const unique = (items, field) =>
  new Set(items.map((item) => item[field])).size === items.length;
const list = z.array(view).refine(
  (items) =>
    unique(items, "cardId") &&
    unique(
      items.filter(({ status }) => currentCard(status)),
      "accountId",
    ),
);
export const parseCards = (data) => read(list, data);
export function parseCardDetail(data, id) {
  const card = read(detail, data);
  return card?.cardId === id ? card : null;
}

const purchaseShape = z.strictObject({
  transactionReference: z.string().refine(isReference),
  status: z.literal("SUCCESS"),
  amount: money.refine((value) => paise(value) > 0n),
  feeAmount: money,
  appliedFeeRate: z.union([
    z.int().min(0).max(100),
    z
      .string()
      .regex(/^(?:(?:0|[1-9][0-9]?)(?:\.[0-9]{1,4})?|100(?:\.0{1,4})?)$/),
  ]),
  totalDebit: money,
  merchantName,
  merchantCategory,
  isInternational: z.boolean(),
  onlinePurchase: z.boolean(),
  transactionAt: utc,
});
const validFees = (value) =>
  paise(value.amount) + paise(value.feeAmount) === paise(value.totalDebit) &&
  (value.isInternational ||
    (paise(value.feeAmount) === 0n &&
      /^0(?:\.0+)?$/.test(String(value.appliedFeeRate))));
const purchase = purchaseShape
  .extend({ cardId: uuid, accountId: uuid, balanceAfter: money })
  .refine(validFees);
const purchaseItem = purchaseShape
  .extend({ direction: z.literal("OUTGOING") })
  .refine(validFees);
const pendingItem = z
  .strictObject({
    requestId: uuid,
    requestType: z.literal("DEBIT_CARD_LIMIT"),
    status: z.literal("PENDING"),
    createdAt: utc,
    validTill: utc,
    summary: z.literal("Debit card limit request"),
    cancellationAllowed: z.literal(false),
    direction: z.null().optional(),
    maskedHint: mask,
    navigation: z.strictObject({ cardId: uuid, detailPath: z.string() }),
  })
  .refine(
    ({ createdAt, validTill, navigation }) =>
      instantKey(createdAt) < instantKey(validTill) &&
      navigation.detailPath === apiPrefix + debitCardApi(navigation.cardId),
  );
const pageShape = (item) =>
  z.strictObject({
    page: z.int().nonnegative(),
    pageSize: z.literal(20),
    totalElements: z.int().nonnegative(),
    totalPages: z.int().nonnegative(),
    items: z.array(item).max(20),
  });
const purchasePage = pageShape(purchaseItem);
const pendingPage = pageShape(pendingItem);

export function parseCardPage(data, params, pages, pending) {
  const page = read(pending ? pendingPage : purchasePage, data);
  if (
    !page ||
    page.page !== params.page ||
    page.totalPages !== Math.ceil(page.totalElements / page.pageSize) ||
    page.items.length !==
      Math.min(
        page.pageSize,
        Math.max(0, page.totalElements - page.page * page.pageSize),
      )
  )
    return null;
  const items = (pages ?? [])
    .flatMap((previous) => previous.items)
    .concat(page.items);
  const field = pending ? "requestId" : "transactionReference";
  if (
    !unique(items, field) ||
    pages?.some((old) => old.totalElements !== page.totalElements)
  )
    return null;
  const date = pending ? "createdAt" : "transactionAt";
  if (
    items.some(
      (item, index) =>
        index && instantKey(item[date]) > instantKey(items[index - 1][date]),
    )
  )
    return null;
  if (
    !pending &&
    ((items.length &&
      (params.status === "FAILED" || params.direction === "INCOMING")) ||
      items.some(({ transactionAt }) => {
        const day = businessDay(transactionAt);
        return (
          (params.from && day < params.from) || (params.to && day > params.to)
        );
      }))
  )
    return null;
  if (pending)
    page.items = page.items.map(({ navigation, ...item }) => ({
      ...item,
      cardId: navigation.cardId,
    }));
  return page;
}
const pendingLimit = z.strictObject({
  requestId: uuid,
  cardId: uuid,
  accountId: uuid,
  customerId: uuid,
  branchId: uuid,
  submittedBranchId: uuid,
  limitType: z.enum(Object.keys(limitFields)),
  previousLimit: money,
  requestedLimit: money,
  status: z.literal("PENDING"),
  createdAt: utc,
  validTill: utc,
  approvedLimit: z.null().optional(),
  reviewedBy: z.null().optional(),
  reviewedBranchId: z.null().optional(),
  reviewedAt: z.null().optional(),
  reviewReason: z.null().optional(),
});
const limit = z.strictObject({
  status: z.enum(["APPLIED", "UNCHANGED", "PENDING_MANAGER_REVIEW"]),
  card: view,
  request: pendingLimit.nullish(),
});
export function parseCardAcknowledgment(
  { status, data },
  { operation, cardId, accountId, body },
) {
  if (operation === "pin")
    return status === 200 && data === null ? { status: "PIN_UPDATED" } : null;
  if (operation === "purchases") {
    const receipt = status === 200 && read(purchase, data);
    return receipt &&
      receipt.cardId === cardId &&
      receipt.accountId === accountId &&
      paise(receipt.amount) === paise(body.amount) &&
      [
        "merchantName",
        "merchantCategory",
        "isInternational",
        "onlinePurchase",
      ].every((key) => receipt[key] === body[key])
      ? receipt
      : null;
  }
  if (operation === "limit-requests") {
    const result = read(limit, data);
    if (
      !result ||
      result.card.cardId !== cardId ||
      result.card.accountId !== accountId
    )
      return null;
    const effective = paise(result.card[limitFields[body.limitType]]);
    const { request } = result;
    if (result.status === "PENDING_MANAGER_REVIEW") {
      if (
        status !== 201 ||
        !request ||
        request.cardId !== cardId ||
        request.accountId !== accountId ||
        request.limitType !== body.limitType ||
        paise(request.requestedLimit) !== paise(body.requestedLimit) ||
        paise(request.previousLimit) !== effective ||
        paise(request.requestedLimit) <= effective ||
        instantKey(request.createdAt) >= instantKey(request.validTill)
      )
        return null;
      return {
        status: result.status,
        requestId: request.requestId,
        validTill: request.validTill,
      };
    }
    return status === 200 &&
      !request &&
      effective === paise(body.requestedLimit)
      ? { status: result.status }
      : null;
  }
  const issued = operation === "issue" || operation === "replacement";
  const card = status === (issued ? 201 : 200) && read(view, data);
  if (
    !card ||
    card.accountId !== accountId ||
    (issued ? card.cardId === cardId : card.cardId !== cardId)
  )
    return null;
  if (
    issued &&
    (card.status !== "ISSUED" ||
      card.activated ||
      card.onlineEnabled ||
      card.internationalEnabled)
  )
    return null;
  if (operation === "activate" && card.status !== "ACTIVE") return null;
  if (operation === "unblock" && card.status !== "ACTIVE") return null;
  if (
    operation === "block" &&
    card.status !==
      (["LOST", "STOLEN"].includes(body.reason)
        ? "PERMANENTLY_UNUSABLE"
        : "BLOCKED")
  )
    return null;
  if (operation === "controls") {
    if (card.status !== "ACTIVE") return null;
    if (
      ["onlineEnabled", "internationalEnabled"].some(
        (key) => body[key] !== undefined && card[key] !== body[key],
      )
    )
      return null;
  }
  return card;
}

const challenge = z.strictObject({
  status: z.enum(["SECOND_FACTOR_REQUIRED", "VERIFIED"]),
  challengeId: uuid,
  expiresAt: utc,
  serverTime: utc,
  codeLength: z.int().min(4).max(8).nullish(),
  resendAvailableAt: utc.nullish(),
  consumptionExpiresAt: utc.nullish(),
  resendOutcome: z.enum(["REUSED", "REQUESTED"]).nullish(),
});
const deadline = (expiry, server, started) => {
  const offset = Date.parse(expiry) - Date.parse(server);
  return { wall: started.wall + offset, mono: started.mono + offset };
};
export function parseCardChallenge(
  response,
  stage,
  started,
  old,
  reveal,
  now = clockSample(),
) {
  const item = read(challenge, response.data);
  if (
    !item ||
    (old && old.id !== item.challengeId) ||
    (reveal && item.resendOutcome != null) ||
    (old && instantKey(item.serverTime) < instantKey(old.serverTime))
  )
    return null;
  const verified = item.status === "VERIFIED";
  if (stage !== "start" && (!old || old.verified || !beforeEnd(old.end, now)))
    return null;
  const compatible = verified
    ? (stage === "verify" && response.status === 200) ||
      (stage === "resend" && response.status === (reveal ? 200 : 202)) ||
      (stage === "start" && response.status === (reveal ? 200 : 202))
    : response.status === 202 && stage !== "verify";
  if (!compatible) return null;
  const end = deadline(item.expiresAt, item.serverTime, started);
  if (
    !beforeEnd(end, now) ||
    instantKey(item.serverTime) >= instantKey(item.expiresAt)
  )
    return null;
  const result = {
    id: item.challengeId,
    verified,
    end,
    expiry: item.expiresAt,
    serverTime: item.serverTime,
  };
  if (verified)
    return item.consumptionExpiresAt === item.expiresAt &&
      !item.codeLength &&
      !item.resendAvailableAt &&
      item.resendOutcome !== "REQUESTED"
      ? result
      : null;
  if (
    !item.codeLength ||
    !item.resendAvailableAt ||
    item.consumptionExpiresAt ||
    (old && old.expiry !== item.expiresAt)
  )
    return null;
  if (old) {
    end.wall = Math.min(end.wall, old.end.wall);
    end.mono = Math.min(end.mono, old.end.mono);
  }
  const resend = deadline(item.resendAvailableAt, item.serverTime, now);
  if (old && item.resendOutcome === "REUSED") {
    resend.wall = Math.max(resend.wall, old.resend.wall);
    resend.mono = Math.max(resend.mono, old.resend.mono);
  }
  return beforeEnd(end, now)
    ? { ...result, resend, codeLength: item.codeLength }
    : null;
}

export function parseRevelation({ status, data }, operation, lastFour) {
  if (status !== 200 || !["number-reveal", "cvv-reveal"].includes(operation))
    return null;
  const number = operation === "number-reveal";
  const key = number ? "cardNumber" : "cvv";
  const digits = number
    ? z
        .string()
        .length(16)
        .regex(/^[0-9]{16}$/)
    : z
        .string()
        .length(3)
        .regex(/^[0-9]{3}$/);
  const parsed = read(
    z.strictObject({ [key]: digits, displayDurationSeconds: z.literal(30) }),
    data,
  );
  return parsed && (!number || parsed[key].endsWith(lastFour))
    ? parsed[key]
    : null;
}

export const limitLabels = {
  DOMESTIC_PER_TRANSACTION: "Domestic per transaction",
  DOMESTIC_MONTHLY: "Domestic monthly",
  INTERNATIONAL_PER_TRANSACTION: "International per transaction",
  INTERNATIONAL_MONTHLY: "International monthly",
};
