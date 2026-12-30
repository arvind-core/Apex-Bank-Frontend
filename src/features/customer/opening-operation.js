import { bankBaseQuery } from "@/shared/http/api";
import { accountsPath } from "@/shared/navigation/customer-paths";
import { parseOpeningReceipt } from "./contracts";
import { freshCustomerRead, refreshCustomerReads } from "./queries";

const idle = Object.freeze({ kind: "idle" });
const nonClosedStatuses = ["ACTIVE", "SUSPENDED", "CLOSURE_COOLING"];
const unknownMessage = "We couldn’t confirm whether your account opened.";

export function canRetryOpening(state) {
  return (
    state.kind === "unknown" &&
    state.checked &&
    !state.checking &&
    !state.match &&
    !state.signIn &&
    !state.accessDenied &&
    state.recoveryReason !== "selection-rejected"
  );
}

export function canReturnToSelection(state) {
  if (state.kind === "rejected") return !state.signIn && !state.accessDenied;
  if (state.kind === "conflict") return Boolean(state.checked || state.match);
  return (
    state.kind === "unknown" &&
    Boolean(
      state.match ||
      (state.recoveryReason === "selection-rejected" && state.checked),
    )
  );
}

export function selectedOpening(types, branches, { accountType, branchId }) {
  const type = types?.find(
    (item) => item.available && item.code === accountType,
  );
  const branch = branches?.find((item) => item.branchId === branchId);
  return type && branch ? { type, branch } : null;
}

export function matchesReview(current, review) {
  return (
    current &&
    current.type.name === review.type.name &&
    ["branchCode", "ifsc", "name", "address"].every(
      (field) => current.branch[field] === review.branch[field],
    )
  );
}

export function readOpeningMetadata(store, userId) {
  const arg = { userId };
  return Promise.all([
    freshCustomerRead(store, "customerAccountTypes", arg),
    freshCustomerRead(store, "customerOpeningBranches", arg),
  ]);
}

function openingResult(result, body) {
  const receipt =
    result.meta?.status === 201 && parseOpeningReceipt(result.data, body);
  if (receipt) return { kind: "success", receipt };

  const { status, code } = result.error ?? {};
  const retryAt = result.meta?.retryAt ?? 0;
  const rejected = (message, signIn = false) => ({
    kind: "rejected",
    message,
    retryAt,
    signIn,
  });
  if (result.meta?.notDispatched)
    return rejected(
      "Opening couldn’t start. Review your selection before trying again.",
    );
  if (status === 401)
    return rejected("Sign in again and check your accounts.", true);
  if (status === 403)
    return {
      ...rejected("Account opening access is unavailable."),
      accessDenied: true,
    };
  if (status === 429)
    return rejected("Too many requests. Wait before trying again.");
  if (status === 400 && code === "VALIDATION_FAILED")
    return rejected(
      "The request was rejected. Review your selection before trying again.",
    );
  if (status === 409) {
    switch (code) {
      case "ACCOUNT_TYPE_ALREADY_EXISTS":
      case "ACCOUNT_TYPE_UNAVAILABLE":
        return {
          kind: "selection",
          clear: "accountType",
          refresh: true,
          retryAt,
          message:
            "That account type is no longer available. Check the available types and choose again.",
        };
      case "BRANCH_NOT_AVAILABLE":
        return {
          kind: "selection",
          clear: "branchId",
          refresh: true,
          retryAt,
          message: "That branch is no longer available. Choose a branch again.",
        };
      case "IDEMPOTENCY_CONFLICT":
      case "CONCURRENT_ACCOUNT_CREATION":
        return {
          kind: "conflict",
          message:
            "Apex Bank couldn’t accept the opening request. Check your accounts before starting a new review.",
          retryAt,
        };
      case "INSUFFICIENT_CENTRAL_LEDGER_FUNDS":
        return {
          ...rejected(
            "Apex Bank couldn’t fund the opening deposit. You can try a new request later.",
          ),
          funding: true,
        };
      case "ACCOUNT_CREATION_NOT_ALLOWED":
        return rejected("Apex Bank couldn’t open the account at this time.");
    }
  }
  if (status === 503 && code === "ACCOUNT_CREATION_NOT_ALLOWED")
    return rejected(
      "Account opening is temporarily unavailable. Try again later.",
    );
  return { kind: "unknown", message: unknownMessage, retryAt };
}

function submitOpening(scope, { body, key }) {
  // The thunk closes over the private request. Neither the key nor the raw
  // response is sent through Redux actions or cached by RTK Query.
  return scope.store.dispatch(async (_dispatch, _getState, extra) => {
    const result = await bankBaseQuery(
      {
        path: "/accounts",
        method: "POST",
        protected: true,
        writeFor: {
          audience: "customer",
          identity: scope.identity,
          reauthenticate: "check-accounts",
          returnPath: accountsPath,
        },
        body,
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": key,
        },
      },
      { extra, signal: scope.signal },
    );
    return openingResult(result, body);
  });
}

export function createCustomerOpening() {
  let scope;
  let intent;
  let state = idle;
  const listeners = new Set();

  function publish(snapshot) {
    state = snapshot;
    listeners.forEach((listener) => listener());
  }

  function connect(store, identity, signal) {
    if (!signal || signal.aborted || scope?.signal === signal) return;
    const active = { store, identity, signal };
    scope = active;
    signal.addEventListener(
      "abort",
      () => {
        if (scope !== active) return;
        scope = undefined;
        intent = undefined;
        publish(idle);
      },
      { once: true },
    );
  }

  async function send(active, request, previous) {
    const result = await submitOpening(active, request);
    if (scope !== active) return;

    const {
      store,
      identity: { userId },
    } = active;
    if (result.kind === "success") {
      intent = undefined;
      publish(result);
      refreshCustomerReads(store, userId, {
        accountId: result.receipt.accountId,
        financial: true,
        branches: true,
      });
    } else if (result.kind === "conflict") {
      intent = undefined;
      publish({ ...result, accountType: request.body.accountType });
      refreshCustomerReads(store, userId, { branches: true });
    } else if (result.kind === "unknown" || (previous && !result.funding)) {
      // A failed retry can leave the original dispatch unresolved.
      const selectionRejected = result.kind === "selection";
      if (result.refresh)
        refreshCustomerReads(store, userId, { branches: true });
      publish({
        kind: "unknown",
        message: unknownMessage,
        ...(selectionRejected
          ? { recoveryReason: "selection-rejected", clear: result.clear }
          : {
              followup: result.kind !== "unknown" ? result.message : undefined,
            }),
        signIn: result.signIn,
        accessDenied: result.accessDenied,
        retryAt: result.retryAt,
        accountType: request.body.accountType,
      });
    } else {
      intent = undefined;
      if (result.refresh)
        refreshCustomerReads(store, userId, { branches: true });
      publish(result);
    }
  }

  async function confirm(review) {
    if (!scope || !["idle", "selection"].includes(state.kind)) return;
    const active = scope;
    publish({ kind: "opening" });
    const {
      store,
      identity: { userId },
    } = active;
    const [types, branches] = await readOpeningMetadata(store, userId);
    if (scope !== active) return;
    const body = Object.freeze({
      accountType: review.type.code,
      branchId: review.branch.branchId.toLowerCase(),
    });
    const current = selectedOpening(
      types.error ? null : types.data?.items,
      branches.error ? null : branches.data?.items,
      body,
    );
    if (!matchesReview(current, review)) {
      publish({
        kind: "selection",
        message:
          types.error || branches.error
            ? "Availability couldn’t be verified. Check availability before reviewing again."
            : "The selection has changed. Check the available options and review again.",
      });
      return;
    }

    try {
      intent = Object.freeze({ body, key: crypto.randomUUID() });
    } catch {
      publish({
        kind: "rejected",
        message: "This browser couldn’t start a secure opening request.",
      });
      return;
    }
    await send(active, intent);
  }

  async function checkAccounts() {
    if (
      !scope ||
      !["conflict", "unknown"].includes(state.kind) ||
      state.checking ||
      state.retryAt > Date.now()
    )
      return;
    const active = scope;
    const previous = state;
    publish({
      ...previous,
      checking: true,
      match: undefined,
      checked: false,
      checkError: false,
    });
    const {
      store,
      identity: { userId },
    } = active;
    await refreshCustomerReads(store, userId);
    if (scope !== active) return;
    const [accounts, types] = await Promise.all([
      Promise.all(
        nonClosedStatuses.map((status) =>
          freshCustomerRead(store, "customerAccounts", {
            userId,
            status,
            accountType: previous.accountType,
          }),
        ),
      ),
      freshCustomerRead(store, "customerAccountTypes", { userId }),
    ]);
    if (scope !== active) return;
    const match = accounts.flatMap((result) =>
      result.isSuccess ? result.data.pages.flatMap(({ items }) => items) : [],
    )[0];
    const checks =
      previous.kind === "conflict" ||
      previous.recoveryReason === "selection-rejected"
        ? [...accounts, types]
        : accounts;
    const checkError = checks.some(({ isSuccess }) => !isSuccess);
    publish({
      ...previous,
      match: match?.accountId,
      checked: !checkError,
      checkError,
      retryAt: Math.max(
        previous.retryAt ?? 0,
        ...checks.map(({ error }) => error?.retryAt ?? 0),
      ),
    });
  }

  function retry() {
    if (
      !scope ||
      !intent ||
      !canRetryOpening(state) ||
      state.retryAt > Date.now()
    )
      return;
    const active = scope;
    const previous = state;
    publish({ kind: "opening" });
    return send(active, intent, previous);
  }

  function startNew() {
    if (
      state.kind === "success" ||
      state.kind === "selection" ||
      (canReturnToSelection(state) && !(state.retryAt > Date.now()))
    ) {
      intent = undefined;
      publish(idle);
      return true;
    }
    return false;
  }

  return {
    connect,
    confirm,
    checkAccounts,
    retry,
    startNew,
    get: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
