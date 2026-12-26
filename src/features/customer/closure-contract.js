import * as z from "zod/mini";
import { isClosureId } from "@/shared/http/paths";
import { monotonic } from "@/shared/verification/clock";

export const closureStatuses = ["PENDING", "APPROVED", "REJECTED"];
export const historyPageSize = 20;

const uuid = z.string().check(z.refine(isClosureId));
const instant = z.iso
  .datetime()
  .check(z.refine((value) => Number.isFinite(Date.parse(value))));
const count = z.int().check(z.gte(0));
const details = z.object({
  requestId: uuid,
  accountId: uuid,
  customerId: uuid,
  status: z.enum(closureStatuses),
  createdAt: instant,
  validTill: instant,
  reason: z.optional(z.string()),
  reviewedBy: z.optional(uuid),
  reviewedAt: z.optional(instant),
  reviewReason: z.optional(z.string()),
});
const pageSchema = z.object({
  items: z.array(details),
  page: count,
  pageSize: count,
  totalElements: count,
  totalPages: count,
});

// Jackson emits UTC instants with up to nanosecond precision. Compare equal
// milliseconds using their fractional seconds before checking decision order.
function instantOrder(a, b) {
  return (
    Date.parse(a) - Date.parse(b) ||
    Number((a.split(".")[1] ?? "Z").slice(0, -1).padEnd(9, "0")) -
      Number((b.split(".")[1] ?? "Z").slice(0, -1).padEnd(9, "0"))
  );
}

function scopedView(row, scope, includeText) {
  if (
    row.accountId !== scope.accountId ||
    (scope.requestId && row.requestId !== scope.requestId) ||
    (scope.status && row.status !== scope.status) ||
    instantOrder(row.validTill, row.createdAt) <= 0
  )
    return null;
  if (row.status === "PENDING") {
    if (
      row.reviewedBy !== undefined ||
      row.reviewedAt !== undefined ||
      row.reviewReason !== undefined
    )
      return null;
  } else if (
    !row.reviewedBy ||
    !row.reviewedAt ||
    instantOrder(row.reviewedAt, row.createdAt) < 0 ||
    instantOrder(row.reviewedAt, row.validTill) >= 0
  ) {
    return null;
  }
  const {
    requestId,
    accountId,
    status,
    createdAt,
    validTill,
    reviewedAt,
    reason,
    reviewReason,
  } = row;
  const view = {
    requestId,
    accountId,
    status,
    createdAt,
    validTill,
    ...(reviewedAt && { reviewedAt }),
  };
  return includeText ? { ...view, reason, reviewReason } : view;
}

export function parseClosure(payload, scope, includeText = false) {
  const result = details.safeParse(payload);
  return result.success ? scopedView(result.data, scope, includeText) : null;
}

export function parseClosurePage(
  payload,
  scope,
  page,
  size,
  singleton = false,
) {
  const result = pageSchema.safeParse(payload);
  if (!result.success) return null;
  const { items, totalElements, totalPages } = result.data;
  if (
    result.data.page !== page ||
    result.data.pageSize !== size ||
    totalPages !== Math.ceil(totalElements / size) ||
    items.length !== Math.max(0, Math.min(size, totalElements - page * size)) ||
    (singleton && totalElements > 1) ||
    new Set(items.map(({ requestId }) => requestId)).size !== items.length
  )
    return null;
  const rows = items.map((row) => scopedView(row, scope, false));
  if (rows.some((row) => !row)) return null;
  return { items: rows, page, pageSize: size, totalElements, totalPages };
}

// Character.isWhitespace omits the nonbreaking spaces included by JS trim.
const javaWhitespace =
  "\\u0009-\\u000d\\u001c-\\u0020\\u1680\\u2000-\\u2006\\u2008-\\u200a\\u2028\\u2029\\u205f\\u3000";
const edges = new RegExp(
  "^[" + javaWhitespace + "]+|[" + javaWhitespace + "]+$",
  "gu",
);
const blank = new RegExp("^[" + javaWhitespace + "]*$(?![\\s\\S])", "u");
const controls = /\p{Cc}/u;

export const closureReason = z.pipe(
  z.string().check(
    z.refine(
      (value) => blank.test(value) || value.length <= 500,
      "Use 500 characters or fewer. Some characters count as two.",
    ),
    z.refine(
      (value) => blank.test(value) || !controls.test(value),
      "Use a single line without tabs or control characters.",
    ),
  ),
  z.transform((value) => (blank.test(value) ? "" : value.replace(edges, ""))),
);

export const closureForm = z.object({ reason: closureReason });
export const eligibleForClosure = (account) =>
  account?.status === "ACTIVE" &&
  (typeof account.balance === "number"
    ? Number.isSafeInteger(account.balance) && account.balance === 0
    : typeof account.balance === "string" &&
      /^-?0{1,30}(?:\.0{1,2})?$(?![\s\S])/.test(account.balance));

export function closureClock(date, started) {
  const wall = Date.now();
  const mono = monotonic();
  const parsed = typeof date === "string" ? Date.parse(date) : NaN;
  const transit = Math.max(0, wall - started.wall, mono - started.mono);
  const server =
    Number.isFinite(parsed) && new Date(parsed).toUTCString() === date
      ? parsed + 999 + transit
      : wall + transit;
  return { wall, mono, server };
}

export function visibilityDeadline(row, clock) {
  if (!row || !clock) return null;
  const offset = Date.parse(row.validTill) - clock.server;
  return { wall: clock.wall + offset, mono: clock.mono + offset };
}

export function isVisible(
  row,
  clock,
  now = { wall: Date.now(), mono: monotonic() },
) {
  const until = visibilityDeadline(row, clock);
  return !!until && until.wall > now.wall && until.mono > now.mono;
}

export const requestVersion = (row) =>
  row &&
  [
    row.requestId,
    row.createdAt,
    row.validTill,
    row.status,
    row.reviewedAt,
  ].join("|");
