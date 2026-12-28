import { z } from "zod";
import {
  loanStatuses,
  loanSorts,
  principal,
  tenure,
  version,
} from "@/shared/http/loan-paths";
import {
  instantKey,
  utc,
  istStart,
  nextDay,
} from "@/shared/http/history-paths";
import {
  calendarDay,
  decimal,
  positive,
  uuid,
} from "@/shared/http/payment-paths";
import { paise } from "@/shared/http/payment-receipt";

const read = (schema, data) => {
  const result = schema.safeParse(data);
  return result.success ? result.data : null;
};
const units = (value) => {
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole + fraction.padEnd(4, "0"));
};
const rate = (max) =>
  z
    .string()
    .regex(/^(0|[1-9]\d?)(\.\d{1,4})?$/)
    .pipe(z.string().refine((v) => units(v) <= BigInt(max) * 10000n));
const age = z.int().min(18).max(100);
const terms = z
  .strictObject({
    minimumAmount: principal,
    maximumAmount: principal,
    annualInterestRate: rate(60),
    minimumTenureMonths: tenure,
    maximumTenureMonths: tenure,
    processingFeeRate: rate(10),
    earlyClosureFeeRate: rate(10),
    minimumAge: age,
    maximumAge: age,
    minimumTrustScore: z.int().min(1).max(100),
    overdueFee: decimal.pipe(z.string().refine((v) => paise(v) <= 1000000n)),
  })
  .pipe(
    z
      .any()
      .refine(
        (t) =>
          paise(t.minimumAmount) <= paise(t.maximumAmount) &&
          t.minimumTenureMonths <= t.maximumTenureMonths &&
          t.minimumAge <= t.maximumAge,
      ),
  );

export const inBounds = (t, amount, months) =>
  paise(amount) >= paise(t.minimumAmount) &&
  paise(amount) <= paise(t.maximumAmount) &&
  months >= t.minimumTenureMonths &&
  months <= t.maximumTenureMonths;
const timestamps = { createdAt: utc, updatedAt: utc };
const ordered = (v) => instantKey(v.createdAt) <= instantKey(v.updatedAt);
const product = z
  .strictObject({
    productId: uuid,
    code: z.string().regex(/^[A-Z0-9][A-Z0-9_-]{0,47}$/),
    name: z
      .string()
      .min(1)
      .max(120)
      .refine((v) => !!v.trim() && !/\p{Cc}/u.test(v)),
    description: z
      .string()
      .max(1000)
      .refine((v) => !/\p{Cc}/u.test(v)),
    active: z.literal(true),
    version,
    terms,
    ...timestamps,
  })
  .pipe(z.any().refine(ordered));
export const parseProduct = (data, id) => {
  const item = read(product, data);
  return item?.productId === id ? item : null;
};

const figures = z.strictObject({
  processingFee: decimal,
  netProceeds: positive,
  regularEmi: positive,
  finalEmi: positive,
  totalInterest: decimal,
  totalInstallmentsPayable: positive,
});
const halfUp = (n, d) => (n + d / 2n) / d;
// Match the bank's rational monthly rate and round only at the same
// boundaries as LoanRepaymentSchedule. No calculated values enter the UI.
function consistent(t, amount, months, summary) {
  const gross = paise(amount);
  const fee = halfUp(gross * units(t.processingFeeRate), 1000000n);
  const regular = paise(summary.regularEmi);
  const last = paise(summary.finalEmi);
  const interest = paise(summary.totalInterest);
  const total = paise(summary.totalInstallmentsPayable);
  if (
    fee !== paise(summary.processingFee) ||
    gross - fee !== paise(summary.netProceeds) ||
    total !== gross + interest ||
    total !== regular * BigInt(months - 1) + last
  )
    return false;
  const r = units(t.annualInterestRate);
  const divisor = 12000000n;
  const periods = BigInt(months);
  const growth = (divisor + r) ** periods;
  const expected =
    r === 0n
      ? halfUp(gross, periods)
      : halfUp(gross * r * growth, divisor * (growth - divisor ** periods));
  if (regular !== expected) return false;
  let balance = gross;
  for (let i = 1; i < months; i++) {
    const paid = regular - halfUp(balance * r, divisor);
    if (paid <= 0n || paid >= balance) return false;
    balance -= paid;
  }
  return last === balance + halfUp(balance * r, divisor);
}

const preview = figures.extend({
  productId: uuid,
  productVersion: version,
  assumedDisbursementDate: calendarDay,
  firstDueDate: calendarDay,
  tenureMonths: tenure,
  annualInterestRate: rate(60),
  grossAmount: principal,
});
function firstDue(day) {
  const date = new Date(day);
  const original = date.getUTCDate();
  date.setUTCMonth(date.getUTCMonth() + 2, 0);
  date.setUTCDate(Math.min(original, date.getUTCDate()));
  return date.toISOString().slice(0, 10);
}
export function parsePreview(data, p, { amount, tenureMonths }) {
  if (
    !p ||
    !principal.safeParse(amount).success ||
    !tenure.safeParse(tenureMonths).success
  )
    return null;
  const v = read(preview, data);
  return v &&
    v.productId === p.productId &&
    v.productVersion === p.version &&
    v.annualInterestRate === p.terms.annualInterestRate &&
    v.tenureMonths === tenureMonths &&
    paise(v.grossAmount) === paise(amount) &&
    inBounds(p.terms, amount, tenureMonths) &&
    firstDue(v.assumedDisbursementDate) === v.firstDueDate &&
    consistent(p.terms, amount, tenureMonths, v)
    ? v
    : null;
}
const review = z.strictObject({
  decision: z.enum(["REJECT", "APPROVE", "APPROVE_WITH_DIFFERENT_AMOUNT"]),
  reason: z.string().nullish(),
  reviewedAt: utc,
  offerId: uuid.nullish(),
  approvedAmount: principal.nullish(),
  offerRespondedAt: utc.nullish(),
  offerAmounts: figures.nullish(),
});
const application = z.strictObject({
  applicationId: uuid,
  loanProductId: uuid,
  productVersion: version,
  branchId: uuid,
  disbursementAccountId: uuid.nullish(),
  proposedEmiAccountId: uuid.nullish(),
  mandateVerifiedAt: utc.nullish(),
  requestedAmount: principal,
  requestedTenureMonths: tenure,
  terms,
  status: z.enum(loanStatuses),
  cancellationAllowed: z.boolean(),
  ...timestamps,
  validTill: utc,
  review: review.nullish(),
  loanId: uuid.nullish(),
  replacementRequired: z.boolean(),
});
function validApplication(v) {
  const {
    status,
    review: r,
    disbursementAccountId: account,
    terms: t,
    requestedAmount: amount,
    requestedTenureMonths: months,
  } = v;
  const created = instantKey(v.createdAt),
    deadline = instantKey(v.validTill);
  if (
    !ordered(v) ||
    created >= deadline ||
    !inBounds(t, amount, months) ||
    (account ?? null) !== (v.proposedEmiAccountId ?? null) ||
    !!account !== !!v.mandateVerifiedAt ||
    (v.mandateVerifiedAt &&
      (instantKey(v.mandateVerifiedAt) < created ||
        instantKey(v.mandateVerifiedAt) > instantKey(v.updatedAt))) ||
    !!v.loanId !== (status === "DISBURSED") ||
    (v.cancellationAllowed && status !== "PENDING_REVIEW") ||
    (v.replacementRequired && status !== "ACCEPTED_AWAITING_FUNDS")
  )
    return false;
  if (!r) return ["PENDING_REVIEW", "CANCELLED", "EXPIRED"].includes(status);
  if (
    instantKey(r.reviewedAt) < created ||
    instantKey(r.reviewedAt) >= deadline ||
    instantKey(r.reviewedAt) > instantKey(v.updatedAt)
  )
    return false;
  if (r.decision !== "APPROVE_WITH_DIFFERENT_AMOUNT") {
    if (r.offerId || r.offerAmounts || r.offerRespondedAt) return false;
    return r.decision === "REJECT"
      ? status === "REJECTED" && !!r.reason?.trim() && !r.approvedAmount
      : status === "DISBURSED" && !!account && r.approvedAmount === amount;
  }
  if (
    !account ||
    !r.offerId ||
    !r.offerAmounts ||
    !r.approvedAmount ||
    r.approvedAmount === amount ||
    !inBounds(t, r.approvedAmount, months) ||
    !consistent(t, r.approvedAmount, months, r.offerAmounts)
  )
    return false;
  if (
    r.offerRespondedAt &&
    (instantKey(r.offerRespondedAt) < instantKey(r.reviewedAt) ||
      instantKey(r.offerRespondedAt) >= deadline ||
      instantKey(r.offerRespondedAt) > instantKey(v.updatedAt))
  )
    return false;
  return (
    status === "EXPIRED" ||
    (status === "OFFER_PENDING"
      ? !r.offerRespondedAt
      : !!r.offerRespondedAt &&
        ["DECLINED", "ACCEPTED_AWAITING_FUNDS", "DISBURSED"].includes(status))
  );
}
export function parseApplication(data, id) {
  const item = read(application, data);
  return item && (!id || item.applicationId === id) && validApplication(item)
    ? item
    : null;
}

const envelope = z.strictObject({
  page: z.int().min(0).max(10000),
  pageSize: z.int().min(1).max(100),
  hasNext: z.boolean(),
  content: z.array(z.unknown()).max(100),
});
export function parseLoanPage(data, products, params, past = []) {
  const page = read(envelope, data);
  if (
    !page ||
    page.page !== params.page ||
    page.pageSize !== params.pageSize ||
    page.content.length > page.pageSize ||
    (page.hasNext && page.content.length !== page.pageSize)
  )
    return null;
  const ids = new Set(
    past.flatMap((p) => p.content.map((v) => v.productId ?? v.applicationId)),
  );
  const [field, direction] = (params.sort ?? loanSorts[0]).split(",");
  let previous = past.at(-1)?.content.at(-1);
  const content = [];
  for (const raw of page.content) {
    const item = products ? read(product, raw) : parseApplication(raw);
    if (!item) return null;
    const id = item.productId ?? item.applicationId;
    if (ids.has(id)) return null;
    if (products) {
      if (previous && previous.code >= item.code) return null;
    } else {
      const created = instantKey(item.createdAt);
      if (
        (params.status && params.status !== item.status) ||
        (params.loanProductId && params.loanProductId !== item.loanProductId) ||
        (params.createdFrom && created < instantKey(params.createdFrom)) ||
        (params.createdTo && created >= instantKey(params.createdTo))
      )
        return null;
      const key = (v) => instantKey(v[field]) + v.applicationId;
      if (
        previous &&
        (direction === "asc"
          ? key(previous) >= key(item)
          : key(previous) <= key(item))
      )
        return null;
    }
    content.push(item);
    ids.add(id);
    previous = item;
  }
  return { ...page, content };
}
export function loanFilters({ from, to, status, loanProductId, sort }) {
  if (
    [from, to].some((day) => day && !calendarDay.safeParse(day).success) ||
    (from && to && from > to) ||
    to === "9999-12-31" ||
    from === "0001-01-01"
  )
    return null;
  return {
    ...(from && { createdFrom: istStart(from) }),
    ...(to && { createdTo: istStart(nextDay(to)) }),
    ...(status && { status }),
    ...(loanProductId && { loanProductId }),
    ...(sort && { sort }),
  };
}
