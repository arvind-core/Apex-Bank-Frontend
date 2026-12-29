import { z } from "zod";
import { isProduct, validPage } from "./manager-paths";
import { productRead, productReceipt } from "./manager-products";
import { apiPrefix, isCanonicalUuid } from "./paths";
import {
  activityTypes,
  control,
  exactInstant,
  instant,
  integer,
  managerApiPath,
  movementTypes,
  profileTypes,
  reviewStatuses,
  transferStatuses,
  workSections,
} from "./manager-paths";
import { branchPath } from "../navigation/manager-paths";

const moneyFields = new Set([
  "branchFunds",
  "customerDepositPosition",
  "amount",
  "previousPosition",
  "resultingPosition",
  "requestedAmount",
  "approvedAmount",
  "requestedLimit",
  "approvedLimit",
  "previousLimit",
  "minimumAmount",
  "maximumAmount",
  "overdueFee",
  "processingFee",
  "netProceeds",
  "regularEmi",
  "finalEmi",
  "totalInterest",
  "totalInstallmentsPayable",
]);

// The bank stores NUMERIC(19,2). Expand source notation without rounding.
const rateFields = new Set([
  "annualInterestRate",
  "processingFeeRate",
  "earlyClosureFeeRate",
]);
export function bankDecimal(source, scale, integralDigits = 17) {
  const [, sign, whole, fraction = "", exponent = "0"] =
    /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(source) ?? [];
  if (!whole || source.length > 100 || Math.abs(Number(exponent)) > 100)
    throw new TypeError("Invalid bank amount");
  const digits = whole + fraction;
  const first = digits.search(/[1-9]/);
  if (first === -1) return "0." + "0".repeat(scale);
  const significant = digits.slice(first).replace(/0+$/, "");
  const position = whole.length + Number(exponent) - first;
  if (
    position > integralDigits ||
    position < 1 - scale ||
    significant.length - position > scale
  )
    throw new TypeError("Invalid bank amount");
  const left =
    position <= 0 ? "0" : significant.slice(0, position).padEnd(position, "0");
  const right =
    position < 0
      ? "0".repeat(-position) + significant
      : significant.slice(position);
  return sign + left + "." + right.padEnd(scale, "0");
}

export function readManagerJson(source, additionalMoney) {
  try {
    if (typeof source !== "string") return undefined;
    return JSON.parse(source, (key, value, context) => {
      if (
        moneyFields.has(key) ||
        rateFields.has(key) ||
        additionalMoney?.has(key)
      ) {
        if (
          value === null &&
          (["approvedAmount", "approvedLimit"].includes(key) ||
            additionalMoney?.has(key))
        )
          return null;
        if (typeof value !== "number" || typeof context?.source !== "string")
          throw new TypeError("Expected numeric bank amount");
        return bankDecimal(context.source, rateFields.has(key) ? 4 : 2);
      }
      if (
        typeof value === "number" &&
        (!Number.isSafeInteger(value) ||
          !/^(?:0|[1-9]\d*)$/.test(context?.source ?? ""))
      )
        throw new TypeError("Expected bank count");
      return value;
    });
  } catch {
    return undefined;
  }
}

const strict = z.strictObject;
const id = z.string().refine(isCanonicalUuid);
const time = z
  .string()
  .refine((value) => value.endsWith("Z") && instant(value));
const count = z
  .number()
  .refine((value) => integer(value, Number.MAX_SAFE_INTEGER));
const text = (limit) =>
  z
    .string()
    .min(1)
    .max(limit)
    .refine((value) => value.trim() && !control.test(value));
const maybe = (schema) => schema.nullish();
const reason = maybe(text(500));
const amount = z.string().regex(/^-?(?:0|[1-9]\d{0,16})\.\d\d$/);
const nonnegative = amount.refine((value) => !value.startsWith("-"));
const positive = nonnegative.refine((value) => value !== "0.00");
const reference = text(64);
const mask = z.string().regex(/^\*{4}\d{4}$/);
const branchCode = z.string().regex(/^[A-Z0-9][A-Z0-9_-]{0,31}$/);
const branch = strict({
  branchId: id,
  branchCode,
  ifsc: z.string().regex(/^APEX0(?!000000)\d{6}$/),
  name: text(150),
  status: z.literal("ACTIVE"),
});
const branchRef = strict({ branchId: id, branchCode });
const assignments = strict({ branches: z.array(branch) });
const position = strict({
  branchId: id,
  currency: z.literal("INR"),
  branchFunds: nonnegative,
  customerDepositPosition: nonnegative,
  financialPositionAt: time,
});
const movement = strict({
  transactionReference: reference,
  movementType: z.enum(movementTypes),
  positionType: z.enum(["BRANCH_FUNDS", "CUSTOMER_DEPOSIT_POSITION"]),
  direction: z.enum(["INCREASE", "DECREASE"]),
  amount: positive,
  previousPosition: nonnegative,
  resultingPosition: nonnegative,
  transactionAt: time,
}).refine((row) => {
  const cents = (value) => BigInt(value.replace(".", ""));
  const change = cents(row.resultingPosition) - cents(row.previousPosition);
  return (
    change ===
    (row.direction === "INCREASE" ? cents(row.amount) : -cents(row.amount))
  );
});
const activity = strict({
  activityId: id,
  transactionReference: reference,
  activityType: z.enum(activityTypes),
  customerId: id,
  accountId: id,
  maskedAccountNumber: mask,
  direction: z.enum(["DEBIT", "CREDIT"]),
  amount: positive,
  transactionAt: time,
});

const workTypes = Object.keys(workSections);
const pending = strict({
  type: z.enum(workTypes),
  requestId: id,
  status: text(60),
  detailPath: z.string().max(256),
});
const workItem = pending.extend({
  branchId: id,
  customerId: id,
  createdAt: time,
  validTill: time,
});
const totals = {
  totalPending: count,
  countsByType: strict(
    Object.fromEntries(workTypes.map((key) => [key, count])),
  ),
};
const pageFields = (row) => ({
  items: z.array(row).max(100),
  page: count,
  pageSize: count,
  totalElements: count,
  totalPages: count,
});
const queue = strict({ ...pageFields(workItem), ...totals });
const dashboard = strict({
  branch,
  asOf: time,
  ...totals,
  workQueue: z.array(workItem).max(3),
  financialPosition: position,
  recentMovements: z.array(movement).max(5),
  workQueuePath: z.string().max(256),
  financialMovementsPath: z.string().max(256),
});
const customer = strict({
  customerId: id,
  displayName: text(150),
  userId: text(64),
  accountCount: count,
  activeAccountCount: count,
  status: z.enum(["ACTIVE", "LOCKED", "INACTIVE"]),
}).refine(
  (row) => row.accountCount > 0 && row.activeAccountCount <= row.accountCount,
);
const account = strict({
  accountId: id,
  maskedAccountNumber: mask,
  accountType: z.enum(["SAVINGS", "CURRENT"]),
  status: z.enum(["ACTIVE", "SUSPENDED", "CLOSURE_COOLING"]),
});
const accounts = strict({ accounts: z.array(account).min(1) });
const customerDetail = strict({
  customer,
  accounts: z.array(account).min(1),
  pendingRequests: z.array(pending),
});
const commonReview = { requestId: id, createdAt: time, validTill: time };
const profileSummary = strict({
  ...commonReview,
  customerId: id,
  requestType: z.enum(profileTypes),
  status: z.enum(reviewStatuses),
});
const proposal = strict({
  fullName: maybe(text(150)),
  address: maybe(
    strict({
      line1: text(255),
      line2: maybe(text(255)),
      city: text(100),
      state: text(100),
      postalCode: text(32),
      country: z.string().regex(/^[A-Z]{2}$/),
    }),
  ),
});
const profile = profileSummary.extend({
  branchId: id,
  requestedChanges: proposal,
  reason,
  decidedAt: maybe(time),
  decisionReason: reason,
});
const closure = strict({
  ...commonReview,
  accountId: id,
  customerId: id,
  status: z.enum(reviewStatuses),
  reason,
  reviewedBy: maybe(id),
  reviewedAt: maybe(time),
  reviewReason: reason,
});
const transfer = strict({
  ...commonReview,
  accountId: id,
  currentBranch: branchRef,
  destinationBranch: branchRef,
  status: z.enum(transferStatuses),
  reason,
  sourceApprovedAt: maybe(time),
  destinationApprovedAt: maybe(time),
  scheduledAt: maybe(time),
  resolvedAt: maybe(time),
  outcome: maybe(
    z.enum([
      "SOURCE_REJECTED",
      "DESTINATION_REJECTED",
      "CANCELLED_BY_CUSTOMER",
      "RELOCATED",
      "INELIGIBLE",
    ]),
  ),
  rejectionReason: reason,
  cancellationAllowed: z.boolean(),
});
const state = strict({
  accountId: id,
  status: z.enum(["ACTIVE", "SUSPENDED", "CLOSURE_COOLING", "CLOSED"]),
  suspendedUntil: maybe(time),
});

const pages = {
  customers: customer,
  "customer-activity": activity,
  "financial-movements": movement,
  "profile-change-requests": profileSummary,
  "account-closure-requests": closure,
  "branch-transfer-requests": transfer,
};
const details = {
  customers: customerDetail,
  "profile-change-requests": profile,
  "account-closure-requests": closure,
  "branch-transfer-requests": transfer,
};
const reviews = Object.keys(details).filter(
  (section) => section !== "customers",
);
const stage = transferStatuses.slice(0, 2);
const unique = (items, key) => new Set(items.map(key)).size === items.length;
// Preserve sub-millisecond ordering from PostgreSQL.
function timeKey(value) {
  return (
    value.slice(0, 19) +
    (value.slice(19, -1).replace(/^\./, "") + "000000000").slice(0, 9)
  );
}
const ordered = (items, key, ascending = true) =>
  items.every(
    (item, index) =>
      index === 0 ||
      (ascending
        ? key(items[index - 1]) <= key(item)
        : key(items[index - 1]) >= key(item)),
  );
const range = (row) => timeKey(row.createdAt) < timeKey(row.validTill);
const validTotals = (value) =>
  Object.values(value.countsByType).reduce((sum, n) => sum + BigInt(n), 0n) ===
  BigInt(value.totalPending);
const workKey = (row) => row.type + "/" + row.requestId;
const workStatus = (row) =>
  row.type === "BRANCH_TRANSFER"
    ? stage.includes(row.status)
    : row.status ===
      ({
        CREDIT_CARD_APPLICATION: "APPLICATION",
        LOAN_APPLICATION: "PENDING_REVIEW",
      }[row.type] ?? "PENDING");
const validQueue = (rows, branchId, type) =>
  unique(rows, workKey) &&
  rows.every(
    (row) =>
      row.branchId === branchId &&
      workStatus(row) &&
      range(row) &&
      (!type || type === row.type),
  ) &&
  ordered(rows, (row) => timeKey(row.createdAt) + "/" + workKey(row));

function link(row, branchId) {
  const { detailPath, ...value } = row;
  const section = workSections[row.type];
  return {
    ...value,
    detail:
      detailPath ===
      apiPrefix + managerApiPath(branchId, section, row.requestId)
        ? branchPath(branchId, section, row.requestId)
        : null,
  };
}

function validReview(row, section, branchId, write) {
  if (!range(row)) return false;
  if (section === "profile-change-requests") {
    if (row.branchId !== undefined && row.branchId !== branchId) return false;
    if (row.requestedChanges) {
      const { fullName, address } = row.requestedChanges;
      if (
        Boolean(fullName) !== row.requestType.includes("FULL_NAME") ||
        Boolean(address) !== row.requestType.includes("ADDRESS") ||
        (row.status === "PENDING") === Boolean(row.decidedAt)
      )
        return false;
    }
  }
  if (
    section === "account-closure-requests" &&
    ((row.status === "PENDING") === Boolean(row.reviewedAt) ||
      !!row.reviewedAt !== !!row.reviewedBy)
  )
    return false;
  if (section === "branch-transfer-requests") {
    if (row.currentBranch.branchId === row.destinationBranch.branchId)
      return false;
    if (
      !write &&
      (row.status === stage[0]
        ? row.currentBranch.branchId !== branchId
        : row.status !== stage[1] ||
          row.destinationBranch.branchId !== branchId)
    )
      return false;
    if (row.status === stage[1] && !row.sourceApprovedAt) return false;
    if (
      row.status === "SCHEDULED" &&
      !(row.sourceApprovedAt && row.destinationApprovedAt && row.scheduledAt)
    )
      return false;
  }
  return true;
}

function matchingRows(rows, section, branchId, params) {
  const {
    sort,
    activityType,
    movementType,
    customerId,
    accountId,
    status,
    requestType,
    from,
    until,
  } = params ?? {};
  const asc = sort?.endsWith(",asc") ?? section === "customers";
  if (section === "customers") return unique(rows, (row) => row.customerId);
  if (section === "customer-activity" || section === "financial-movements") {
    const dateInBank = new Intl.DateTimeFormat("sv-SE", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    return (
      unique(
        rows,
        (row) =>
          row.activityId ?? row.transactionReference + "/" + row.positionType,
      ) &&
      ordered(
        rows,
        (row) => timeKey(row.transactionAt) + (row.activityId ?? ""),
        asc,
      ) &&
      rows.every((row) => {
        const day = dateInBank.format(new Date(row.transactionAt));
        return (
          (!from || from <= day) &&
          (!until || until >= day) &&
          (!activityType || row.activityType === activityType) &&
          (!movementType || row.movementType === movementType) &&
          (!customerId || row.customerId === customerId) &&
          (!accountId || row.accountId === accountId)
        );
      })
    );
  }
  const field = sort?.startsWith("validTill") ? "validTill" : "createdAt";
  return (
    unique(rows, (row) => row.requestId) &&
    ordered(rows, (row) => timeKey(row[field]) + row.requestId, asc) &&
    rows.every(
      (row) =>
        validReview(row, section, branchId) &&
        (!from || exactInstant(row.createdAt) >= exactInstant(from)) &&
        (!until || exactInstant(row.createdAt) < exactInstant(until)) &&
        (!status || row.status === status) &&
        (!requestType || row.requestType === requestType) &&
        (!customerId || row.customerId === customerId) &&
        (!accountId || row.accountId === accountId),
    )
  );
}

export function normalizeManagerRead(spec, raw, params) {
  const { branch: branchId, section, id: resourceId } = spec;
  if (isProduct(section)) return productRead(spec, raw, params);
  const schema =
    section === "assignments"
      ? assignments
      : section === "dashboard"
        ? dashboard
        : section === "work-queue"
          ? queue
          : section === "financial-position"
            ? position
            : section === "customer-accounts"
              ? accounts
              : resourceId
                ? details[section]
                : pages[section]
                  ? strict(pageFields(pages[section]))
                  : null;
  const parsed = schema?.safeParse(raw);
  if (!parsed?.success) return null;
  const value = parsed.data;
  if (section === "assignments") {
    // The database orders branch codes according to its configured collation.
    // Preserve that order rather than imposing the browser’s string ordering.
    return unique(value.branches, (row) => row.branchId) &&
      unique(value.branches, (row) => row.branchCode) &&
      unique(value.branches, (row) => row.ifsc)
      ? value
      : null;
  }

  if (section === "financial-position")
    return value.branchId === branchId ? value : null;
  if (section === "dashboard") {
    if (
      value.branch.branchId !== branchId ||
      value.financialPosition.branchId !== branchId ||
      !validTotals(value) ||
      value.workQueue.length !== Math.min(value.totalPending, 3) ||
      !validQueue(value.workQueue, branchId) ||
      !matchingRows(value.recentMovements, "financial-movements", branchId)
    )
      return null;
    const { workQueuePath, financialMovementsPath, ...data } = value;
    return {
      ...data,
      workQueue: value.workQueue.map((row) => link(row, branchId)),
      queueLink:
        workQueuePath === apiPrefix + managerApiPath(branchId, "work-queue")
          ? branchPath(branchId, "work-queue")
          : null,
      movementLink:
        financialMovementsPath ===
        apiPrefix + managerApiPath(branchId, "financial-movements")
          ? branchPath(branchId, "financial-movements")
          : null,
    };
  }
  if (section === "work-queue") {
    if (
      !validTotals(value) ||
      !validPage(value, params) ||
      value.totalElements !==
        (params?.type ? value.countsByType[params.type] : value.totalPending) ||
      !validQueue(value.items, branchId, params?.type)
    )
      return null;
    return { ...value, items: value.items.map((row) => link(row, branchId)) };
  }
  if (value.accounts && !unique(value.accounts, (row) => row.accountId))
    return null;
  if (section === "customer-accounts") return value;
  if (section === "customers" && resourceId) {
    return value.customer.customerId === resourceId &&
      value.customer.accountCount === value.accounts.length &&
      value.customer.activeAccountCount ===
        value.accounts.filter((row) => row.status === "ACTIVE").length &&
      unique(value.pendingRequests, workKey) &&
      value.pendingRequests.every(workStatus)
      ? {
          ...value,
          pendingRequests: value.pendingRequests.map((row) =>
            link(row, branchId),
          ),
        }
      : null;
  }
  if (resourceId && reviews.includes(section))
    return value.requestId === resourceId &&
      validReview(value, section, branchId)
      ? value
      : null;
  return validPage(value, params) &&
    matchingRows(value.items, section, branchId, params)
    ? value
    : null;
}

export function normalizeManagerReceipt(write, raw, proposal, body, serverAt) {
  const { id: resourceId, section, branch: branchId, operation } = write;
  if (isProduct(section))
    return productReceipt(write, raw, proposal, body, serverAt);
  const parsed = (section === "accounts" ? state : details[section]).safeParse(
    raw,
  );
  if (!parsed.success) return null;
  const value = parsed.data;
  if (section === "accounts") {
    if (value.accountId !== resourceId) return null;
    if (operation === "reactivation")
      return value.status === "ACTIVE" && !value.suspendedUntil ? value : null;
    if (value.status !== "SUSPENDED" || !value.suspendedUntil) return null;
    const deadline = Date.parse(value.suspendedUntil);
    const durationMs =
      body.duration.value * (body.duration.unit === "DAYS" ? 24 : 1) * 3600000;
    return !serverAt ||
      (deadline > serverAt - 120000 &&
        deadline <= serverAt + durationMs + 120000)
      ? value
      : null;
  }
  if (
    value.requestId !== resourceId ||
    value.createdAt !== proposal.createdAt ||
    value.validTill !== proposal.validTill ||
    value.accountId !== proposal.accountId ||
    value.customerId !== proposal.customerId ||
    (value.reason ?? null) !== (proposal.reason ?? null) ||
    !validReview(value, section, branchId, true)
  )
    return null;
  const approved = body.decision === "APPROVE";
  const note = body.reason?.trim() || null;
  if (section === "profile-change-requests")
    return JSON.stringify(value.requestedChanges) ===
      JSON.stringify(profile.safeParse(proposal).data?.requestedChanges) &&
      value.status === (approved ? "APPROVED" : "REJECTED") &&
      (value.decisionReason ?? null) === note &&
      value.decidedAt &&
      timeKey(value.decidedAt) >= timeKey(value.createdAt) &&
      timeKey(value.decidedAt) <= timeKey(value.validTill)
      ? value
      : null;
  if (section === "account-closure-requests")
    return value.status === (approved ? "APPROVED" : "REJECTED") &&
      (value.reviewReason ?? null) === note &&
      value.reviewedAt &&
      timeKey(value.reviewedAt) >= timeKey(value.createdAt) &&
      timeKey(value.reviewedAt) < timeKey(value.validTill)
      ? value
      : null;
  const source = proposal.status === stage[0];
  if (
    value.currentBranch.branchId !== proposal.currentBranch.branchId ||
    value.destinationBranch.branchId !== proposal.destinationBranch.branchId
  )
    return null;
  if (approved)
    return (
      source
        ? value.status === stage[1] &&
          value.sourceApprovedAt &&
          !value.destinationApprovedAt &&
          !value.scheduledAt
        : value.status === "SCHEDULED" &&
          value.sourceApprovedAt === proposal.sourceApprovedAt &&
          value.destinationApprovedAt &&
          value.scheduledAt > value.destinationApprovedAt
    )
      ? value
      : null;
  return value.status === "REJECTED" &&
    value.resolvedAt &&
    value.outcome === (source ? "SOURCE_REJECTED" : "DESTINATION_REJECTED") &&
    (value.rejectionReason ?? null) === note
    ? value
    : null;
}
