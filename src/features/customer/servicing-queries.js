import { apiError } from "@/shared/http/errors";
import {
  servicingReadPath,
  isServicingRead,
} from "@/shared/http/servicing-paths";
import { customerApi, readCustomer, freshCustomerSnapshot } from "./queries";
import { parseServicingDetail, parseServicingPage } from "./servicing-contract";
import { closureClock } from "./closure-contract";
import { bankNow } from "./history-queries";
import { clockSample } from "./upi-operation";

const invalid = () => ({ error: apiError("INVALID_RESPONSE") });
const tag = (type, id) => ({ type, id });
const loanTag = ({ userId, id }) =>
  tag("CustomerServicing", userId + "/" + (id ?? "portfolio"));
const options = { keepUnusedDataFor: 60 };

function timed(item, timing, previous) {
  if (!item) return null;
  const stamp = Date.parse(timing.serverDate);
  const now = clockSample();
  const valid =
    Number.isFinite(stamp) &&
    new Date(stamp).toUTCString() === timing.serverDate;
  const oldest = previous?.lowerClock && bankNow(previous.lowerClock, now);
  // HTTP Date has one-second resolution. Reject a regressing time sample
  // rather than turning it into fresh evidence for a financial command.
  const clock =
    valid && (!oldest || oldest <= stamp + 2000)
      ? closureClock(timing.serverDate, timing)
      : null;
  const lowerClock = clock
    ? { ...now, server: stamp }
    : (previous?.lowerClock ?? null);
  return { ...item, clock, lowerClock };
}

const issuedApi = customerApi.injectEndpoints({
  endpoints: (build) => ({
    issuedDetail: build.query({
      ...options,
      providesTags: (_data, _err, arg) => [loanTag(arg)],
      queryFn: (arg, api, _opts, base) => {
        const path = servicingReadPath(arg.kind, arg.id, arg.emiId);
        if (
          !path ||
          !["detail", "emi", "early-closure-quote"].includes(arg.kind)
        )
          return invalid();
        const previous = issuedApi.endpoints.issuedDetail.select(arg)(
          api.getState(),
        ).data;
        return readCustomer(api, base, arg, path, (payload, time) =>
          timed(parseServicingDetail(arg.kind, payload, arg), time, previous),
        );
      },
    }),
    issuedPages: build.infiniteQuery({
      ...options,
      providesTags: (_data, _err, arg) => [loanTag(arg)],
      infiniteQueryOptions: {
        initialPageParam: 0,
        refetchCachedPages: false,
        getNextPageParam: (page) =>
          page.hasNext && page.page < 10000 ? page.page + 1 : undefined,
      },
      queryFn: ({ queryArg: arg, pageParam }, api, _opts, base) => {
        const path = servicingReadPath(arg.kind, arg.id);
        const params = { ...arg.filters, page: pageParam, pageSize: 20 };
        if (
          !path ||
          !isServicingRead(path, params) ||
          !["portfolio", "emis", "payments"].includes(arg.kind)
        )
          return invalid();
        const past = pageParam
          ? issuedApi.endpoints.issuedPages.select(arg)(api.getState()).data
              ?.pages
          : [];
        if (past?.length !== pageParam) return invalid();
        return readCustomer(
          api,
          base,
          arg,
          path,
          (payload, time) =>
            timed(parseServicingPage(arg.kind, payload, params, past), time),
          params,
        );
      },
    }),
    issuedReviewRows: build.query({
      ...options,
      providesTags: (_data, _err, arg) => [loanTag(arg)],
      queryFn: (arg, api, _opts, base) => {
        const path = servicingReadPath("emis", arg.id);
        const params = {
          status: "PENDING",
          page: arg.page,
          pageSize: arg.pageSize,
        };
        if (!path || !isServicingRead(path, params) || arg.page > 3)
          return invalid();
        return readCustomer(
          api,
          base,
          arg,
          path,
          (payload) => parseServicingPage("emis", payload, params),
          params,
        );
      },
    }),
  }),
});

export const { useIssuedDetailQuery, useIssuedPagesInfiniteQuery } = issuedApi;
export const issuedDetailArg = (userId, id, kind = "detail", emiId) => ({
  userId,
  id,
  kind,
  ...(emiId && { emiId }),
});
export const freshIssuedDetail = (store, arg, signal) =>
  freshCustomerSnapshot(store, "issuedDetail", arg, signal);

export function refreshServicing(
  store,
  { userId, id, accountId, operation, contract },
) {
  const accounts = new Set([accountId]);
  if (operation === "mandate") accounts.add(contract.emiPaymentAccountId);
  store.dispatch(
    issuedApi.util.invalidateTags([
      loanTag({ userId, id }),
      loanTag({ userId }),
      tag("CustomerDashboard", userId),
      tag("CustomerPendingRequests", userId),
      tag("NotificationCount", userId),
      tag("NotificationList", userId),
      tag("CustomerAccounts", userId),
      ...[...accounts].map((id) => tag("CustomerAccount", userId + "/" + id)),
      tag("CustomerHistory", userId),
    ]),
  );
}
