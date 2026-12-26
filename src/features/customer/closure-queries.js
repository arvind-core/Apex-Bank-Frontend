import { bankApi } from "@/shared/http/api";
import { apiError } from "@/shared/http/errors";
import {
  closureDetailPath,
  closurePath,
  isClosureId,
} from "@/shared/http/paths";
import { monotonic } from "@/shared/verification/clock";
import {
  closureClock,
  closureStatuses,
  historyPageSize,
  parseClosure,
  parseClosurePage,
} from "./closure-contract";
import { isTransient } from "./queries";

const waitsBySession = new WeakMap();
const removedBySession = new WeakMap();
const endpoints = ["closurePending", "closureHistory", "closureDetail"];
const scopeKey = ({ userId, accountId }) => userId + "/" + accountId;
const accountTag = (arg) => ({ type: "CustomerClosures", id: scopeKey(arg) });
const requestTag = (arg) => ({
  type: "CustomerClosure",
  id: scopeKey(arg) + "/" + arg.requestId,
});

function sessionMap(registry, signal) {
  if (!registry.has(signal)) registry.set(signal, new Map());
  return registry.get(signal);
}

export function closureWait(signal, arg) {
  return waitsBySession.get(signal)?.get(scopeKey(arg));
}

export function rememberClosureWait(signal, arg, result) {
  if (
    !signal ||
    signal.aborted ||
    ![429, 503].includes(result.error?.status) ||
    !(result.meta?.retryAt > Date.now())
  )
    return;
  const previous = closureWait(signal, arg);
  if (previous?.retryAt >= result.meta.retryAt) return;
  sessionMap(waitsBySession, signal).set(scopeKey(arg), {
    ...apiError(result.error.status, { code: result.error.code }),
    retryAt: result.meta.retryAt,
  });
}

const missing = () => apiError(404, { code: "CLOSURE_REQUEST_NOT_FOUND" });
const wasRemoved = (signal, arg) =>
  removedBySession.get(signal)?.get(requestTag(arg).id);
export const closureWasRemoved = (signal, arg) =>
  Boolean(wasRemoved(signal, arg));
const visibleData = (data) => data && !data.discarded;

function discard(dispatch, name, arg) {
  dispatch(
    closureApi.util.updateQueryData(name, arg, (cached) =>
      "pages" in cached ? { pages: [], pageParams: [] } : { discarded: true },
    ),
  );
}

export function discardClosureReads(store, arg) {
  for (const name of endpoints) {
    for (const cached of closureApi.util.selectCachedArgsForQuery(
      store.getState(),
      name,
    )) {
      if (scopeKey(cached) !== scopeKey(arg)) continue;
      store
        .dispatch(closureApi.util.getRunningQueryThunk(name, cached))
        ?.abort();
      discard(store.dispatch, name, cached);
    }
  }
}

async function read(arg, api, baseQuery, path, parse, params) {
  const auth = api.getState().auth;
  if (!isClosureId(arg.accountId) || !path)
    return { error: apiError("INVALID_RESPONSE") };
  if (
    auth.status !== "verified" ||
    auth.identity.role !== "CUSTOMER" ||
    auth.identity.userId !== arg.userId
  )
    return { error: apiError(401) };

  const session = api.extra.session.verifiedWorkSignal(auth.identity);
  if (!session) return { error: apiError(401) };
  if (arg.requestId && wasRemoved(session, arg)) return { error: missing() };
  const wait = closureWait(session, arg);
  if (wait?.retryAt > Date.now()) return { error: wait };

  const started = { mono: monotonic(), wall: Date.now() };
  const result = await baseQuery({
    path,
    method: "GET",
    protected: true,
    replay: "safe-read",
    ...(params && { params }),
  });
  if (api.signal.aborted || session.aborted)
    return { error: apiError("CANCELLED") };
  rememberClosureWait(session, arg, result);
  const data = result.meta?.status === 200 ? parse(result.data) : null;
  if (data) {
    const clock = closureClock(result.meta.serverDate, started);
    // A confirmed deletion cannot become visible again from a late snapshot.
    if (
      data.items?.some((row) =>
        wasRemoved(session, { ...arg, requestId: row.requestId }),
      )
    ) {
      discard(api.dispatch, api.endpoint, arg);
      return { error: apiError("INVALID_RESPONSE") };
    }
    if (arg.requestId && wasRemoved(session, arg)) return { error: missing() };
    return { data: { ...data, clock } };
  }

  const status = result.error?.status ?? "INVALID_RESPONSE";
  if (!isTransient(status) && status !== "CANCELLED") {
    discard(api.dispatch, api.endpoint, arg);
    if (
      [401, 403].includes(status) ||
      result.error?.code === "ACCOUNT_NOT_FOUND"
    ) {
      for (const name of endpoints)
        for (const cached of closureApi.util.selectCachedArgsForQuery(
          api.getState(),
          name,
        ))
          if (scopeKey(cached) === scopeKey(arg))
            discard(api.dispatch, name, cached);
    }
  }
  return {
    error: {
      ...apiError(status, { code: result.error?.code }),
      ...(result.meta?.retryAt && { retryAt: result.meta.retryAt }),
    },
  };
}

function list(arg, api, baseQuery, page, size, singleton) {
  const status = singleton ? "PENDING" : arg.status;
  if (status && !closureStatuses.includes(status))
    return { error: apiError("INVALID_RESPONSE") };
  return read(
    arg,
    api,
    baseQuery,
    closurePath,
    (payload) =>
      parseClosurePage(payload, { ...arg, status }, page, size, singleton),
    {
      accountId: arg.accountId,
      ...(status && { status }),
      page,
      pageSize: size,
    },
  );
}

export const closureApi = bankApi.injectEndpoints({
  endpoints: (build) => ({
    closurePending: build.query({
      providesTags: (_result, _error, arg) => [accountTag(arg)],
      queryFn: (arg, api, _options, baseQuery) =>
        list(arg, api, baseQuery, 0, 1, true),
    }),
    closureHistory: build.infiniteQuery({
      providesTags: (_result, _error, arg) => [accountTag(arg)],
      infiniteQueryOptions: {
        initialPageParam: 0,
        refetchCachedPages: false,
        getNextPageParam: (last, pages) => {
          if (
            !last?.items.length ||
            last.page + 1 >= last.totalPages ||
            last.page >= 2147483647
          )
            return;
          const earlier = new Set(
            pages
              .slice(0, -1)
              .flatMap((page) => page.items.map((row) => row.requestId)),
          );
          if (last.items.some((row) => !earlier.has(row.requestId)))
            return last.page + 1;
        },
      },
      queryFn: ({ queryArg, pageParam }, api, _options, baseQuery) =>
        list(queryArg, api, baseQuery, pageParam, historyPageSize, false),
    }),
    closureDetail: build.query({
      providesTags: (_result, _error, arg) => [
        accountTag(arg),
        requestTag(arg),
      ],
      keepUnusedDataFor: 15,
      queryFn: (arg, api, _options, baseQuery) =>
        read(arg, api, baseQuery, closureDetailPath(arg.requestId), (payload) =>
          parseClosure(payload, arg, true),
        ),
    }),
  }),
});

export const {
  useClosurePendingQuery,
  useClosureHistoryInfiniteQuery,
  useClosureDetailQuery,
} = closureApi;

export function currentClosureRead(store, name, arg) {
  const query = closureApi.endpoints[name].select(arg)(store.getState());
  return {
    ...query,
    verified: query.isSuccess && visibleData(query.data) ? query.data : null,
  };
}

export async function freshClosureRead(store, name, arg, signal) {
  const running = store.dispatch(
    closureApi.util.getRunningQueryThunk(name, arg),
  );
  if (running) await running;
  if (signal.aborted) return {};
  const endpoint = closureApi.endpoints[name];
  const subscription = store.dispatch(
    endpoint.initiate(arg, { forceRefetch: true }),
  );
  try {
    const result = await subscription;
    if (signal.aborted) return {};
    const newer = store.dispatch(
      closureApi.util.getRunningQueryThunk(name, arg),
    );
    if (newer) await newer;
    const latest = currentClosureRead(store, name, arg);
    if (
      signal.aborted ||
      latest.isLoading ||
      latest.requestId !== (newer?.requestId ?? result.requestId)
    )
      return {};
    return latest;
  } finally {
    subscription.unsubscribe();
  }
}

export async function refreshClosureReads(
  store,
  signal,
  arg,
  { removed } = {},
) {
  if (signal.aborted) return;
  const { dispatch, getState } = store;
  if (removed) {
    sessionMap(removedBySession, signal).set(
      requestTag({ ...arg, requestId: removed }).id,
      true,
    );
  }
  const tags = [accountTag(arg)];
  if (arg.requestId) tags.push(requestTag(arg));
  const tagged = new Set(
    closureApi.util
      .selectInvalidatedBy(getState(), tags)
      .map(({ queryCacheKey }) => queryCacheKey),
  );
  const aborted = [];
  const untagged = [];
  for (const name of endpoints) {
    for (const cached of closureApi.util.selectCachedArgsForQuery(
      getState(),
      name,
    )) {
      if (scopeKey(cached) !== scopeKey(arg)) continue;
      const running = dispatch(
        closureApi.util.getRunningQueryThunk(name, cached),
      );
      if (running) {
        running.abort();
        aborted.push(running);
        if (!tagged.has(running.queryCacheKey)) untagged.push([name, cached]);
      }
      if (removed) {
        if (name === "closureDetail" && cached.requestId !== removed) continue;
        discard(dispatch, name, cached);
      }
    }
  }
  await Promise.all(aborted);
  if (signal.aborted) return;
  dispatch(closureApi.util.invalidateTags(tags));
  for (const [name, cached] of untagged) {
    if (cached.requestId && wasRemoved(signal, cached)) continue;
    if (!currentClosureRead(store, name, cached).isUninitialized)
      void freshClosureRead(store, name, cached, signal);
  }
}
