import { bankApi } from "@/shared/http/api";
import { apiError } from "@/shared/http/errors";
import {
  isClosureId,
  transferDetailPath,
  transferPath,
} from "@/shared/http/paths";
import { monotonic } from "@/shared/verification/clock";
import { closureClock } from "./closure-contract";
import {
  openStages,
  parseTransfer,
  parseTransferPage,
  transferPageSize,
  transferStatuses,
  transferVersion,
} from "./branch-transfer-contract";
import { isTransient } from "./queries";

const scopes = new WeakMap();
const names = ["transferList", "transferDetail", "transferHistory"];
const sameAccount = (left, right) =>
  left.userId === right.userId && left.accountId === right.accountId;
const tag = ({ userId, accountId }) => ({
  type: "CustomerTransfers",
  id: userId + "/" + accountId,
});

export function transferWait(signal, arg) {
  return scopes.get(signal)?.get(arg.accountId);
}

export function rememberTransferWait(signal, arg, status, retryAt) {
  if (signal.aborted || ![429, 503].includes(status) || !(retryAt > Date.now()))
    return;
  if (!scopes.has(signal)) scopes.set(signal, new Map());
  const waits = scopes.get(signal);
  if ((waits.get(arg.accountId)?.retryAt ?? 0) < retryAt)
    waits.set(arg.accountId, { ...apiError(status), retryAt });
}

function discard(dispatch, name, arg) {
  dispatch(
    transferApi.util.updateQueryData(name, arg, (cached) =>
      "pages" in cached ? { pages: [], pageParams: [] } : { discarded: true },
    ),
  );
}

function cachedFor(store, arg) {
  return names.flatMap((name) =>
    transferApi.util
      .selectCachedArgsForQuery(store.getState(), name)
      .filter((cached) => sameAccount(cached, arg))
      .map((cached) => [name, cached]),
  );
}

export async function fenceTransferReads(
  store,
  arg,
  signal,
  { clear = false } = {},
) {
  const entries = cachedFor(store, arg);
  const running = entries.flatMap(([name, cached]) => {
    const query = store.dispatch(
      transferApi.util.getRunningQueryThunk(name, cached),
    );
    if (!query) return [];
    query.abort();
    return [query];
  });
  await Promise.all(running);
  if (signal.aborted) return;
  for (const [name, cached] of entries) {
    if (clear || name !== "transferHistory")
      discard(store.dispatch, name, cached);
    else {
      // A first page may still be untagged when its in-flight read is fenced.
      void store.dispatch(
        transferApi.endpoints[name].initiate(cached, {
          forceRefetch: true,
          subscribe: false,
        }),
      );
    }
  }
}

async function read(arg, api, baseQuery, path, parse, params) {
  const auth = api.getState().auth;
  if (!isClosureId(arg.accountId) || !path)
    return { error: apiError("INVALID_RESPONSE") };
  const session =
    auth.status === "verified" &&
    auth.identity.role === "CUSTOMER" &&
    auth.identity.userId === arg.userId &&
    api.extra.session.verifiedWorkSignal(auth.identity);
  if (!session) return { error: apiError(401) };
  const wait = transferWait(session, arg);
  if (wait?.retryAt > Date.now()) return { error: wait };

  const started = { mono: monotonic(), wall: Date.now() };
  const result = await baseQuery({
    path,
    method: "GET",
    protected: true,
    replay: "safe-read",
    ...(params && { params }),
  });
  if (session.aborted || api.signal.aborted)
    return { error: apiError("CANCELLED") };
  const data = result.meta?.status === 200 && parse(result.data);
  if (data)
    return {
      data: { ...data, clock: closureClock(result.meta.serverDate, started) },
    };

  const status = result.error?.status ?? "INVALID_RESPONSE";
  const code = result.error?.code;
  rememberTransferWait(session, arg, status, result.meta?.retryAt);
  if ([401, 403].includes(status) || code === "ACCOUNT_NOT_FOUND") {
    for (const [name, cached] of cachedFor(api, arg))
      discard(api.dispatch, name, cached);
  } else if (!isTransient(status) && status !== "CANCELLED") {
    discard(api.dispatch, api.endpoint, arg);
  }
  return {
    error: {
      ...apiError(status, { code }),
      ...(result.meta?.retryAt && { retryAt: result.meta.retryAt }),
    },
  };
}

const historyRow = ({
  reason: _reason,
  rejectionReason: _rejectionReason,
  ...row
}) => row;

function list(arg, page, size, api, baseQuery) {
  if (arg.status && !transferStatuses.includes(arg.status))
    return { error: apiError("INVALID_RESPONSE") };
  return read(
    arg,
    api,
    baseQuery,
    transferPath,
    (payload) => {
      const data = parseTransferPage(payload, arg, page, size, size === 1);
      return data && { ...data, items: data.items.map(historyRow) };
    },
    {
      accountId: arg.accountId,
      ...(arg.status && { status: arg.status }),
      page,
      pageSize: size,
      sort: "createdAt,desc",
    },
  );
}

export const transferApi = bankApi.injectEndpoints({
  endpoints: (build) => ({
    transferList: build.query({
      providesTags: (_data, _error, arg) => [tag(arg)],
      queryFn: (arg, api, _options, baseQuery) =>
        list(arg, 0, arg.status ? 1 : transferPageSize, api, baseQuery),
    }),
    transferDetail: build.query({
      providesTags: (_data, _error, arg) => [tag(arg)],
      keepUnusedDataFor: 15,
      queryFn: (arg, api, _options, baseQuery) =>
        read(arg, api, baseQuery, transferDetailPath(arg.requestId), (data) =>
          parseTransfer(data, arg),
        ),
    }),
    transferHistory: build.infiniteQuery({
      providesTags: (_data, _error, arg) => [tag(arg)],
      infiniteQueryOptions: {
        initialPageParam: 0,
        refetchCachedPages: false,
        getNextPageParam: (last, pages) => {
          if (
            !last.items.length ||
            last.page >= 10_000 ||
            last.page + 1 >= last.totalPages
          )
            return;
          const previous = new Set(
            pages
              .slice(0, -1)
              .flatMap(({ items }) => items.map(({ requestId }) => requestId)),
          );
          if (last.items.some(({ requestId }) => !previous.has(requestId)))
            return last.page + 1;
        },
      },
      queryFn: ({ queryArg, pageParam }, api, _options, baseQuery) =>
        list(queryArg, pageParam, transferPageSize, api, baseQuery),
    }),
  }),
});

export async function freshTransferEvidence(readFresh, arg) {
  const reads = () =>
    Promise.all([
      readFresh("transferList", arg),
      ...openStages.map((status) =>
        readFresh("transferList", { ...arg, status }),
      ),
    ]);
  for (let attempt = 0; attempt < 2; attempt++) {
    const results = await reads();
    const errors = results.flatMap(({ error }) => (error ? [error] : []));
    const error =
      errors.find(
        ({ status, code }) =>
          [401, 403].includes(status) || code === "ACCOUNT_NOT_FOUND",
      ) ?? errors[0];
    if (error || results.some((result) => !result.data))
      return { error: error ?? apiError("INVALID_RESPONSE") };
    const [latest, ...states] = results.map(({ data }) => data);
    const candidates = states.flatMap(({ items }) => items);
    const current = candidates[0];
    const fromLatest = latest.items.find((row) =>
      openStages.includes(row.status),
    );
    if (
      candidates.length <= 1 &&
      transferVersion(current) === transferVersion(fromLatest) &&
      (!current || current.requestId === latest.items[0]?.requestId)
    )
      return { latest, current, clock: latest.clock, results };
  }
  return { error: apiError("INVALID_RESPONSE"), conflict: true };
}
