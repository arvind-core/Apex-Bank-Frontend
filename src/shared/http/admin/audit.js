import { z } from "zod";
import { adminId, strip } from "../admin-fields";
import { instantKey, utc } from "../history-paths";
import { apiError } from "../errors";
import { instantNanos, instantRange, offsetInstant } from "./exact";

const strict = z.strictObject;
export const auditRoles = ["ADMIN", "MANAGER", "CUSTOMER", "SYSTEM"];
const orders = ["ASC", "DESC"];
const text = (limit) =>
  z
    .string()
    .refine(
      (value) =>
        strip(value).length > 0 &&
        value.isWellFormed() &&
        !value.includes("\0") &&
        [...value].length <= limit,
      { message: `Enter nonblank text of up to ${limit} characters.` },
    );
export const auditFilterFields = {
  actorId: adminId.optional(),
  branchId: adminId.optional(),
  role: z.enum(auditRoles).optional(),
  sort: z.enum(orders).optional(),
  entityType: text(100).optional(),
  entityId: text(128).optional(),
  action: text(100).optional(),
  from: offsetInstant.optional(),
  to: offsetInstant.optional(),
};
const allowedActor = (filters) =>
  filters.role !== "SYSTEM" || filters.actorId === undefined;
const refined = (schema) =>
  schema
    .refine(allowedActor, {
      path: ["actorId"],
      message: "System events do not have an actor ID.",
    })
    .refine(instantRange, {
      path: ["to"],
      message: "The end must be after the start.",
    });
export const auditSearch = refined(
  strict({
    ...auditFilterFields,
    page: z.int().min(0).max(1000).optional(),
    pageSize: z.int().min(1).max(100).optional(),
  }),
);
export const auditExport = refined(
  strict({
    ...auditFilterFields,
    format: z.literal("CSV"),
    from: offsetInstant,
    to: offsetInstant,
  }),
).refine(
  ({ from, to }) => {
    const start = instantNanos(from);
    const end = instantNanos(to);
    return (
      start !== null &&
      end !== null &&
      end - start <= 31n * 86400n * 1000000000n
    );
  },
  { path: ["to"], message: "Choose a time range of at most 31 days." },
);

const event = strict({
  auditLogId: adminId,
  actorId: adminId.nullable(),
  role: z.enum(["ADMIN", "MANAGER", "CUSTOMER"]).nullable(),
  branchId: adminId.nullable(),
  entityType: text(100),
  entityId: text(128),
  action: text(100),
  createdAt: utc,
}).refine(({ actorId, role }) => (actorId === null) === (role === null));

const summaryStatuses = [
  "ACTIVE",
  "BLOCKED",
  "INACTIVE",
  "LOCKED",
  "DEACTIVATION_SCHEDULED",
  "SUSPENDED",
  "CLOSURE_COOLING",
  "ISSUED",
  "EXPIRED",
  "REPLACED",
  "PERMANENTLY_UNUSABLE",
  "CLOSED",
  "OPEN",
  "BILLED",
  "PARTIAL",
  "PAID",
  "OVERDUE",
  "ALREADY_PAID",
  "NO_PAYMENT_ACCOUNT",
  "INVALID_PAYMENT_ACCOUNT",
  "INSUFFICIENT_FUNDS",
  "MISSED_WINDOW",
  "PENDING",
  "SCHEDULED",
  "PROCESSING",
  "COMPLETED",
  "FAILED",
  "APPROVED",
  "PENDING_REVIEW",
  "OFFER_PENDING",
  "ACCEPTED_AWAITING_FUNDS",
  "REJECTED",
  "DECLINED",
  "DISBURSED",
  "SUCCESS",
  "REMOVED",
  "CANCELLED",
  "EFFECTIVE",
  "INVALIDATED",
];
const summary = strict({ status: z.enum(summaryStatuses) });
const detail = strict({
  event,
  oldState: summary.optional(),
  newState: summary.optional(),
  reason: z.literal("MANUAL_REVIEW_REQUIRED").optional(),
}).refine(
  ({ event, reason }) =>
    !reason ||
    (event.entityType === "BRANCH_DECOMMISSION" &&
      event.action === "BRANCH_DECOMMISSION_FAILED"),
);
const page = strict({
  items: z.array(event).max(100),
  page: z.int().min(0).max(1000),
  pageSize: z.int().min(1).max(100),
  totalElements: z.int().nonnegative(),
  totalPages: z.int().nonnegative(),
});

const state = z.enum(["PENDING", "READY", "FAILED", "EXPIRED"]);
const receipt = strict({
  exportId: adminId,
  status: state,
  statusPath: z.string(),
});
const exportStatus = strict({
  exportId: adminId,
  status: state,
  expiresAt: utc.nullable(),
  failureCode: z.enum(["CSV_LIMIT_EXCEEDED", "RETRIES_EXHAUSTED"]).nullable(),
}).refine(
  ({ status, expiresAt, failureCode }) =>
    (status === "EXPIRED" || expiresAt !== null) &&
    (status === "FAILED") === (failureCode !== null),
);

function matches(row, filters) {
  for (const field of [
    "actorId",
    "branchId",
    "entityType",
    "entityId",
    "action",
  ]) {
    if (filters[field] !== undefined && row[field] !== filters[field])
      return false;
  }
  if (filters.role && (row.role ?? "SYSTEM") !== filters.role) return false;
  const at = instantNanos(row.createdAt);
  return (
    (!filters.from || at >= instantNanos(filters.from)) &&
    (!filters.to || at < instantNanos(filters.to))
  );
}

export function auditResponse(spec, args, result) {
  if (spec.kind === "auditList") {
    const data = page.safeParse(result.data).data;
    const filters = args.params ?? {};
    const { page: number = 0, pageSize = 20, sort = "DESC" } = filters;
    if (
      !data ||
      data.page !== number ||
      data.pageSize !== pageSize ||
      BigInt(data.totalPages) !==
        (BigInt(data.totalElements) + BigInt(pageSize) - 1n) /
          BigInt(pageSize) ||
      data.items.length !==
        Math.max(0, Math.min(pageSize, data.totalElements - number * pageSize))
    )
      return null;
    const ids = new Set();
    let previous;
    for (const row of data.items) {
      if (ids.has(row.auditLogId) || !matches(row, filters)) return null;
      const order = instantKey(row.createdAt) + row.auditLogId;
      if (previous && (sort === "ASC" ? order <= previous : order >= previous))
        return null;
      ids.add(row.auditLogId);
      previous = order;
    }
    return data;
  }
  if (spec.kind === "auditDetail") {
    const data = detail.safeParse(result.data).data;
    return data?.event.auditLogId === spec.id ? data : null;
  }
  if (spec.kind === "auditExport") {
    const data = receipt.safeParse(result.data).data;
    const expected = "/api/v1/admin/audit-logs/exports/" + data?.exportId;
    return data?.statusPath === expected &&
      (result.location === undefined || result.location === expected)
      ? data
      : null;
  }
  if (spec.kind === "auditExportStatus") {
    const data = exportStatus.safeParse(result.data).data;
    return data?.exportId === spec.id ? data : null;
  }
}

export const auditCsvHeader =
  "auditLogId,actorId,role,branchId,entityType,entityId,action,createdAt\r\n";
const maxBytes = 5 * 1024 * 1024;
const invalid = () => ({ error: apiError("INVALID_RESPONSE") });
function validCsvRows(text) {
  let position = auditCsvHeader.length;
  let rows = 0;
  while (position < text.length) {
    if (++rows > 5000) return false;
    for (let column = 0; column < 8; column++) {
      if (text[position] === '"') {
        const start = ++position;
        for (;;) {
          position = text.indexOf('"', position);
          if (position === -1) return false;
          if (text[++position] !== '"') break;
          position++;
        }
        for (const character of text.slice(start, position - 1)) {
          if ("=+-@＝＋－＠\t\r\n".includes(character)) return false;
          if (!/[\p{Z}\p{Cc}\p{Cf}]/u.test(character)) break;
        }
      } else if (column !== 1 && column !== 2 && column !== 3) return false;
      const separator = column === 7 ? "\r\n" : ",";
      if (!text.startsWith(separator, position)) return false;
      position += separator.length;
    }
  }
  return true;
}
export async function readAuditCsv({ headers, data, status }) {
  if (
    status !== 200 ||
    !/(?:^|,)\s*no-store\s*(?:,|$)/i.test(headers["cache-control"] ?? "") ||
    headers["x-content-type-options"]?.toLowerCase() !== "nosniff" ||
    !/^text\/csv\s*;\s*charset\s*=\s*(?:utf-8|"utf-8")\s*$/i.test(
      headers["content-type"] ?? "",
    ) ||
    !/^attachment;\s*filename=(?:"audit-logs\.csv"|audit-logs\.csv)$/i.test(
      headers["content-disposition"] ?? "",
    ) ||
    !(data instanceof Blob) ||
    data.size < auditCsvHeader.length ||
    data.size > maxBytes ||
    (headers["content-length"] !== undefined &&
      headers["content-length"] !== String(data.size))
  )
    return invalid();
  try {
    const decoded = new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: true,
    }).decode(await data.arrayBuffer());
    if (
      !decoded.startsWith(auditCsvHeader) ||
      decoded.includes("\0") ||
      !validCsvRows(decoded)
    )
      return invalid();
    return { data, status };
  } catch {
    return invalid();
  }
}
