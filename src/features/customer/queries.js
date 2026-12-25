import { bankApi } from "@/shared/http/api";
import { apiError } from "@/shared/http/errors";
import { isAccountId } from "@/shared/navigation/customer-paths";
import {
  pageSize,
  parseAccounts,
  parseAccountDetails,
  parseDashboard,
  parseOpeningBranches,
  parseOpeningTypes,
} from "./contracts";

export const isTransient = (status) =>
  status === "NETWORK" || status === 429 || (status >= 500 && status <= 599);

const openingMetadata = new Set([
  "customerAccountTypes",
  "customerOpeningBranches",
]);
const cachedError = (getState, endpoint, arg) =>
  customerApi.endpoints[endpoint].select(arg)(getState()).error;
const coolingDown = (error) => error?.retryAt > Date.now();

async function read(api, baseQuery, cacheArg, path, parse, params) {
  const auth = api.getState().auth;
  if (
    auth.status !== "verified" ||
    auth.identity.role !== "CUSTOMER" ||
    auth.identity.userId !== cacheArg.userId
  )
    return { error: apiError(401) };

  if (openingMetadata.has(api.endpoint)) {
    const error = cachedError(api.getState, api.endpoint, cacheArg);
    if (coolingDown(error)) return { error };
  }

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

const tag = (type, id) => ({ type, id });
const byCustomer =
  (type) =>
  (_result, _error, { userId }) => [tag(type, userId)];
const detailTag = ({ userId, accountId }) =>
  tag("CustomerAccount", userId + "/" + accountId);

const customerApi = bankApi.injectEndpoints({
  endpoints: (build) => ({
    customerDashboard: build.query({
      providesTags: byCustomer("CustomerDashboard"),
      queryFn: (arg, api, _options, baseQuery) =>
        read(api, baseQuery, arg, "/customers/me/dashboard", parseDashboard),
    }),
    customerAccounts: build.infiniteQuery({
      providesTags: byCustomer("CustomerAccounts"),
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
      providesTags: (_result, _error, arg) => [detailTag(arg)],
      queryFn: (arg, api, _options, baseQuery) =>
        isAccountId(arg.accountId)
          ? read(api, baseQuery, arg, "/accounts/" + arg.accountId, (payload) =>
              parseAccountDetails(payload, arg.accountId),
            )
          : { error: apiError("INVALID_RESPONSE") },
    }),
    customerAccountTypes: build.query({
      providesTags: byCustomer("AccountTypes"),
      keepUnusedDataFor: Infinity,
      queryFn: (arg, api, _options, baseQuery) =>
        read(api, baseQuery, arg, "/account-types", parseOpeningTypes),
    }),
    customerOpeningBranches: build.query({
      providesTags: byCustomer("OpeningBranches"),
      keepUnusedDataFor: Infinity,
      queryFn: (arg, api, _options, baseQuery) =>
        read(api, baseQuery, arg, "/branches", parseOpeningBranches, {
          status: "ACTIVE",
        }),
    }),
  }),
});

export const {
  useCustomerDashboardQuery,
  useCustomerAccountsInfiniteQuery,
  useCustomerAccountDetailsQuery,
  useCustomerAccountTypesQuery,
  useCustomerOpeningBranchesQuery,
} = customerApi;

export function freshCustomerRead(store, endpoint, arg) {
  const query = customerApi.endpoints[endpoint];
  const cached = query.select(arg)(store.getState());
  if (coolingDown(cached.error)) return Promise.resolve(cached);
  return store.dispatch(
    query.initiate(arg, { forceRefetch: true, subscribe: false }),
  );
}

export function refreshCustomerReads(
  store,
  userId,
  { accountId, branches } = {},
) {
  const { dispatch, getState } = store;
  const targets = [
    ["customerDashboard", tag("CustomerDashboard", userId)],
    ["customerAccounts", tag("CustomerAccounts", userId)],
  ];
  // Preserve an outstanding server wait period across route changes.
  if (!coolingDown(cachedError(getState, "customerAccountTypes", { userId })))
    targets.push(["customerAccountTypes", tag("AccountTypes", userId)]);
  if (
    branches &&
    !coolingDown(cachedError(getState, "customerOpeningBranches", { userId }))
  )
    targets.push(["customerOpeningBranches", tag("OpeningBranches", userId)]);
  if (accountId)
    targets.push(["customerAccountDetails", detailTag({ userId, accountId })]);
  const tags = targets.map(([, target]) => target);
  const tagged = new Set(
    customerApi.util
      .selectInvalidatedBy(getState(), tags)
      .map(({ queryCacheKey }) => queryCacheKey),
  );
  const aborted = [];
  for (const [endpoint] of targets) {
    const args = customerApi.util.selectCachedArgsForQuery(
      getState(),
      endpoint,
    );
    for (const arg of args) {
      if (
        arg.userId !== userId ||
        (endpoint === "customerAccountDetails" && arg.accountId !== accountId)
      )
        continue;
      // A pre-opening response can otherwise fulfill before its invalidation.
      const pending = dispatch(
        customerApi.util.getRunningQueryThunk(endpoint, arg),
      );
      if (!pending) continue;
      pending.abort();
      aborted.push(pending);
      // An initial request has no provided tags until it settles.
      if (
        endpoint !== "customerOpeningBranches" &&
        !tagged.has(pending.queryCacheKey)
      )
        void pending.then(() => {
          const auth = getState().auth;
          if (
            auth.status === "verified" &&
            auth.identity.userId === userId &&
            !customerApi.endpoints[endpoint].select(arg)(getState())
              .isUninitialized
          )
            void freshCustomerRead(store, endpoint, arg);
        });
    }
  }
  dispatch(customerApi.util.invalidateTags(tags));
  return Promise.all(aborted);
}

export { customerApi };
