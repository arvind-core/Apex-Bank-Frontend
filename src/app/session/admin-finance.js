import { apiError } from "@/shared/http/errors";
import { paise } from "@/shared/http/payment-receipt";
import {
  ledgerPosition,
  fundingPolicy,
  maxMoney,
} from "@/shared/http/admin-finance-paths";
import {
  adminHome,
  financeHome,
  fundingHome,
  injectCapital,
  ledgerHome,
  activityHome,
  branchDetails,
} from "@/shared/navigation/admin-paths";

export function financeReadable(kind, route, id) {
  const path = route.path;
  const detail = route.area === "funding-requests";
  switch (kind) {
    case "bankSummary":
      return path === adminHome || path === financeHome;
    case "branchSummary":
      return route.area === "finance" && route.id === id;
    case "activity":
      return path === activityHome;
    case "position":
      return path === ledgerHome || path === injectCapital || detail;
    case "movements":
      return path === ledgerHome;
    case "fundingList":
      return path === fundingHome;
    case "fundingDetail":
      return detail && route.id === id;
    case "fundingPolicy":
      return detail;
    default:
      return false;
  }
}

export async function financePreflight(intent, actor, read) {
  const { kind, id, body } = intent;
  const inject = kind === "inject";
  const approve = body.decision === "APPROVE";
  const fail = (code, status = 409) => ({ error: apiError(status, { code }) });
  const context = { actor };
  if (!inject) {
    const request = await read({ path: fundingHome + "/" + id });
    if (request.error) return request;
    if (request.data.status !== "PENDING")
      return fail("BRANCH_FUNDING_REQUEST_RESOLVED");
    const branch = await read({ path: branchDetails(request.data.branchId) });
    if (branch.error) return branch;
    if (branch.data.status !== "ACTIVE")
      return fail("BRANCH_FUNDING_BRANCH_UNAVAILABLE");
    context.request = request.data;
    context.branch = branch.data;
  }
  if (approve) {
    const policy = await read({ path: fundingPolicy });
    if (policy.data?.state !== "CONFIGURED")
      return policy.error
        ? policy
        : fail("BRANCH_FUNDING_POLICY_UNAVAILABLE", 503);
    context.policy = policy.data;
    const { minimum, maximum } = policy.data.value;
    const amount = paise(body.approvedAmount);
    if (amount < paise(minimum) || amount > paise(maximum))
      return fail("BRANCH_FUNDING_AMOUNT_OUT_OF_RANGE", 422);
  }
  if (inject || approve) {
    const position = await read({ path: ledgerPosition });
    if (position.error) return position;
    context.position = position.data;
    const capacity = paise(position.data.balance);
    if (inject && capacity + paise(body.amount) > paise(maxMoney))
      return fail("CENTRAL_LEDGER_LIMIT");
    if (approve && capacity < paise(body.approvedAmount))
      return fail("CENTRAL_LEDGER_SHORTAGE");
  }
  return { data: context };
}

export function financeDeclined(kind, { status, code }) {
  if (status === 400)
    return ["MALFORMED_REQUEST_BODY", "VALIDATION_FAILED"].includes(code);
  if (status === 403) return code === "ACCESS_DENIED";
  if (kind === "inject")
    return status === 409 && code === "FINANCIAL_OPERATION_FAILED";
  return (
    (status === 404 && code === "BRANCH_FUNDING_REQUEST_NOT_FOUND") ||
    (status === 409 &&
      [
        "BRANCH_FUNDING_BRANCH_UNAVAILABLE",
        "BRANCH_FUNDING_REQUEST_RESOLVED",
      ].includes(code)) ||
    (status === 422 && code === "BRANCH_FUNDING_AMOUNT_OUT_OF_RANGE")
  );
}
