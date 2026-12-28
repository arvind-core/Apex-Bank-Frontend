import { isCanonicalUuid } from "./paths";

export const assignedBranchesPath = "/manager/branches";
export const managerApiPath = (branch, section, id) =>
  `${assignedBranchesPath}/${branch}/${section}${id ? "/" + id : ""}`;

export const workSections = {
  ACCOUNT_CLOSURE: "account-closure-requests",
  BRANCH_TRANSFER: "branch-transfer-requests",
  CREDIT_CARD_APPLICATION: "credit-card-applications",
  CREDIT_CARD_LIMIT: "card-limit-requests",
  DEBIT_CARD_LIMIT: "debit-card-limit-requests",
  LOAN_APPLICATION: "loan-applications",
  PROFILE_CHANGE: "profile-change-requests",
};
export const reviewSections = [
  workSections.PROFILE_CHANGE,
  workSections.ACCOUNT_CLOSURE,
  workSections.BRANCH_TRANSFER,
];
export const reviewStatuses = ["PENDING", "APPROVED", "REJECTED"];
export const transferStatuses = [
  "PENDING_CURRENT_BRANCH_APPROVAL",
  "PENDING_DESTINATION_BRANCH_APPROVAL",
  "CANCELLED",
  "REJECTED",
  "SCHEDULED",
  "PROCESSING",
  "COMPLETED",
  "FAILED",
];
export const profileTypes = ["FULL_NAME", "ADDRESS", "FULL_NAME_AND_ADDRESS"];
export const activityTypes = [
  "ACCOUNT_INITIAL_FUNDING",
  "ACCOUNT_TRANSFER",
  "DEBIT_CARD_PURCHASE",
  "CREDIT_CARD_PAYMENT",
  "CREDIT_CARD_CREDIT_SETTLEMENT",
  "LOAN_DISBURSEMENT",
  "LOAN_PAYMENT",
];
export const movementTypes = [
  ...activityTypes,
  "BRANCH_INITIAL_FUNDING",
  "BRANCH_FUNDING_APPROVAL",
  "BRANCH_FUNDS_RETURN",
  "BRANCH_DEPOSIT_CONSOLIDATION",
  "ACCOUNT_BRANCH_RELOCATION",
];
// eslint-disable-next-line no-control-regex
export const control = /[\u0000-\u001f\u007f-\u009f]/;
const managerErrorCodes = new Set([
  "AUTHENTICATION_REQUIRED",
  "AUTHENTICATION_FAILED",
  "ACCESS_DENIED",
  "VALIDATION_FAILED",
  "REQUEST_VALIDATION_FAILED",
  "BRANCH_NOT_FOUND",
  "CUSTOMER_NOT_FOUND",
  "ACCOUNT_NOT_FOUND",
  "PROFILE_CHANGE_REQUEST_NOT_FOUND",
  "CLOSURE_REQUEST_NOT_FOUND",
  "BRANCH_TRANSFER_NOT_FOUND",
  "ACCOUNT_CLOSED",
  "REQUEST_STATE_CONFLICT",
  "REQUEST_ALREADY_EXPIRED",
  "REQUEST_ALREADY_RESOLVED",
  "CONCURRENT_PROFILE_CHANGE",
  "SUSPENSION_DURATION_INVALID",
  "ACCOUNT_NOT_REACTIVATABLE",
  "ACCOUNT_NOT_ELIGIBLE_FOR_SUSPENSION",
  "ACCOUNT_NOT_ELIGIBLE_FOR_CLOSURE",
  "ACCOUNT_SUSPENSION_NOT_ALLOWED",
  "BRANCH_TRANSFER_STATE_CONFLICT",
  "BRANCH_TRANSFER_SHARED_MANAGER",
  "IDEMPOTENCY_KEY_REQUIRED",
  "IDEMPOTENCY_KEY_CONFLICT",
]);
export const managerErrorCode = (code) =>
  managerErrorCodes.has(code) ? code : undefined;

export function managerServerTime(value) {
  if (typeof value !== "string") return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toUTCString() === value
    ? ms
    : null;
}

export const date = (value) =>
  typeof value === "string" &&
  /^(?!0000)\d{4}-\d\d-\d\d$/.test(value) &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString().slice(0, 10) === value;
const timestamp =
  /^(\d{4}-\d\d-\d\d)T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.(\d{1,9}))?(Z|[+-](?:0\d|1[0-7]):[0-5]\d|[+-]18:00)$/;
export const instant = (value) =>
  typeof value === "string" &&
  timestamp.test(value) &&
  date(value.slice(0, 10)) &&
  Number.isFinite(Date.parse(value));

export function exactInstant(value) {
  const parts = timestamp.exec(value);
  const fraction = parts?.[3] ?? "";
  return (
    BigInt(Date.parse(value.replace(/\.\d+/, ""))) * 1000000n +
    BigInt(fraction.padEnd(9, "0"))
  );
}

export const integer = (value, max, min = 0) =>
  Number.isSafeInteger(value) && value >= min && value <= max;
const choices =
  (...values) =>
  (value) =>
    values.includes(value);
const order = (...fields) =>
  choices(...fields.flatMap((field) => [field + ",asc", field + ",desc"]));
const dates = { from: date, until: date };
const scope = { customerId: isCanonicalUuid, accountId: isCanonicalUuid };
export const customerSearch = (q) =>
  typeof q === "string" &&
  q !== "" &&
  q === q.trim() &&
  [...q].length <= 100 &&
  !control.test(q) &&
  !/[\uD800-\uDFFF]/u.test(q);
const filters = {
  "work-queue": { type: choices(...Object.keys(workSections)) },
  customers: { q: customerSearch, sort: order("displayName") },
  "customer-activity": {
    ...scope,
    ...dates,
    activityType: choices(...activityTypes),
    sort: order("transactionAt"),
  },
  "financial-movements": {
    ...dates,
    movementType: choices(...movementTypes),
    sort: order("transactionAt"),
  },
  "profile-change-requests": {
    customerId: isCanonicalUuid,
    status: choices(...reviewStatuses),
    requestType: choices(...profileTypes),
    from: instant,
    until: instant,
    sort: order("createdAt"),
  },
  "account-closure-requests": {
    ...scope,
    status: choices(...reviewStatuses),
    sort: order("createdAt", "validTill"),
  },
  "branch-transfer-requests": {
    accountId: isCanonicalUuid,
    status: choices(...transferStatuses),
    sort: order("createdAt"),
  },
};

const record = (value) =>
  value !== null &&
  typeof value === "object" &&
  Object.getPrototypeOf(value) === Object.prototype;
const fields = (value, names) =>
  record(value) && Object.keys(value).every((name) => names.includes(name));

export function managerFilters(section, params) {
  if (params === undefined) return true;
  if (!Object.hasOwn(filters, section) || !record(params)) return false;
  const maxPage =
    section === "account-closure-requests"
      ? 2147483647
      : reviewSections.includes(section)
        ? 10000
        : 1000;
  const checks = {
    ...filters[section],
    page: (n) => integer(n, maxPage),
    pageSize: (n) => integer(n, 100, 1),
  };
  return (
    Object.entries(params).every(
      ([key, value]) => Object.hasOwn(checks, key) && checks[key](value),
    ) &&
    (params.from === undefined ||
      params.until === undefined ||
      (section === "profile-change-requests"
        ? exactInstant(params.from) < exactInstant(params.until)
        : params.from <= params.until))
  );
}

// Classify aliases too, so generic transport cannot accidentally accept one.
export function isManagerApi(path) {
  if (typeof path !== "string") return false;
  return /(?:^|[/\\])manager(?:$|[/\\;?#%])/i.test(
    path.replace(/%(?:25)*(?:[0-9a-f]{2})/gi, (part) =>
      String.fromCharCode(parseInt(part.slice(-2), 16)),
    ),
  );
}

export function managerRead({
  path,
  method = "GET",
  params,
  body,
  headers,
  responseMedia,
}) {
  if (
    method !== "GET" ||
    body !== undefined ||
    headers !== undefined ||
    responseMedia !== undefined
  )
    return null;
  if (path === assignedBranchesPath)
    return params === undefined ? { section: "assignments" } : null;
  const [, role, base, branch, section, id, nested, extra] = path.split("/");
  if (
    !path.startsWith("/manager/branches/") ||
    role !== "manager" ||
    base !== "branches" ||
    !isCanonicalUuid(branch) ||
    extra !== undefined
  )
    return null;
  if (
    id === undefined &&
    ((Object.hasOwn(filters, section) && managerFilters(section, params)) ||
      (["dashboard", "financial-position"].includes(section) &&
        params === undefined))
  )
    return { branch, section };
  if (isCanonicalUuid(id) && params === undefined) {
    if (
      nested === undefined &&
      (section === "customers" || reviewSections.includes(section))
    )
      return { branch, section, id };
    if (section === "customers" && nested === "accounts")
      return { branch, section: "customer-accounts", id };
  }
  return null;
}

export function plainReason(reason, required) {
  return (
    typeof reason === "string" &&
    reason.length <= 500 &&
    !control.test(reason) &&
    !/[\uD800-\uDFFF]/u.test(reason) &&
    (!required || !!reason.trim())
  );
}

export function managerWrite({
  path,
  method,
  params,
  body,
  headers,
  responseMedia,
}) {
  if (
    method !== "POST" ||
    params !== undefined ||
    responseMedia !== undefined ||
    !fields(headers, ["Idempotency-Key"]) ||
    !isCanonicalUuid(headers["Idempotency-Key"])
  )
    return null;
  const [, role, base, branch, section, id, operation, extra] = path.split("/");
  if (
    !path.startsWith("/manager/branches/") ||
    role !== "manager" ||
    base !== "branches" ||
    !isCanonicalUuid(branch) ||
    !isCanonicalUuid(id) ||
    extra !== undefined
  )
    return null;
  if (section === "accounts") {
    if (operation === "reactivation" && body === undefined)
      return { branch, section, id, operation };
    if (
      operation === "suspension" &&
      fields(body, ["duration", "reason"]) &&
      fields(body.duration, ["unit", "value"]) &&
      ["HOURS", "DAYS"].includes(body.duration.unit) &&
      integer(
        body.duration.value,
        body.duration.unit === "HOURS" ? 2160 : 90,
        1,
      ) &&
      plainReason(body.reason, true)
    )
      return { branch, section, id, operation };
    return null;
  }
  if (
    !reviewSections.includes(section) ||
    operation !==
      (section === workSections.PROFILE_CHANGE ? "approval" : "decision") ||
    !fields(body, ["decision", "reason"]) ||
    !["APPROVE", "REJECT"].includes(body.decision)
  )
    return null;
  const required =
    body.decision === "REJECT" && section !== workSections.ACCOUNT_CLOSURE;
  if (
    body.reason === undefined ? required : !plainReason(body.reason, required)
  )
    return null;
  return { branch, section, id, operation };
}
