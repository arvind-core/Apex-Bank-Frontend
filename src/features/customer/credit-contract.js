import { z } from "zod";
import { apiPrefix } from "@/shared/http/paths";
import {
  applicationStates,
  limitStates,
  paymentMethods,
  creditReadPath,
  creditFilters,
} from "@/shared/http/credit-paths";
import { merchantName, merchantCategory } from "@/shared/http/card-fields";
import { utc, businessDay, instantKey } from "@/shared/http/history-paths";
import { calendarDay, uuid, remark } from "@/shared/http/payment-paths";
import { money, paise } from "@/shared/http/payment-receipt";

const read = (schema, value) => {
  const result = schema.safeParse(value);
  return result.success ? result.data : null;
};
const positive = money.refine((v) => paise(v) > 0n);
const points = z.int().positive();
const reference = z
  .string()
  .regex(/^FT-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
const failure = z
  .string()
  .regex(/^[A-Z][A-Z0-9_]{0,79}$/)
  .nullable();
const rate = z.union([
  z.int().nonnegative(),
  z.string().regex(/^(?:0|[1-9]\d{0,14})(?:\.\d{1,4})?$/),
]);
const unique = (items, field) =>
  new Set(items.map((item) => item[field])).size === items.length;
const view = z
  .strictObject({
    cardId: uuid,
    maskedCardNumber: z.string().regex(/^\*{12}\d{4}$/),
    lastFour: z.string().regex(/^\d{4}$/),
    status: z.enum(["ISSUED", "ACTIVE", "BLOCKED", "EXPIRED", "CLOSED"]),
    expiresAt: utc,
    creditLimit: positive,
    availableCredit: money,
    outstandingAmount: money,
    creditBalance: money,
    onlineEnabled: z.boolean(),
    internationalEnabled: z.boolean(),
    automaticPaymentAccountId: uuid.nullable(),
    numberRevealAvailable: z.boolean().optional(),
    cvvRevealAvailable: z.boolean().optional(),
  })
  .refine(
    (v) =>
      v.maskedCardNumber.endsWith(v.lastFour) &&
      paise(v.availableCredit) ===
        (paise(v.creditLimit) > paise(v.outstandingAmount)
          ? paise(v.creditLimit) - paise(v.outstandingAmount)
          : 0n) +
          paise(v.creditBalance) &&
      (v.status === "ACTIVE" ||
        (!v.numberRevealAvailable && !v.cvvRevealAvailable)),
  );
const decision = {
  customerId: uuid,
  createdAt: utc,
  validTill: utc,
  reviewedAt: utc.nullable(),
  reviewReason: remark.nullable(),
  approvedLimit: positive.nullable(),
};
const validDecision = (v) =>
  instantKey(v.createdAt) < instantKey(v.validTill) &&
  (!v.reviewedAt || instantKey(v.reviewedAt) >= instantKey(v.createdAt)) &&
  (v.status === "APPROVED") === (v.approvedLimit !== null) &&
  ["APPROVED", "REJECTED"].includes(v.status) === (v.reviewedAt !== null);
const application = z
  .strictObject({
    ...decision,
    applicationId: uuid,
    branchId: uuid,
    status: z.enum(applicationStates),
    cardId: uuid.nullable(),
    submittedTrustScore: z.null(),
  })
  .refine(
    (v) =>
      validDecision(v) && (v.status === "APPROVED") === (v.cardId !== null),
  );
const limit = z
  .strictObject({
    ...decision,
    requestId: uuid,
    cardId: uuid,
    submittedBranchId: uuid,
    reviewBranchId: uuid,
    previousLimit: positive,
    requestedLimit: positive,
    requestReason: remark.nullable(),
    status: z.enum(limitStates),
  })
  .refine(
    (v) =>
      validDecision(v) &&
      paise(v.requestedLimit) > paise(v.previousLimit) &&
      (!v.approvedLimit ||
        (paise(v.approvedLimit) > paise(v.previousLimit) &&
          paise(v.approvedLimit) <= paise(v.requestedLimit))),
  );
const cycle = z
  .strictObject({
    cycleId: uuid,
    cycleStartDate: calendarDay,
    cycleEndDate: calendarDay,
    dueDate: calendarDay,
    status: z.enum(["OPEN", "BILLED", "PARTIAL", "PAID", "OVERDUE", "CLOSED"]),
    openingOutstanding: money,
    spending: money,
    statementAmount: money.nullable(),
    minimumDue: money.nullable(),
    paidAmount: money,
    remainingAmount: money,
    interest: money,
    fees: money,
    automaticPaymentAttemptedAt: utc.nullable(),
    automaticPaymentOutcome: z
      .enum([
        "PAID",
        "ALREADY_PAID",
        "NO_PAYMENT_ACCOUNT",
        "INVALID_PAYMENT_ACCOUNT",
        "INSUFFICIENT_FUNDS",
        "MISSED_WINDOW",
      ])
      .nullable(),
    assessedAt: utc.nullable(),
    minimumDueMissed: z.boolean().nullable(),
    assessedInterest: money.nullable(),
    assessedLateFee: money.nullable(),
  })
  .refine((v) => {
    if (v.cycleStartDate > v.cycleEndDate || v.cycleEndDate >= v.dueDate)
      return false;
    if (["OPEN", "CLOSED"].includes(v.status))
      return (
        v.statementAmount === null &&
        v.minimumDue === null &&
        paise(v.paidAmount) === 0n &&
        (v.status === "OPEN" || paise(v.remainingAmount) === 0n)
      );
    return (
      v.statementAmount !== null &&
      v.minimumDue !== null &&
      paise(v.minimumDue) <= paise(v.statementAmount) &&
      paise(v.statementAmount) ===
        paise(v.paidAmount) + paise(v.remainingAmount) &&
      (v.status === "PAID") === (paise(v.remainingAmount) === 0n)
    );
  });
const purchase = {
  transactionReference: reference,
  amount: positive,
  feeAmount: money,
  appliedFeeRate: rate,
  creditBalanceAppliedAmount: money,
  billingCycleId: uuid,
  merchantName,
  merchantCategory,
  isInternational: z.boolean(),
  onlinePurchase: z.boolean(),
  transactionAt: utc,
};
function validPurchase(v) {
  const [whole, fraction = ""] = String(v.appliedFeeRate).split(".");
  const percent = BigInt(whole + fraction.padEnd(4, "0"));
  const fee = paise(v.feeAmount);
  if (percent > 1000000n || (!v.isInternational && percent !== 0n))
    return false;
  if (v.status === "FAILED")
    return fee === 0n && paise(v.creditBalanceAppliedAmount) === 0n;
  return (
    fee === (paise(v.amount) * percent + 500000n) / 1000000n &&
    paise(v.creditBalanceAppliedAmount) <= paise(v.amount) + fee
  );
}
const history = { status: z.enum(["SUCCESS", "FAILED"]), failureCode: failure };
const validOutcome = (v) =>
  (v.status === "FAILED") === (v.failureCode !== null);
const purchaseItem = z
  .strictObject({ ...purchase, ...history })
  .refine((v) => validPurchase(v) && validOutcome(v));
const paymentItem = z
  .strictObject({
    ...history,
    sourceAccountId: uuid,
    transactionReference: reference,
    amount: positive,
    transactionAt: utc,
    paymentMethod: z.enum(paymentMethods),
  })
  .refine(validOutcome);
const rewards = z
  .strictObject({
    availablePoints: z.int().nonnegative(),
    availableValue: money,
  })
  .refine(
    (v) => (v.availablePoints === 0) === (paise(v.availableValue) === 0n),
  );
const rewardItem = z
  .strictObject({
    rewardId: uuid,
    eventType: z.enum(["EARN", "REDEEM", "EXPIRE"]),
    points,
    value: positive,
    inrPerPoint: positive.nullable(),
    earningRate: rate.nullable(),
    purchaseTransactionId: uuid.nullable(),
    expiresAt: utc.nullable(),
    createdAt: utc,
  })
  .refine((v) =>
    v.eventType === "EARN"
      ? v.inrPerPoint !== null &&
        v.earningRate !== null &&
        v.purchaseTransactionId !== null &&
        v.expiresAt !== null &&
        instantKey(v.expiresAt) > instantKey(v.createdAt) &&
        paise(v.value) === BigInt(v.points) * paise(v.inrPerPoint)
      : [
          v.inrPerPoint,
          v.earningRate,
          v.purchaseTransactionId,
          v.expiresAt,
        ].every((value) => value === null),
  );
const selection = z.strictObject({ accountId: uuid.nullable() });
const schemas = {
  cards: z.array(view).refine((v) => unique(v, "cardId")),
  card: view,
  applications: application,
  "limit-requests": limit,
  "billing-cycles": cycle,
  transactions: purchaseItem,
  payments: paymentItem,
  "automatic-payment-account": selection,
  rewards,
  "rewards/history": rewardItem,
};
export const creditIds = {
  applications: "applicationId",
  "limit-requests": "requestId",
  "billing-cycles": "cycleId",
  transactions: "transactionReference",
  payments: "transactionReference",
  "rewards/history": "rewardId",
};
const scoped = (v, arg) =>
  (!v.customerId || v.customerId === arg.customerId) &&
  (!v.cardId || arg.kind === "applications" || v.cardId === arg.cardId);
export function parseCreditRead(data, arg) {
  if (!creditReadPath(arg) || (!arg.id && Object.hasOwn(creditIds, arg.kind)))
    return null;
  const item = read(schemas[arg.kind], data);
  return item &&
    scoped(item, arg) &&
    (!arg.id || item[creditIds[arg.kind]] === arg.id)
    ? item
    : null;
}
export function parseCreditPage(data, arg, params, previous = []) {
  const { kind } = arg;
  if (!creditReadPath(arg) || arg.id || !creditFilters(kind, params))
    return null;
  const page = read(
    z.strictObject({
      page: z.int().nonnegative(),
      pageSize: z.literal(params.pageSize),
      totalElements: z.int().nonnegative(),
      totalPages: z.int().nonnegative(),
      items: z.array(schemas[kind]).max(params.pageSize),
    }),
    data,
  );
  if (
    !page ||
    page.page !== params.page ||
    page.totalPages !== Math.ceil(page.totalElements / page.pageSize) ||
    page.items.length !==
      Math.min(
        page.pageSize,
        Math.max(0, page.totalElements - page.page * page.pageSize),
      ) ||
    previous.length !== page.page ||
    previous.some(
      (p, index) =>
        p.page !== index ||
        p.pageSize !== page.pageSize ||
        p.totalElements !== page.totalElements,
    )
  )
    return null;
  const items = previous.flatMap((p) => p.items).concat(page.items);
  const id = creditIds[kind];
  const request = kind === "applications" || kind === "limit-requests";
  const [field, direction] = (params.sort ?? "createdAt,desc").split(",");
  const time = request
    ? field
    : kind === "billing-cycles"
      ? "cycleEndDate"
      : kind === "rewards/history"
        ? "createdAt"
        : "transactionAt";
  const order = (v) =>
    time === "cycleEndDate" ? v[time] : instantKey(v[time]);
  if (
    !unique(items, id) ||
    items.some((v, index) => {
      const prior = items[index - 1];
      if (
        !scoped(v, arg) ||
        (params.status && v.status !== params.status) ||
        (params.method && params.method !== v.paymentMethod) ||
        (params.sourceAccountId &&
          v.sourceAccountId !== params.sourceAccountId) ||
        (params.merchantCategory &&
          v.merchantCategory !== params.merchantCategory)
      )
        return true;
      if (prior) {
        const compare =
          order(v).localeCompare(order(prior)) ||
          v[id].localeCompare(prior[id]);
        if (direction === "asc" ? compare < 0 : compare > 0) return true;
      }
      if (request)
        return (
          (params.from && instantKey(v.createdAt) < instantKey(params.from)) ||
          (params.until && instantKey(v.createdAt) >= instantKey(params.until))
        );
      const day = time === "cycleEndDate" ? v[time] : businessDay(v[time]);
      return (
        (params.from && day < params.from) || (params.to && day > params.to)
      );
    })
  )
    return null;
  return page;
}
const payment = z
  .strictObject({
    transactionReference: reference,
    sourceAccountId: uuid,
    amount: positive,
    outstandingAmount: money,
    status: z.literal("SUCCESS"),
    transactionAt: utc,
    allocations: z
      .array(z.strictObject({ billingCycleId: uuid, amount: positive }))
      .min(1),
  })
  .refine(
    (v) =>
      unique(v.allocations, "billingCycleId") &&
      v.allocations.reduce((total, a) => total + paise(a.amount), 0n) ===
        paise(v.amount),
  );
const postedPurchase = z
  .strictObject({
    ...purchase,
    status: z.literal("SUCCESS"),
    cardId: uuid,
    outstandingAmount: money,
    availableCredit: money,
    paymentMethod: z.literal("CREDIT_CARD"),
  })
  .refine(validPurchase);
const redemption = z
  .strictObject({
    transactionReference: reference,
    points,
    value: positive,
    debtReduction: money,
    creditBalance: money,
    redeemedAt: utc,
  })
  .refine(
    (v) =>
      paise(v.debtReduction) <= paise(v.value) &&
      paise(v.creditBalance) >= paise(v.value) - paise(v.debtReduction),
  );
const settlement = z.strictObject({
  transactionReference: reference,
  destinationAccountId: uuid,
  amount: positive,
  settledAt: utc,
});
const outcome = z.strictObject({
  creditLimit: positive,
  request: limit.nullable(),
});
const closed = z.strictObject({ cardId: uuid, status: z.literal("CLOSED") });
export function parseCreditReceipt(
  { data, status, location },
  intent,
  recovery = false,
) {
  const { operation, cardId, body, customerId } = intent;
  if (operation === "apply") {
    const v = read(application, data);
    return status === 201 &&
      v?.status === "APPLICATION" &&
      v.customerId === customerId &&
      v.branchId === body.branchId &&
      location ===
        apiPrefix +
          creditReadPath({ kind: "applications", id: v.applicationId })
      ? v
      : null;
  }
  if (operation === "limit-requests") {
    const v = read(outcome, data);
    if (!v) return null;
    const r = v.request;
    if (!r)
      return status === 200 &&
        paise(v.creditLimit) === paise(body.requestedLimit)
        ? v
        : null;
    return status === 201 &&
      r.cardId === cardId &&
      r.customerId === customerId &&
      r.status === "PENDING" &&
      paise(r.previousLimit) === paise(v.creditLimit) &&
      paise(r.requestedLimit) === paise(body.requestedLimit) &&
      r.requestReason === (body.reason ?? null)
      ? v
      : null;
  }
  if (status !== 200) return null;
  if (operation === "purchases") {
    const v = read(postedPurchase, data);
    return v &&
      v.cardId === cardId &&
      paise(v.amount) === paise(body.amount) &&
      [
        "merchantName",
        "merchantCategory",
        "isInternational",
        "onlinePurchase",
      ].every((k) => v[k] === body[k]) &&
      paise(v.outstandingAmount) >=
        paise(v.amount) +
          paise(v.feeAmount) -
          paise(v.creditBalanceAppliedAmount)
      ? v
      : null;
  }
  if (operation === "payments" || operation === "settle") {
    const v = read(operation === "payments" ? payment : settlement, data);
    const account =
      operation === "payments" ? "sourceAccountId" : "destinationAccountId";
    return v &&
      v[account] === body[account] &&
      paise(v.amount) === paise(body.amount) &&
      (operation !== "payments" ||
        recovery ||
        !intent.cycles ||
        v.allocations.every((a) => intent.cycles.includes(a.billingCycleId)))
      ? v
      : null;
  }
  if (operation === "redeem") {
    const v = read(redemption, data);
    return v?.points === body.points ? v : null;
  }
  if (operation === "autopay") {
    const v = read(selection, data);
    return v?.accountId === body.accountId ? v : null;
  }
  if (operation === "closure") {
    const v = read(closed, data);
    return v?.cardId === cardId ? v : null;
  }
  if (
    ![
      "setPin",
      "changePin",
      "controls",
      "activate",
      "block",
      "unblock",
    ].includes(operation)
  )
    return null;
  const v = read(view, data);
  return v &&
    v.cardId === cardId &&
    v.lastFour === intent.lastFour &&
    v.status === (operation === "block" ? "BLOCKED" : "ACTIVE") &&
    Object.keys(body).every((k) => v[k] === body[k])
    ? v
    : null;
}
