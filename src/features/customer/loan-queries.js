import { apiError } from "@/shared/http/errors";
import {
  loanProductApi,
  loanApplicationApi,
  productsApi,
  loansApi,
  isLoanRead,
} from "@/shared/http/loan-paths";
import { businessDay, instantMs } from "@/shared/http/history-paths";
import { parseAccounts } from "./contracts";
import { customerApi, readCustomer, freshCustomerSnapshot } from "./queries";
import { parseApplication, parseProduct, parseLoanPage } from "./loan-contract";
import { closureClock } from "./closure-contract";
import { bankNow } from "./history-queries";
import { activeAccount } from "./card-actions";
import { freshClosureRead } from "./closure-queries";

const invalid = () => ({ error: apiError("INVALID_RESPONSE") });
const tag = (type, id) => ({ type, id });
const loanTag = (id) => tag("CustomerLoans", id);
const options = { keepUnusedDataFor: 0 };
const paging = {
  initialPageParam: 0,
  refetchCachedPages: false,
  getNextPageParam: (last) =>
    last?.hasNext && last.page < 10000 ? last.page + 1 : undefined,
};
function clocked(value, timing, previous) {
  if (!value) return null;
  const server = Date.parse(timing.serverDate);
  const clock =
    Number.isFinite(server) &&
    new Date(server).toUTCString() === timing.serverDate
      ? closureClock(timing.serverDate, timing)
      : null;
  if (clock && previous?.clock)
    clock.server = Math.max(clock.server, bankNow(previous.clock));
  return { ...value, clock };
}
export const loanApi = customerApi.injectEndpoints({
  endpoints: (build) => ({
    loanDetail: build.query({
      ...options,
      providesTags: (_d, _e, { userId, id }) => [loanTag(userId + "/" + id)],
      queryFn: (arg, api, _opts, base) => {
        const { id, products } = arg;
        const path = products ? loanProductApi(id) : loanApplicationApi(id);
        return path
          ? readCustomer(api, base, arg, path, (data, timing) =>
              clocked(
                products ? parseProduct(data, id) : parseApplication(data, id),
                timing,
                loanApi.endpoints.loanDetail.select(arg)(api.getState()).data,
              ),
            )
          : invalid();
      },
    }),
    loanPages: build.infiniteQuery({
      ...options,
      providesTags: (_d, _e, { userId, products }) => [
        loanTag(userId + (products ? "/products" : "/applications")),
      ],
      infiniteQueryOptions: paging,
      queryFn: ({ queryArg: arg, pageParam }, api, _opts, base) => {
        const path = arg.products ? productsApi : loansApi;
        const params = { ...arg.filters, page: pageParam, pageSize: 20 };
        if (!isLoanRead({ path, params })) return invalid();
        const past = pageParam
          ? loanApi.endpoints.loanPages.select(arg)(api.getState()).data?.pages
          : [];
        if (!past || past.length !== pageParam) return invalid();
        return readCustomer(
          api,
          base,
          arg,
          path,
          (data, timing) =>
            clocked(parseLoanPage(data, arg.products, params, past), timing),
          params,
        );
      },
    }),
    loanAccounts: build.infiniteQuery({
      ...options,
      infiniteQueryOptions: paging,
      providesTags: (_d, _e, { userId }) => [tag("CustomerAccounts", userId)],
      queryFn: ({ queryArg: arg, pageParam }, api, _opts, base) =>
        readCustomer(
          api,
          base,
          arg,
          "/accounts",
          (data) => {
            const result = parseAccounts(data, pageParam, {});
            return (
              result && {
                ...result,
                hasNext: pageParam + 1 < result.totalPages,
              }
            );
          },
          { page: pageParam, pageSize: 20 },
        ),
    }),
  }),
});
export const {
  useLoanDetailQuery,
  useLoanPagesInfiniteQuery,
  useLoanAccountsInfiniteQuery,
} = loanApi;
export const freshLoan = (store, userId, id, products, signal) =>
  freshCustomerSnapshot(store, "loanDetail", { userId, id, products }, signal);
export const validUntil = (data, deadline) =>
  !!data?.clock && bankNow(data.clock) < instantMs(deadline);
export const previewCurrent = (clock, preview) =>
  !!clock && businessDay(bankNow(clock)) === preview.assumedDisbursementDate;

export async function readLoanAccount(
  store,
  userId,
  accountId,
  signal,
  destination,
) {
  const arg = { userId, accountId };
  const { data: account } = await freshCustomerSnapshot(
    store,
    "customerAccountDetails",
    arg,
    signal,
  );
  if (!account?.branch?.branchId || !activeAccount(account)) return null;
  if (destination) {
    const closure = await freshClosureRead(
      store,
      "closurePending",
      arg,
      signal,
    );
    if (!closure.verified || closure.verified.totalElements !== 0) return null;
  }
  return account;
}
export function refreshLoanReads(store, userId, applicationId, accountId) {
  const tags = [
    loanTag(userId + "/applications"),
    tag("CustomerDashboard", userId),
    tag("CustomerPendingRequests", userId),
    tag("NotificationCount", userId),
    tag("NotificationList", userId),
  ];
  if (applicationId) tags.push(loanTag(userId + "/" + applicationId));
  if (accountId)
    tags.push(
      tag("CustomerAccount", userId + "/" + accountId),
      tag("CustomerAccounts", userId),
      tag("CustomerHistory", userId),
    );
  store.dispatch(loanApi.util.invalidateTags(tags));
}
