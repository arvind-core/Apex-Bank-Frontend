import { z } from "zod";
import { isCanonicalUuid } from "./paths";
import { noticeRequest } from "./notifications";
import {
  adminRoute,
  newBranch,
  newEmployee,
  invitations,
  branchDetails,
  managerDetails,
} from "../navigation/admin-paths";

export const branches = "/admin/branches";
export const managers = "/admin/managers";
export const initialFundingPath =
  "/admin/configuration/settings/initialBranchFunding";
export const stepUp = "/admin/employee-provisioning/step-up";
export const adminId = z.string().refine(isCanonicalUuid);
export const branchStatuses = ["ACTIVE", "INACTIVE", "CLOSED"];
export const employeeStatuses = [
  "ACTIVE",
  "DEACTIVATION_SCHEDULED",
  "INACTIVE",
];
export const accountStatuses = ["ACTIVE", "LOCKED", "INACTIVE"];
export const assignmentStatuses = ["ACTIVE", "ENDED"];
export const branchSorts = [
  "branchCode",
  "name",
  "status",
  "createdAt",
  "updatedAt",
];
export const managerSorts = [
  "employeeNumber",
  "fullName",
  "userId",
  "createdAt",
];
export const historySorts = ["assignedAt", "endedAt"];
export const provisioning = [
  "CREATE_MANAGER",
  "CREATE_ADMIN",
  "REISSUE_INVITATION",
  "REACTIVATE_MANAGER",
];

// Match Java String.strip and trim for bank request normalization.
/* eslint-disable no-control-regex */
const strip = (value) =>
  value.replace(
    /^[\u0009-\u000d\u001c-\u0020\u1680\u2000-\u2006\u2008-\u200a\u2028\u2029\u205f\u3000]+|[\u0009-\u000d\u001c-\u0020\u1680\u2000-\u2006\u2008-\u200a\u2028\u2029\u205f\u3000]+$/gu,
    "",
  );
const javaTrim = (value) =>
  value.replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g, "");
const invalidText = /[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u;
/* eslint-enable no-control-regex */
export const normalizeAdminSearch = strip;
export const bankText = (limit) =>
  z
    .string()
    .min(1)
    .max(limit)
    .refine((value) => !invalidText.test(value) && /\P{Z}/u.test(value));
const normalized = (limit, trim = strip) =>
  bankText(limit).refine((value) => trim(value) === value);
export const branchCode = z
  .string()
  .regex(/^[A-Z0-9][A-Z0-9_-]{0,31}(?![\s\S])/);
const address = z.strictObject({ address: normalized(255) });
const reason = normalized(500);
const email = normalized(254, javaTrim).refine(
  (value) =>
    value === value.toLowerCase() &&
    !/\s/u.test(value) &&
    /^.+@[^@]+$/u.test(value),
);
const employeeFields = {
  loginId: normalized(64, javaTrim),
  employeeNumber: normalized(32, javaTrim),
  fullName: normalized(150, javaTrim),
  email,
};
const employee = z.strictObject(employeeFields);
const create = z.strictObject({
  branchCode,
  name: normalized(150),
  location: address,
  managerId: adminId,
});
const patch = z
  .strictObject({
    name: normalized(150).optional(),
    location: address.optional(),
  })
  .refine((value) => value.name !== undefined || value.location !== undefined);
const assign = z.strictObject({ managerId: adminId, reason });
const schedule = z.strictObject({ action: z.literal("SCHEDULE"), reason });
const consolidate = z.strictObject({ destinationBranchId: adminId, reason });
const referenced = z.strictObject({ employeeId: adminId });
const reactivate = referenced.extend({ reason });

export function organizeBody(kind, fields) {
  const {
    name,
    address,
    branchCode: code,
    managerId,
    destinationBranchId,
    reason,
  } = fields;
  switch (kind) {
    case "createBranch":
      return {
        branchCode: /^[a-z0-9][a-z0-9_-]{0,31}(?![\s\S])/i.test(strip(code))
          ? strip(code).toUpperCase()
          : strip(code),
        name: strip(name),
        location: { address: strip(address) },
        managerId,
      };
    case "patchBranch":
      return {
        ...(name !== undefined && { name: strip(name) }),
        ...(address !== undefined && { location: { address: strip(address) } }),
      };
    case "assign":
      return { managerId, reason: strip(reason) };
    case "deactivate":
      return { action: "SCHEDULE", reason: strip(reason) };
    case "decommission":
      return { destinationBranchId, reason: strip(reason) };
    case "REISSUE_INVITATION":
      return { employeeId: fields.employeeId };
    case "REACTIVATE_MANAGER":
      return { employeeId: fields.employeeId, reason: javaTrim(strip(reason)) };
    case "CREATE_MANAGER":
    case "CREATE_ADMIN":
      return Object.fromEntries(
        Object.keys(employeeFields).map((key) => [
          key,
          key === "email"
            ? javaTrim(fields[key]).toLowerCase()
            : javaTrim(fields[key]),
        ]),
      );
  }
}

const targetSchema = (kind) =>
  kind === "REISSUE_INVITATION"
    ? referenced
    : kind === "REACTIVATE_MANAGER"
      ? reactivate
      : provisioning.includes(kind)
        ? employee
        : null;

const operations = {
  createBranch: { schema: create, status: 201, keyed: true },
  patchBranch: { schema: patch, status: 200, method: "PATCH" },
  assign: { schema: assign, status: 200 },
  deactivate: { schema: schedule, status: 200 },
  decommission: { schema: consolidate, status: 202, keyed: true },
};
const password = z
  .string()
  .min(1)
  .max(4096)
  .refine((value) => value.isWellFormed());
const otp = z.strictObject({ code: z.string().regex(/^[0-9]{4,8}(?![\s\S])/) });
const proof = { verificationChallengeId: adminId.optional() };
const finalCreate = employee.extend(proof);
const finalReissue = z.strictObject(proof);
const finalReactivate = z.strictObject({ reason, ...proof });
const keyedHeaders = z.strictObject({ "Idempotency-Key": adminId });
const paging = {
  page: z.int().min(0).max(2147483647).optional(),
  pageSize: z.int().min(1).max(100).optional(),
};
const sort = (fields) =>
  z
    .enum(fields.flatMap((field) => [field + ",asc", field + ",desc"]))
    .optional();
const search = normalized(100).optional();
export const branchFilters = z.strictObject({
  ...paging,
  status: z.enum(branchStatuses).optional(),
  q: search,
  sort: sort(branchSorts),
});
export const managerFilters = z.strictObject({
  ...paging,
  status: z.enum(employeeStatuses).optional(),
  q: search,
  assignment: z.enum(["ASSIGNED", "UNASSIGNED"]).optional(),
  sort: sort(managerSorts),
});
export const assignmentFilters = z.strictObject({
  ...paging,
  status: z.enum(assignmentStatuses).optional(),
  sort: sort(historySorts),
});

// Classify path aliases before applying the canonical allowlist.
export function isAdminApi(path) {
  if (typeof path !== "string") return false;
  return /(?:^|[/\\])admin(?:$|[/\\;?#%])/i.test(
    path.replace(/%(?:25)*[0-9a-f]{2}/gi, (part) =>
      String.fromCharCode(parseInt(part.slice(-2), 16)),
    ),
  );
}

export function adminRequest({
  path,
  method = "GET",
  params,
  headers,
  body,
  responseMedia,
}) {
  if (responseMedia !== undefined || typeof path !== "string") return null;
  if (noticeRequest({ path, method, params, headers, body }))
    return { kind: "notice", status: 200, read: method === "GET" };
  if (!isAdminApi(path)) return null;

  const [, , area, id, section, sub] = path.split("/");
  const branch = isCanonicalUuid(id) && branches + "/" + id;
  const manager = isCanonicalUuid(id) && managers + "/" + id;
  const clean = params === undefined;
  if (method === "GET" && headers === undefined && body === undefined) {
    const filters =
      path === branches
        ? branchFilters
        : path === managers
          ? managerFilters
          : (branch && path === branch + "/manager-assignments") ||
              (manager && path === manager + "/branches")
            ? assignmentFilters
            : null;
    if (filters?.safeParse(params ?? {}).success && params !== null)
      return {
        kind:
          path === branches
            ? "branches"
            : path === managers
              ? "managers"
              : area + "History",
        status: 200,
        read: true,
        id,
      };
    if (!clean) return null;
    if (path === initialFundingPath)
      return { kind: "initialFunding", status: 200, read: true };
    if (path === branch) return { kind: "branch", id, status: 200, read: true };
    if (path === manager)
      return { kind: "manager", id, status: 200, read: true };
    if (branch && path === branch + "/manager")
      return { kind: "currentManager", id, status: 200, read: true };
    if (
      branch &&
      isCanonicalUuid(sub) &&
      path === branch + "/decommission/" + sub
    )
      return {
        kind: "decommissionStatus",
        id,
        operation: sub,
        status: 200,
        read: true,
      };
    return null;
  }
  if (!clean) return null;
  let kind;
  if (method === "PATCH" && path === branch) kind = "patchBranch";
  if (method === "POST") {
    if (path === branches) kind = "createBranch";
    else if (branch && path === branch + "/manager") kind = "assign";
    else if (branch && path === branch + "/decommission") kind = "decommission";
    else if (manager && path === manager + "/deactivation") kind = "deactivate";
  }
  if (kind) {
    const { schema, status, keyed } = operations[kind];
    return schema.safeParse(body).success &&
      (keyed
        ? keyedHeaders.safeParse(headers).success
        : headers === undefined) &&
      (kind !== "decommission" || body.destinationBranchId !== id)
      ? { kind, status, id }
      : null;
  }
  if (method !== "POST") return null;
  if (path.startsWith(stepUp + "/")) {
    const [challenge, action] = path.slice(stepUp.length + 1).split("/");
    if (
      !isCanonicalUuid(challenge) ||
      path !== stepUp + "/" + challenge + "/" + action ||
      headers !== undefined
    )
      return null;
    if (action === "verify" && otp.safeParse(body).success)
      return { kind: "verify", id: challenge, status: 200 };
    if (action === "resend" && body === undefined)
      return { kind: "resend", id: challenge, status: 200 };
    return null;
  }
  if (!keyedHeaders.safeParse(headers).success) return null;
  if (path === stepUp && body && typeof body === "object") {
    const { operation, currentPassword, ...target } = body;
    if (
      password.safeParse(currentPassword).success &&
      targetSchema(operation)?.safeParse(target).success
    )
      return { kind: "start", status: 202 };
    return null;
  }
  if (path === managers || path === "/admin/admins")
    return finalCreate.safeParse(body).success
      ? {
          kind: path === managers ? "CREATE_MANAGER" : "CREATE_ADMIN",
          status: 201,
        }
      : null;
  if (
    manager &&
    path === manager + "/activation" &&
    finalReactivate.safeParse(body).success
  )
    return { kind: "REACTIVATE_MANAGER", id, status: 200 };
  if (
    isCanonicalUuid(id) &&
    section === "invitation" &&
    path === "/admin/employees/" + id + "/invitation/reissue" &&
    finalReissue.safeParse(body).success
  )
    return { kind: "REISSUE_INVITATION", id, status: 204 };
  return null;
}

export function adminIntent(route, kind, body) {
  const page = adminRoute(route);
  const spec = Object.hasOwn(operations, kind) ? operations[kind] : null;
  if (!page || !(spec?.schema ?? targetSchema(kind))?.safeParse(body).success)
    return null;
  const id = page.id;
  const manager = id && managerDetails(id);
  const branch = id && branchDetails(id);
  let path;
  if (route === newBranch && kind === "createBranch") path = branches;
  if (route === branch && kind === "patchBranch") path = branch;
  if (route === branch && kind === "assign") path = branch + "/manager";
  if (
    route === branch &&
    kind === "decommission" &&
    id !== body.destinationBranchId
  )
    path = branch + "/decommission";
  if (route === manager && kind === "deactivate")
    path = manager + "/deactivation";
  if (route === newEmployee && kind === "CREATE_MANAGER") path = managers;
  if (route === newEmployee && kind === "CREATE_ADMIN") path = "/admin/admins";
  if (
    (route === invitations || (route === manager && id === body.employeeId)) &&
    kind === "REISSUE_INVITATION"
  )
    path = "/admin/employees/" + body.employeeId + "/invitation/reissue";
  if (
    route === manager &&
    kind === "REACTIVATE_MANAGER" &&
    body.employeeId === id
  )
    path = manager + "/activation";
  return path
    ? {
        kind,
        path,
        id,
        body,
        method: spec?.method ?? "POST",
        keyed: spec?.keyed || !spec,
        provision: !spec,
      }
    : null;
}

export function finalProvisioningBody(intent, challenge) {
  const target = { ...intent.body };
  delete target.employeeId;
  return {
    ...target,
    ...(challenge && { verificationChallengeId: challenge }),
  };
}
