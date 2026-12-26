import { bankBaseQuery } from "@/shared/http/api";
import {
  closureDetailPath,
  closurePath,
  isClosureId,
} from "@/shared/http/paths";
import { accountPath } from "@/shared/navigation/customer-paths";
import { monotonic } from "@/shared/verification/clock";
import {
  closureReason,
  eligibleForClosure,
  isVisible,
  parseClosure,
  requestVersion,
} from "./closure-contract";
import {
  closureWait,
  closureWasRemoved,
  currentClosureRead,
  discardClosureReads,
  freshClosureRead,
  refreshClosureReads,
  rememberClosureWait,
} from "./closure-queries";
import { lifecycleVersion } from "./lifecycle-contract";
import {
  isTransient,
  lifecycleDetailRead,
  readLifecycleDetails,
  refreshCustomerReads,
} from "./queries";

const retention = 86_400_000;
const changed =
  "The account or closure request changed or could not be verified. Check the latest information before starting again.";
const unconfirmed = "We couldn’t confirm the request.";
const guidance = {
  REQUEST_VALIDATION_FAILED:
    "Check the optional reason and start a new review.",
  ACCOUNT_NOT_ELIGIBLE_FOR_CLOSURE:
    "The bank declined closure. The account’s status, balance or another financial obligation can affect eligibility.",
  ACTIVE_BRANCH_TRANSFER_EXISTS:
    "An open branch transfer prevents a new closure request.",
  ACTIVE_CLOSURE_REQUEST_EXISTS:
    "The bank already has a pending closure request for this account.",
  CLOSURE_REQUEST_NOT_CANCELLABLE:
    "The bank no longer allows cancellation of this request.",
  REQUEST_STATE_CONFLICT:
    "The original request is no longer available in its expected state.",
  IDEMPOTENCY_CONFLICT:
    "The bank could not reuse the original submission. Start a new review after checking the account.",
  ACCOUNT_CLOSURE_POLICY_UNAVAILABLE:
    "The bank cannot accept closure requests right now.",
  ACCOUNT_NOT_FOUND: "This account is unavailable.",
  CLOSURE_REQUEST_NOT_FOUND: "This closure request is no longer available.",
};

const stop = (result) => {
  const { code, status } = result.error ?? {};
  if (result.meta?.notDispatched) return changed;
  if (Object.hasOwn(guidance, code)) return guidance[code];
  if (status === 429) return "Wait before trying another closure action.";
  if (status === 401) return "Sign in again and check the closure requests.";
  if (status === 403 || status === 404)
    return "This closure action is unavailable.";
  return "The bank could not accept the closure action. Check current requests before trying again.";
};

const isUnknown = ({ error, meta }) =>
  !meta?.notDispatched &&
  (!error ||
    ["NETWORK", "CANCELLED", "INVALID_RESPONSE"].includes(error.status) ||
    (error.status >= 500 &&
      error.code !== "ACCOUNT_CLOSURE_POLICY_UNAVAILABLE"));

const accountLabel = (account) => ({
  type: account.accountType,
  mask: account.maskedAccountNumber,
});

const versionOf = (account) => account && lifecycleVersion(account);
const matchingPending = (data, row) =>
  data?.totalElements === 1 &&
  requestVersion(data.items[0]) === requestVersion(row);

export function createCustomerClosure({
  acquireWrite = () => () => {},
  mono = monotonic,
  wall = Date.now,
  createKey = () => crypto.randomUUID(),
} = {}) {
  const records = new Map();
  const jobs = new Map();
  const expiries = new Map();
  const reconciliations = new Map();
  const listeners = new Set();
  let scope;
  let snapshot;

  function publish() {
    snapshot = {
      views: new Map([...records].map(([id, record]) => [id, record.view])),
      busy: new Map(
        [...jobs].map(([id, job]) => [
          id,
          job.dispatched ? "dispatch" : job.kind,
        ]),
      ),
    };
    listeners.forEach((listener) => listener());
  }
  publish();

  function connect(store, identity, signal) {
    if (
      !signal ||
      signal.aborted ||
      identity.role !== "CUSTOMER" ||
      scope?.signal === signal
    )
      return;
    const previous = scope;
    previous?.signal.removeEventListener("abort", previous.clear);
    previous?.clear();
    const active = {
      store,
      identity,
      signal,
      clear() {
        if (active !== scope) return;
        for (const job of jobs.values()) {
          job.controller.abort();
          job.release?.();
        }
        for (const record of records.values()) forget(record);
        document.removeEventListener("visibilitychange", expireReplays);
        window.removeEventListener("pageshow", expireReplays);
        window.removeEventListener("focus", expireReplays);
        scope = undefined;
        jobs.clear();
        records.clear();
        expiries.clear();
        reconciliations.clear();
        publish();
      },
    };
    scope = active;
    signal.addEventListener("abort", active.clear, { once: true });
    document.addEventListener("visibilitychange", expireReplays);
    window.addEventListener("pageshow", expireReplays);
    window.addEventListener("focus", expireReplays);
    publish();
  }

  const time = () => ({ wall: wall(), mono: mono() });
  const current = (job) =>
    scope === job.scope &&
    jobs.get(job.arg.accountId) === job &&
    !job.signal.aborted;
  const accountArg = (accountId) => ({
    userId: scope.identity.userId,
    accountId,
  });
  const readAccount = (job, afterRefresh = false) =>
    readLifecycleDetails(job.scope.store, job.arg, job.signal, afterRefresh);
  const readClosure = (job, name, arg = job.arg) =>
    freshClosureRead(job.scope.store, name, arg, job.signal);
  const waitUntil = (accountId) =>
    scope
      ? (closureWait(scope.signal, accountArg(accountId))?.retryAt ?? 0)
      : 0;
  const remaining = (record) => {
    if (!record?.firstDispatch) return 0;
    const now = time();
    return (
      retention -
      Math.max(
        now.mono - record.firstDispatch.mono,
        now.wall - record.firstDispatch.wall,
      )
    );
  };

  function set(record, kind, fields = {}) {
    record.view = {
      kind,
      operation: record.operation,
      requestId: record.requestId,
      collapsed: record.view?.collapsed ?? false,
      ...fields,
    };
    publish();
  }

  function forget(record) {
    clearTimeout(record.timer);
    record.key = undefined;
    record.body = undefined;
  }

  function retire(record) {
    forget(record);
    if (["unknown", "retry"].includes(record.view.kind))
      set(record, "unknown", { message: unconfirmed, recoveryRetired: true });
  }

  function scheduleRetention(record) {
    clearTimeout(record.timer);
    const timeLeft = remaining(record);
    if (timeLeft <= 0) retire(record);
    else record.timer = setTimeout(() => scheduleRetention(record), timeLeft);
  }

  function expireReplays() {
    for (const record of records.values())
      if (record.firstDispatch && record.body) scheduleRetention(record);
  }

  const removed = (accountId, requestId) =>
    scope &&
    requestId &&
    closureWasRemoved(scope.signal, { ...accountArg(accountId), requestId });
  const deadlineKey = (row) => row.requestId + ":" + row.validTill;
  const expired = (accountId, row) =>
    row && expiries.get(accountId)?.has(deadlineKey(row));

  function leave(accountId, accessLost = false) {
    const record = records.get(accountId);
    const job = jobs.get(accountId);
    if (job && !job.dispatched) {
      job.controller.abort();
      job.release?.();
      jobs.delete(accountId);
    }
    if (accessLost) {
      if (record) forget(record);
      if (scope) discardClosureReads(scope.store, accountArg(accountId));
      records.delete(accountId);
    } else if (
      record &&
      !record.firstDispatch &&
      ["review", "cancel"].includes(record.view.kind)
    ) {
      if (record.previous) records.set(accountId, record.previous);
      else records.delete(accountId);
    }
    if (!accessLost && record?.view.kind === "retry") {
      set(record, "unknown", { message: unconfirmed });
    } else if (job || record) publish();
  }

  function run(accountId, kind, task, write = false) {
    if (
      !scope ||
      !isClosureId(accountId) ||
      jobs.has(accountId) ||
      wall() < waitUntil(accountId)
    )
      return;
    const release = write ? acquireWrite(accountId) : undefined;
    if (write && !release) return;
    const controller = new AbortController();
    const job = {
      scope,
      arg: accountArg(accountId),
      kind,
      controller,
      release,
      signal: AbortSignal.any([scope.signal, controller.signal]),
    };
    jobs.set(accountId, job);
    publish();
    return task(job).finally(() => {
      if (jobs.get(accountId) !== job) return;
      job.release?.();
      jobs.delete(accountId);
      publish();
    });
  }

  function review(account, reason) {
    const accountId = account?.accountId;
    if (
      !scope ||
      !isClosureId(accountId) ||
      jobs.has(accountId) ||
      wall() < waitUntil(accountId) ||
      records.has(accountId) ||
      !eligibleForClosure(account)
    )
      return false;
    const arg = accountArg(accountId);
    const detail = lifecycleDetailRead(scope.store, arg);
    const pending = currentClosureRead(scope.store, "closurePending", arg);
    const normalized = closureReason.safeParse(reason);
    if (
      !detail.isSuccess ||
      detail.data !== account ||
      pending.verified?.totalElements !== 0 ||
      !normalized.success
    )
      return false;
    const record = {
      operation: "create",
      version: versionOf(account),
      label: accountLabel(account),
      body: Object.freeze({
        accountId,
        ...(normalized.data && { reason: normalized.data }),
      }),
    };
    records.set(accountId, record);
    set(record, "review", { label: record.label, reason: normalized.data });
    return true;
  }

  async function refresh(job, { removed, requestId } = {}) {
    const { store, signal } = job.scope;
    const { userId, accountId } = job.arg;
    await Promise.all([
      refreshClosureReads(
        store,
        signal,
        { ...job.arg, requestId },
        { removed },
      ),
      refreshCustomerReads(store, userId, { accountId }),
    ]);
  }

  function refreshAccount(accountId) {
    if (!scope) return;
    return refreshCustomerReads(scope.store, scope.identity.userId, {
      accountId,
    });
  }

  function refreshVisible(accountId, marker) {
    if (!scope) return;
    if (marker) {
      const seen = reconciliations.get(accountId) ?? new Set();
      if (seen.has(marker)) return;
      seen.add(marker);
      reconciliations.set(accountId, seen);
    }
    const arg = accountArg(accountId);
    return Promise.all([
      refreshClosureReads(scope.store, scope.signal, arg),
      refreshAccount(accountId),
    ]);
  }

  function expire(accountId, keys) {
    if (!scope || !keys.length) return;
    const seen = expiries.get(accountId) ?? new Set();
    if (keys.every((key) => seen.has(key))) return;
    for (const key of keys) seen.add(key);
    expiries.set(accountId, seen);
    return refreshVisible(accountId);
  }

  function startCancellation(accountId, row) {
    const requestId = row?.requestId;
    const previous = records.get(accountId);
    if (
      !isClosureId(requestId) ||
      row.status !== "PENDING" ||
      (previous && ["review", "retry", "cancel"].includes(previous.view.kind))
    )
      return;
    return run(accountId, "checking", async (job) => {
      const arg = { ...job.arg, requestId };
      const [owned, pending, detail] = await Promise.all([
        readAccount(job),
        readClosure(job, "closurePending"),
        readClosure(job, "closureDetail", arg),
      ]);
      if (!current(job)) return;
      if (
        !owned.account ||
        expired(accountId, detail.verified) ||
        !isVisible(detail.verified, detail.verified?.clock) ||
        !matchingPending(pending.verified, detail.verified) ||
        requestVersion(detail.verified) !== requestVersion(row)
      ) {
        if (!previous) {
          const record = { operation: "cancel", requestId };
          records.set(accountId, record);
          set(record, "rejected", { message: changed });
        }
        await refresh(job, { requestId });
        return;
      }
      if (previous?.view.kind === "unknown" && previous.operation === "create")
        forget(previous);
      const record = {
        operation: "cancel",
        requestId,
        requestVersion: requestVersion(row),
        label: accountLabel(owned.account),
        previous,
      };
      records.set(accountId, record);
      const { createdAt, validTill, clock } = detail.verified;
      set(record, "cancel", {
        label: record.label,
        createdAt,
        validTill,
        clock,
      });
    });
  }

  function abandon(accountId) {
    const record = records.get(accountId);
    const job = jobs.get(accountId);
    if (job?.dispatched) return;
    if (job) {
      job.controller.abort();
      job.release?.();
      jobs.delete(accountId);
    }
    if (record?.view.kind === "retry") {
      set(record, "unknown", { message: unconfirmed });
      return;
    }
    if (record?.previous) records.set(accountId, record.previous);
    else records.delete(accountId);
    if (record) forget(record);
    publish();
  }

  const recent = (record, history) =>
    history?.verified?.pages?.[0]?.items.some(
      (row) =>
        row.requestId === record.requestId ||
        (!record.requestId &&
          Date.parse(row.createdAt) >= record.recoverySince),
    );

  async function recheckCreate(job, record, replay) {
    const [owned, pending, history] = await Promise.all([
      readAccount(job),
      readClosure(job, "closurePending"),
      replay && readClosure(job, "closureHistory", { ...job.arg, status: "" }),
    ]);
    if (!current(job)) return {};
    const found =
      pending.verified?.totalElements === 1 ||
      (history && recent(record, history));
    if (found && replay) forget(record);
    return { owned, pending, history, found };
  }

  function write(job, record, beforeDispatch) {
    const deleting = record.operation === "cancel";
    return job.scope.store.dispatch((_dispatch, _getState, extra) =>
      bankBaseQuery(
        {
          path: deleting ? closureDetailPath(record.requestId) : closurePath,
          method: deleting ? "DELETE" : "POST",
          ...(!deleting && {
            body: record.body,
            headers: {
              "Content-Type": "application/json",
              "Idempotency-Key": record.key,
            },
          }),
          writeFor: {
            audience: "customer",
            identity: job.scope.identity,
            reauthenticate: "check-account-closure",
            returnPath: accountPath(job.arg.accountId),
            beforeDispatch,
          },
        },
        { extra, signal: job.signal },
      ),
    );
  }

  function agreesWithOpenReads(
    job,
    pending,
    { historyStatus, selectedRequest } = {},
  ) {
    const { store } = job.scope;
    const target = pending.items[0];
    const conflicts = (row, clock) =>
      isVisible(row, clock, time()) &&
      !expired(job.arg.accountId, row) &&
      (row.status === "PENDING" || row.requestId === target?.requestId) &&
      requestVersion(row) !== requestVersion(target);
    if (historyStatus !== undefined) {
      const history = currentClosureRead(store, "closureHistory", {
        ...job.arg,
        status: historyStatus,
      });
      if (
        history.verified?.pages.some((page) =>
          page.items.some((row) => conflicts(row, page.clock)),
        )
      )
        return false;
    }
    if (selectedRequest) {
      const detail = currentClosureRead(store, "closureDetail", {
        ...job.arg,
        requestId: selectedRequest,
      });
      if (detail.verified && conflicts(detail.verified, detail.verified.clock))
        return false;
      if (
        target?.requestId === selectedRequest &&
        detail.error &&
        !isTransient(detail.error.status)
      )
        return false;
    }
    return true;
  }

  async function confirmWrite(job, record, replay, openReads) {
    const { accountId } = job.arg;
    const deleting = record.operation === "cancel";
    const arg = deleting
      ? { ...job.arg, requestId: record.requestId }
      : job.arg;
    const evidence = deleting
      ? await Promise.all([
          readAccount(job),
          readClosure(job, "closurePending"),
          readClosure(job, "closureDetail", arg),
        ]).then(([owned, pending, detail]) => ({ owned, pending, detail }))
      : await recheckCreate(job, record, replay);
    if (!current(job)) return;
    const { owned, pending, detail, history } = evidence;
    const verified = () => {
      const store = job.scope.store;
      const account = lifecycleDetailRead(store, job.arg);
      const currentPending = currentClosureRead(
        store,
        "closurePending",
        job.arg,
      );
      if (
        !owned?.account ||
        !account.isSuccess ||
        account.requestId !== owned.requestId ||
        !currentPending.verified ||
        currentPending.requestId !== pending?.requestId ||
        !agreesWithOpenReads(job, currentPending.verified, openReads) ||
        wall() < waitUntil(accountId)
      )
        return false;
      if (deleting) {
        const exact = currentClosureRead(store, "closureDetail", arg);
        return (
          exact.verified?.status === "PENDING" &&
          exact.requestId === detail?.requestId &&
          requestVersion(exact.verified) === record.requestVersion &&
          matchingPending(currentPending.verified, exact.verified) &&
          !expired(accountId, exact.verified) &&
          isVisible(exact.verified, exact.verified.clock, time())
        );
      }
      if (
        !eligibleForClosure(account.data) ||
        versionOf(account.data) !== record.version ||
        currentPending.verified.totalElements !== 0
      )
        return false;
      if (!replay) return true;
      const currentHistory = currentClosureRead(store, "closureHistory", {
        ...job.arg,
        status: "",
      });
      return Boolean(
        record.key &&
        record.body &&
        remaining(record) > 0 &&
        currentHistory.verified &&
        currentHistory.requestId === history?.requestId &&
        !recent(record, currentHistory),
      );
    };

    if (!verified()) {
      if (!replay) forget(record);
      set(record, replay ? "unknown" : "rejected", {
        message: replay ? unconfirmed : changed,
      });
      await refresh(job, { requestId: record.requestId });
      return;
    }
    if (!deleting && !replay) {
      try {
        record.key = createKey();
      } catch {
        forget(record);
        set(record, "rejected", {
          message: "This browser could not start a secure closure request.",
        });
        return;
      }
    }
    const result = await write(job, record, () => {
      if (!current(job) || !verified()) return false;
      job.dispatched = true;
      if (!record.firstDispatch) {
        record.firstDispatch = time();
        if (!deleting) scheduleRetention(record);
      }
      const clock = owned.account.lifecycleClock;
      record.recoverySince ??= clock
        ? clock.server +
          Math.max(0, record.firstDispatch.mono - clock.mono) -
          2000
        : record.firstDispatch.wall - 2000;
      publish();
      return true;
    });
    if (!current(job) || records.get(accountId) !== record) return;
    rememberClosureWait(job.scope.signal, job.arg, result);
    const confirmed = deleting
      ? result.meta?.status === 204 && result.data === null
      : result.meta?.status === 201 && parseClosure(result.data, job.arg);
    if (confirmed) {
      if (!deleting) record.requestId = confirmed.requestId;
      forget(record);
      record.previous = undefined;
      set(record, "confirmed", {
        receipt: deleting ? null : confirmed,
        checked: false,
      });
      await refresh(job, {
        removed: deleting ? record.requestId : undefined,
        requestId: record.requestId,
      });
      return;
    }
    if (isUnknown(result)) {
      if (
        !deleting &&
        result.meta?.status === 201 &&
        result.data?.accountId === accountId &&
        isClosureId(result.data.requestId)
      )
        record.requestId = result.data.requestId;
      set(record, "unknown", {
        message: unconfirmed,
        recoveryRetired: !deleting && !record.body,
      });
      await refresh(job, { requestId: record.requestId });
      return;
    }
    if (
      replay &&
      (result.meta?.notDispatched || result.error?.status === 429)
    ) {
      set(record, "unknown", { message: unconfirmed });
    } else {
      forget(record);
      set(record, "rejected", { message: stop(result) });
    }
    await refresh(job, { requestId: record.requestId });
    if (deleting && [404, 409].includes(result.error?.status) && current(job)) {
      const exact = await readClosure(job, "closureDetail", arg);
      if (!current(job)) return;
      const observation =
        exact.verified && exact.verified.status !== "PENDING"
          ? "The bank now shows a Manager decision for this request."
          : exact.error?.status === 404
            ? "The request is no longer available."
            : undefined;
      set(record, "rejected", { ...record.view, observation });
    }
  }

  function confirm(accountId, openReads) {
    const record = records.get(accountId);
    if (!["review", "cancel", "retry"].includes(record?.view.kind)) return;
    return run(
      accountId,
      "preflight",
      (job) =>
        confirmWrite(job, record, record.view.kind === "retry", openReads),
      true,
    );
  }

  function check(accountId) {
    const record = records.get(accountId);
    if (
      !record ||
      !["confirmed", "unknown", "rejected"].includes(record.view.kind)
    )
      return;
    return run(accountId, "checking", async (job) => {
      const before = record.view;
      const exactArg = { ...job.arg, requestId: record.requestId };
      const uncertain = before.kind === "unknown";
      await refresh(job, { requestId: record.requestId });
      if (!current(job)) return;
      const [owned, pending, history, exact] = await Promise.all([
        readAccount(job, true),
        readClosure(job, "closurePending"),
        uncertain &&
          record.operation === "create" &&
          readClosure(job, "closureHistory", { ...job.arg, status: "" }),
        record.requestId &&
          (before.kind !== "confirmed" || record.operation === "create") &&
          readClosure(job, "closureDetail", exactArg),
      ]);
      if (!current(job) || records.get(accountId) !== record) return;
      const checked = !!(owned.account && pending.verified);
      const observed =
        exact?.verified ?? (exact?.error?.status === 404 ? "gone" : null);
      let canReplay = false;
      if (uncertain && record.operation === "create") {
        if (
          pending.verified?.totalElements ||
          exact?.verified ||
          recent(record, history) ||
          observed === "gone" ||
          remaining(record) <= 0 ||
          [401, 403, 404].includes(owned.error?.status) ||
          (owned.account &&
            (!eligibleForClosure(owned.account) ||
              versionOf(owned.account) !== record.version))
        )
          forget(record);
        canReplay = Boolean(
          checked &&
          record.body &&
          record.key &&
          remaining(record) > 0 &&
          history?.verified &&
          pending.verified.totalElements === 0 &&
          !record.requestId,
        );
      }
      let observation;
      if (uncertain && record.operation === "cancel") {
        if (observed === "gone")
          observation =
            "The request is no longer available. Cancellation could not be confirmed.";
        else if (observed?.status === "PENDING")
          observation = "The bank still shows this request as pending.";
        else if (observed)
          observation =
            "The bank now shows a Manager decision for this request.";
      }
      if (
        uncertain &&
        record.operation === "create" &&
        (pending.verified?.totalElements ||
          exact?.verified ||
          recent(record, history))
      )
        observation =
          "The bank has current request information. You can view it here or in request history.";
      set(record, before.kind, {
        ...before,
        checked,
        observation,
        canReplay,
        recoveryRetired:
          uncertain && record.operation === "create" && !record.body,
        checkFailed:
          !checked ||
          Boolean(exact && !observed) ||
          Boolean(history && !history.verified),
        replayMono: canReplay ? record.firstDispatch.mono + retention : 0,
        replayWall: canReplay ? record.firstDispatch.wall + retention : 0,
      });
    });
  }

  function retryReview(accountId) {
    const record = records.get(accountId);
    if (
      !record?.view.canReplay ||
      jobs.has(accountId) ||
      wall() < waitUntil(accountId) ||
      !record.body ||
      remaining(record) <= 0
    )
      return;
    set(record, "retry", { label: record.label, reason: record.body.reason });
  }

  function observe(accountId, pending) {
    const record = records.get(accountId);
    if (
      !record ||
      jobs.has(accountId) ||
      record.operation !== "create" ||
      !record.firstDispatch ||
      !record.body
    )
      return;
    if (pending?.totalElements || remaining(record) <= 0) {
      forget(record);
      set(record, "unknown", {
        message: unconfirmed,
        recoveryRetired: true,
        observation: pending?.totalElements
          ? "The bank shows a pending closure request for this account."
          : undefined,
      });
    }
  }

  function dismiss(accountId) {
    const record = records.get(accountId);
    if (
      jobs.has(accountId) ||
      !record ||
      !["confirmed", "rejected", "unknown"].includes(record.view.kind)
    )
      return;
    records.delete(accountId);
    forget(record);
    publish();
    void refreshVisible(accountId);
  }

  function collapse(accountId, collapsed) {
    const record = records.get(accountId);
    if (!record || record.view.kind !== "unknown") return;
    set(record, "unknown", { ...record.view, collapsed });
  }

  return {
    connect,
    leave,
    review,
    confirm,
    abandon,
    startCancellation,
    check,
    retryReview,
    dismiss,
    collapse,
    observe,
    refreshVisible,
    refreshAccount,
    waitUntil,
    removed,
    expire,
    expired,
    get: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
