import {
  createUpiPath,
  defaultUpiPath,
  primaryUpiPath,
  upiDetailPath,
} from "@/shared/http/upi-paths";
import { upiPagePath } from "@/shared/navigation/customer-paths";
import { monotonic } from "@/shared/verification/clock";
import {
  customerApi,
  freshCustomerSnapshot,
  isTransient,
  refreshCustomerReads,
} from "./queries";
import {
  lifecycleDeadline,
  lifecycleVersion,
  millisecondsLeft,
} from "./lifecycle-contract";
import {
  customPrimary,
  defaultUpi,
  parseUpi,
  parseUpiDestination,
  sameUpi,
  upiPrefix,
} from "./upi-contract";
import "./upi-queries";

const retention = 24 * 60 * 60 * 1000;
const changed =
  "Bank records changed or eligibility could not be verified. Check again and review the current details.";
const confirmed = {
  create: "The bank confirmed the custom UPI creation request.",
  primary: "The bank confirmed the custom primary selection.",
  map: "The bank confirmed the default phone UPI update.",
  delete: "The bank confirmed the custom UPI removal.",
};
const refusal = {
  INVALID_UPI_PREFIX: "Check the custom UPI prefix and review it again.",
  VALIDATION_FAILED:
    "The bank refused these details. Check them and review again.",
  CUSTOM_UPI_LIMIT_REACHED: "This account is at the bank’s custom UPI limit.",
  UPI_ADDRESS_UNAVAILABLE:
    "That address is unavailable. Choose a different prefix.",
  DEFAULT_UPI_MANAGED_BY_BANK: "The default phone UPI is managed by the bank.",
  UPI_NOT_FOUND:
    "The selected UPI is no longer available. Check the current list.",
  ACCOUNT_NOT_FOUND: "The selected account is no longer available.",
  ACCOUNT_NOT_ACTIVE: "The selected account must be active for this change.",
  IDEMPOTENCY_CONFLICT:
    "The bank refused the creation retry. Check the latest list before starting again.",
  UPI_REMOVED: "The bank says the UPI from the original request was removed.",
  UPI_POLICY_UNAVAILABLE:
    "The bank’s UPI policy is temporarily unavailable. Try again when the service is available.",
};

export const clockSample = () => ({ wall: Date.now(), mono: monotonic() });
export const beforeEnd = (end, now = clockSample()) =>
  Boolean(end && now.wall < end.wall && now.mono < end.mono);

export const waitingUntil = (response) =>
  [429, 503].includes(response.error?.status) &&
  Number.isSafeInteger(response.retryAt)
    ? response.retryAt
    : 0;

export function privateUpiWrite(store, options, args, signal) {
  return store.dispatch((_dispatch, _getState, { session }) =>
    session.protectedWriteRequest(options, args, signal),
  );
}

function wire(review, creation, schedule) {
  switch (review.kind) {
    case "create":
      return {
        method: "POST",
        path: createUpiPath(review.account.accountId),
        body: creation.body,
        headers: { "Idempotency-Key": creation.key },
      };
    case "primary":
      return { method: "POST", path: primaryUpiPath(review.target.upiId) };
    case "delete":
      return {
        method: "DELETE",
        path: upiDetailPath(review.target.upiId),
        ...(schedule && { params: { confirmScheduledPaymentDeletion: true } }),
      };
    case "map":
      return {
        method: "PATCH",
        path: defaultUpiPath,
        body: { accountId: review.account.accountId },
      };
  }
}

function accepts(response, review, creation, mode) {
  if (response.error) return false;
  switch (review.kind) {
    case "delete":
      return response.status === 204 && response.data === null;
    case "primary": {
      const selected = parseUpi(response.data);
      return (
        response.status === 200 &&
        sameUpi(selected, { ...review.target, isPrimary: true })
      );
    }
    case "map": {
      const mapping = parseUpiDestination(response.data);
      return (
        response.status === 200 &&
        mapping?.accountId === review.account.accountId &&
        mapping.upiAddress === review.target.upiAddress
      );
    }
    case "create": {
      const item = parseUpi(response.data);
      return (
        response.status === 201 &&
        item?.type === "CUSTOM" &&
        item.accountId === review.account.accountId &&
        upiPrefix(item) === creation.body.prefix &&
        (mode === "retry" || !item.isPrimary) &&
        !creation.baseline.has(item.upiId)
      );
    }
  }
}

const isUncertain = ({ error }) =>
  !error ||
  typeof error.status !== "number" ||
  (error.status >= 500 &&
    !(error.status === 503 && error.code === "UPI_POLICY_UNAVAILABLE"));

const emptyView = Object.freeze({
  busy: false,
  retryAt: 0,
  notice: null,
  recoverable: false,
  retryReady: false,
  accountFailures: new Map(),
  observation: null,
});

function accountMatches(reviewed, latest) {
  if (!reviewed || !latest) return false;
  return (
    latest.accountId === reviewed.accountId &&
    latest.accountType === reviewed.accountType &&
    latest.maskedAccountNumber === reviewed.maskedAccountNumber &&
    latest.branch.branchCode === reviewed.branch.branchCode &&
    latest.branch.name === reviewed.branch.name &&
    latest.branch.ifsc === reviewed.branch.ifsc
  );
}

function deadlineUnverified(current, reviewed, now) {
  if (!["SUSPENDED", "CLOSURE_COOLING"].includes(current.status)) return false;
  return (
    !lifecycleDeadline(current) ||
    millisecondsLeft(current, now) <= 0 ||
    (lifecycleVersion(current) === lifecycleVersion(reviewed) &&
      millisecondsLeft(reviewed, now) <= 0)
  );
}

function reviewMatches(review, items, account, oldAccount) {
  const { kind, target, previous } = review;
  if (
    !accountMatches(review.account, account) ||
    (kind === "delete"
      ? account.status === "CLOSED"
      : account.status !== "ACTIVE")
  )
    return false;
  if (kind === "create") return true;
  if (kind === "map") {
    return (
      sameUpi(defaultUpi(items), target) &&
      target?.accountId !== account.accountId &&
      !account.primary &&
      (!target.accountId ||
        (accountMatches(review.oldAccount, oldAccount) &&
          oldAccount.primary &&
          oldAccount.status !== "CLOSED"))
    );
  }
  const current = items.find((item) => item.upiId === target.upiId);
  if (
    !sameUpi(current, target) ||
    current?.type !== "CUSTOM" ||
    current.accountId !== review.account.accountId
  )
    return false;
  return (
    kind === "delete" ||
    (!current.isPrimary &&
      sameUpi(customPrimary(items, account.accountId), previous))
  );
}

export function createCustomerUpi({ acquireWrite }) {
  const listeners = new Set();
  let scope;
  let view = emptyView;
  let running;
  let schedule;
  let retry;
  let retryTimer;
  let uncertainIdentity;

  const publish = (fields) => {
    view = { ...view, ...fields };
    listeners.forEach((listener) => listener());
  };
  const dropRetry = () => {
    clearTimeout(retryTimer);
    retry = null;
    publish({ recoverable: false, retryReady: false });
  };
  const readList = (active, signal, join) =>
    freshCustomerSnapshot(
      active.store,
      "customerUpis",
      { userId: active.identity.userId },
      signal,
      join,
    );
  const selected = (active, name, arg) =>
    customerApi.endpoints[name].select(arg)(active.store.getState());

  function observeAccount(id, result) {
    if (!id || !result || (!result.error && !result.data)) return;
    const previous = view.accountFailures.get(id);
    const next = result.error?.status;
    if (previous === next || next === "CANCELLED") return;
    const accountFailures = new Map(view.accountFailures);
    if (next === undefined) accountFailures.delete(id);
    else accountFailures.set(id, next);
    publish({ accountFailures });
  }

  function observeRetry(items) {
    if (!retry) return;
    if (!beforeEnd(retry.end)) {
      dropRetry();
      return;
    }
    const matches = items.filter(
      (item) => item.type === "CUSTOM" && upiPrefix(item) === retry.body.prefix,
    );
    if (matches.length) {
      const relevant = matches.some(
        (item) =>
          item.accountId === retry.accountId && !retry.baseline.has(item.upiId),
      );
      dropRetry();
      publish({
        notice: {
          kind: "unknown",
          text: relevant
            ? "A bank read returned a matching custom UPI. The earlier request outcome is unconfirmed."
            : "A bank read returned a conflicting UPI. The earlier request outcome is unconfirmed.",
        },
      });
    }
  }

  function observeIdentity(active, upis) {
    if (!uncertainIdentity) return;
    const { kind, target, accountId, prior, priorAccount } = uncertainIdentity;
    let observation = null;
    if (upis.isSuccess && upis.requestId !== prior) {
      const items = upis.data.items;
      const current = items.find((item) => item.upiId === target.upiId);
      if (kind === "delete" && !current)
        observation = "The reviewed UPI is no longer in the bank’s list.";
      if (
        kind === "primary" &&
        sameUpi(current, { ...target, isPrimary: true })
      )
        observation =
          "The bank currently lists the reviewed address as this account’s custom primary.";
      if (
        kind === "map" &&
        sameUpi(current, { ...target, accountId, status: "ACTIVE" })
      ) {
        const account = selected(active, "customerAccountDetails", {
          userId: active.identity.userId,
          accountId,
        });
        if (
          account.isSuccess &&
          account.requestId !== priorAccount &&
          account.data.primary &&
          account.data.status !== "CLOSED"
        )
          observation =
            "The bank currently lists the selected account as the default phone UPI destination.";
      }
    }
    if (observation !== view.observation) publish({ observation });
  }

  function connect(store, identity, signal) {
    if (!signal || signal.aborted || scope?.signal === signal) return;
    const active = { store, identity, signal };
    scope = active;
    let version;
    const observe = () => {
      const current = selected(active, "customerUpis", {
        userId: identity.userId,
      });
      observeIdentity(active, current);
      if (!retry) return;
      if (
        current.isError &&
        !isTransient(current.error?.status) &&
        current.error?.status !== "CANCELLED"
      ) {
        dropRetry();
        return;
      }
      const candidate = selected(active, "customerAccountDetails", {
        userId: identity.userId,
        accountId: retry.accountId,
      });
      if (
        candidate.isError &&
        !isTransient(candidate.error?.status) &&
        candidate.error?.status !== "CANCELLED"
      ) {
        dropRetry();
        return;
      }
      if (view.retryReady && (current.isError || candidate.isError))
        publish({ retryReady: false });
      if (candidate.isSuccess && candidate.data.status !== "ACTIVE") {
        dropRetry();
        return;
      }
      if (current.isSuccess && current.requestId !== version) {
        version = current.requestId;
        observeRetry(current.data.items);
      }
    };
    const unsubscribe = store.subscribe(observe);
    const checkExpiry = () => {
      if (retry && !beforeEnd(retry.end)) dropRetry();
    };
    window.addEventListener("focus", checkExpiry);
    window.addEventListener("pageshow", checkExpiry);
    document.addEventListener("visibilitychange", checkExpiry);
    signal.addEventListener(
      "abort",
      () => {
        unsubscribe();
        window.removeEventListener("focus", checkExpiry);
        window.removeEventListener("pageshow", checkExpiry);
        document.removeEventListener("visibilitychange", checkExpiry);
        if (scope !== active) return;
        scope = running = schedule = uncertainIdentity = null;
        dropRetry();
        publish(emptyView);
      },
      { once: true },
    );
  }

  function check(accountIds = []) {
    const active = scope;
    if (!active) return;
    active.checking ??= refreshUpi(active, accountIds).finally(() => {
      active.checking = null;
    });
    return active.checking;
  }

  async function refreshUpi(active, accountIds) {
    const { store, signal, identity } = active;
    const refreshed = refreshCustomerReads(store, identity.userId, {
      accountIds,
      upiWrite: true,
      upiCheckSignal: signal,
    });
    const pendingRetry = retry;
    if (pendingRetry) publish({ retryReady: false });
    const verifyIds = new Set(view.accountFailures.keys());
    if (pendingRetry) verifyIds.add(pendingRetry.accountId);
    const [upis, examined] = await Promise.all([
      readList(active, signal, true),
      Promise.all(
        Array.from(verifyIds, async (accountId) => [
          accountId,
          await freshCustomerSnapshot(
            store,
            "customerAccountDetails",
            { userId: identity.userId, accountId },
            signal,
            true,
          ),
        ]),
      ),
      refreshed,
    ]);
    if (scope !== active || signal.aborted) return;
    for (const [accountId, result] of examined)
      observeAccount(accountId, result);
    if (upis.data) observeRetry(upis.data.items);
    if (pendingRetry && retry === pendingRetry) {
      const account = new Map(examined).get(pendingRetry.accountId);
      if (account?.data && account.data.status !== "ACTIVE") dropRetry();
      else
        publish({
          retryReady: Boolean(
            upis.data && account?.data && beforeEnd(retry.end),
          ),
        });
    }
  }

  function leave(route) {
    if (schedule?.route === route) schedule = null;
    if (running?.route === route) {
      running.left = true;
      if (!running.dispatched) running.controller.abort();
    }
  }

  async function submit(review, route, mode) {
    const active = scope;
    if (!active || running || view.retryAt > Date.now())
      return {
        message:
          "Wait for the current UPI operation or bank waiting period to finish.",
      };
    const scheduleReview = schedule;
    schedule = null;
    if (
      mode === "schedule" &&
      (scheduleReview?.review !== review || scheduleReview.route !== route)
    )
      return { message: changed };
    let creation;
    if (review.kind === "create") {
      if (mode === "retry") {
        if (
          !view.retryReady ||
          !beforeEnd(retry?.end) ||
          retry.accountId !== review.account.accountId ||
          retry.body.prefix !== review.prefix
        )
          return { message: changed };
        creation = retry;
        publish({ retryReady: false });
      } else {
        dropRetry();
        creation = {
          key: crypto.randomUUID(),
          body: Object.freeze({ prefix: review.prefix }),
          accountId: review.account.accountId,
        };
      }
    }

    const accountId = review.account.accountId;
    const oldId = review.kind === "map" && review.target?.accountId;
    const ids = [...new Set([accountId, oldId].filter(Boolean))].sort();
    const releases = [];
    for (const id of ids) {
      const release = acquireWrite(id);
      if (!release) {
        releases.forEach((unlock) => unlock());
        return {
          message: "Finish the other account operation before changing UPI.",
        };
      }
      releases.push(release);
    }

    const job = { route, controller: new AbortController(), dispatched: false };
    running = job;
    publish({ busy: true });
    const { identity, store } = active;
    const signal = AbortSignal.any([job.controller.signal, active.signal]);
    const userId = identity.userId;
    const listArg = { userId };
    const accountArg = { userId, accountId };
    const oldArg = { userId, accountId: oldId };
    const stillCurrent = () =>
      scope === active && running === job && !signal.aborted;
    let evidence;
    let deadlines;
    const consistent = () =>
      evidence?.every(([name, arg, requestId]) => {
        const read = selected(active, name, arg);
        return read.isSuccess && read.requestId === requestId;
      });

    try {
      const response = await privateUpiWrite(
        store,
        {
          audience: "customer",
          identity,
          reauthenticate: "check-upis",
          returnPath: upiPagePath,
          prepareDispatch: async () => {
            const [upis, account, old] = await Promise.all([
              readList(active, signal),
              freshCustomerSnapshot(
                store,
                "customerAccountDetails",
                accountArg,
                signal,
              ),
              oldId &&
                freshCustomerSnapshot(
                  store,
                  "customerAccountDetails",
                  oldArg,
                  signal,
                ),
            ]);
            if (stillCurrent()) {
              observeAccount(accountId, account);
              observeAccount(oldId, old);
            }
            if (
              !stillCurrent() ||
              !upis.data ||
              !reviewMatches(review, upis.data.items, account?.data, old?.data)
            )
              return false;
            if (
              mode === "retry" &&
              (retry !== creation || !beforeEnd(creation.end))
            )
              return false;
            if (creation && !creation.baseline)
              creation.baseline = new Set(
                upis.data.items.map((item) => item.upiId),
              );
            deadlines = [[account.data, review.account]];
            if (oldId) deadlines.push([old.data, review.oldAccount]);
            evidence = [
              ["customerUpis", listArg, upis.requestId],
              ["customerAccountDetails", accountArg, account.requestId],
            ];
            if (oldId)
              evidence.push(["customerAccountDetails", oldArg, old.requestId]);
            return true;
          },
          beforeDispatch: () => {
            if (
              !stillCurrent() ||
              !consistent() ||
              deadlines.some(([current, reviewed]) =>
                deadlineUnverified(current, reviewed, clockSample()),
              ) ||
              (mode === "retry" &&
                (retry !== creation || !beforeEnd(creation.end)))
            )
              return false;
            if (creation && !creation.end) {
              const now = clockSample();
              creation.end = {
                mono: now.mono + retention,
                wall: now.wall + retention,
              };
            }
            job.dispatched = true;
            return true;
          },
        },
        wire(review, creation, mode === "schedule"),
        signal,
      );

      if (scope !== active) return {};
      if (!job.dispatched || response.notDispatched)
        return { message: changed };

      const valid = accepts(response, review, creation, mode);
      const error = response.error;
      const count = error?.details?.affectedScheduledPaymentCount;
      if (
        review.kind === "delete" &&
        mode !== "schedule" &&
        error?.status === 409 &&
        error.code === "SCHEDULED_PAYMENT_DELETION_CONFIRMATION_REQUIRED" &&
        Number.isSafeInteger(count) &&
        count > 0
      ) {
        if (!job.left) schedule = { review, route };
        return { scheduleCount: count };
      }

      const wait = waitingUntil(response);
      if (wait) publish({ retryAt: Math.max(view.retryAt, wait) });
      if (valid) {
        uncertainIdentity = null;
        if (creation) dropRetry();
        publish({
          notice: { kind: "confirmed", text: confirmed[review.kind] },
          observation: null,
        });
      } else if (isUncertain(response)) {
        uncertainIdentity = creation
          ? null
          : {
              kind: review.kind,
              target: review.target,
              accountId,
              prior: selected(active, "customerUpis", listArg).requestId,
              priorAccount: selected(
                active,
                "customerAccountDetails",
                accountArg,
              ).requestId,
            };
        if (creation && beforeEnd(creation.end)) {
          retry = creation;
          clearTimeout(retryTimer);
          retryTimer = setTimeout(
            () => {
              if (retry === creation) dropRetry();
            },
            Math.max(0, creation.end.wall - Date.now()),
          );
          publish({ recoverable: true, retryReady: false });
        }
        publish({
          observation: null,
          notice: {
            kind: "unknown",
            text: "The bank outcome is unconfirmed. Check the current records before trying another operation.",
          },
        });
      } else {
        if (creation) dropRetry();
        return {
          message:
            refusal[error?.code] ??
            "The bank did not confirm this request. Check the latest records.",
        };
      }
      return {};
    } finally {
      if (scope === active && job.dispatched)
        void refreshCustomerReads(store, userId, {
          accountIds: ids,
          upiWrite: true,
        });
      for (const release of releases) release();
      if (running === job) {
        running = null;
        publish({ busy: false });
      }
    }
  }

  return {
    connect,
    submit,
    leave,
    check,
    forgetRetry: dropRetry,
    get: () => view,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    retryFor(account) {
      return view.retryReady &&
        beforeEnd(retry?.end) &&
        retry.accountId === account.accountId
        ? { kind: "create", account, prefix: retry.body.prefix }
        : null;
    },
  };
}
