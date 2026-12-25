import { bankApi } from "@/shared/http/api";
import { apiError } from "@/shared/http/errors";
import { isAccountId } from "@/shared/navigation/customer-paths";
import {
  pageSize,
  parseAccounts,
  parseAccountDetails,
  parseDashboard,
} from "./contracts";

export const isTransient = (status) =>
  status === "NETWORK" || status === 429 || (status >= 500 && status <= 599);

async function read(api, baseQuery, cacheArg, path, parse, params) {
  const auth = api.getState().auth;
  if (
    auth.status !== "verified" ||
    auth.identity.role !== "CUSTOMER" ||
    auth.identity.userId !== cacheArg.userId
  )
    return { error: apiError(401) };

  const result = await baseQuery({
    path,
    method: "GET",
    protected: true,
    replay: "safe-read",
    ...(params && { params }),
  });
  const data =
    result.meta?.status === 200 && !api.signal.aborted
      ? parse(result.data)
      : null;
  if (data) return { data };
  const status = result.error?.status ?? "INVALID_RESPONSE";

  // A rejected RTK Query refresh keeps its previous data by default. Discard it
  // on hard failures so a later retry or transient error cannot reveal it again.
  if (!isTransient(status) && status !== "CANCELLED" && !api.signal.aborted)
    api.dispatch(
      customerApi.util.updateQueryData(api.endpoint, cacheArg, (cached) =>
        "pages" in cached ? { pages: [], pageParams: [] } : { discarded: true },
      ),
    );

  return {
    error: {
      ...apiError(status),
      ...(result.meta?.retryAt && { retryAt: result.meta.retryAt }),
    },
  };
}

const customerApi = bankApi.injectEndpoints({
  endpoints: (build) => ({
    customerDashboard: build.query({
      queryFn: (arg, api, _options, baseQuery) =>
        read(api, baseQuery, arg, "/customers/me/dashboard", parseDashboard),
    }),
    customerAccounts: build.infiniteQuery({
      keepUnusedDataFor: 60,
      infiniteQueryOptions: {
        initialPageParam: 0,
        refetchCachedPages: false,
        getNextPageParam: (lastPage) =>
          lastPage?.items.length &&
          lastPage.page + 1 < lastPage.totalPages &&
          lastPage.page < 2147483647
            ? lastPage.page + 1
            : undefined,
      },
      queryFn: ({ queryArg, pageParam }, api, _options, baseQuery) => {
        const { status, accountType } = queryArg;
        return read(
          api,
          baseQuery,
          queryArg,
          "/accounts",
          (payload) => parseAccounts(payload, pageParam, queryArg),
          {
            page: pageParam,
            pageSize,
            ...(status && { status }),
            ...(accountType && { accountType }),
          },
        );
      },
    }),
    customerAccountDetails: build.query({
      queryFn: (arg, api, _options, baseQuery) =>
        isAccountId(arg.accountId)
          ? read(api, baseQuery, arg, "/accounts/" + arg.accountId, (payload) =>
              parseAccountDetails(payload, arg.accountId),
            )
          : { error: apiError("INVALID_RESPONSE") },
    }),
  }),
});

export const {
  useCustomerDashboardQuery,
  useCustomerAccountsInfiniteQuery,
  useCustomerAccountDetailsQuery,
} = customerApi;

export { customerApi };
