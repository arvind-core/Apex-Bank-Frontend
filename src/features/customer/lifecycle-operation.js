import { bankBaseQuery } from "@/shared/http/api";
import { accountPath } from "@/shared/navigation/customer-paths";
import { monotonic } from "@/shared/verification/clock";
import { codeSchema } from "@/shared/verification/email-code";
import {
  availableOperation,
  challengeExpired,
  lifecycleDeadline,
  lifecycleVersion,
  millisecondsLeft,
  parseLifecycleStage,
  parseLifecycleState,
  startBody,
} from "./lifecycle-contract";
import {
  currentLifecycleDetail,
  isTransient,
  lifecycleDetailRead,
  readLifecycleDetails,
  refreshCustomerReads,
} from "./queries";

const retention = 24 * 60 * 60 * 1000;
const idle = Object.freeze({ kind: "idle" });
const uncertain = (status) =>
  ["NETWORK", "INVALID_RESPONSE", "CANCELLED"].includes(status) ||
  (typeof status === "number" && status >= 500);
const changedMessage =
  "The account details changed or could not be verified. Check the account before a new review.";
const unknownMessage =
  "The result of your request is unconfirmed. Check the account to see its current status.";
const expiredMessage =
  "The verification window ended. Check the account before starting a new review.";

const guidance = {
  SUSPENSION_DURATION_INVALID:
    "Choose a whole number of hours or days within the allowed range.",
  ACCOUNT_SUSPENSION_NOT_ALLOWED:
    "The bank declined suspension. An upcoming payment or linked obligation can prevent suspension.",
  ACCOUNT_NOT_ELIGIBLE_FOR_SUSPENSION:
    "The account cannot be suspended in its current state.",
  ACCOUNT_NOT_REACTIVATABLE:
    "The account cannot be reactivated in its current state.",
  ACCOUNT_CLOSED: "A closed account cannot be reactivated.",
  REACTIVATION_WINDOW_EXPIRED: "The closure cooling window ended.",
  IDEMPOTENCY_CONFLICT:
    "The bank could not accept this request key. Check the account before starting a new review.",
  OTP_ATTEMPTS_EXCEEDED:
    "This code has no attempts left. A new review is required.",
  CHALLENGE_EXPIRED: expiredMessage,
  INVALID_CHALLENGE:
    "This verification is no longer usable. A new review is required.",
  CHALLENGE_ALREADY_CONSUMED:
    "This verification has already been used. Check the current account status.",
  STRONG_AUTHENTICATION_REQUIRED:
    "The bank requires current verification for this change. A new review is required.",
  OTP_POLICY_UNAVAILABLE:
    "Verification is temporarily unavailable. Try again when service resumes.",
};

function rejection(result) {
  const { code, status } = result.error ?? {};
  if (result.meta?.notDispatched) return changedMessage;
  if (Object.hasOwn(guidance, code)) return guidance[code];
  if (status === 404) return "This account is unavailable.";
  if (status === 403) return "The bank did not permit this account action.";
  if (status === 401) return "Sign in again and check the account.";
  return "The bank could not accept this account request. Check the current account status.";
}

function post(scope, flight, { accountId, path, body, key, beforeDispatch }) {
  return scope.store.dispatch((_dispatch, _getState, extra) =>
    bankBaseQuery(
      {
        path,
        method: "POST",
        body,
        headers: {
          "Content-Type": "application/json",
          ...(key && { "Idempotency-Key": key }),
        },
        writeFor: {
          audience: "customer",
          identity: scope.identity,
          reauthenticate: "check-account-controls",
          returnPath: accountPath(accountId),
          beforeDispatch,
        },
      },
      {
        extra,
        signal: AbortSignal.any([scope.signal, flight.controller.signal]),
      },
    ),
  );
}

export function createCustomerLifecycle({
  mono = monotonic,
  wall = Date.now,
  createKey = () => crypto.randomUUID(),
  acquireWrite = () => () => {},
} = {}) {
  const listeners = new Set();
  const records = new Map();
  const expiredVersions = new Map();
  let scope;
  let flight;
  let retryAt = 0;
  let snapshot;

  function publish() {
    snapshot = {
      views: new Map([...records].map(([id, record]) => [id, record.view])),
      busyAccount: flight?.accountId,
      committingAccount: flight?.committing ? flight.accountId : undefined,
      retryAt,
    };
    listeners.forEach((listener) => listener());
  }
  publish();

  function clear() {
    flight?.controller.abort();
    flight?.release?.();
    flight = undefined;
    retryAt = 0;
    records.clear();
    expiredVersions.clear();
    publish();
  }

  function connect(store, identity, signal) {
    if (
      !signal ||
      signal.aborted ||
      identity.role !== "CUSTOMER" ||
      scope?.signal === signal
    )
      return;
    scope?.signal.removeEventListener("abort", scope.abort);
    const active = {
      store,
      identity,
      signal,
      abort() {
        if (active !== scope) return;
        scope = undefined;
        clear();
      },
    };
    scope = active;
    clear();
    signal.addEventListener("abort", active.abort, { once: true });
  }

  const time = () => ({ wall: wall(), mono: mono() });
  const expired = (challenge) => challengeExpired(challenge, time());
  const viewOf = (accountId) => records.get(accountId)?.view ?? idle;
  const current = (job) =>
    scope === job.scope && flight === job && !job.controller.signal.aborted;

  function set(record, kind, fields = {}) {
    record.view = {
      kind,
      operation: record.start.operation,
      hours: record.start.durationHours,
      label: record.label,
      sourceStatus: record.sourceStatus,
      collapsed: record.view?.collapsed ?? false,
      readBeforeResult: record.readBeforeResult,
      ...fields,
    };
    publish();
  }

  function review(account, operation, hours) {
    const start = startBody(operation, hours);
    const accountId = account?.accountId;
    if (
      !scope ||
      flight ||
      wall() < retryAt ||
      viewOf(accountId).kind !== "idle" ||
      !start ||
      !/^\*{4}[0-9]{4}$/.test(account?.maskedAccountNumber) ||
      availableOperation(account, time()) !== operation
    )
      return false;
    const record = {
      accountId,
      start,
      sourceStatus: account.status,
      label: {
        type: account.accountType,
        lastFour: account.maskedAccountNumber.slice(-4),
      },
      version: lifecycleVersion(account),
    };
    records.set(accountId, record);
    set(record, "review");
    return true;
  }

  function leave(accountId) {
    const record = records.get(accountId);
    if (
      !record ||
      record.firstDispatch ||
      ["unknown", "confirmed", "reconciled"].includes(record.view.kind)
    )
      return;
    if (flight?.accountId === accountId) flight.controller.abort();
    records.delete(accountId);
    publish();
  }

  function collapse(accountId) {
    const record = records.get(accountId);
    if (!record) return;
    record.view = { ...record.view, collapsed: true };
    publish();
  }

  function expand(accountId) {
    const record = records.get(accountId);
    if (!record) return;
    record.view = { ...record.view, collapsed: false };
    publish();
  }

  function dismiss(accountId) {
    const record = records.get(accountId);
    if (!record || flight?.accountId === accountId || !record.view.checked)
      return;
    records.delete(accountId);
    publish();
  }

  function run(
    accountId,
    accepted,
    task,
    { write = false, final = false } = {},
  ) {
    const record = records.get(accountId);
    if (
      !scope ||
      flight ||
      !accepted.includes(record?.view.kind) ||
      (write && wall() < retryAt)
    )
      return;
    const release = final ? acquireWrite(accountId) : undefined;
    if (final && !release) return;
    const job = {
      scope,
      accountId,
      controller: new AbortController(),
      release,
    };
    flight = job;
    publish();
    return task(job, record).finally(() => {
      if (job === flight) {
        job.release?.();
        flight = undefined;
        publish();
      }
    });
  }

  function forgetProof(record) {
    record.challenge = undefined;
    record.key = undefined;
    record.final = undefined;
  }

  function stop(record, message, checked = false) {
    forgetProof(record);
    set(record, "rejected", { message, checked });
  }

  function rateLimit(result) {
    retryAt = Math.max(retryAt, result.meta?.retryAt ?? 0);
  }

  const signal = (job) =>
    AbortSignal.any([job.scope.signal, job.controller.signal]);
  const arg = (job) => ({
    userId: job.scope.identity.userId,
    accountId: job.accountId,
  });

  function read(job, afterRefresh = false) {
    return readLifecycleDetails(
      job.scope.store,
      arg(job),
      signal(job),
      afterRefresh,
    );
  }

  function refresh(job) {
    const { userId, accountId } = arg(job);
    return refreshCustomerReads(job.scope.store, userId, { accountId });
  }

  function matches(record, account) {
    return (
      availableOperation(account, time()) === record.start.operation &&
      lifecycleVersion(account) === record.version
    );
  }

  function latest(job) {
    return currentLifecycleDetail(job.scope.store, arg(job));
  }

  function validDetail(account) {
    return (
      Boolean(account) &&
      (!["CLOSURE_COOLING", "SUSPENDED"].includes(account.status) ||
        Boolean(lifecycleDeadline(account)))
    );
  }

  async function failAndRead(job, record, message) {
    stop(record, message);
    await reconcile(job, record);
  }

  function withChallenge(record, message) {
    const { expires, expiresWall, resend, length } = record.challenge;
    set(record, "otp", {
      expires,
      expiresWall,
      resend,
      length,
      rotation: record.rotation,
      message,
    });
  }

  function acceptStage(record, stage) {
    if (stage.verified) {
      record.challenge = stage;
      set(record, "confirm", {
        expires: stage.expires,
        expiresWall: stage.expiresWall,
      });
      return;
    }
    if (stage.rotated) record.rotation = (record.rotation ?? 0) + 1;
    record.challenge = stage;
    if (stage.expires === null) {
      set(record, "delivery", {
        message:
          "Verification timing is unavailable. Retry this verification request or cancel.",
      });
      return;
    }
    withChallenge(
      record,
      stage.outcome === "REUSED"
        ? "The existing code is still current. Check your email for that code."
        : stage.outcome === "REQUESTED"
          ? "Code request acknowledged. Check your email for the current code."
          : undefined,
    );
  }

  function sendCode(accountId) {
    return run(
      accountId,
      ["review", "otp", "delivery", "verify-unknown"],
      async (job, record) => {
        const previous = record.challenge;
        if (
          record.view.kind === "otp" &&
          (previous.resend === null ||
            previous.expires === null ||
            mono() < previous.resend ||
            expired(previous))
        )
          return;
        const { account, error } = await read(job);
        if (!current(job)) return;
        if (!matches(record, account)) {
          if (isTransient(error?.status)) {
            set(record, record.view.kind, {
              ...record.view,
              message:
                "Account details could not be refreshed. Refresh the details before trying again.",
            });
            return;
          }
          stop(
            record,
            error?.status === 404
              ? "This account is unavailable."
              : changedMessage,
            validDetail(account),
          );
          return;
        }
        try {
          record.key ??= createKey();
        } catch {
          stop(
            record,
            "This browser could not start a secure request. Check the account and try again.",
            true,
          );
          return;
        }
        let sent;
        const result = await post(job.scope, job, {
          accountId,
          path: "/accounts/" + accountId + "/lifecycle-verification",
          key: record.key,
          body: record.start,
          beforeDispatch() {
            if (!matches(record, latest(job))) return false;
            if (record.view.kind === "otp" && expired(previous)) return false;
            sent = time();
          },
        });
        if (!current(job)) return;
        const stage = parseLifecycleStage(result, {
          previous,
          sent: sent?.mono,
          sentWall: sent?.wall,
          received: mono(),
          receivedWall: wall(),
        });
        if (stage?.expired) return failAndRead(job, record, expiredMessage);
        if (stage) return acceptStage(record, stage);
        const { status, code } = result.error ?? {};
        if (result.meta?.retryAt) rateLimit(result);
        if (status === 429) {
          if (record.view.kind === "otp")
            withChallenge(
              record,
              "Too many requests. Wait before requesting another code.",
            );
          else
            set(record, record.view.kind, {
              message: "Too many requests. Wait before trying again.",
            });
          return;
        }
        if (
          !result.meta?.notDispatched &&
          (uncertain(status) || !result.error)
        ) {
          record.challenge = previous;
          set(
            record,
            record.view.kind === "verify-unknown"
              ? "verify-unknown"
              : "delivery",
            {
              message:
                code === "OTP_POLICY_UNAVAILABLE"
                  ? guidance.OTP_POLICY_UNAVAILABLE
                  : "Email delivery is uncertain. You can retry this verification request.",
            },
          );
          return;
        }
        await failAndRead(job, record, rejection(result));
      },
      { write: true },
    );
  }

  function verifyCode(accountId, code) {
    return run(
      accountId,
      ["otp"],
      async (job, record) => {
        const previous = record.challenge;
        if (previous.expires === null || expired(previous))
          return failAndRead(job, record, expiredMessage);
        if (!codeSchema(previous.length).safeParse({ code }).success) return;
        let sent;
        const result = await post(job.scope, job, {
          accountId,
          path:
            "/accounts/" +
            accountId +
            "/lifecycle-verification/" +
            previous.id +
            "/verify",
          body: { code },
          beforeDispatch() {
            if (expired(previous) || !matches(record, latest(job)))
              return false;
            sent = time();
          },
        });
        if (!current(job)) return;
        const stage = parseLifecycleStage(result, {
          verification: true,
          previous,
          sent: sent?.mono,
          sentWall: sent?.wall,
          received: mono(),
          receivedWall: wall(),
        });
        if (stage?.expired) return failAndRead(job, record, expiredMessage);
        if (stage) return acceptStage(record, stage);
        const { status, code: problem } = result.error ?? {};
        if (result.meta?.retryAt) rateLimit(result);
        if (
          status === 429 ||
          problem === "INVALID_OTP" ||
          problem === "OTP_POLICY_UNAVAILABLE"
        ) {
          withChallenge(
            record,
            status === 429
              ? "Too many attempts. Wait before entering another code."
              : problem === "INVALID_OTP"
                ? "That code did not match. Enter the current code from your email."
                : guidance.OTP_POLICY_UNAVAILABLE,
          );
          return;
        }
        if (
          !result.meta?.notDispatched &&
          (uncertain(status) || !result.error)
        ) {
          set(record, "verify-unknown", {
            message: "Verification is unconfirmed.",
          });
          return;
        }
        await failAndRead(job, record, rejection(result));
      },
      { write: true },
    );
  }

  function retentionLeft(record) {
    if (!record.firstDispatch) return 0;
    return (
      retention -
      Math.max(
        mono() - record.firstDispatch.mono,
        wall() - record.firstDispatch.wall,
      )
    );
  }

  const requestedState = (record) =>
    record.start.operation === "SUSPEND" ? "SUSPENDED" : "ACTIVE";

  function markReconciled(record) {
    forgetProof(record);
    set(record, "reconciled", { checked: true });
  }

  async function reconcile(job, record, retry = false) {
    const previous = record.view;
    if (!retry) await refresh(job);
    if (!current(job)) return null;
    const { account, error, requestId } = await read(job, !retry);
    if (!current(job)) return null;
    const checked =
      validDetail(account) && requestId !== record.readBeforeResult;
    const fields = {
      checked,
      checkError: !checked,
      checkRetryAt: error?.retryAt ?? 0,
    };
    if (previous.kind === "unknown") {
      if (checked && account.status === requestedState(record)) {
        markReconciled(record);
        return null;
      }
      const remaining = millisecondsLeft(account, time());
      fields.canReplay =
        checked &&
        Boolean(record.final) &&
        retentionLeft(record) > 0 &&
        (remaining === null || remaining > 0) &&
        // A retained result bypasses proof consumption. An unretained request
        // is still bound to the exact original state and unextended proof.
        (matches(record, account) ||
          lifecycleVersion(account) !== record.version);
      fields.replayVersion = fields.canReplay
        ? lifecycleVersion(account)
        : undefined;
      fields.replayExpires = fields.canReplay
        ? record.firstDispatch.mono + retention
        : 0;
      fields.replayWall = fields.canReplay
        ? record.firstDispatch.wall + retention
        : 0;
      if (!fields.canReplay && checked) forgetProof(record);
    }
    set(record, previous.kind, {
      ...previous,
      ...fields,
      collapsed: record.view.collapsed,
    });
    return checked ? account : null;
  }

  async function sendFinal(job, record, account, replay) {
    const { accountId } = record;
    const result = await post(job.scope, job, {
      accountId,
      path:
        "/accounts/" + accountId + "/" + record.start.operation.toLowerCase(),
      key: record.key,
      body: record.final,
      beforeDispatch() {
        const currentAccount = latest(job);
        if (
          !validDetail(currentAccount) ||
          lifecycleVersion(currentAccount) !== lifecycleVersion(account)
        )
          return false;
        const remaining = millisecondsLeft(currentAccount, time());
        if (
          replay
            ? retentionLeft(record) <= 0 ||
              (remaining !== null && remaining <= 0)
            : !matches(record, currentAccount) || expired(record.challenge)
        )
          return false;
        record.firstDispatch ??= time();
        job.committing = true;
        publish();
      },
    });
    if (!current(job)) return;
    // A cached or in-flight read at this point may predate the write.
    const readBeforeResult = lifecycleDetailRead(
      job.scope.store,
      arg(job),
    ).requestId;
    const confirmed = parseLifecycleState(result, accountId);
    if (confirmed) {
      record.readBeforeResult = readBeforeResult;
      forgetProof(record);
      set(record, "confirmed", { confirmed: Object.freeze(confirmed) });
      await reconcile(job, record);
      return;
    }
    const { status, code } = result.error ?? {};
    if (result.meta?.retryAt) rateLimit(result);
    if (status === 429) {
      if (!replay) {
        record.firstDispatch = undefined;
        record.final = undefined;
      }
      set(record, replay ? "unknown" : "confirm", {
        ...record.view,
        message: "Too many requests. Wait before trying again.",
      });
      return;
    }
    if (
      !result.meta?.notDispatched &&
      (!result.error ||
        (uncertain(status) && code !== "OTP_POLICY_UNAVAILABLE"))
    ) {
      record.readBeforeResult = readBeforeResult;
      record.challenge = undefined;
      set(record, "unknown", { message: unknownMessage });
      return;
    }
    await failAndRead(job, record, rejection(result));
  }

  function confirm(accountId) {
    return run(
      accountId,
      ["confirm"],
      async (job, record) => {
        const { account, error } = await read(job);
        if (!current(job)) return;
        if (isTransient(error?.status) && !expired(record.challenge)) {
          set(record, "confirm", {
            expires: record.challenge.expires,
            expiresWall: record.challenge.expiresWall,
            message:
              "Account details could not be refreshed. Refresh the details before confirming again.",
          });
          return;
        }
        if (!matches(record, account) || expired(record.challenge)) {
          stop(
            record,
            error?.status === 404
              ? "This account is unavailable."
              : expired(record.challenge)
                ? expiredMessage
                : changedMessage,
            validDetail(account),
          );
          return;
        }
        record.final = Object.freeze({
          ...(record.start.operation === "SUSPEND" && {
            durationHours: record.start.durationHours,
          }),
          verificationChallengeId: record.challenge.id,
        });
        await sendFinal(job, record, account, false);
      },
      { write: true, final: true },
    );
  }

  function checkAccount(accountId) {
    return run(
      accountId,
      ["unknown", "rejected", "confirmed", "reconciled"],
      (job, record) => reconcile(job, record),
    );
  }

  function retryFinal(accountId) {
    return run(
      accountId,
      ["unknown"],
      async (job, record) => {
        const latestAccount = latest(job);
        if (
          !record.view.canReplay ||
          !record.final ||
          !validDetail(latestAccount) ||
          lifecycleVersion(latestAccount) !== record.view.replayVersion
        )
          return;
        const account = await reconcile(job, record, true);
        if (current(job) && account && record.view.canReplay)
          await sendFinal(job, record, account, true);
      },
      { write: true, final: true },
    );
  }

  function observe(accountId, account, fresh) {
    if (!scope) return;
    const record = records.get(accountId);
    const view = record?.view;
    const matchesRequest =
      view?.kind === "unknown" && account?.status === requestedState(record);
    const recoveredRead =
      (view?.kind === "confirmed" || view?.kind === "reconciled") &&
      (!view.checked || view.checkError);
    if (
      fresh &&
      account?.accountId === accountId &&
      flight?.accountId !== accountId &&
      (matchesRequest || recoveredRead)
    ) {
      const read = lifecycleDetailRead(scope.store, {
        userId: scope.identity.userId,
        accountId,
      });
      if (
        read.isSuccess &&
        read.data === account &&
        read.requestId !== record.readBeforeResult &&
        validDetail(account)
      ) {
        if (matchesRequest) markReconciled(record);
        else
          set(record, view.kind, {
            ...view,
            checked: true,
            checkError: false,
            checkRetryAt: 0,
          });
      }
    }
    if (
      record?.view.kind === "unknown" &&
      record.final &&
      retentionLeft(record) <= 0
    ) {
      forgetProof(record);
      set(record, "unknown", {
        ...record.view,
        canReplay: false,
        replayExpires: 0,
        replayWall: 0,
      });
    }
    if (
      record &&
      !record.firstDispatch &&
      ["review", "otp", "verify-unknown", "delivery", "confirm"].includes(
        record.view.kind,
      )
    ) {
      let message;
      if (fresh && !matches(record, account)) message = changedMessage;
      else if (
        record.challenge?.expires != null &&
        expired(record.challenge) &&
        ["otp", "confirm"].includes(record.view.kind) &&
        !(flight?.accountId === accountId && record.view.kind === "otp")
      )
        message = expiredMessage;
      if (message) {
        if (flight?.accountId === accountId) flight.controller.abort();
        stop(record, message, fresh && validDetail(account));
      }
    }
    if (
      !fresh ||
      !account ||
      millisecondsLeft(account, time()) > 0 ||
      !lifecycleDeadline(account)
    )
      return;
    const version = lifecycleVersion(account);
    if (expiredVersions.get(accountId) === version) return;
    expiredVersions.set(accountId, version);
    void refreshCustomerReads(scope.store, scope.identity.userId, {
      accountId,
      lifecycleExpirySignal: scope.signal,
    });
  }

  return {
    connect,
    review,
    leave,
    collapse,
    expand,
    dismiss,
    sendCode,
    verifyCode,
    confirm,
    checkAccount,
    retryFinal,
    observe,
    deadlineObserved(account) {
      return (
        expiredVersions.get(account.accountId) === lifecycleVersion(account)
      );
    },
    get: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
