import { z } from "zod";
import { adminId, reason, strip } from "./admin-fields";
import { calendarDay, positive } from "./payment-paths";
import { dayMs } from "./history-paths";
import {
  fundingDetail,
  fundingHome,
  injectCapital,
} from "../navigation/admin-paths";
import { isCanonicalUuid } from "./paths";

const dashboard = "/admin/dashboard";
export const bankSummary = dashboard + "/financial-summary";
export const branchSummary = (id) =>
  dashboard + "/branches/" + id + "/financial";
export const financialActivity = dashboard + "/financial-activity";
const central = "/admin/ledger/central";
export const ledgerPosition = central + "/position";
export const ledgerMovements = central + "/movements";
export const injections = central + "/injections";
export const fundingPolicy =
  "/admin/configuration/settings/branchFundingPolicy";

export const ledgerTypes = [
  "CENTRAL_FUND_INJECTION",
  "BRANCH_INITIAL_FUNDING",
  "BRANCH_FUNDING_APPROVAL",
  "BRANCH_FUNDS_RETURN",
  "ACCOUNT_INITIAL_FUNDING",
  "CREDIT_CARD_CREDIT_SETTLEMENT",
];
export const transactionTypes = [
  ...ledgerTypes,
  "ACCOUNT_TRANSFER",
  "DEBIT_CARD_PURCHASE",
  "CREDIT_CARD_PURCHASE",
  "CREDIT_CARD_PAYMENT",
  "CREDIT_CARD_ASSESSMENT",
  "CREDIT_CARD_REWARD_EARN",
  "CREDIT_CARD_REWARD_REDEEM",
  "CREDIT_CARD_REWARD_EXPIRY",
  "LOAN_DISBURSEMENT",
  "LOAN_PAYMENT",
  "ACCOUNT_BRANCH_RELOCATION",
  "BRANCH_DEPOSIT_CONSOLIDATION",
];
export const fundingStatuses = ["PENDING", "APPROVED", "REJECTED"];
export const maxMoney = "99999999999999999.99";

const day = calendarDay.optional();
const dates = { from: day, until: day };
const range = ({ from, until }) =>
  from === undefined
    ? until === undefined
    : Boolean(
        until &&
        from <= until &&
        Date.parse(until) - Date.parse(from) < 366 * dayMs,
      );
const ordered = ({ from, to }) => !from || !to || from <= to;
const paging = {
  page: z.int().min(0).max(1000).optional(),
  pageSize: z.int().min(1).max(100).optional(),
  branchId: adminId.optional(),
};
const sort = z.enum(["transactionAt,asc", "transactionAt,desc"]).optional();
export const reportDates = z.strictObject(dates).refine(range);
export const activityFilters = z
  .strictObject({
    ...paging,
    ...dates,
    sort,
    transactionType: z.enum(transactionTypes).optional(),
    status: z.enum(["SUCCESS", "FAILED"]).optional(),
  })
  .refine(range);
export const ledgerFilters = z
  .strictObject({
    page: z.int().min(0).max(2147483647).optional(),
    pageSize: paging.pageSize,
    sort,
    from: day,
    to: day,
    type: z.enum(ledgerTypes).optional(),
  })
  .refine(ordered);
export const fundingFilters = z
  .strictObject({
    ...paging,
    from: day,
    to: day,
    status: z.enum(fundingStatuses).optional(),
    sort: z.enum(["createdAt,asc", "createdAt,desc"]).optional(),
  })
  .refine(ordered);

// A filter must represent a single set of scalar query parameters.
const plainObject = (value) =>
  value !== null &&
  typeof value === "object" &&
  Object.getPrototypeOf(value) === Object.prototype &&
  Reflect.ownKeys(value).length === Object.keys(value).length &&
  Object.keys(value).every(
    (key) =>
      key !== "__proto__" &&
      Object.getOwnPropertyDescriptor(value, key).value !== undefined,
  );

const keyed = z.strictObject({ "Idempotency-Key": adminId });
const injection = z.strictObject({ amount: positive, reason });
const decision = z.discriminatedUnion("decision", [
  z.strictObject({
    decision: z.literal("APPROVE"),
    approvedAmount: positive,
    reason: reason.optional(),
  }),
  z.strictObject({ decision: z.literal("REJECT"), reason }),
]);
export const financeWrite = (kind) =>
  kind === "inject" || kind === "fundingDecision";
export const financeRead = (kind) =>
  [
    "bankSummary",
    "branchSummary",
    "activity",
    "position",
    "movements",
    "fundingList",
    "fundingDetail",
    "fundingPolicy",
  ].includes(kind);

export function normalizeAmount(value) {
  const text = strip(value);
  if (!/^\d+(?:\.\d+)?$/.test(text)) return text;
  const [whole, fraction = ""] = text.split(".");
  const digits = whole.replace(/^0+(?=\d)/, "");
  const significant = fraction.replace(/0+$/, "");
  return digits + "." + significant.padEnd(2, "0");
}

export function financeIntent(route, kind, body) {
  if (!financeWrite(kind) || typeof route !== "string") return null;
  const id = route.split("/")[3];
  const inject = kind === "inject";
  if (
    inject
      ? route !== injectCapital
      : !isCanonicalUuid(id) || route !== fundingDetail(id)
  )
    return null;
  if (
    !plainObject(body) ||
    !(inject ? injection : decision).safeParse(body).success
  )
    return null;
  return {
    kind,
    path: inject ? injections : route + "/decision",
    id: inject ? undefined : id,
    body,
    method: "POST",
    keyed: true,
    provision: false,
  };
}

export function financeRequest({ path, method, params, headers, body }) {
  const [, , area, id, branchId] = path.split("/");
  if (
    method === "POST" &&
    params === undefined &&
    plainObject(headers) &&
    keyed.safeParse(headers).success
  ) {
    const inject = path === injections;
    const route = inject ? injectCapital : fundingDetail(id);
    const kind = inject ? "inject" : "fundingDecision";
    const intent = financeIntent(route, kind, body);
    if (intent?.path === path)
      return { kind, id: intent.id, status: inject ? 201 : 200 };
  }
  if (method !== "GET" || headers !== undefined || body !== undefined)
    return null;
  const read = (kind, id) => ({ kind, id, status: 200, read: true });
  if (params === undefined) {
    if (path === ledgerPosition) return read("position");
    if (path === fundingPolicy) return read("fundingPolicy");
    if (
      area === "funding-requests" &&
      isCanonicalUuid(id) &&
      path === fundingDetail(id)
    )
      return read("fundingDetail", id);
  }
  const query = params === undefined ? {} : params;
  if (!plainObject(query)) return null;
  if (path === bankSummary && reportDates.safeParse(query).success)
    return read("bankSummary");
  if (
    isCanonicalUuid(branchId) &&
    path === branchSummary(branchId) &&
    reportDates.safeParse(query).success
  )
    return read("branchSummary", branchId);
  if (path === financialActivity && activityFilters.safeParse(query).success)
    return read("activity");
  if (path === ledgerMovements && ledgerFilters.safeParse(query).success)
    return read("movements");
  if (path === fundingHome && fundingFilters.safeParse(query).success)
    return read("fundingList");
  return null;
}
