import { z } from "zod";
import {
  calendarDay,
  decimal,
  positive,
  uuid,
} from "@/shared/http/payment-paths";
import {
  businessDay,
  instantKey,
  istStart,
  utc,
} from "@/shared/http/history-paths";
import {
  installmentCount,
  emiStates,
  loanStates,
  servicingVersion,
} from "@/shared/http/servicing-paths";
import {
  principal as originalPrincipal,
  version,
} from "@/shared/http/loan-paths";
import { paise } from "@/shared/http/payment-receipt";
import { isReference } from "@/shared/navigation/customer-paths";
import { isCanonicalUuid } from "@/shared/http/paths";

const read = (schema, data) => {
  try {
    const result = schema.safeParse(data);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
};
const sums = (value, ...parts) =>
  paise(value) === parts.reduce((sum, part) => sum + paise(part), 0n);
const rateUnits = (value) => {
  const [units, fraction = ""] = value.split(".");
  return BigInt(units + fraction.padEnd(4, "0"));
};
const rate = (limit) =>
  z
    .string()
    .regex(/^(?:0|[1-9][0-9]?)(?:\.[0-9]{1,4})?$/)
    .refine((value) => rateUnits(value) <= BigInt(limit) * 10000n);
const fee = (principal, rate) =>
  (paise(principal) * rateUnits(rate) + 500000n) / 1000000n;
const count = z.int().min(0).max(360);
const lateFee = decimal.refine((value) => paise(value) <= 1000000n);
const bankInstant = utc.refine((value) => value.endsWith("Z"));
const nextEmi = z.strictObject({
  emiId: uuid,
  dueDate: calendarDay,
  amount: positive,
});
const loan = z
  .strictObject({
    loanId: uuid,
    applicationId: uuid,
    loanProductId: uuid,
    productVersion: version,
    originationBranchId: uuid,
    servicingBranchId: uuid,
    disbursementAccountId: uuid,
    emiPaymentAccountId: uuid,
    emiPaymentAccountLastFour: z
      .string()
      .length(4)
      .regex(/^[0-9]{4}$/),
    status: z.enum(loanStates),
    originationDate: calendarDay,
    originatedAt: bankInstant,
    principal: originalPrincipal,
    outstandingPrincipal: decimal,
    processingFee: decimal,
    netProceeds: positive,
    annualInterestRate: rate(60),
    processingFeeRate: rate(10),
    earlyClosureFeeRate: rate(10),
    overdueFee: lateFee,
    tenureMonths: installmentCount,
    regularEmi: positive,
    finalEmi: positive,
    totalInterest: decimal,
    nextEmi: nextEmi.nullable(),
  })
  .refine(
    (item) =>
      item.originationDate === businessDay(item.originatedAt) &&
      (!item.nextEmi ||
        (item.nextEmi.dueDate > item.originationDate &&
          [item.regularEmi, item.finalEmi].includes(item.nextEmi.amount))) &&
      sums(item.principal, item.processingFee, item.netProceeds) &&
      paise(item.processingFee) ===
        fee(item.principal, item.processingFeeRate) &&
      paise(item.principal) + paise(item.totalInterest) ===
        paise(item.regularEmi) * BigInt(item.tenureMonths - 1) +
          paise(item.finalEmi) &&
      paise(item.outstandingPrincipal) <= paise(item.principal) &&
      (item.status === "ACTIVE"
        ? paise(item.outstandingPrincipal) > 0n
        : paise(item.outstandingPrincipal) === 0n && !item.nextEmi),
  );
const components = z
  .strictObject({
    asOf: calendarDay,
    principal: decimal,
    earnedUnpaidInterest: decimal,
    overdueCharges: decimal,
    closureFee: decimal,
    amount: decimal,
  })
  .refine((item) =>
    sums(
      item.amount,
      item.principal,
      item.earnedUnpaidInterest,
      item.overdueCharges,
      item.closureFee,
    ),
  );
const quote = components.safeExtend({ loanId: uuid, servicingVersion });
const summary = z.strictObject({
  totalPaid: decimal,
  installmentsPaid: count,
  installmentsRemaining: count,
  overdueInstallments: count,
  remainingScheduledAmount: decimal,
  outstandingAmount: decimal,
  earlyClosure: components,
});
const details = z
  .strictObject({ loan, summary })
  .refine(({ loan: contract, summary: s }) => {
    const price = s.earlyClosure;
    return (
      s.installmentsPaid + s.installmentsRemaining <= contract.tenureMonths &&
      s.overdueInstallments <= s.installmentsRemaining &&
      Boolean(s.installmentsRemaining) === Boolean(contract.nextEmi) &&
      (s.installmentsRemaining
        ? paise(s.remainingScheduledAmount) >= paise(contract.nextEmi.amount)
        : paise(s.remainingScheduledAmount) === 0n) &&
      price.asOf >= contract.originationDate &&
      (!contract.nextEmi ||
        contract.nextEmi.dueDate < price.asOf ===
          Boolean(s.overdueInstallments)) &&
      paise(price.principal) === paise(contract.outstandingPrincipal) &&
      paise(price.closureFee) ===
        fee(price.principal, contract.earlyClosureFeeRate) &&
      sums(price.amount, s.outstandingAmount, price.closureFee) &&
      (contract.status === "ACTIVE" ||
        (!s.installmentsRemaining && paise(price.amount) === 0n))
    );
  });
export const unpaidEmi = (item) => ["PENDING", "OVERDUE"].includes(item.status);
const emi = z
  .strictObject({
    emiId: uuid,
    installmentNumber: installmentCount,
    dueDate: calendarDay,
    amount: positive,
    principal: positive,
    interest: decimal,
    remainingPrincipal: decimal,
    status: z.enum(emiStates),
    paidAt: bankInstant.nullable(),
    lateCharge: lateFee,
    firstAttemptAt: bankInstant,
    firstRetryAt: bankInstant,
    finalRetryAt: bankInstant,
    lateChargeAt: bankInstant,
  })
  .refine(
    (item) =>
      sums(item.amount, item.principal, item.interest) &&
      Boolean(item.paidAt) === !unpaidEmi(item) &&
      (item.status !== "WAIVED" || businessDay(item.paidAt) < item.dueDate) &&
      (item.status !== "EARLY_SETTLED" ||
        businessDay(item.paidAt) >= item.dueDate) &&
      (!item.paidAt ||
        paise(item.lateCharge) === 0n ||
        instantKey(item.paidAt) >= instantKey(item.lateChargeAt)) &&
      (item.status !== "PENDING" || paise(item.lateCharge) === 0n) &&
      businessDay(item.firstAttemptAt) === item.dueDate &&
      businessDay(item.firstRetryAt) > item.dueDate &&
      businessDay(item.finalRetryAt) > businessDay(item.firstRetryAt) &&
      businessDay(item.lateChargeAt) > item.dueDate &&
      instantKey(item.lateChargeAt) ===
        instantKey(istStart(businessDay(item.lateChargeAt))),
  );
const reference = z
  .string()
  .refine(
    (value) =>
      isReference(value) &&
      value.startsWith("FT-") &&
      isCanonicalUuid(value.slice(3)),
  );
const allocations = z
  .array(uuid)
  .max(360)
  .refine((items) => new Set(items).size === items.length);
const payment = z
  .strictObject({
    paymentReference: reference,
    status: z.enum(["SUCCESS", "FAILED"]),
    postedAt: bankInstant,
    method: z.enum([
      "LOAN_EMI_DUE",
      "LOAN_EMI_ADVANCE",
      "LOAN_EMI_AUTOMATIC",
      "LOAN_EARLY_CLOSURE",
    ]),
    failureReason: z
      .string()
      .min(1)
      .max(500)
      .regex(/^[^\p{Cc}\p{Cs}]+$/u)
      .nullable(),
    sourceAccountId: uuid,
    amount: positive,
    principal: positive,
    interest: decimal,
    charges: decimal,
    closureFee: decimal.nullable(),
    installments: allocations,
  })
  .refine(
    (item) =>
      sums(item.amount, item.principal, item.interest, item.charges) &&
      (item.method !== "LOAN_EMI_ADVANCE" || paise(item.charges) === 0n) &&
      (item.method === "LOAN_EARLY_CLOSURE"
        ? item.closureFee !== null &&
          paise(item.closureFee) <= paise(item.charges)
        : item.closureFee === null) &&
      (item.status === "FAILED"
        ? item.failureReason !== null && item.installments.length === 0
        : item.failureReason === null &&
          (["LOAN_EMI_DUE", "LOAN_EMI_AUTOMATIC"].includes(item.method)
            ? item.installments.length === 1
            : item.installments.length > 0)),
  );
export function parseServicingDetail(kind, data, { id, emiId }) {
  if (kind === "emi") {
    const item = read(emi, data);
    return item?.emiId === emiId ? item : null;
  }
  if (kind === "early-closure-quote") {
    const item = read(quote, data);
    return item?.loanId === id ? item : null;
  }
  const item = read(details, data);
  return item?.loan.loanId === id ? item : null;
}

const pages = {
  portfolio: [loan, "loanId"],
  emis: [emi, "emiId"],
  payments: [payment, "paymentReference"],
};
const between = (value, from, to) =>
  (!from || value >= from) && (!to || value <= to);
function inSlice(kind, item, filters) {
  if (kind === "portfolio")
    return (
      between(item.originationDate, filters.fromDate, filters.toDate) &&
      (!filters.status || item.status === filters.status) &&
      (!filters.loanProductId || item.loanProductId === filters.loanProductId)
    );
  if (kind === "emis")
    return (
      between(item.dueDate, filters.dueFrom, filters.dueTo) &&
      (!filters.status || item.status === filters.status)
    );
  return between(businessDay(item.postedAt), filters.fromDate, filters.toDate);
}
function follows(kind, prior, item, contiguous) {
  if (kind === "portfolio")
    return (
      prior.originationDate > item.originationDate ||
      (prior.originationDate === item.originationDate &&
        prior.loanId > item.loanId)
    );
  if (kind === "emis")
    return (
      prior.dueDate < item.dueDate &&
      (contiguous
        ? item.installmentNumber === prior.installmentNumber + 1 &&
          sums(
            prior.remainingPrincipal,
            item.principal,
            item.remainingPrincipal,
          )
        : prior.installmentNumber < item.installmentNumber)
    );
  return instantKey(prior.postedAt) >= instantKey(item.postedAt);
}

export function parseServicingPage(kind, data, params, past = []) {
  const [schema, key] = pages[kind];
  const result = read(
    z.strictObject({
      content: z.array(schema).max(params.pageSize),
      page: z.literal(params.page),
      pageSize: z.literal(params.pageSize),
      hasNext: z.boolean(),
    }),
    data,
  );
  if (
    !result ||
    (result.hasNext && result.content.length !== params.pageSize) ||
    (params.page && !result.content.length)
  )
    return null;
  const contiguous =
    kind === "emis" && !params.status && !params.dueFrom && !params.dueTo;
  const existing = past.flatMap((page) => page.content);
  const ids = new Set(existing.map((item) => item[key]));
  let prior = existing.at(-1);
  for (const item of result.content) {
    if (
      ids.has(item[key]) ||
      !inSlice(kind, item, params) ||
      (prior && !follows(kind, prior, item, contiguous)) ||
      (!prior && contiguous && item.installmentNumber !== 1)
    )
      return null;
    ids.add(item[key]);
    prior = item;
  }
  if (
    contiguous &&
    prior &&
    !result.hasNext &&
    paise(prior.remainingPrincipal) !== 0n
  )
    return null;
  return result;
}

export function quoteMatches(contract, price) {
  const { loan, summary } = contract;
  return (
    price.loanId === loan.loanId &&
    paise(price.closureFee) ===
      fee(price.principal, loan.earlyClosureFeeRate) &&
    Object.keys(summary.earlyClosure).every(
      (key) => summary.earlyClosure[key] === price[key],
    )
  );
}
export const sameQuote = (a, b) =>
  Object.keys(a).every((key) => a[key] === b[key]);

const mandateReceipt = z.strictObject({
  loanId: uuid,
  accountId: uuid,
  servicingVersion,
});
const receipt = {
  paymentReference: reference,
  loanId: uuid,
  totalPaid: positive,
  status: z.literal("SUCCESS"),
};
const paymentReceipt = z.strictObject({
  ...receipt,
  paidEmis: allocations,
  loanOutstandingPrincipal: decimal,
});
const closureReceipt = z.strictObject({
  ...receipt,
  closedAt: bankInstant,
  settlement: quote,
});
export function parseServicingReceipt({ data, status }, intent, dispatchedAt) {
  if (status !== 200) return null;
  const { operation, id, body, price, rows, total, remaining } = intent;
  if (operation === "mandate") {
    const result = read(mandateReceipt, data);
    return result?.loanId === id &&
      result.accountId === body.accountId &&
      result.servicingVersion === price.servicingVersion + 1
      ? result
      : null;
  }
  const result = read(
    operation === "payment" ? paymentReceipt : closureReceipt,
    data,
  );
  if (result?.loanId !== id || paise(result.totalPaid) !== paise(total))
    return null;
  if (operation === "closure")
    return businessDay(result.closedAt) === price.asOf &&
      Date.parse(result.closedAt) >= dispatchedAt &&
      sameQuote(price, result.settlement)
      ? result
      : null;
  return result.paidEmis.length === rows.length &&
    rows.every((row, i) => row.emiId === result.paidEmis[i]) &&
    paise(result.loanOutstandingPrincipal) === paise(remaining)
    ? result
    : null;
}
