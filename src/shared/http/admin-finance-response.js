import { z } from "zod";
import {
  adminId,
  branchCode,
  branchStatuses,
  reason,
  bankText,
} from "./admin-fields";
import {
  transactionTypes,
  ledgerTypes,
  fundingStatuses,
  maxMoney,
  reportDates,
} from "./admin-finance-paths";
import { isCanonicalUuid } from "./paths";
import { utc, businessDay, instantKey, dayMs } from "./history-paths";
import { paise } from "./payment-receipt";
import { validPage } from "./manager-paths";
import { bankDecimal } from "./manager-response";

const moneyFields = new Set([
  "balance",
  "previousBalance",
  "resultingBalance",
  "centralLedgerBalance",
  "branchFunds",
  "customerDepositPosition",
  "amount",
  "approvedAmount",
  "requestedAmount",
  "creditedNetProceeds",
  "processingFees",
  "principal",
  "interest",
  "charges",
  "minimum",
  "maximum",
]);

// Only report totals can exceed a stored NUMERIC(19,2). A sum of a
// signed-long count of maximum-size postings fits in 36 integral digits.
export function readFinanceJson(source, kind) {
  if (typeof source !== "string") return undefined;
  const report = kind === "bankSummary" || kind === "branchSummary";
  try {
    return JSON.parse(source, (key, value, context) => {
      if (moneyFields.has(key)) {
        if (key === "approvedAmount" && value === null) return null;
        if (
          typeof value !== "number" ||
          !context?.source ||
          context.source.startsWith("-")
        )
          throw new TypeError();
        return bankDecimal(
          context.source,
          2,
          report && key !== "centralLedgerBalance" ? 36 : 17,
        );
      }
      if (
        typeof value === "number" &&
        (!Number.isSafeInteger(value) ||
          !/^(?:0|[1-9]\d*)$/.test(context?.source ?? ""))
      )
        throw new TypeError();
      return value;
    });
  } catch {
    return undefined;
  }
}
const strict = z.strictObject;
const count = z.int().nonnegative();
const version = z.int().positive();
const currency = z.literal("INR");
const reference = z
  .string()
  .refine((v) => v.startsWith("FT-") && isCanonicalUuid(v.slice(3)));
const amount = z.string().regex(/^(?:0|[1-9]\d{0,16})\.\d{2}$/);
const positive = amount.refine((v) => v !== "0.00");
const total = z.string().regex(/^(?:0|[1-9]\d{0,35})\.\d{2}$/);
const positions = (money) =>
  strict({ branchFunds: money, customerDepositPosition: money });
const bucket = strict({ count, amount: total });
const activity = strict({
  loanDisbursements: bucket.extend({
    creditedNetProceeds: total,
    processingFees: total,
  }),
  loanRepayments: bucket.extend({
    principal: total,
    interest: total,
    charges: total,
    earlyClosures: bucket,
  }),
  creditCardPayments: bucket,
  creditCardCreditSettlements: bucket,
  initialBranchAllocations: bucket,
  approvedAdditionalFunding: bucket,
  returnedFunds: bucket,
});
const movement = bucket.extend({
  transactionType: z.enum(transactionTypes),
  positionType: z.enum(["BRANCH_FUNDS", "CUSTOMER_DEPOSIT_POSITION"]),
  direction: z.enum(["INCREASE", "DECREASE"]),
});
const snapshot = {
  asOf: utc,
  window: strict({ from: z.string(), until: z.string() }),
};
const report = {
  ...snapshot,
  currency,
  activity,
  movements: z.array(movement),
};
const bank = strict({
  ...report,
  centralLedgerBalance: amount,
  branchCounts: strict({
    total: count,
    active: count,
    inactive: count,
    closed: count,
  }),
  branchTotals: positions(total),
  bankOnly: strict({ centralFundInjections: bucket }),
});
const branch = strict({
  ...report,
  branchId: adminId,
  branchCode,
  ifsc: z.string().regex(/^APEX0(?!000000)\d{6}$/),
  status: z.enum(branchStatuses),
  positions: positions(amount),
});

function matchingWindow({ window, asOf }, params) {
  if (!reportDates.safeParse(window).success || !window.from) return false;
  if (params.from)
    return params.from === window.from && params.until === window.until;
  return (
    businessDay(asOf) === window.until &&
    Date.parse(window.until) - Date.parse(window.from) === 29 * dayMs
  );
}

const validTotal = (count, value) =>
  count === 0 ? value === 0n : value >= BigInt(count);
const validBucket = ({ count, amount }) => validTotal(count, paise(amount));
const fundsUp = "BRANCH_FUNDS:INCREASE";
const fundsDown = "BRANCH_FUNDS:DECREASE";
const depositsUp = "CUSTOMER_DEPOSIT_POSITION:INCREASE";
const depositsDown = "CUSTOMER_DEPOSIT_POSITION:DECREASE";
const both = [depositsUp, depositsDown];
const effects = {
  BRANCH_INITIAL_FUNDING: [fundsUp],
  BRANCH_FUNDING_APPROVAL: [fundsUp],
  BRANCH_FUNDS_RETURN: [fundsDown],
  ACCOUNT_INITIAL_FUNDING: [depositsUp],
  ACCOUNT_TRANSFER: both,
  ACCOUNT_BRANCH_RELOCATION: both,
  BRANCH_DEPOSIT_CONSOLIDATION: both,
  DEBIT_CARD_PURCHASE: [depositsDown],
  CREDIT_CARD_PAYMENT: [depositsDown],
  CREDIT_CARD_CREDIT_SETTLEMENT: [depositsUp],
  LOAN_DISBURSEMENT: [fundsDown, depositsUp],
  LOAN_PAYMENT: [fundsUp, depositsDown],
};
function validSummary(row, id, params) {
  if (!matchingWindow(row, params) || row.branchId !== id) return false;
  const counts = row.branchCounts;
  if (
    counts &&
    (BigInt(counts.active) + BigInt(counts.inactive) + BigInt(counts.closed) !==
      BigInt(counts.total) ||
      (!counts.total &&
        Object.values(row.branchTotals).some((v) => v !== "0.00")) ||
      !validBucket(row.bankOnly.centralFundInjections))
  )
    return false;
  const { loanDisbursements: d, loanRepayments: r } = row.activity;
  const early = r.earlyClosures;
  if (
    !Object.values(row.activity).every(validBucket) ||
    !validBucket(early) ||
    paise(d.amount) !==
      paise(d.creditedNetProceeds) + paise(d.processingFees) ||
    paise(r.amount) !==
      paise(r.principal) + paise(r.interest) + paise(r.charges) ||
    early.count > r.count ||
    paise(early.amount) > paise(r.amount) ||
    !validTotal(r.count - early.count, paise(r.amount) - paise(early.amount))
  )
    return false;
  const keys = new Set();
  for (const item of row.movements) {
    const effect = item.positionType + ":" + item.direction;
    const key = item.transactionType + ":" + effect;
    if (
      keys.has(key) ||
      !item.count ||
      !validBucket(item) ||
      !effects[item.transactionType]?.includes(effect)
    )
      return false;
    keys.add(key);
  }
  return true;
}

const event = strict({
  transactionReference: reference,
  transactionType: z.enum(transactionTypes),
  transactionAt: utc,
  currency,
  amount: positive,
  status: z.enum(["SUCCESS", "FAILED"]),
  kind: z.enum(["ADMINISTRATIVE_ACCOUNTING", "CUSTOMER_ACTIVITY"]),
  branchAttribution: z.enum(["BRANCH", "BANK_ONLY", "UNAVAILABLE"]),
  branchIds: z.array(adminId),
  servicingBranchId: adminId.optional(),
  fundingRequestId: adminId.optional(),
  decommissionOperationId: adminId.optional(),
  decommissionSourceBranchId: adminId.optional(),
});
const administrative = new Set([
  "CENTRAL_FUND_INJECTION",
  "BRANCH_INITIAL_FUNDING",
  "BRANCH_FUNDING_APPROVAL",
  "BRANCH_FUNDS_RETURN",
  "BRANCH_DEPOSIT_CONSOLIDATION",
  "ACCOUNT_BRANCH_RELOCATION",
]);
const bankOnly = new Set([
  "CENTRAL_FUND_INJECTION",
  "CREDIT_CARD_PURCHASE",
  "CREDIT_CARD_ASSESSMENT",
  "CREDIT_CARD_REWARD_EARN",
  "CREDIT_CARD_REWARD_REDEEM",
  "CREDIT_CARD_REWARD_EXPIRY",
]);
function validEvent(item, params) {
  const {
    transactionType: type,
    branchIds: ids,
    servicingBranchId: servicing,
    fundingRequestId: funding,
    decommissionOperationId: operation,
    decommissionSourceBranchId: source,
  } = item;
  const decommission =
    type === "BRANCH_FUNDS_RETURN" || type === "BRANCH_DEPOSIT_CONSOLIDATION";
  const attribution = bankOnly.has(type)
    ? "BANK_ONLY"
    : ids.length
      ? "BRANCH"
      : "UNAVAILABLE";
  return (
    item.status === (params.status ?? "SUCCESS") &&
    (!params.transactionType || params.transactionType === type) &&
    item.kind ===
      (administrative.has(type)
        ? "ADMINISTRATIVE_ACCOUNTING"
        : "CUSTOMER_ACTIVITY") &&
    item.branchAttribution === attribution &&
    (!bankOnly.has(type) || !ids.length) &&
    (!params.branchId || ids.includes(params.branchId)) &&
    ids.every((id, i) => !i || id > ids[i - 1]) &&
    (type === "BRANCH_FUNDING_APPROVAL"
      ? Boolean(funding) && ids.length === 1
      : !funding) &&
    (decommission
      ? Boolean(operation && ids.includes(source))
      : !source && !operation) &&
    (type === "LOAN_PAYMENT"
      ? servicing
        ? ids.includes(servicing)
        : item.status === "FAILED" && !ids.length
      : !servicing)
  );
}

const position = strict({ balance: amount, currency, positionAt: utc });
const posting = {
  transactionReference: reference,
  amount: positive,
  resultingBalance: amount,
  transactionAt: utc,
};
const ledgerEntry = strict({
  ...posting,
  movementType: z.enum(ledgerTypes),
  direction: z.enum(["INCREASE", "DECREASE"]),
  previousBalance: amount,
  reason: bankText(500).nullable(),
});
function validMovement(item, params) {
  const increase = ["CENTRAL_FUND_INJECTION", "BRANCH_FUNDS_RETURN"].includes(
    item.movementType,
  );
  return (
    (!params.type || item.movementType === params.type) &&
    item.direction === (increase ? "INCREASE" : "DECREASE") &&
    (item.movementType !== "CENTRAL_FUND_INJECTION" ||
      reason.safeParse(item.reason).success) &&
    paise(item.previousBalance) + (increase ? 1n : -1n) * paise(item.amount) ===
      paise(item.resultingBalance)
  );
}

const request = strict({
  requestId: adminId,
  branchId: adminId,
  requestedAmount: positive,
  currency,
  reason: reason.nullable(),
  status: z.enum(fundingStatuses),
  requestPolicyVersion: version,
  createdAt: utc,
  approvedAmount: positive.nullable(),
  decisionReason: reason.nullable(),
  decidedAt: utc.nullable(),
  decisionPolicyVersion: version.nullable(),
  requestingManagerId: adminId,
  decidedBy: adminId.nullable(),
  transactionReference: reference.nullable(),
});
function validRequest(item, params) {
  if (
    (params.status && item.status !== params.status) ||
    (params.branchId && item.branchId !== params.branchId)
  )
    return false;
  const {
    approvedAmount,
    decisionPolicyVersion,
    transactionReference,
    decidedAt,
    decidedBy,
    decisionReason,
  } = item;
  if (item.status === "PENDING")
    return (
      !approvedAmount &&
      !decisionPolicyVersion &&
      !transactionReference &&
      !decidedAt &&
      !decidedBy &&
      !decisionReason
    );
  if (
    !decidedAt ||
    !decidedBy ||
    instantKey(decidedAt) < instantKey(item.createdAt)
  )
    return false;
  if (item.status === "REJECTED")
    return Boolean(
      decisionReason &&
      !approvedAmount &&
      !decisionPolicyVersion &&
      !transactionReference,
    );
  return Boolean(
    approvedAmount &&
    decisionPolicyVersion >= item.requestPolicyVersion &&
    transactionReference,
  );
}
function matchesDecision(item, body, context) {
  const original = context.request;
  if (
    !original ||
    item.decidedBy !== context.actor ||
    item.status !== (body.decision === "APPROVE" ? "APPROVED" : "REJECTED") ||
    item.decisionReason !== (body.reason ?? null) ||
    (item.approvedAmount &&
      paise(item.approvedAmount) !== paise(body.approvedAmount))
  )
    return false;
  return (
    [
      "requestId",
      "branchId",
      "requestedAmount",
      "currency",
      "reason",
      "requestPolicyVersion",
      "requestingManagerId",
    ].every((key) => original[key] === item[key]) &&
    instantKey(original.createdAt) === instantKey(item.createdAt)
  );
}

const limitField = (path) =>
  strict({
    path: z.literal(path),
    inputType: z.literal("DECIMAL"),
    unit: currency,
    minimum: z.literal("0.01"),
    maximum: z.literal(maxMoney),
    fractionalDigits: z.literal(2),
    optional: z.literal(false),
    options: z.tuple([]),
  });
const policy = strict({
  settingKey: z.literal("branchFundingPolicy"),
  category: z.literal("branch-funding"),
  displayName: z.literal("Branch funding limits"),
  description: z.literal(
    "Minimum and maximum INR amounts for additional branch funding requests and grants.",
  ),
  inputType: z.literal("OBJECT"),
  configurable: z.literal(true),
  affectsFutureOperationsOnly: z.literal(true),
  version: count,
  state: z.enum(["CONFIGURED", "UNCONFIGURED", "INVALID"]),
  value: strict({ minimum: positive, maximum: positive }).nullable(),
  effect: z.literal(
    "Applies to new requests and grants. Posted principal and stored request terms are preserved.",
  ),
  fields: z.tuple([limitField("minimum"), limitField("maximum")]),
  rules: z.tuple([z.literal("Minimum ≤ maximum.")]),
});

const pageFields = {
  page: count,
  pageSize: count,
  totalElements: count,
  totalPages: count,
};
const pages = {
  activity: strict({
    ...pageFields,
    ...snapshot,
    items: z.array(event).max(100),
  }),
  movements: strict({ ...pageFields, items: z.array(ledgerEntry).max(100) }),
  fundingList: strict({ ...pageFields, items: z.array(request).max(100) }),
};
const rowChecks = {
  activity: validEvent,
  movements: validMovement,
  fundingList: validRequest,
};
function validResults(kind, row, params) {
  if (
    !validPage(row, params) ||
    (kind === "activity" && !matchingWindow(row, params))
  )
    return false;
  const ids = new Set();
  const asc = params.sort?.endsWith(",asc");
  const from = row.window?.from ?? params.from;
  const end = row.window?.until ?? params.to;
  let previous;
  for (const item of row.items) {
    const id = item.requestId ?? item.transactionReference;
    const time = item.createdAt ?? item.transactionAt;
    const stamp = instantKey(time) + id;
    const day = businessDay(time);
    if (
      ids.has(id) ||
      (previous && (asc ? stamp <= previous : stamp >= previous)) ||
      (from && day < from) ||
      (end && day > end) ||
      !rowChecks[kind](item, params)
    )
      return false;
    previous = stamp;
    ids.add(id);
  }
  return true;
}

const schemas = {
  ...pages,
  bankSummary: bank,
  branchSummary: branch,
  position,
  inject: strict(posting),
  fundingDetail: request,
  fundingDecision: request,
  fundingPolicy: policy,
};
export function financeResponse(
  { kind, id },
  { body, params = {} },
  raw,
  context,
) {
  const row = schemas[kind].safeParse(raw).data;
  if (!row) return null;
  if (Object.hasOwn(pages, kind))
    return validResults(kind, row, params) ? row : null;
  if (kind === "bankSummary" || kind === "branchSummary")
    return validSummary(row, id, params) ? row : null;
  if (kind === "inject")
    return paise(row.amount) === paise(body.amount) &&
      paise(row.resultingBalance) >= paise(row.amount)
      ? row
      : null;
  if (kind === "fundingPolicy") {
    if (
      row.state === "CONFIGURED"
        ? !row.value ||
          !row.version ||
          paise(row.value.minimum) > paise(row.value.maximum)
        : row.value !== null
    )
      return null;
    return { state: row.state, value: row.value, version: row.version };
  }
  if (kind === "fundingDetail" || kind === "fundingDecision") {
    if (row.requestId !== id || !validRequest(row, params)) return null;
    if (kind === "fundingDecision" && !matchesDecision(row, body, context))
      return null;
  }
  return row;
}
