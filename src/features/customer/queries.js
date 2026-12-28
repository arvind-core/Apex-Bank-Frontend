import { isSelfService } from "@/shared/http/self-service";
import { isLoanApi } from "@/shared/http/loan-paths";
import { isCardApi } from "@/shared/http/card-paths";
import { isHistoryApi } from "@/shared/http/history-paths";
import { bankApi } from "@/shared/http/api";
import { apiError } from "@/shared/http/errors";
import { isAccountId } from "@/shared/navigation/customer-paths";
import { monotonic } from "@/shared/verification/clock";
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
const readWaits = new WeakMap();
const cachedError = (getState, endpoint, arg) =>
  customerApi.endpoints[endpoint].select(arg)(getState()).error;
const coolingDown = (error) => error?.retryAt > Date.now();

export async function readCustomer(
  api,
  baseQuery,
  cacheArg,
  path,
  parse,
  params,
) {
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

  const scoped =
    isSelfService(path) ||
    isHistoryApi(path) ||
    isLoanApi(path) ||
    isCardApi(path) ||
    [
      "customerInstructions",
      "customerInstruction",
      "customerUpis",
      "customerBeneficiaries",
      "customerBeneficiary",
      "customerAccounts",
      "customerAccountDetails",
      "customerDashboard",
    ].includes(api.endpoint);
  let waits, signal;
  if (scoped) {
    signal = api.extra.session.verifiedWorkSignal(auth.identity);
    if (!signal || signal.aborted || api.signal.aborted)
      return { error: apiError("CANCELLED") };
    if (!readWaits.has(signal)) readWaits.set(signal, new Map());
    waits = readWaits.get(signal);
    const wait = waits.get(path);
    if (wait?.retryMono > monotonic())
      return {
        error: {
          ...wait,
          retryAt: Math.max(
            wait.retryAt,
            Date.now() + Math.ceil(wait.retryMono - monotonic()),
          ),
        },
      };
    if (coolingDown(wait)) return { error: wait };
    waits.delete(path);
  }

  const started = { wall: Date.now(), mono: monotonic() };
  const result = await baseQuery({
    path,
    method: "GET",
    protected: true,
    replay: "safe-read",
    ...(params && { params }),
  });
  if (signal && (signal.aborted || api.signal.aborted))
    return { error: apiError("CANCELLED") };
  let data =
    result.meta?.status === 200 && !api.signal.aborted
      ? parse(result.data, { ...started, serverDate: result.meta.serverDate })
      : null;
  if (data) {
    if (
      [
        "customerAccountDetails",
        "customerBeneficiaries",
        "customerBeneficiary",
      ].includes(api.endpoint)
    ) {
      const serverDate = result.meta.serverDate;
      const server =
        typeof serverDate === "string" ? Date.parse(serverDate) : NaN;
      const wall = Date.now();
      const serverConfirmed =
        Number.isFinite(server) &&
        new Date(server).toUTCString() === serverDate;
      const serverTime = serverConfirmed ? server : wall;
      if (
        api.endpoint !== "customerAccountDetails" &&
        (data.items ?? [data]).some(
          (item) =>
            item.status === "USABLE" &&
            Date.parse(item.usableAt) > serverTime + 999,
        )
      )
        data = null;
      if (data)
        data.lifecycleClock = {
          server: serverTime,
          ...(api.endpoint === "customerAccountDetails" && { serverConfirmed }),
          wall,
          mono: monotonic(),
        };
    }
    if (data) return { data };
  }
  const status = result.error?.status ?? "INVALID_RESPONSE";

  // A rejected RTK Query refresh keeps its previous data by default. Discard it
  // on hard failures so a later retry or transient error cannot reveal it again.
  const laterServicingPage =
    api.endpoint === "issuedPages" &&
    params?.page > 0 &&
    (status === "INVALID_RESPONSE" || status === 400);
  if (
    !laterServicingPage &&
    !isTransient(status) &&
    status !== "CANCELLED" &&
    !api.signal.aborted
  )
    api.dispatch(
      customerApi.util.updateQueryData(api.endpoint, cacheArg, (cached) =>
        "pages" in cached ? { pages: [], pageParams: [] } : { discarded: true },
      ),
    );

  const retryAt = result.meta?.retryAt;
  const scopedWait =
    scoped &&
    [429, 503].includes(status) &&
    Number.isSafeInteger(retryAt) &&
    retryAt > Date.now();
  const error = {
    ...apiError(
      status,
      isLoanApi(path) ||
        ["customerInstructions", "customerInstruction"].includes(api.endpoint)
        ? { code: result.error?.code }
        : undefined,
    ),
    ...((scoped ? scopedWait : retryAt) && { retryAt }),
  };
  if (scopedWait) {
    const previous = waits.get(path);
    if (previous?.retryAt > error.retryAt) return { error: previous };
    waits.set(
      path,
      isHistoryApi(path) || isLoanApi(path) || isCardApi(path)
        ? { ...error, retryMono: monotonic() + retryAt - Date.now() }
        : error,
    );
  }
  return { error };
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
        readCustomer(
          api,
          baseQuery,
          arg,
          "/customers/me/dashboard",
          (data, timing) => {
            const snapshot = parseDashboard(data);
            if (!snapshot) return null;
            const date = Date.parse(timing.serverDate);
            if (
              !Number.isFinite(date) ||
              new Date(date).toUTCString() !== timing.serverDate
            )
              return snapshot;
            return {
              ...snapshot,
              clock: {
                server: date + 999,
                wall: timing.wall,
                mono: timing.mono,
                confirmed: true,
              },
            };
          },
        ),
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
        return readCustomer(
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
          ? readCustomer(
              api,
              baseQuery,
              arg,
              "/accounts/" + arg.accountId,
              (payload) => parseAccountDetails(payload, arg.accountId),
            )
          : { error: apiError("INVALID_RESPONSE") },
    }),
    customerAccountTypes: build.query({
      providesTags: byCustomer("AccountTypes"),
      keepUnusedDataFor: Infinity,
      queryFn: (arg, api, _options, baseQuery) =>
        readCustomer(api, baseQuery, arg, "/account-types", parseOpeningTypes),
    }),
    customerOpeningBranches: build.query({
      providesTags: byCustomer("OpeningBranches"),
      keepUnusedDataFor: Infinity,
      queryFn: (arg, api, _options, baseQuery) =>
        readCustomer(api, baseQuery, arg, "/branches", parseOpeningBranches, {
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

export function lifecycleDetailRead(store, arg) {
  return customerApi.endpoints.customerAccountDetails.select(arg)(
    store.getState(),
  );
}

export function currentLifecycleDetail(store, arg) {
  const current = lifecycleDetailRead(store, arg);
  return current.isSuccess && current.data?.accountId === arg.accountId
    ? current.data
    : null;
}

export async function freshCustomerSnapshot(
  store,
  name,
  arg,
  signal,
  join = false,
) {
  const pending = store.dispatch(
    customerApi.util.getRunningQueryThunk(name, arg),
  );
  // A review requires a read started after the customer chose to proceed.
  // After invalidation, a newly started detail read can already be underway.
  if (pending && !join) await pending;
  if (signal.aborted) return {};
  let result = await freshCustomerRead(store, name, arg);
  if (signal.aborted) return {};
  // Delayed tag invalidation can replace the joined read as it settles.
  // Follow that refetch only for post-refresh checks, never for a preflight.
  if (join) {
    const newer = store.dispatch(
      customerApi.util.getRunningQueryThunk(name, arg),
    );
    if (newer && newer.requestId !== result.requestId) result = await newer;
  }
  const current = customerApi.endpoints[name].select(arg)(store.getState());
  if (
    signal.aborted ||
    result.requestId !== current.requestId ||
    current.isLoading
  )
    return {};
  return result.isSuccess && !result.data?.discarded
    ? { data: result.data, requestId: result.requestId }
    : { error: result.error };
}

export async function readLifecycleDetails(
  store,
  arg,
  signal,
  afterRefresh = false,
) {
  const result = await freshCustomerSnapshot(
    store,
    "customerAccountDetails",
    arg,
    signal,
    afterRefresh,
  );
  return result.data?.accountId === arg.accountId
    ? { account: result.data, requestId: result.requestId }
    : { error: result.error };
}

export function refreshCustomerReads(
  store,
  userId,
  {
    accountId,
    financial = false,
    accountIds = accountId ? [accountId] : [],
    branches,
    upiWrite = false,
    lifecycleExpirySignal,
    paymentSignal,
  } = {},
) {
  const { dispatch, getState } = store;
  const targets = [
    ["customerDashboard", tag("CustomerDashboard", userId)],
    ...[
      "customerPending",
      "pendingAccount",
      "notifications",
      "notification",
      "unreadCount",
    ]
      .filter((name) => customerApi.endpoints[name])
      .map((name) => [
        name,
        tag(
          {
            customerPending: "CustomerPendingRequests",
            pendingAccount: "CustomerPendingRequests",
            notifications: "NotificationList",
            notification: "NotificationDetail",
            unreadCount: "NotificationCount",
          }[name],
          userId,
        ),
      ]),
    ["customerAccounts", tag("CustomerAccounts", userId)],
  ];
  if ((financial || paymentSignal) && customerApi.endpoints.customerHistory)
    targets.push(
      ["customerHistory", tag("CustomerHistory", userId)],
      ["customerTransaction", tag("CustomerHistory", userId)],
    );
  if (customerApi.endpoints.customerCards)
    targets.push(
      ["customerCards", tag("CustomerCards", userId)],
      ["customerCardLimits", tag("CustomerCardLimits", userId)],
    );
  if (!paymentSignal && customerApi.endpoints.customerInstructions)
    targets.push(
      ["customerInstructions", tag("CustomerInstructions", userId)],
      ["customerInstruction", tag("CustomerInstructions", userId)],
    );
  if (
    !paymentSignal &&
    customerApi.endpoints.customerUpis &&
    !coolingDown(cachedError(getState, "customerUpis", { userId }))
  )
    targets.push(["customerUpis", tag("CustomerUpis", userId)]);
  // Preserve an outstanding server wait period across route changes.
  if (
    !paymentSignal &&
    !upiWrite &&
    !coolingDown(cachedError(getState, "customerAccountTypes", { userId }))
  )
    targets.push(["customerAccountTypes", tag("AccountTypes", userId)]);
  if (
    branches &&
    !coolingDown(cachedError(getState, "customerOpeningBranches", { userId }))
  )
    targets.push(["customerOpeningBranches", tag("OpeningBranches", userId)]);
  for (const id of accountIds)
    targets.push([
      "customerAccountDetails",
      detailTag({ userId, accountId: id }),
    ]);
  const pageSignal = paymentSignal ?? lifecycleExpirySignal;
  const tags = targets.flatMap(([endpoint, target]) =>
    pageSignal && endpoint === "customerAccounts" ? [] : [target],
  );
  const tagged = new Set(
    customerApi.util
      .selectInvalidatedBy(getState(), tags)
      .map(({ queryCacheKey }) => queryCacheKey),
  );
  const aborted = [];
  const pageReads = [];
  for (const endpoint of new Set(targets.map(([name]) => name))) {
    const args = customerApi.util.selectCachedArgsForQuery(
      getState(),
      endpoint,
    );
    for (const arg of args) {
      if (
        arg.userId !== userId ||
        (endpoint === "customerAccountDetails" &&
          !upiWrite &&
          !accountIds.includes(arg.accountId))
      )
        continue;
      // A pre-opening response can otherwise fulfill before its invalidation.
      const pending = dispatch(
        customerApi.util.getRunningQueryThunk(endpoint, arg),
      );
      if (pageSignal && endpoint === "customerAccounts") {
        const query = customerApi.endpoints.customerAccounts;
        const refreshPages = () => {
          if (
            pageSignal.aborted ||
            query.select(arg)(getState()).isUninitialized
          )
            return;
          return dispatch(
            query.initiate(arg, {
              forceRefetch: true,
              subscribe: false,
              refetchCachedPages: true,
            }),
          );
        };
        if (pending) {
          pending.abort();
          aborted.push(pending);
        }
        const refreshed = pending ? pending.then(refreshPages) : refreshPages();
        if (paymentSignal) pageReads.push(refreshed);
        continue;
      }
      if (!pending) continue;
      pending.abort();
      aborted.push(pending);
      // An initial request has no provided tags until it settles.
      if (
        endpoint !== "customerOpeningBranches" &&
        (!tagged.has(pending.queryCacheKey) ||
          (upiWrite &&
            endpoint === "customerAccountDetails" &&
            !accountIds.includes(arg.accountId)))
      )
        void pending.then(() => {
          const auth = getState().auth;
          if (
            auth.status === "verified" &&
            auth.identity.userId === userId &&
            !lifecycleExpirySignal?.aborted &&
            !customerApi.endpoints[endpoint].select(arg)(getState())
              .isUninitialized
          )
            void freshCustomerRead(store, endpoint, arg);
        });
    }
  }
  dispatch(customerApi.util.invalidateTags(tags));
  return paymentSignal ? Promise.all(pageReads) : Promise.all(aborted);
}

export { customerApi };
