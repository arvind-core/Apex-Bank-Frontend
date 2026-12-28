import { sample, deadline, live } from "@/shared/http/private-challenge";
import { refreshSelf, noticeTags } from "./self-service-queries";
import { freshCustomerSnapshot, customerApi } from "./queries";

const empty = {};
const exactErrors = {
  nickname: { 400: ["VALIDATION_FAILED", "INVALID_NICKNAME"] },
  preferences: { 400: ["PREFERENCE_NOT_EDITABLE", "VALIDATION_FAILED"] },
  photo: {
    409: ["PROFILE_PHOTO_CONFLICT"],
    404: ["PROFILE_PHOTO_NOT_FOUND"],
    413: ["PROFILE_PHOTO_TOO_LARGE"],
    415: ["UNSUPPORTED_MEDIA_TYPE", "PROFILE_PHOTO_UNSUPPORTED_MEDIA_TYPE"],
  },
  change: {
    400: ["VALIDATION_FAILED", "INVALID_PROFILE_CHANGE"],
    409: [
      "REQUEST_NOT_ALLOWED_IN_CURRENT_STATE",
      "PROFILE_CHANGE_ALREADY_PENDING",
      "PROFILE_CHANGE_NO_CHANGES",
      "BRANCH_NOT_ELIGIBLE",
      "PROFILE_CHANGE_REQUEST_ALREADY_PENDING",
    ],
    404: ["PROFILE_CHANGE_REQUEST_NOT_FOUND"],
  },
  cancel: {
    409: ["PROFILE_CHANGE_REQUEST_NOT_CANCELLABLE"],
    404: ["PROFILE_CHANGE_REQUEST_NOT_FOUND"],
  },
  mobile: {
    400: ["INVALID_MOBILE_NUMBER"],
    403: ["STRONG_AUTHENTICATION_REQUIRED"],
    409: [
      "CONCURRENT_PROFILE_CHANGE",
      "MOBILE_NUMBER_ALREADY_IN_USE",
      "SCHEDULED_PAYMENT_CONFIRMATION_REQUIRED",
    ],
  },
  link: {
    409: ["TELEGRAM_ACCOUNT_ALREADY_LINKED", "TELEGRAM_LINK_ALREADY_MATCHED"],
  },
  unlink: { 409: ["TELEGRAM_NOT_LINKED"] },
  notice: { 404: ["NOTIFICATION_NOT_FOUND"] },
};
export function createSelfService({ store, session, identity, avatar }) {
  const userId = identity.userId;
  const listeners = new Set();
  const locks = new Set();
  const pending = new Map();
  const waits = new Map();
  const timers = new Map();
  function forget(kind) {
    clearTimeout(timers.get(kind));
    timers.delete(kind);
    pending.get(kind)?.dispose?.();
    pending.delete(kind);
  }
  function retain(kind, operation, started) {
    operation.retention = deadline(started, operation.retentionMs ?? 86400000);
    pending.set(kind, operation);
    const expire = () => {
      if (pending.get(kind) !== operation) return;
      if (live(operation.retention)) {
        const remaining = Math.min(
          operation.retention.wall - Date.now(),
          operation.retention.mono - performance.now(),
        );
        timers.set(kind, setTimeout(expire, Math.min(2147483647, remaining)));
        return;
      }
      forget(kind);
      pending.set(kind, { retention: operation.retention });
      show(kind, {
        unknown: true,
        message:
          "Recovery expired. Contact support before repeating this action.",
      });
    };
    if (operation.retry) expire();
  }
  let views = empty;
  let signal, activeChange;
  function show(kind, view) {
    views = { ...views, [kind]: view };
    listeners.forEach((listener) => listener());
  }
  function connect() {
    const next = session.verifiedWorkSignal(identity);
    if (next === signal) return;
    signal = next;
    if (!signal) return;
    signal.addEventListener(
      "abort",
      () => {
        activeChange = undefined;
        for (const key of pending.keys()) forget(key);
        locks.clear();
        waits.clear();
        views = empty;
        listeners.forEach((listener) => listener());
      },
      { once: true },
    );
  }
  const fresh = (name, arg = {}) =>
    freshCustomerSnapshot(store, name, { userId, ...arg }, signal);
  function invalidate(types) {
    return refreshSelf(store, userId, types);
  }
  async function run(kind, work, scope) {
    const previous = pending.get(kind);
    const replay = !!previous;
    if (
      (replay && work) ||
      (!replay && !work) ||
      locks.has(kind) ||
      signal?.aborted ||
      !signal ||
      live(waits.get(kind))
    )
      return;
    const operation = previous ?? work;
    if (replay && !live(operation.retention)) return;
    locks.add(kind);
    show(kind, { busy: true, unknown: replay });
    const started = sample();
    const evidence = [];
    const freshProfile = () => avatar?.getProfile();
    let profileRead;
    let dispatched = false;
    const guard = () => {
      if (
        signal.aborted ||
        (!replay && scope?.aborted) ||
        !locks.has(kind) ||
        (profileRead && freshProfile() !== profileRead) ||
        evidence.some(([name, arg, requestId]) => {
          const current = customerApi.endpoints[name].select(arg)(
            store.getState(),
          );
          return !current.isSuccess || current.requestId !== requestId;
        }) ||
        (replay && !live(operation.retention)) ||
        operation.guard?.() === false
      )
        return false;
      dispatched = true;
      return true;
    };
    const prepare = async () => {
      if (!replay && scope?.aborted) return false;
      const read = async (name, arg = {}) => {
        const result = await fresh(name, arg);
        if (result.data)
          evidence.push([name, { userId, ...arg }, result.requestId]);
        return result;
      };
      const ready =
        !operation.prepare || (await operation.prepare(replay, read));
      if (
        [
          "change",
          "mobile",
          "email",
          "photo",
          "link",
          "unlink",
          "nickname",
        ].includes(kind)
      )
        profileRead = freshProfile();
      return ready;
    };
    try {
      const result = operation.execute
        ? await operation.execute(prepare, guard)
        : await session.protectedWriteRequest(
            {
              audience: "customer",
              identity,
              prepareDispatch: prepare,
              beforeDispatch: guard,
            },
            operation.args,
            signal,
          );
      if (signal.aborted) return;
      if (!dispatched || result?.notDispatched) {
        show(kind, {
          unknown: replay,
          canRetry: replay && operation.retry,
          retention: operation.retention,
          message: "Check the latest bank details and review again.",
        });
        return;
      }
      if (result?.retryAt > Date.now())
        waits.set(kind, deadline(sample(), result.retryAt - Date.now()));
      const receipt = operation.parse(result);
      const error = result?.error;
      const rejected =
        (!replay && exactErrors[kind]?.[error?.status]?.includes(error.code)) ||
        (kind === "change" &&
          error?.status === 404 &&
          error.code === "PROFILE_CHANGE_REQUEST_NOT_FOUND");
      if (!receipt && !rejected) {
        if (!replay) {
          retain(kind, operation, started);
        }
      } else forget(kind);
      const tags = operation.tags ?? [];
      if (tags.length || receipt)
        await invalidate([...tags, ...(receipt ? noticeTags : [])]);
      const refreshed = await Promise.resolve()
        .then(() => operation.refresh?.(receipt))
        .catch(() => false);
      if (signal.aborted) return;
      if (receipt)
        show(kind, { receipt, message: operation.message, refreshed });
      else if (rejected)
        show(kind, {
          error,
          message: operation.reject?.(error) ?? error.message,
        });
      else
        show(kind, {
          unknown: true,
          canRetry: operation.retry && live(operation.retention),
          retention: operation.retention,
          message:
            "The bank’s response is unconfirmed. Check current records before continuing.",
        });
      return receipt;
    } catch {
      if (signal.aborted) return;
      if (dispatched && !replay) {
        retain(kind, operation, started);
      }
      show(kind, {
        unknown: dispatched || replay,
        message: "Check the current bank records before continuing.",
        canRetry: operation.retry && !!operation.retention,
        retention: operation.retention,
      });
    } finally {
      locks.delete(kind);
    }
  }
  return {
    connect,
    beginChange(kind) {
      if (
        activeChange ||
        ["email", "mobile", "link", "unlink"].some(
          (key) => locks.has(key) || pending.has(key),
        )
      )
        return false;
      activeChange = kind;
      return true;
    },
    endChange(kind) {
      if (activeChange === kind) activeChange = undefined;
    },
    run,
    fresh,
    invalidate,
    store,
    session,
    identity,
    avatar,
    get: () => views,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    get signal() {
      return signal;
    },
    busy: (kind) => locks.has(kind) || pending.has(kind),
    wait: (kind) => waits.get(kind),
    clear(kind) {
      if (!locks.has(kind) && !pending.has(kind)) show(kind, undefined);
    },
    release(kind) {
      if (!locks.has(kind)) {
        forget(kind);
        show(kind, undefined);
      }
    },
  };
}
