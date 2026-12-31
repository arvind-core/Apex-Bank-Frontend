import { apiError } from "@/shared/http/errors";
import {
  transactions,
  statements,
  transactionApiPath,
  accountHistoryApiPath,
  statementApiPath,
  historyFilters,
  statementFilters,
  sorts,
} from "@/shared/http/history-paths";
import { customerApi, readCustomer } from "./queries";
import { closureClock } from "./closure-contract";
import {
  combinePages,
  parseHistoryPage,
  parseStatementPage,
  parseStatement,
  parseTransaction,
} from "./history-contract";
import { clockSample } from "./upi-operation";

export function bankClock({ serverDate }) {
  const now = clockSample();
  const server = Date.parse(serverDate);
  return {
    ...now,
    server:
      Number.isFinite(server) && new Date(server).toUTCString() === serverDate
        ? server
        : now.wall,
  };
}
export function bankNow(clock, now = clockSample()) {
  return (
    clock.server + Math.max(0, now.wall - clock.wall, now.mono - clock.mono)
  );
}
function statementClock(time) {
  // Account for the response transit and the HTTP Date's second precision.
  return closureClock(time.serverDate, time);
}
const invalid = () => ({ error: apiError("INVALID_RESPONSE") });
const tag =
  (type) =>
  (_result, _error, { userId }) => [{ type, id: userId }];
function list(build, statement) {
  const limit = statement ? 1000 : 2147483647;
  return build.infiniteQuery({
    keepUnusedDataFor: 0,
    providesTags: tag(statement ? "CustomerStatements" : "CustomerHistory"),
    infiniteQueryOptions: {
      initialPageParam: 0,
      refetchCachedPages: false,
      getNextPageParam: (last) =>
        last.page < limit && last.page + 1 < last.totalPages
          ? last.page + 1
          : undefined,
    },
    queryFn: ({ queryArg: arg, pageParam }, api, _options, baseQuery) => {
      const { scope, filters } = arg;
      const path = statement
        ? statements
        : scope
          ? accountHistoryApiPath(scope)
          : transactions;
      const params = { ...filters, page: pageParam, pageSize: 20 };
      if (
        !path ||
        (scope && (statement || "accountId" in params)) ||
        !(statement ? statementFilters : historyFilters).safeParse(params)
          .success
      )
        return invalid();
      const pages = pageParam
        ? customerApi.endpoints[api.endpoint].select(arg)(api.getState()).data
            ?.pages
        : undefined;
      return readCustomer(
        api,
        baseQuery,
        arg,
        path,
        (payload, time) => {
          const previous = pages?.at(-1);
          const page = statement
            ? parseStatementPage(payload, params, previous)
            : parseHistoryPage(payload, params, scope, previous);
          if (!page || (pages && !combinePages([...pages, page]))) return null;
          return statement ? { ...page, clock: statementClock(time) } : page;
        },
        params,
      );
    },
  });
}
const historyApi = customerApi.injectEndpoints({
  endpoints: (build) => ({
    customerHistory: list(build, false),
    customerStatements: list(build, true),
    customerTransaction: build.query({
      keepUnusedDataFor: 0,
      providesTags: tag("CustomerHistory"),
      queryFn: (arg, api, _options, baseQuery) => {
        const path = transactionApiPath(arg.reference);
        return path
          ? readCustomer(api, baseQuery, arg, path, (payload) =>
              parseTransaction(payload, arg.reference),
            )
          : invalid();
      },
    }),
    customerStatement: build.query({
      keepUnusedDataFor: 0,
      providesTags: tag("CustomerStatements"),
      queryFn: (arg, api, _options, baseQuery) => {
        const path = statementApiPath(arg.id);
        return path
          ? readCustomer(api, baseQuery, arg, path, (payload, time) => {
              const item = parseStatement(payload, arg.id);
              return item ? { ...item, clock: statementClock(time) } : null;
            })
          : invalid();
      },
    }),
    customerStatementStatus: build.query({
      keepUnusedDataFor: 0,
      providesTags: tag("CustomerStatements"),
      queryFn: (arg, api, _options, baseQuery) => {
        const params = {
          status: arg.status,
          page: 0,
          pageSize: 1,
          sort: sorts[0],
        };
        if (!statementFilters.safeParse(params).success || !arg.status)
          return invalid();
        return readCustomer(
          api,
          baseQuery,
          arg,
          statements,
          (payload, time) => {
            const page = parseStatementPage(payload, params);
            return page ? { ...page, clock: statementClock(time) } : null;
          },
          params,
        );
      },
    }),
  }),
});
export const {
  useCustomerHistoryInfiniteQuery,
  useCustomerStatementsInfiniteQuery,
  useCustomerTransactionQuery,
  useCustomerStatementQuery,
  useCustomerStatementStatusQuery,
} = historyApi;
