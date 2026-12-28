import { z } from "zod";
import { uuid, positive, decimal } from "./payment-paths";
import { paise } from "./payment-receipt";
import { utc, instantKey, businessDay } from "./history-paths";
import { parseApplication, figures, consistent, inBounds } from "./loan-review";
import { version } from "./loan-paths";
import {
  cardApplication,
  creditLimit,
  debitLimit,
  funding,
  loan,
  productStatuses,
  reviewPending,
  validPage,
  plainReason,
  productBody,
  exactInstant,
} from "./manager-paths";

const text = (max) =>
  z
    .string()
    .max(max)
    .refine((v) => plainReason(v, true));
const reason = text(500).nullish();
const score = z.int().min(0).max(100);
const status = (section) => z.enum(productStatuses[section]);
const review = z.strictObject({
  review: z.strictObject({
    application: z.unknown(),
    customerId: uuid,
    applicantName: text(150),
    submittedAge: z.int().min(18).max(100),
    submittedTrustScore: score,
    currentTrustScore: score.nullish(),
    destinationLastFour: z
      .string()
      .regex(/^\d{4}$/)
      .nullish(),
    destinationStatus: z
      .enum(["ACTIVE", "SUSPENDED", "CLOSURE_COOLING", "CLOSED"])
      .nullish(),
    reviewingManagerId: uuid.nullish(),
  }),
  requestedPreview: figures,
  revisedPreview: figures.nullish(),
  insufficientBranchFunds: z.literal(false),
});
function loanRow(raw) {
  const value = review.safeParse(raw).data;
  if (!value) return null;
  const {
    review: { application, ...applicant },
    requestedPreview,
    revisedPreview,
  } = value;
  const a = parseApplication(application);
  if (
    !a ||
    a.cancellationAllowed !== (a.status === "PENDING_REVIEW") ||
    !!a.review !== !!applicant.reviewingManagerId ||
    !!applicant.destinationLastFour !== !!applicant.destinationStatus ||
    (applicant.destinationStatus && !a.disbursementAccountId) ||
    applicant.submittedTrustScore < a.terms.minimumTrustScore ||
    applicant.submittedAge < a.terms.minimumAge ||
    applicant.submittedAge > a.terms.maximumAge ||
    (a.review?.reason != null &&
      !text(300).safeParse(a.review.reason).success) ||
    !consistent(
      a.terms,
      a.requestedAmount,
      a.requestedTenureMonths,
      requestedPreview,
    )
  )
    return null;
  const approved = a.review?.approvedAmount;
  if (
    !!approved !== !!revisedPreview ||
    (approved &&
      !consistent(a.terms, approved, a.requestedTenureMonths, revisedPreview))
  )
    return null;
  return { ...a, ...applicant, requestedPreview, revisedPreview };
}

const common = {
  customerId: uuid,
  createdAt: utc,
  validTill: utc,
  reviewedAt: utc.nullish(),
  reviewReason: reason,
  approvedLimit: positive.nullish(),
};
const limits = {
  ...common,
  requestId: uuid,
  cardId: uuid,
  submittedBranchId: uuid,
  previousLimit: decimal,
  requestedLimit: positive,
};
const fundingSubmission = z.strictObject({
  requestId: uuid,
  branchId: uuid,
  requestedAmount: positive,
  currency: z.literal("INR"),
  reason,
  requestPolicyVersion: version,
  createdAt: utc,
  status: status(funding),
});
const schemas = {
  [cardApplication]: z.strictObject({
    ...common,
    applicationId: uuid,
    branchId: uuid,
    status: status(cardApplication),
    cardId: uuid.nullish(),
    submittedTrustScore: score,
  }),
  [debitLimit]: z.strictObject({
    ...limits,
    branchId: uuid,
    accountId: uuid,
    status: status(debitLimit),
    limitType: z.enum([
      "DOMESTIC_PER_TRANSACTION",
      "DOMESTIC_MONTHLY",
      "INTERNATIONAL_PER_TRANSACTION",
      "INTERNATIONAL_MONTHLY",
    ]),
    reviewedBy: uuid.nullish(),
    reviewedBranchId: uuid.nullish(),
  }),
  [creditLimit]: z.strictObject({
    ...limits,
    reviewBranchId: uuid,
    requestReason: reason,
    status: status(creditLimit),
  }),
  [funding]: fundingSubmission.extend({
    approvedAmount: positive.nullish(),
    decisionReason: reason,
    decidedAt: utc.nullish(),
    decisionPolicyVersion: version.nullish(),
    requestingManagerId: z.null().optional(),
    decidedBy: z.null().optional(),
    transactionReference: text(64).nullish(),
  }),
};

function validHistory(row, section) {
  const approved = row.status === "APPROVED";
  const rejected = row.status === "REJECTED";
  const decided = approved || rejected;
  if (section === funding)
    return (
      !!row.decidedAt === decided &&
      (!decided || instantKey(row.createdAt) <= instantKey(row.decidedAt)) &&
      (decided || !row.decisionReason) &&
      (!rejected || !!row.decisionReason) &&
      !!row.approvedAmount === approved &&
      !!row.decisionPolicyVersion === approved &&
      !!row.transactionReference === approved
    );
  if (
    instantKey(row.createdAt) >= instantKey(row.validTill) ||
    !!row.reviewedAt !== decided ||
    !!row.approvedLimit !== approved ||
    (!decided && row.reviewReason) ||
    (decided &&
      (instantKey(row.reviewedAt) < instantKey(row.createdAt) ||
        instantKey(row.reviewedAt) >= instantKey(row.validTill)))
  )
    return false;
  if (section === cardApplication) return !!row.cardId === approved;
  if (
    section === debitLimit &&
    (!!row.reviewedBy !== decided || !!row.reviewedBranchId !== decided)
  )
    return false;
  return (
    paise(row.previousLimit) < paise(row.requestedLimit) &&
    (!approved ||
      (paise(row.approvedLimit) > paise(row.previousLimit) &&
        paise(row.approvedLimit) <= paise(row.requestedLimit)))
  );
}
export const productId = (row) => row?.requestId ?? row?.applicationId;
function parseRow({ section, branch, id }, raw) {
  const row =
    section === loan ? loanRow(raw) : schemas[section].safeParse(raw).data;
  if (
    !row ||
    (id && productId(row) !== id) ||
    (row.branchId ?? row.reviewBranchId) !== branch
  )
    return null;
  return section === loan || validHistory(row, section) ? row : null;
}
const page = z.strictObject({
  page: z.int().nonnegative(),
  pageSize: z.int().min(1).max(100),
  items: z.array(z.unknown()).max(100),
  totalElements: z.int().nonnegative(),
  totalPages: z.int().nonnegative(),
});
const slice = z.strictObject({
  page: z.int().nonnegative(),
  pageSize: z.int().min(1).max(100),
  content: z.array(z.unknown()).max(100),
  hasNext: z.boolean(),
});
export function productRead(spec, raw, params = {}) {
  if (spec.id) return parseRow(spec, raw);
  const { section } = spec;
  const result = (section === loan ? slice : page).safeParse(raw).data;
  if (!result) return null;
  if (section === loan) {
    if (
      result.page !== (params.page ?? 0) ||
      result.pageSize !== (params.pageSize ?? 20) ||
      result.content.length > result.pageSize ||
      (result.hasNext && result.content.length !== result.pageSize)
    )
      return null;
  } else if (!validPage(result, params)) return null;
  const [field, order] = (params.sort ?? "createdAt,desc").split(",");
  const ids = new Set();
  let previous;
  let pending = 0;
  const rows = [];
  for (const item of result.content ?? result.items) {
    const row = parseRow(spec, item);
    if (!row || ids.has(productId(row))) return null;
    ids.add(productId(row));
    if (
      (params.status && params.status !== row.status) ||
      ["customerId", "cardId", "loanProductId"].some(
        (key) => params[key] && row[key] !== params[key],
      )
    )
      return null;
    if (section === funding) {
      const date = businessDay(row.createdAt);
      if (
        (params.from && date < params.from) ||
        (params.to && date > params.to)
      )
        return null;
      if (row.status === "PENDING") pending++;
      if (
        pending > 1 ||
        (params.status === "PENDING" && result.totalElements > 1)
      )
        return null;
    } else if (
      (params.from &&
        exactInstant(row.createdAt) < exactInstant(params.from)) ||
      (params.until &&
        exactInstant(row.createdAt) >= exactInstant(params.until))
    )
      return null;
    const stamp = instantKey(row[field]) + productId(row);
    if (previous && (order === "asc" ? previous >= stamp : previous <= stamp))
      return null;
    previous = stamp;
    rows.push(row);
  }
  return section === loan
    ? { ...result, content: rows }
    : { ...result, items: rows };
}

export function productEligible(section, row, body) {
  if (!row || !productBody(section, body)) return false;
  if (section === funding) return row.available === true;
  if (row.status !== reviewPending(section)) return false;
  if (body.decision === "REJECT" || section === cardApplication) return true;
  if (section === loan) {
    const amount = body.approvedAmount ?? row.requestedAmount;
    return (
      row.destinationStatus === "ACTIVE" &&
      !!row.mandateVerifiedAt &&
      !!row.destinationLastFour &&
      row.currentTrustScore >= row.terms.minimumTrustScore &&
      (body.decision === "APPROVE" ||
        paise(amount) !== paise(row.requestedAmount)) &&
      inBounds(row.terms, amount, row.requestedTenureMonths)
    );
  }
  return (
    paise(body.approvedLimit) > paise(row.previousLimit) &&
    paise(body.approvedLimit) <= paise(row.requestedLimit)
  );
}
const unchanged = (a, b, keys) =>
  keys.every(
    (key) => JSON.stringify(a[key] ?? null) === JSON.stringify(b[key] ?? null),
  );
export function productReceipt(spec, raw, proposal, body, serverAt) {
  const { section, branch } = spec;
  if (!productEligible(section, proposal, body)) return null;
  if (section === funding) {
    const row = fundingSubmission.safeParse(raw).data;
    return row &&
      row.branchId === branch &&
      row.status === "PENDING" &&
      paise(row.requestedAmount) === paise(body.requestedAmount) &&
      (row.reason ?? null) === (body.reason ?? null) &&
      (!serverAt || Date.parse(row.createdAt) < serverAt + 1000)
      ? row
      : null;
  }
  const row = parseRow(spec, raw);
  const reviewedAt = row?.review?.reviewedAt ?? row?.reviewedAt;
  if (
    !row ||
    !reviewedAt ||
    (serverAt && Date.parse(reviewedAt) >= serverAt + 1000) ||
    !unchanged(
      row,
      proposal,
      [
        "customerId",
        "createdAt",
        "cardId",
        "accountId",
        "submittedBranchId",
        "limitType",
        "previousLimit",
        "requestedLimit",
        "requestReason",
        "submittedTrustScore",
      ].filter((key) => section !== cardApplication || key !== "cardId"),
    ) ||
    instantKey(reviewedAt) >= instantKey(proposal.validTill)
  )
    return null;
  if (section === loan) {
    const revised = body.decision === "APPROVE_WITH_DIFFERENT_AMOUNT";
    const expected = revised
      ? "OFFER_PENDING"
      : body.decision === "APPROVE"
        ? "DISBURSED"
        : "REJECTED";
    if (
      row.status !== expected ||
      row.review.decision !== body.decision ||
      (row.review.reason ?? null) !== (body.reason ?? null) ||
      !unchanged(row, proposal, [
        "loanProductId",
        "productVersion",
        "terms",
        "requestedAmount",
        "requestedTenureMonths",
        "submittedAge",
        "disbursementAccountId",
        "mandateVerifiedAt",
        "destinationLastFour",
        "requestedPreview",
      ]) ||
      (!revised && row.validTill !== proposal.validTill) ||
      (revised &&
        paise(row.review.approvedAmount) !== paise(body.approvedAmount))
    )
      return null;
    return row;
  }
  if (
    row.validTill !== proposal.validTill ||
    row.status !== (body.decision === "APPROVE" ? "APPROVED" : "REJECTED") ||
    (row.reviewReason ?? null) !== (body.reason ?? null) ||
    (section === debitLimit && row.reviewedBranchId !== branch) ||
    (body.approvedLimit &&
      paise(body.approvedLimit) !== paise(row.approvedLimit))
  )
    return null;
  return row;
}
