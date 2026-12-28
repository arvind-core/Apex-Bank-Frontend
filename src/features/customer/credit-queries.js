import { apiError } from "@/shared/http/errors";
import {
  creditFilters,
  creditReadPath,
  creditCollections,
} from "@/shared/http/credit-paths";
import { isCanonicalUuid } from "@/shared/http/paths";
import { paise } from "@/shared/http/payment-receipt";
import { bankClock } from "./history-queries";
import { customerApi, readCustomer, freshCustomerSnapshot } from "./queries";
import { parseCreditRead, parseCreditPage } from "./credit-contract";

const invalid = () => ({ error: apiError("INVALID_RESPONSE") });
const tag = (type, id) => ({ type, id });
const creditTag = ({ userId, cardId, kind, id }) =>
  tag("CustomerCredit", [userId, cardId, kind, id].join("/"));
const options = {
  keepUnusedDataFor: 0,
  providesTags: (_result, _error, arg) => [creditTag(arg)],
};
const clocked = (data, timing) => {
  if (!data) return null;
  const clock = bankClock(timing);
  return {
    ...data,
    clock: {
      ...clock,
      serverConfirmed:
        new Date(clock.server).toUTCString() === timing.serverDate,
    },
  };
};
const credit = customerApi.injectEndpoints({
  endpoints: (build) => ({
    creditOwner: build.query({
      keepUnusedDataFor: 0,
      queryFn: (arg, api, _opts, base) =>
        readCustomer(api, base, arg, "/customers/me", (data) =>
          isCanonicalUuid(data?.customerId) ? data.customerId : null,
        ),
    }),
    creditRead: build.query({
      ...options,
      queryFn: (arg, api, _opts, base) => {
        const path = creditReadPath(arg);
        if (!path || (!arg.id && creditCollections.includes(arg.kind)))
          return invalid();
        return readCustomer(api, base, arg, path, (data, timing) => {
          const value = parseCreditRead(data, arg);
          return arg.kind === "cards" ? value : clocked(value, timing);
        });
      },
    }),
    creditHistory: build.infiniteQuery({
      ...options,
      infiniteQueryOptions: {
        initialPageParam: 0,
        refetchCachedPages: false,
        getNextPageParam: (last) =>
          last.page + 1 < last.totalPages ? last.page + 1 : undefined,
      },
      queryFn: ({ queryArg: arg, pageParam }, api, _opts, base) => {
        const path = creditReadPath(arg);
        const params = { ...arg.filters, page: pageParam, pageSize: 20 };
        if (!path || arg.id || !creditFilters(arg.kind, params))
          return invalid();
        const past = pageParam
          ? credit.endpoints.creditHistory.select(arg)(api.getState()).data
              ?.pages
          : undefined;
        return readCustomer(
          api,
          base,
          arg,
          path,
          (data, timing) =>
            clocked(parseCreditPage(data, arg, params, past), timing),
          params,
        );
      },
    }),
    creditBillingEvidence: build.query({
      keepUnusedDataFor: 0,
      queryFn: async (arg, api, _opts, base) => {
        const path = creditReadPath(arg);
        if (!path || arg.kind !== "billing-cycles" || arg.id) return invalid();
        const past = [];
        for (let page = 0; page < 50; page++) {
          const params = { page, pageSize: 100 };
          const result = await readCustomer(
            api,
            base,
            arg,
            path,
            (data) => parseCreditPage(data, arg, params, past),
            params,
          );
          if (result.error) return result;
          past.push(result.data);
          if (page + 1 >= result.data.totalPages) {
            const cycles = past.flatMap((p) => p.items);
            const billed = cycles.filter(
              (c) =>
                c.statementAmount !== null && paise(c.remainingAmount) > 0n,
            );
            return { data: { cycles, billed } };
          }
        }
        return invalid();
      },
    }),
  }),
});
export const {
  useCreditReadQuery,
  useCreditHistoryInfiniteQuery,
  useCreditOwnerQuery,
} = credit;
export async function freshCredit(store, arg, signal) {
  const result = await freshCustomerSnapshot(store, "creditRead", arg, signal);
  return result.data;
}
export async function freshHistory(store, arg, signal) {
  const running = store.dispatch(
    credit.util.getRunningQueryThunk("creditHistory", arg),
  );
  if (running) await running;
  if (signal.aborted) return null;
  const result = await store.dispatch(
    credit.endpoints.creditHistory.initiate(arg, {
      subscribe: false,
      forceRefetch: true,
      refetchCachedPages: false,
    }),
  );
  return !signal.aborted &&
    result.isSuccess &&
    result.data?.pages[0]?.page === 0
    ? result.data.pages[0]
    : null;
}
export function refreshCredit(store, intent, result) {
  const { userId, cardId, operation, accountId } = intent;
  const tags = [
    tag("CustomerDashboard", userId),
    tag("CustomerPendingRequests", userId),
    tag("NotificationCount", userId),
    tag("NotificationList", userId),
  ];
  const add = (kind, id) => tags.push(creditTag({ userId, cardId, kind, id }));
  if (operation === "apply") {
    add("applications");
    if (result?.applicationId) add("applications", result.applicationId);
  } else {
    add("card");
    tags.push(creditTag({ userId, kind: "cards" }));
    if (operation === "autopay" || operation === "closure")
      add("automatic-payment-account");
    if (operation === "purchases") add("transactions");
    if (operation === "payments") add("payments");
    if (["purchases", "redeem", "closure"].includes(operation)) {
      add("rewards");
      add("rewards/history");
    }
    if (
      ["limit-requests", "closure", "payments", "redeem", "purchases"].includes(
        operation,
      )
    ) {
      const kind =
        operation === "limit-requests" ? "limit-requests" : "billing-cycles";
      add(kind);
      const cached = credit.util.selectCachedArgsForQuery(
        store.getState(),
        "creditRead",
      );
      for (const arg of cached) {
        if (
          arg.userId === userId &&
          arg.cardId === cardId &&
          arg.id &&
          (arg.kind === kind ||
            (operation === "closure" && arg.kind === "limit-requests"))
        )
          add(arg.kind, arg.id);
      }
      if (operation === "closure") add("limit-requests");
    }
    if (["payments", "settle"].includes(operation)) {
      tags.push(
        tag("CustomerAccount", userId + "/" + accountId),
        tag("CustomerAccounts", userId),
        tag("CustomerHistory", userId),
        tag("CustomerStatements", userId),
      );
    }
  }
  store.dispatch(credit.util.invalidateTags(tags));
}
