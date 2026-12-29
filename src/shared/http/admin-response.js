import { z } from "zod";
import { adminFeatureRead, adminFeatureWrite } from "./admin/requests";
import { readExactJson } from "./admin/exact";
import { configurationResponse } from "./admin/configuration";
import { productResponse } from "./admin/products";
import { auditResponse } from "./admin/audit";
import {
  adminId,
  bankText,
  branchCode,
  branchStatuses,
  employeeStatuses,
  assignmentStatuses,
  accountStatuses,
  provisioning,
} from "./admin-paths";
import { financeRead, financeWrite } from "./admin-finance-paths";
import { readFinanceJson, financeResponse } from "./admin-finance-response";
import { adminRoute, fundingHome } from "../navigation/admin-paths";
import { staffNotification } from "./notifications";
import { readManagerJson } from "./manager-response";
import { utc, instantKey, instantMs } from "./history-paths";
import { validPage } from "./manager-paths";

const extraMoney = new Set(["initialBranchFunds"]);
const allocationMoney = new Set(["value", "minimum", "maximum"]);
export const readAdminJson = (source, kind) =>
  adminFeatureRead(kind) || adminFeatureWrite(kind)
    ? readExactJson(source)
    : financeRead(kind) || financeWrite(kind)
      ? readFinanceJson(source, kind)
      : readManagerJson(
          source,
          kind === "initialFunding" ? allocationMoney : extraMoney,
        );

const strict = z.strictObject;
const count = z.int().nonnegative();
const amount = z.string().regex(/^(?:0|[1-9]\d{0,16})\.\d{2}$/);
const allocation = strict({
  settingKey: z.literal("initialBranchFunding"),
  category: z.literal("branch-funding"),
  displayName: bankText(150),
  description: bankText(500),
  inputType: z.literal("DECIMAL"),
  configurable: z.literal(true),
  affectsFutureOperationsOnly: z.literal(true),
  version: count,
  value: amount.refine((value) => value !== "0.00").nullish(),
  state: z.enum(["CONFIGURED", "UNCONFIGURED", "INVALID"]),
  effect: bankText(500),
  fields: z.tuple([
    strict({
      path: z.literal("$"),
      inputType: z.literal("DECIMAL"),
      unit: z.literal("INR"),
      minimum: z.literal("0.01"),
      maximum: z.literal("99999999999999999.99"),
      fractionalDigits: z.literal(2),
      optional: z.literal(false),
      options: z.tuple([]),
    }),
  ]),
  rules: z.tuple([]),
});
const dateFields = { createdAt: utc, updatedAt: utc };
const branch = strict({
  branchId: adminId,
  branchCode,
  ifsc: z.string().regex(/^APEX0(?!000000)\d{6}$/),
  name: bankText(150),
  status: z.enum(branchStatuses),
});
const employee = strict({
  managerId: adminId,
  employeeNumber: bankText(32),
  fullName: bankText(150),
  employeeStatus: z.enum(employeeStatuses),
});
const currentManager = strict({ currentManager: employee.nullable() });
const position = {
  location: strict({ address: bankText(255) }),
  branchFunds: amount,
  customerDepositPosition: amount,
  financialPositionAt: utc,
};
const branchView = branch.extend({
  ...currentManager.shape,
  ...position,
  ...dateFields,
});
const managerRow = employee.extend({
  userId: bankText(64),
  accountStatus: z.enum(accountStatuses),
  ...dateFields,
  deactivationDeadline: utc.nullable(),
  currentBranches: z.array(branch),
  assignmentCount: count,
});
const managerDetail = managerRow.extend({ email: bankText(254) });
const history = strict({
  assignmentId: adminId,
  status: z.enum(assignmentStatuses),
  assignedAt: utc,
  endedAt: utc.nullable(),
});
const histories = {
  branchesHistory: history.extend({ manager: employee }),
  managersHistory: history.extend({ branch }),
};
const page = strict({
  items: z.array(z.unknown()).max(100),
  page: count,
  pageSize: count,
  totalElements: count,
  totalPages: count,
});
const created = branch.extend({
  location: position.location,
  managerId: adminId,
  createdAt: utc,
  status: z.literal("ACTIVE"),
  initialBranchFunds: amount.refine((x) => x !== "0.00"),
  customerDepositPosition: z.literal("0.00"),
  fundingTransactionReference: z
    .string()
    .refine(
      (value) =>
        value.startsWith("FT-") && adminId.safeParse(value.slice(3)).success,
    ),
});
const replacement = strict({
  branchId: adminId,
  managerId: adminId,
  assignmentId: adminId,
  assignedAt: utc,
  changed: z.boolean(),
});
const scheduled = strict({
  managerId: adminId,
  status: z.literal("DEACTIVATION_SCHEDULED"),
  deactivationDeadline: utc,
});
const acceptance = strict({
  operationId: adminId,
  sourceBranchId: adminId,
  destinationBranchId: adminId,
  scheduledAt: utc.refine((value) => /T20:30:00(?:\.0+)?Z$/.test(value)),
  status: z.literal("SCHEDULED"),
});
const outcomes = [
  "MANAGER_NOT_ELIGIBLE",
  "BRANCH_NOT_ACTIVE",
  "BRANCH_FUNDING_PENDING",
  "BRANCH_TRANSFER_PENDING",
  "BRANCH_POSITIONS_UNAVAILABLE",
  "BRANCH_DECOMMISSION_CAPACITY",
  "MANUAL_REVIEW_REQUIRED",
  "REQUESTING_ADMIN_INELIGIBLE",
  "FINANCIAL_OPERATION_FAILED",
];
const progress = acceptance.extend({
  status: z.enum(["SCHEDULED", "PROCESSING", "BLOCKED", "FAILED", "COMPLETED"]),
  requestedAt: utc,
  updatedAt: utc,
  attempts: count,
  outcome: z.enum(outcomes).nullable(),
  fundsReturnEventId: adminId.nullable(),
  depositRelocationEventId: adminId.nullable(),
});
const provisioned = strict({
  employeeId: adminId,
  userId: adminId,
  role: z.enum(["MANAGER", "ADMIN"]),
  status: z.literal("PENDING_CREDENTIALS"),
});
const challenge = {
  challengeId: adminId,
  expiresAt: utc,
  serverTime: utc,
};
const pending = strict({
  ...challenge,
  status: z.literal("SECOND_FACTOR_REQUIRED"),
  codeLength: z.int().min(4).max(8),
  resendAvailableAt: utc,
  resendOutcome: z.enum(["REQUESTED", "REUSED"]).optional(),
});
const verified = strict({
  ...challenge,
  status: z.literal("VERIFIED"),
  consumptionExpiresAt: utc,
});
const schemas = {
  branch: branchView,
  manager: managerDetail,
  currentManager,
  decommissionStatus: progress,
  createBranch: created,
  patchBranch: branchView,
  assign: replacement,
  deactivate: scheduled,
  decommission: acceptance,
  CREATE_MANAGER: provisioned,
  CREATE_ADMIN: provisioned,
  REACTIVATE_MANAGER: provisioned,
  start: z.union([pending, verified]),
  resend: pending,
  verify: verified,
};
const at = (value) => instantKey(value);
const order = (left, right) => (left < right ? -1 : left > right ? 1 : 0);
const dated = (row) => at(row.createdAt) <= at(row.updatedAt);
const matches = (left, right) => JSON.stringify(left) === JSON.stringify(right);

function managerState(row) {
  const ordered = row.currentBranches.every(
    (item, index, rows) =>
      item.status === "ACTIVE" &&
      (!index || order(rows[index - 1].branchCode, item.branchCode) < 0),
  );
  return (
    dated(row) &&
    ordered &&
    row.assignmentCount === row.currentBranches.length &&
    (row.employeeStatus === "DEACTIVATION_SCHEDULED") ===
      Boolean(row.deactivationDeadline)
  );
}

function assignmentState(row) {
  return row.status === "ACTIVE"
    ? row.endedAt === null
    : row.endedAt !== null && at(row.assignedAt) <= at(row.endedAt);
}

function readPage(kind, raw, params) {
  const result = page.safeParse(raw).data;
  if (!result || !validPage(result, params)) return null;
  const schema =
    kind === "branches"
      ? branchView
      : kind === "managers"
        ? managerRow
        : histories[kind];
  const key =
    kind === "branches"
      ? "branchId"
      : kind === "managers"
        ? "managerId"
        : "assignmentId";
  const items = [];
  const ids = new Set();
  const [field, direction] = (
    params?.sort ??
    (kind === "branches"
      ? "branchCode,asc"
      : kind === "managers"
        ? "employeeNumber,asc"
        : "assignedAt,desc")
  ).split(",");
  for (const entry of result.items) {
    const row = schema.safeParse(entry).data;
    if (
      !row ||
      ids.has(row[key]) ||
      (params?.status &&
        params.status !==
          (kind === "managers" ? row.employeeStatus : row.status)) ||
      (kind === "branches" && !dated(row)) ||
      (kind === "managers" &&
        (!managerState(row) ||
          (params?.assignment &&
            (params.assignment === "ASSIGNED") !== row.assignmentCount > 0))) ||
      (histories[kind] && !assignmentState(row))
    )
      return null;
    const previous = items.at(-1);
    if (previous) {
      const left = previous[field];
      const right = row[field];
      if (left === null && right !== null) return null;
      // Database collation owns string ordering. Validate ties and exact timestamp order.
      const chronological =
        field.endsWith("At") && left !== null && right !== null;
      const comparison = chronological
        ? order(at(left), at(right))
        : right === null && left !== null
          ? 0
          : left === right
            ? order(previous[key], row[key])
            : 0;
      const tiedTime = chronological && comparison === 0;
      if (
        (tiedTime ? order(previous[key], row[key]) : comparison) *
          (direction === "asc" ? 1 : -1) >
        0
      )
        return null;
    }
    items.push(row);
    ids.add(row[key]);
  }
  return { ...result, items };
}

export function adminResponse(spec, args, result, context = {}) {
  const { kind, id, operation, status } = spec;
  if (result.status !== status) return null;
  const raw = result.data;
  if (kind.startsWith("config"))
    return configurationResponse(spec, args, raw, context);
  if (kind.startsWith("product"))
    return productResponse(spec, args, result, context);
  if (kind.startsWith("audit")) return auditResponse(spec, args, result);
  if (financeRead(kind) || financeWrite(kind))
    return financeResponse(spec, args, raw, context);
  if (kind === "initialFunding") {
    const config = allocation.safeParse(raw).data;
    if (!config || (config.state === "CONFIGURED") !== Boolean(config.value))
      return null;
    return {
      state: config.state,
      value: config.value ?? null,
      version: config.version,
    };
  }
  if (kind === "notice")
    return staffNotification(args, raw, (path, type) => {
      if (
        type === "FUNDING_REQUEST_PENDING" &&
        path === "/admin/branch-funding-requests"
      )
        return fundingHome;
      const route = adminRoute(path);
      return route?.id && ["branches", "managers"].includes(route.area)
        ? route.path
        : null;
    });
  if (kind === "REISSUE_INVITATION")
    return raw === null ? { replaced: true } : null;
  if (["branches", "managers"].includes(kind) || histories[kind])
    return readPage(kind, raw, args.params);

  const row = schemas[kind]?.safeParse(raw).data;
  if (!row) return null;
  const { body } = args;
  if (kind === "branch" && (row.branchId !== id || !dated(row))) return null;
  if (kind === "manager" && (row.managerId !== id || !managerState(row)))
    return null;
  if (
    kind === "patchBranch" &&
    (row.branchId !== id ||
      !dated(row) ||
      row.branchCode !== context.branch?.branchCode ||
      row.ifsc !== context.branch?.ifsc ||
      (body.name !== undefined && body.name !== row.name) ||
      (body.location && !matches(body.location, row.location)))
  )
    return null;
  if (
    kind === "createBranch" &&
    (row.branchCode !== body.branchCode ||
      row.name !== body.name ||
      row.managerId !== body.managerId ||
      !matches(row.location, body.location))
  )
    return null;
  if (
    kind === "assign" &&
    (row.branchId !== id ||
      row.managerId !== body.managerId ||
      row.changed !==
        (context.branch?.currentManager?.managerId !== body.managerId))
  )
    return null;
  if (
    kind === "deactivate" &&
    (row.managerId !== id ||
      (context.manager?.deactivationDeadline &&
        at(context.manager.deactivationDeadline) !==
          at(row.deactivationDeadline)))
  )
    return null;
  if (
    kind === "decommission" &&
    (row.sourceBranchId !== id ||
      row.destinationBranchId !== body.destinationBranchId ||
      (result.location !== undefined &&
        result.location !== "/api/v1" + args.path + "/" + row.operationId))
  )
    return null;
  if (kind === "decommissionStatus") {
    const terminalFailure = row.status === "BLOCKED" || row.status === "FAILED";
    if (
      row.sourceBranchId !== id ||
      row.operationId !== operation ||
      row.destinationBranchId === id ||
      at(row.requestedAt) > at(row.updatedAt) ||
      terminalFailure !== Boolean(row.outcome) ||
      (row.status !== "COMPLETED" &&
        (row.fundsReturnEventId || row.depositRelocationEventId))
    )
      return null;
  }
  if (
    provisioning.includes(kind) &&
    (row.role !== (kind === "CREATE_ADMIN" ? "ADMIN" : "MANAGER") ||
      (kind === "REACTIVATE_MANAGER" && row.employeeId !== id))
  )
    return null;
  if (["start", "verify", "resend"].includes(kind)) {
    if (
      (id && row.challengeId !== id) ||
      at(row.serverTime) >= at(row.expiresAt) ||
      (row.status === "VERIFIED" &&
        at(row.consumptionExpiresAt) !== at(row.expiresAt)) ||
      (kind === "resend" &&
        (!row.resendOutcome ||
          !context.challenge ||
          at(row.expiresAt) !== at(context.challenge.expiresAt) ||
          (row.resendOutcome === "REUSED" &&
            row.codeLength !== context.challenge.codeLength))) ||
      (kind === "start" &&
        (row.resendOutcome !== undefined ||
          (context.expectedChallenge &&
            row.challengeId !== context.expectedChallenge))) ||
      instantMs(row.expiresAt) - instantMs(row.serverTime) >
        (row.status === "VERIFIED" ? 600000 : 900000)
    )
      return null;
  }
  return row;
}
