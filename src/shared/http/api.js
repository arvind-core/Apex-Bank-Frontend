import { isAdminApi } from "./admin-paths";
import { isManagerApi } from "./manager-paths";
import { isSelfService, selfRead, profile, pending } from "./self-service";
import { isLoanApi, isLoanRead } from "./loan-paths";
import { isCardApi, isCardRead } from "./card-paths";
import { isHistoryApi, isHistoryRead } from "./history-paths";
import { createApi } from "@reduxjs/toolkit/query/react";
import { apiError } from "./errors";
import { isPaymentApi, isPaymentRead } from "./payment-paths";
import { isCustomerUpiRead, isUpiApiPath } from "./upi-paths";

export async function bankBaseQuery({ writeFor, ...args }, api) {
  try {
    if (isManagerApi(args.path) || isAdminApi(args.path))
      return { error: apiError(403) };
    if (
      isUpiApiPath(args.path) &&
      (writeFor ||
        args.protected !== true ||
        !isCustomerUpiRead(args) ||
        api.getState().auth?.status !== "verified" ||
        api.getState().auth?.identity?.role !== "CUSTOMER")
    )
      return { error: apiError(403) };
    if (
      /^\/+(?:api\/v1\/+)?auth(?:\/|$)/i.test(args.path) ||
      args.responseMedia
    )
      return { error: apiError("INVALID_RESPONSE") };
    if (
      isSelfService(args.path) &&
      (writeFor ||
        args.protected !== true ||
        !selfRead(args) ||
        api.getState().auth?.status !== "verified" ||
        api.getState().auth?.identity?.role !== "CUSTOMER")
    )
      return { error: apiError(403) };
    if (
      (isHistoryApi(args.path) ||
        (isCardApi(args.path) && args.path !== pending) ||
        isLoanApi(args.path)) &&
      (writeFor ||
        args.protected !== true ||
        !(isLoanApi(args.path)
          ? isLoanRead(args)
          : isCardApi(args.path)
            ? isCardRead(args)
            : isHistoryRead(args)) ||
        api.getState().auth?.identity?.role !== "CUSTOMER" ||
        api.getState().auth?.status !== "verified")
    )
      return { error: apiError(403) };
    if (
      isPaymentApi(args.path) &&
      (writeFor || !args.protected || !isPaymentRead(args))
    )
      return { error: apiError(403) };
    const result = writeFor
      ? await api.extra.session.protectedWriteRequest(
          writeFor,
          args,
          api.signal,
        )
      : args.protected
        ? await api.extra.session.authorizedRequest(args, api.signal)
        : await api.extra.request({ ...args, signal: api.signal });
    return result.error
      ? {
          error: result.error,
          meta: {
            ...(Number.isSafeInteger(result.retryAt) &&
              result.retryAt > 0 && { retryAt: result.retryAt }),
            ...(result.notDispatched && { notDispatched: true }),
          },
        }
      : {
          data:
            args.path === profile
              ? { customerId: result.data?.customerId }
              : result.data,
          meta: {
            status: result.status,
            pending: result.pending,
            ...(result.serverDate && { serverDate: result.serverDate }),
          },
        };
  } catch {
    return { error: apiError("INVALID_RESPONSE") };
  }
}

export const bankApi = createApi({
  reducerPath: "bankApi",
  baseQuery: bankBaseQuery,
  tagTypes: [
    "ManagerBranch",
    "AdminOrganization",
    "AdminInbox",
    "AdminFinance",
    "AdminOperations",
    "CustomerDashboard",
    "CustomerProfile",
    "CustomerPreferences",
    "CustomerPendingRequests",
    "ProfileRequest",
    "NotificationList",
    "NotificationDetail",
    "NotificationCount",
    "CustomerAccounts",
    "CustomerAccount",
    "CustomerUpis",
    "CustomerUpiPinStatus",
    "AccountTypes",
    "OpeningBranches",
    "CustomerTransfers",
    "CustomerClosures",
    "CustomerClosure",
    "CustomerBeneficiaries",
    "CustomerBeneficiary",
    "CustomerInstructions",
    "CustomerHistory",
    "CustomerStatements",
    "CustomerCards",
    "CustomerCard",
    "CustomerCardHistory",
    "CustomerCardLimits",
    "CustomerCredit",
    "CustomerLoans",
    "CustomerServicing",
  ],
  endpoints: () => ({}),
});
