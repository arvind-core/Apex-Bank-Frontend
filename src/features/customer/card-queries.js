import { apiError } from "@/shared/http/errors";
import {
  cardHistoryFilters,
  cardTransactionsApi,
  debitCardApi,
  debitCardsApi,
  pendingCardsApi,
} from "@/shared/http/card-paths";
import { bankClock } from "./history-queries";
import { customerApi, readCustomer } from "./queries";
import { parseCardDetail, parseCardPage, parseCards } from "./card-contract";

const invalid = () => ({ error: apiError("INVALID_RESPONSE") });
const tag = (type, id) => ({ type, id });
const scoped = ({ userId, cardId }) => userId + "/" + cardId;
function pages(build, pending) {
  return build.infiniteQuery({
    keepUnusedDataFor: 0,
    providesTags: (_result, _error, arg) => [
      pending
        ? tag("CustomerCardLimits", arg.userId)
        : tag("CustomerCardHistory", scoped(arg)),
    ],
    infiniteQueryOptions: {
      initialPageParam: 0,
      refetchCachedPages: false,
      getNextPageParam: (last) =>
        last.page < (pending ? 1000 : 2147483647) &&
        last.page + 1 < last.totalPages
          ? last.page + 1
          : undefined,
    },
    queryFn: ({ queryArg: arg, pageParam }, api, _options, baseQuery) => {
      const path = pending ? pendingCardsApi : cardTransactionsApi(arg.cardId);
      const params = pending
        ? {
            requestType: "DEBIT_CARD_LIMIT",
            status: "PENDING",
            page: pageParam,
            pageSize: 20,
          }
        : { ...arg.filters, page: pageParam, pageSize: 20 };
      if (!path || (!pending && !cardHistoryFilters.safeParse(params).success))
        return invalid();
      const previous = pageParam
        ? customerApi.endpoints[api.endpoint].select(arg)(api.getState()).data
            ?.pages
        : undefined;
      return readCustomer(
        api,
        baseQuery,
        arg,
        path,
        (data) => parseCardPage(data, params, previous, pending),
        params,
      );
    },
  });
}
const cards = customerApi.injectEndpoints({
  endpoints: (build) => ({
    customerCards: build.query({
      keepUnusedDataFor: 0,
      providesTags: (_result, _error, { userId }) => [
        tag("CustomerCards", userId),
      ],
      queryFn: (arg, api, _options, base) =>
        readCustomer(api, base, arg, debitCardsApi, parseCards),
    }),
    customerCard: build.query({
      keepUnusedDataFor: 0,
      providesTags: (result, _error, arg) => [
        tag("CustomerCard", scoped(arg)),
        ...(result?.accountId
          ? [tag("CustomerAccount", arg.userId + "/" + result.accountId)]
          : []),
      ],
      queryFn: (arg, api, _options, base) => {
        const path = debitCardApi(arg.cardId);
        return path
          ? readCustomer(api, base, arg, path, (data, timing) => {
              const card = parseCardDetail(data, arg.cardId);
              return card && { ...card, clock: bankClock(timing) };
            })
          : invalid();
      },
    }),
    customerCardTransactions: pages(build, false),
    customerCardLimits: pages(build, true),
  }),
});

export const {
  useCustomerCardsQuery,
  useCustomerCardQuery,
  useCustomerCardTransactionsInfiniteQuery,
  useCustomerCardLimitsInfiniteQuery,
} = cards;

export function refreshCardReads(store, intent, result) {
  const { userId, cardId, accountId, operation } = intent;
  const tags = [
    tag("CustomerCards", userId),
    tag("CustomerDashboard", userId),
    tag("CustomerPendingRequests", userId),
    tag("NotificationCount", userId),
    tag("NotificationList", userId),
  ];
  if (cardId) tags.push(tag("CustomerCard", scoped(intent)));
  if (result?.cardId)
    tags.push(tag("CustomerCard", scoped({ userId, cardId: result.cardId })));
  if (["block", "replacement", "limit-requests"].includes(operation))
    tags.push(tag("CustomerCardLimits", userId));
  if (["issue", "replacement", "purchases"].includes(operation))
    tags.push(
      tag("CustomerAccount", userId + "/" + accountId),
      tag("CustomerAccounts", userId),
    );
  if (operation === "purchases")
    tags.push(
      tag("CustomerCardHistory", scoped(intent)),
      tag("CustomerHistory", userId),
    );
  store.dispatch(customerApi.util.invalidateTags(tags));
}
