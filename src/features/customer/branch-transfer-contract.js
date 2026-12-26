import * as z from "zod/mini";
import { isClosureId } from "@/shared/http/paths";
import { monotonic } from "@/shared/verification/clock";

export const pendingStages = [
  "PENDING_CURRENT_BRANCH_APPROVAL",
  "PENDING_DESTINATION_BRANCH_APPROVAL",
];
export const openStages = [...pendingStages, "SCHEDULED", "PROCESSING"];
export const transferLabels = {
  PENDING_CURRENT_BRANCH_APPROVAL: "Awaiting current branch approval",
  PENDING_DESTINATION_BRANCH_APPROVAL: "Awaiting destination branch approval",
  SCHEDULED: "Scheduled",
  PROCESSING: "Migration in progress",
  COMPLETED: "Completed",
  FAILED: "Failed",
  REJECTED: "Rejected",
  CANCELLED: "Cancelled",
};
export const transferStatuses = Object.keys(transferLabels);
export const transferPageSize = 20;
const outcomes = [
  "SOURCE_REJECTED",
  "DESTINATION_REJECTED",
  "CANCELLED_BY_CUSTOMER",
  "RELOCATED",
  "INELIGIBLE",
];
const uuid = z.string().check(z.refine(isClosureId));
const instant = z.iso
  .datetime()
  .check(
    z.refine(
      (value) =>
        Number.isFinite(Date.parse(value)) &&
        /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(value),
    ),
  );
const optionalTime = z.optional(instant);
const branch = z.object({
  branchId: uuid,
  branchCode: z.string().check(z.regex(/^[A-Z0-9][A-Z0-9_-]{0,31}$(?![\s\S])/)),
});
const controls = /\p{Cc}/u;
const text = z.string().check(
  z.refine(
    (value) => value.length <= 500,
    "Use 500 characters or fewer. Some characters count as two.",
  ),
  z.refine(
    (value) => !controls.test(value),
    "Use a single line without tabs or control characters.",
  ),
);
// Java Character.isWhitespace excludes the three nonbreaking spaces.
const edges =
  /^[\u0020\u1680\u2000-\u2006\u2008-\u200a\u2028\u2029\u205f\u3000]+|[\u0020\u1680\u2000-\u2006\u2008-\u200a\u2028\u2029\u205f\u3000]+$/gu;
export const transferReason = z.pipe(
  text,
  z.transform((value) => value.replace(edges, "")),
);

const details = z.object({
  requestId: uuid,
  accountId: uuid,
  currentBranch: branch,
  destinationBranch: branch,
  status: z.enum(transferStatuses),
  createdAt: instant,
  validTill: instant,
  cancellationAllowed: z.boolean(),
  reason: z.optional(text),
  rejectionReason: z.optional(text),
  sourceApprovedAt: optionalTime,
  destinationApprovedAt: optionalTime,
  scheduledAt: optionalTime,
  resolvedAt: optionalTime,
  outcome: z.optional(z.enum(outcomes)),
});

function fractional(value) {
  return Number((value.split(".")[1] ?? "Z").slice(0, -1).padEnd(9, "0"));
}

function order(a, b) {
  return Date.parse(a) - Date.parse(b) || fractional(a) - fractional(b);
}

function coherent(row) {
  const {
    status,
    outcome,
    resolvedAt,
    scheduledAt,
    sourceApprovedAt,
    destinationApprovedAt,
    createdAt,
    validTill,
    rejectionReason,
  } = row;
  const pending = pendingStages.includes(status);
  const migrating = ["SCHEDULED", "PROCESSING", "COMPLETED", "FAILED"].includes(
    status,
  );
  const expectedOutcome = {
    COMPLETED: "RELOCATED",
    FAILED: "INELIGIBLE",
    CANCELLED: "CANCELLED_BY_CUSTOMER",
  }[status];
  const rejected = status === "REJECTED";
  if (
    rejected
      ? !["SOURCE_REJECTED", "DESTINATION_REJECTED"].includes(outcome)
      : outcome !== expectedOutcome
  )
    return false;
  const requiresSource =
    migrating ||
    status === pendingStages[1] ||
    outcome === "DESTINATION_REJECTED";
  if (
    (status !== "CANCELLED" && Boolean(sourceApprovedAt) !== requiresSource) ||
    Boolean(destinationApprovedAt) !== migrating ||
    Boolean(scheduledAt) !== migrating ||
    Boolean(resolvedAt) !== Boolean(outcome) ||
    (!pending && row.cancellationAllowed) ||
    (!rejected && rejectionReason !== undefined) ||
    order(validTill, createdAt) <= 0
  )
    return false;

  const chronology = [
    createdAt,
    sourceApprovedAt,
    destinationApprovedAt,
    scheduledAt,
    resolvedAt,
  ].filter(Boolean);
  return (
    chronology.every(
      (value, index) => index === 0 || order(value, chronology[index - 1]) >= 0,
    ) &&
    [sourceApprovedAt, destinationApprovedAt, !migrating && resolvedAt]
      .filter(Boolean)
      .every((value) => order(value, validTill) < 0)
  );
}

function scoped(row, { accountId, requestId, status }) {
  return (
    row.accountId === accountId &&
    (!requestId || row.requestId === requestId) &&
    (!status || row.status === status) &&
    row.currentBranch.branchId !== row.destinationBranch.branchId &&
    coherent(row)
  );
}

export function parseTransfer(payload, scope) {
  const parsed = details.safeParse(payload);
  return parsed.success && scoped(parsed.data, scope) ? parsed.data : null;
}

const count = z.int().check(z.gte(0));
const pageShape = z.object({
  items: z.array(details).check(z.maxLength(100)),
  page: count,
  pageSize: count,
  totalElements: count,
  totalPages: count,
});

export function parseTransferPage(
  payload,
  scope,
  page,
  size,
  singleton = false,
) {
  if (
    !Number.isInteger(page) ||
    page < 0 ||
    page > 10_000 ||
    !Number.isInteger(size) ||
    size < 1 ||
    size > 100
  )
    return null;
  const parsed = pageShape.safeParse(payload);
  if (!parsed.success) return null;
  const data = parsed.data;
  const { items, totalElements, totalPages } = data;
  if (
    data.page !== page ||
    data.pageSize !== size ||
    totalPages !== Math.ceil(totalElements / size) ||
    items.length !== Math.min(size, Math.max(0, totalElements - page * size)) ||
    (singleton && totalElements > 1) ||
    new Set(items.map((row) => row.requestId)).size !== items.length ||
    items.some(
      (row, index) =>
        !scoped(row, scope) ||
        (index > 0 && order(items[index - 1].createdAt, row.createdAt) < 0),
    ) ||
    items.filter((row) => openStages.includes(row.status)).length > 1
  )
    return null;
  return data;
}

export function transferDeadline(value, clock) {
  if (!value || !clock) return null;
  const offset =
    Date.parse(value) +
    (fractional(value) % 1_000_000) / 1_000_000 -
    clock.server;
  return { wall: clock.wall + offset, mono: clock.mono + offset };
}

export function beforeDeadline(
  value,
  clock,
  now = { wall: Date.now(), mono: monotonic() },
) {
  const deadline = transferDeadline(value, clock);
  return Boolean(
    deadline && deadline.wall > now.wall && deadline.mono > now.mono,
  );
}

export const transferVisible = (row, clock, now) =>
  !pendingStages.includes(row.status) ||
  beforeDeadline(row.validTill, clock, now);

export const canCancelTransfer = (row, clock, now) =>
  Boolean(
    row &&
    row.cancellationAllowed &&
    pendingStages.includes(row.status) &&
    beforeDeadline(row.validTill, clock, now),
  );

export const transferVersion = (row) =>
  row &&
  [
    row.requestId,
    row.status,
    row.createdAt,
    row.validTill,
    row.cancellationAllowed,
    row.currentBranch.branchId,
    row.currentBranch.branchCode,
    row.destinationBranch.branchId,
    row.destinationBranch.branchCode,
    row.sourceApprovedAt,
    row.destinationApprovedAt,
    row.scheduledAt,
    row.resolvedAt,
    row.outcome,
  ].join("|");

export const branchVersion = (branch) =>
  branch &&
  JSON.stringify([
    branch.branchId,
    branch.branchCode,
    branch.ifsc,
    branch.name,
    branch.address,
    branch.active,
  ]);

export const transferAccountVersion = (account) =>
  account &&
  [
    account.accountId,
    account.accountType,
    account.maskedAccountNumber,
    account.status,
    account.updatedAt,
    branchVersion(account.branch),
  ].join("|");
