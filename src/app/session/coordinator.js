import { createAdminSession } from "./admin";
import { isAdminApi } from "@/shared/http/admin-paths";
import { createManagerSession } from "./manager";
import { isManagerApi } from "@/shared/http/manager-paths";
import {
  isLoanApi,
  isLoanRead,
  loanRequestSpec,
  loanRequestWithSignal,
} from "@/shared/http/loan-paths";
import { isCardApi, isCardRead, cardWriteSpec } from "@/shared/http/card-paths";
import {
  isHistoryApi,
  isHistoryRead,
  isStatementWrite,
  isStatementFile,
} from "@/shared/http/history-paths";
import {
  isSelfService,
  isSharedChallenge,
  selfRead,
  selfWrite,
  privateChallenge,
  profile,
  pending,
  email,
} from "@/shared/http/self-service";
import {
  permitted,
  createChallengeChannel,
  sample,
  live,
  deadline,
} from "@/shared/http/private-challenge";
import { createPasswordService } from "./password-change";
import { apiError } from "@/shared/http/errors";
import {
  isPaymentApi,
  isPaymentRead,
  isPaymentWrite,
  isInstructionPath,
} from "@/shared/http/payment-paths";
import {
  closurePath,
  photoPath,
  isClosureDetailPath,
  isCustomerRequestCancellation,
  isTransferDetailPath,
  transferPath,
} from "@/shared/http/paths";
import {
  isCustomerUpiRead,
  isCustomerUpiWrite,
  isUpiApiPath,
  upisPath,
  upiPinStatusPath,
} from "@/shared/http/upi-paths";
import { isAccountId } from "@/shared/navigation/customer-paths";
import { createReturnTarget } from "./return-target";
import {
  cookieRoute,
  isAudience,
  parseCredential,
  parseIdentity,
  roleAudience,
  sameIdentity,
  updateSession,
} from "./auth-state";

const deniedCodes = new Set([
  "INVALID_REFRESH_TOKEN",
  "AUTHENTICATION_REQUIRED",
  "AUTHENTICATION_FAILED",
]);
const cancelled = () => ({ error: apiError("CANCELLED") });

function rejectsCurrentIdentity(args, response) {
  // These reads share the backend's currently eligible customer check.
  const customerRead =
    isHistoryRead(args) ||
    isStatementFile(args) ||
    isPaymentRead(args) ||
    [
      "/customers/me",
      "/customers/me/dashboard",
      "/accounts",
      "/account-types",
      "/branches",
      upisPath,
      upiPinStatusPath,
    ].includes(args.path) ||
    (args.path.startsWith("/accounts/") && isAccountId(args.path.slice(10))) ||
    args.path === closurePath ||
    isClosureDetailPath(args.path) ||
    args.path === transferPath ||
    isTransferDetailPath(args.path);
  return (
    (args.method ?? "GET").toUpperCase() === "GET" &&
    customerRead &&
    response.error?.status === 401 &&
    response.error.code === "AUTHENTICATION_FAILED"
  );
}

function waitFor(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const abort = () => resolve();
    signal.addEventListener("abort", abort, { once: true });
    promise
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}

export function createSessionCoordinator({
  store,
  request,
  tabs,
  resetCache,
  now = Date.now,
}) {
  const returnTarget = createReturnTarget();
  let generation = 0;
  let revision = 0;
  let privateWork = new AbortController();
  let renewal;
  let revocation;
  let signingIn = false;
  let logoutIntent;
  let recoveryIdentity;
  // Only a deliberate cookie retry can resume a quarantined staff journal.
  let staffContinuation;
  let observed = tabs.read();
  const invalidations = new Set();

  const state = () => store.getState().auth;
  const publish = (value) => store.dispatch(updateSession(value));

  function clear(value, continuation) {
    staffContinuation = continuation;
    if (continuation) {
      manager.close();
      admin.close();
    } else {
      manager.reset();
      admin.reset();
    }
    passwords.clear();
    generation += 1;
    privateWork.abort();
    privateWork = new AbortController();
    publish(value);
    resetCache();
  }

  function synchronize(marker = tabs.read()) {
    if (
      marker.id !== observed.id ||
      marker.blocked !== observed.blocked ||
      marker.readable !== observed.readable
    ) {
      const logoutSuperseded = Boolean(logoutIntent);
      observed = marker;
      returnTarget.clear();
      invalidations.forEach((listener) => listener());
      recoveryIdentity = undefined;
      logoutIntent = undefined;
      clear({
        status: "signed-out",
        ...(logoutSuperseded && { logout: "superseded" }),
      });
    }
    return marker;
  }

  const unsubscribe = tabs.subscribe(synchronize);
  const current = (stamp) => {
    synchronize();
    return stamp === generation;
  };

  function unavailable(
    audience,
    response,
    expected,
    recoverable,
    continuation,
  ) {
    recoveryIdentity = recoverable ? expected : undefined;
    tabs.rememberRestorationBlock?.("uncertain");
    clear(
      {
        status: "unavailable",
        audience,
        retryAt: response?.retryAt ?? 0,
        recoverable,
      },
      recoverable ? continuation : undefined,
    );
  }

  function deny(
    audience,
    forbidden = false,
    reauthenticate = state().status === "verified" || Boolean(recoveryIdentity),
  ) {
    if (reauthenticate) returnTarget.clear();
    recoveryIdentity = undefined;
    tabs.rememberRestorationBlock?.("blocked");
    clear({
      status: forbidden ? "forbidden" : "signed-out",
      audience,
      ...(reauthenticate && { reauthenticate }),
    });
  }

  async function verify(candidate, audience, expected, stamp, signal) {
    const verified = await request(
      {
        path: "/auth/me",
        signal: signal
          ? AbortSignal.any([privateWork.signal, signal])
          : privateWork.signal,
      },
      candidate.accessToken,
    );
    if (!current(stamp) || signal?.aborted) return null;
    if (verified.error && ![401, 403].includes(verified.error.status)) {
      unavailable(audience, verified, expected, false);
      return null;
    }
    const identity =
      verified.status === 200 ? parseIdentity(verified.data, audience) : null;
    if (
      !identity ||
      Date.parse(candidate.expiresAt) <= now() ||
      (expected && !sameIdentity(expected, identity))
    ) {
      deny(audience, verified.error?.status === 403);
      return null;
    }
    return identity;
  }

  function continuesStaff(continuation, audience, identity) {
    return (
      continuation &&
      continuation === staffContinuation &&
      continuation.audience === audience &&
      sameIdentity(continuation.identity, identity)
    );
  }

  function establish(candidate, identity, audience, continuation) {
    const previous = state();
    if (
      previous.audience === audience &&
      ((previous.status === "verified" &&
        sameIdentity(previous.identity, identity)) ||
        (previous.status === "pending" &&
          continuesStaff(continuation, audience, identity)))
    ) {
      manager.close();
      admin.close();
    } else {
      manager.reset();
      admin.reset();
    }
    staffContinuation = undefined;
    passwords.renewed();
    recoveryIdentity = undefined;
    tabs.rememberRestorationBlock?.(null);
    publish({
      status: "verified",
      audience,
      identity,
      accessToken: candidate.accessToken,
      expiresAt: candidate.expiresAt,
      revision: ++revision,
    });
  }

  function renew(audience, expected, continuation) {
    if (renewal?.stamp === generation) return renewal.promise;
    if (!isAudience(audience)) return Promise.resolve();
    const previous = state();
    let staffLogin;
    if (
      audience === "employee" &&
      ["MANAGER", "ADMIN"].includes(expected?.role) &&
      previous.audience === audience
    ) {
      if (
        previous.status === "verified" &&
        sameIdentity(previous.identity, expected)
      ) {
        staffLogin = { audience, identity: expected };
      } else if (
        previous.status === "pending" &&
        continuesStaff(continuation, audience, expected)
      ) {
        staffLogin = continuation;
      }
    }
    const stamp = generation;
    const promise = tabs
      .lock(async () => {
        if (!current(stamp) || tabs.read().blocked || logoutIntent)
          return false;
        // A rotating request may already have consumed the cookie when the caller leaves.
        const response = await request({
          path: cookieRoute(audience, "refresh"),
          method: "POST",
        });
        if (!current(stamp)) return false;
        if (response.error?.status === 403) {
          deny(audience, true);
          return true;
        }
        if (
          response.error?.status === 401 &&
          deniedCodes.has(response.error.code)
        ) {
          deny(audience);
          return true;
        }
        const candidate =
          response.status === 200
            ? parseCredential(response.data, { now: now(), renewal: true })
            : null;
        if (!candidate) {
          const eligible =
            response.error?.status === 429 || response.error?.status === 503;
          unavailable(audience, response, expected, eligible, staffLogin);
          return true;
        }
        const identity = await verify(candidate, audience, expected, stamp);
        if (identity && current(stamp))
          establish(candidate, identity, audience, staffLogin);
        return true;
      })
      .then((worked) => {
        if (!current(stamp) || worked) return;
        if (tabs.read().readable && tabs.read().blocked) deny(audience);
        else unavailable(audience, null, expected, false);
      })
      .catch(() => {
        if (current(stamp)) unavailable(audience, null, expected, false);
      })
      .finally(() => {
        if (renewal?.promise === promise) renewal = undefined;
      });
    renewal = { stamp, promise };
    return promise;
  }

  function restore(audience) {
    const marker = synchronize();
    if (state().status !== "unresolved" || !isAudience(audience))
      return renewal?.promise;
    const previous = tabs.restorationBlock?.();
    if ((marker.readable && marker.blocked) || previous === "blocked") {
      deny(audience);
      return;
    }
    if (previous === "uncertain") {
      unavailable(audience, null, undefined, false);
      return;
    }
    publish({ status: "pending", audience });
    return renew(audience);
  }

  function retry() {
    synchronize();
    const snapshot = state();
    if (
      snapshot.status !== "unavailable" ||
      !snapshot.recoverable ||
      now() < snapshot.retryAt
    )
      return;
    publish({ status: "pending", audience: snapshot.audience });
    return renew(snapshot.audience, recoveryIdentity, staffContinuation);
  }

  async function acceptSignIn(audience, exchange, signal) {
    if (!isAudience(audience) || revocation || signingIn || signal?.aborted)
      return false;
    synchronize();
    // The UI requires sign-out first. A verified replacement also discards the old destination.
    if (state().status === "verified") returnTarget.clear();
    if (!logoutIntent) clear({ status: "pending", audience });
    let stamp = generation;
    signingIn = true;
    try {
      const outcome = await tabs.lock(async () => {
        if (!current(stamp) || revocation || signal?.aborted) return false;
        function holdRestoration() {
          const marker = tabs.write(true);
          observed = marker;
          return marker.readable && marker.blocked;
        }
        const replacingLogout = logoutIntent;
        if (replacingLogout) {
          if (!holdRestoration() || !current(stamp)) return false;
          logoutIntent = undefined;
          clear({ status: "pending", audience });
          stamp = generation;
        }
        let response;
        try {
          response = await exchange();
        } catch {
          if (current(stamp)) holdRestoration();
          return false;
        }
        if (!current(stamp)) return false;
        const { status, code } = response.error ?? {};
        if (
          (status === 400 &&
            ["INVALID_OTP", "INVALID_CHALLENGE"].includes(code)) ||
          (status === 409 &&
            ["CHALLENGE_EXPIRED", "OTP_ATTEMPTS_EXCEEDED"].includes(code)) ||
          status === 429
        ) {
          if (replacingLogout) {
            logoutIntent = { ...replacingLogout, marker: observed };
            publish({
              status: "signed-out",
              audience: replacingLogout.audience,
              logout: "unconfirmed",
              logoutMarker: observed.id,
              retryAt: replacingLogout.retryAt,
            });
          } else publish({ status: "signed-out", audience });
          return {
            error: apiError(status, { code }),
            retryAt: response.retryAt,
          };
        }
        // All other outcomes may have committed a replacement cookie.
        if (!holdRestoration() || signal?.aborted) return false;
        if (response.error) {
          unavailable(audience, null, undefined, false);
          return { error: apiError(status, { code }), restart: true };
        }
        const candidate =
          response.status === 200
            ? parseCredential(response.data, { now: now(), renewal: false })
            : null;
        const identity =
          candidate &&
          roleAudience[candidate.user.role] === audience &&
          (await verify(candidate, audience, candidate.user, stamp, signal));
        if (!identity || !current(stamp) || signal?.aborted) return false;
        const marker = tabs.write(false);
        if (!marker.readable || marker.blocked) return false;
        observed = marker;
        if (!current(stamp)) return false;
        establish(candidate, identity, audience);
        return true;
      });
      if (!outcome && current(stamp) && state().status === "pending") {
        unavailable(audience, null, undefined, false);
      }
      return outcome || false;
    } catch {
      if (current(stamp) && state().status === "pending") {
        unavailable(audience, null, undefined, false);
      }
      return false;
    } finally {
      signingIn = false;
    }
  }

  const expired = (credential) => Date.parse(credential.expiresAt) <= now();

  function writeScope(audience, signal, expected) {
    synchronize();
    const initial = state();
    if (
      signal?.aborted ||
      initial.status !== "verified" ||
      initial.audience !== audience ||
      (expected && !sameIdentity(initial.identity, expected))
    )
      return null;

    const stamp = generation;
    const sessionSignal = privateWork.signal;
    const combined = signal
      ? AbortSignal.any([sessionSignal, signal])
      : sessionSignal;
    const needsRenewal = expired(initial);
    return {
      stamp,
      sessionSignal,
      combined,
      prepare(joinRenewal = false) {
        if (!needsRenewal && !(joinRenewal && renewal?.stamp === stamp))
          return true;
        return waitFor(renew(audience, initial.identity), combined).then(
          () => current(stamp) && !combined.aborted,
        );
      },
      credential(onExpired) {
        if (!current(stamp) || combined.aborted) return null;
        const credential = state();
        if (
          credential.status !== "verified" ||
          credential.audience !== audience ||
          !sameIdentity(credential.identity, initial.identity)
        )
          return null;
        if (
          expired(credential) ||
          (needsRenewal && credential.revision <= initial.revision)
        ) {
          onExpired();
          return null;
        }
        return credential;
      },
    };
  }

  async function protectedWriteRequest(
    {
      audience,
      identity,
      reauthenticate = true,
      returnPath,
      prepareDispatch,
      beforeDispatch,
      onLoanDispatch,
    },
    args,
    signal,
  ) {
    const skipped = { ...cancelled(), notDispatched: true };
    const cancellation =
      args.method === "DELETE" &&
      audience === "customer" &&
      isCustomerRequestCancellation(args);
    if (
      isManagerApi(args.path) ||
      isAdminApi(args.path) ||
      identity?.role === "ADMIN"
    )
      return { error: apiError(403), notDispatched: true };
    const upi = isUpiApiPath(args.path);
    const payment = isPaymentApi(args.path);
    const history = isHistoryApi(args.path);
    const self = isSelfService(args.path) || isSharedChallenge(args.path);
    if (isCardApi(args.path)) return skipped;
    const loan = isLoanApi(args.path);
    const allowed = self
      ? audience === "customer" &&
        identity?.role === "CUSTOMER" &&
        selfWrite(args) &&
        typeof beforeDispatch === "function" &&
        typeof prepareDispatch === "function" &&
        (!privateChallenge(args) || permitted(args, privateWork.signal))
      : loan
        ? audience === "customer" &&
          identity?.role === "CUSTOMER" &&
          loanRequestSpec(args, identity, signal) &&
          typeof beforeDispatch === "function" &&
          typeof prepareDispatch === "function"
        : history
          ? audience === "customer" &&
            isStatementWrite(args) &&
            typeof beforeDispatch === "function" &&
            typeof prepareDispatch === "function"
          : payment
            ? audience === "customer" && isPaymentWrite(args)
            : upi
              ? audience === "customer" && isCustomerUpiWrite(args)
              : cancellation ||
                (args.method === "POST" &&
                  !/^\/+(?:api\/v1\/+)?auth(?:\/|$)/i.test(args.path));
    if (!identity || roleAudience[identity.role] !== audience || !allowed)
      return skipped;
    const scope = writeScope(audience, signal, identity);
    if (!scope) return skipped;
    const ready = scope.prepare(true);
    if (ready !== true && !(await ready)) return skipped;
    // Preflight reads run with the renewed session. The synchronous
    // guard below checks their versions immediately before sending the write.
    if (prepareDispatch && !(await prepareDispatch())) return skipped;
    const credential = scope.credential(() => {
      if (!upi && !payment && !history && !loan) return deny(audience);
      deny(audience, false, reauthenticate);
      if (returnPath) returnTarget.remember(returnPath, identity.role);
    });
    if (
      !credential ||
      beforeDispatch?.() === false ||
      scope.combined.aborted ||
      (self && privateChallenge(args) && !permitted(args, scope.sessionSignal))
    )
      return skipped;

    const response = await request(
      loan
        ? loanRequestWithSignal(
            args,
            scope.combined,
            identity,
            scope.sessionSignal,
            onLoanDispatch,
          )
        : self && permitted(args, scope.sessionSignal)
          ? Object.assign(args, { signal: scope.sessionSignal })
          : { ...args, signal: scope.combined },
      credential.accessToken,
      ...(loan || self ? ["CUSTOMER"] : []),
    );
    if (!current(scope.stamp) || scope.combined.aborted) return cancelled();
    if (self && args.path === email) {
      let confirmed = response.status === 204 && response.data === null;
      if (
        !confirmed &&
        (!response.error ||
          response.error.code === "CHALLENGE_ALREADY_CONSUMED" ||
          response.error.status === 401 ||
          ["NETWORK", "INVALID_RESPONSE", "CANCELLED"].includes(
            response.error.status,
          ) ||
          response.error.status >= 500 ||
          response.error.status === 409)
      ) {
        const check = await request(
          { path: profile, signal: scope.sessionSignal },
          credential.accessToken,
          "CUSTOMER",
        );
        if (!current(scope.stamp)) return cancelled();
        confirmed =
          check.status === 200 &&
          check.data?.email === args.body.email &&
          check.data?.customerId === emailOwner.get(args);
      } else if (!confirmed) return response;
      observed = tabs.write(true);
      returnTarget.clear();
      tabs.rememberRestorationBlock?.("blocked");
      clear({
        status: "signed-out",
        audience,
        emailChange: confirmed ? "confirmed" : "unconfirmed",
      });
      return cancelled();
    }
    const { status, code } = response.error ?? {};
    if (
      (response.invalidBearer ||
        (status === 401 &&
          (code === "AUTHENTICATION_FAILED" ||
            (self && code === "AUTHENTICATION_REQUIRED") ||
            loan ||
            payment ||
            history ||
            reauthenticate === "check-account-closure" ||
            reauthenticate === "check-upis" ||
            reauthenticate === "restart-upi-pin" ||
            reauthenticate === "check-branch-transfer"))) &&
      state().revision === credential.revision
    ) {
      deny(audience, false, reauthenticate);
      if (returnPath) returnTarget.remember(returnPath, identity.role);
      return cancelled();
    }
    return response;
  }

  async function customerCardWrite(
    { identity, revision, guard, returnPath },
    args,
    signal,
  ) {
    const skipped = { ...cancelled(), notDispatched: true };
    const write = cardWriteSpec(args);
    if (
      identity?.role !== "CUSTOMER" ||
      !signal ||
      typeof guard !== "function" ||
      !write
    )
      return skipped;
    const scope = writeScope("customer", signal, identity);
    if (!scope || renewal?.stamp === scope.stamp) return skipped;
    const credential = scope.credential(() => {});
    if (!credential || credential.revision !== revision || !guard())
      return skipped;
    const response = await request(
      { ...args, signal: scope.combined },
      credential.accessToken,
      "CUSTOMER",
    );
    if (
      !current(scope.stamp) ||
      scope.combined.aborted ||
      state().revision !== revision ||
      expired(state()) ||
      !guard()
    )
      return cancelled();
    const { status, code } = response.error ?? {};
    if (
      status === 401 ||
      (write.reveal &&
        status === 403 &&
        code === "CARD_REVEAL_AUTHENTICATION_REQUIRED")
    ) {
      deny("customer", false, "check-cards");
      if (returnPath) returnTarget.remember(returnPath, "CUSTOMER");
    }
    return response;
  }

  const passwords = createPasswordService({
    request,
    state,
    writeScope,
    current,
    expired,
    deny,
    tabs,
    complete(audience) {
      observed = tabs.write(true);
      returnTarget.clear();
      tabs.rememberRestorationBlock?.("blocked");
      clear({ status: "signed-out", audience, passwordChanged: true });
    },
  });

  function revoke(intent) {
    const { audience, marker } = intent;
    publish({ status: "signed-out", audience, logout: "pending" });
    const promise = tabs
      .lock(async () => {
        const currentMarker = synchronize();
        const snapshot = state();
        if (
          logoutIntent !== intent ||
          !currentMarker.readable ||
          !currentMarker.blocked ||
          currentMarker.id !== marker.id ||
          snapshot.status !== "signed-out" ||
          snapshot.logout !== "pending" ||
          snapshot.audience !== audience
        )
          return;
        return request({
          path: cookieRoute(audience, "logout"),
          method: "POST",
        });
      })
      .catch(() => undefined)
      .then((response) => {
        synchronize();
        if (logoutIntent !== intent) return;
        if (response?.status === 204) {
          logoutIntent = undefined;
          publish({ status: "signed-out", audience, logout: "confirmed" });
          return;
        }
        intent.retryAt = response?.retryAt ?? 0;
        publish({
          status: "signed-out",
          audience,
          logout: marker.readable ? "unconfirmed" : "superseded",
          ...(marker.readable && { logoutMarker: marker.id }),
          retryAt: intent.retryAt,
        });
      })
      .finally(() => {
        revocation = undefined;
      });
    revocation = promise;
    return promise;
  }

  function retrySignOut(markerId) {
    const marker = synchronize();
    const snapshot = state();
    const intent = logoutIntent;
    if (
      revocation ||
      !intent ||
      snapshot.status !== "signed-out" ||
      snapshot.logout !== "unconfirmed" ||
      snapshot.audience !== intent.audience ||
      markerId !== snapshot.logoutMarker ||
      markerId !== intent.marker.id ||
      markerId !== marker.id ||
      !marker.readable ||
      !marker.blocked ||
      now() < intent.retryAt
    )
      return;
    return revoke(intent);
  }

  function signOut() {
    synchronize();
    const snapshot = state();
    const quarantinedStaff =
      staffContinuation &&
      staffContinuation.audience === snapshot.audience &&
      ["unavailable", "pending"].includes(snapshot.status);
    if (
      (snapshot.status !== "verified" && !quarantinedStaff) ||
      !isAudience(snapshot.audience)
    )
      return;
    recoveryIdentity = undefined;
    returnTarget.clear();
    const marker = tabs.write(true);
    observed = marker;
    tabs.rememberRestorationBlock?.("blocked");
    clear({
      status: "signed-out",
      audience: snapshot.audience,
      logout: "pending",
    });
    logoutIntent = { audience: snapshot.audience, marker, retryAt: 0 };
    return revoke(logoutIntent);
  }

  function checkProtectedResponse(args, response, credential, stamp, signal) {
    if (signal.aborted || !current(stamp)) return cancelled();
    if (
      args.path === upiPinStatusPath &&
      state().revision !== credential.revision
    )
      return cancelled();
    if (rejectsCurrentIdentity(args, response)) {
      const active = state();
      if (
        active.status !== "verified" ||
        active.revision !== credential.revision ||
        !sameIdentity(active.identity, credential.identity)
      )
        return cancelled();
      deny(credential.audience);
    }
    return response;
  }

  async function authorizedRequest(args, signal, fileGuard) {
    synchronize();
    const initial = state();
    if (signal?.aborted) return cancelled();
    if (initial.status !== "verified") return { error: apiError(401) };
    if (
      isManagerApi(args.path) ||
      isAdminApi(args.path) ||
      initial.identity.role === "ADMIN"
    )
      return { error: apiError(403) };
    const history = isHistoryApi(args.path);
    const self = isSelfService(args.path) && args.responseMedia !== "jpeg";
    if (
      args.responseMedia === "jpeg" &&
      (initial.identity.role !== "CUSTOMER" ||
        !photoPath.test(args.path) ||
        args.headers !== undefined ||
        args.body !== undefined ||
        args.params !== undefined ||
        (args.method ?? "GET") !== "GET")
    )
      return { error: apiError(403) };
    if (
      (self && (initial.identity.role !== "CUSTOMER" || !selfRead(args))) ||
      (/^\/+(?:api\/v1\/+)?auth(?:\/|$)/i.test(args.path) &&
        args.path !== "/auth/me")
    )
      return { error: apiError(403) };
    const card = isCardApi(args.path) && args.path !== pending;
    const loan = isLoanApi(args.path);
    if (loan && (initial.identity.role !== "CUSTOMER" || !isLoanRead(args)))
      return { error: apiError(403) };
    if (card && (initial.identity.role !== "CUSTOMER" || !isCardRead(args)))
      return { error: apiError(403) };
    if (
      history &&
      (initial.identity.role !== "CUSTOMER" ||
        !(
          isHistoryRead(args) ||
          (fileGuard && isStatementFile(args) && fileGuard() === true)
        ))
    )
      return { error: apiError(403) };
    if (
      isPaymentApi(args.path) &&
      (initial.identity.role !== "CUSTOMER" || !isPaymentRead(args))
    )
      return { error: apiError(403) };
    if (
      isUpiApiPath(args.path) &&
      (initial.identity.role !== "CUSTOMER" || !isCustomerUpiRead(args))
    )
      return { error: apiError(403) };
    const stamp = generation;
    const combined = signal
      ? AbortSignal.any([privateWork.signal, signal])
      : privateWork.signal;
    const requestArgs = { ...args, signal: combined };
    const response = checkProtectedResponse(
      args,
      await request(
        requestArgs,
        initial.accessToken,
        ...(card ||
        loan ||
        self ||
        args.path === upiPinStatusPath ||
        args.responseMedia === "jpeg"
          ? [initial.identity.role]
          : []),
      ),
      initial,
      stamp,
      combined,
    );
    const safeRead =
      (args.method ?? "GET") === "GET" &&
      args.replay === "safe-read" &&
      !args.path.startsWith("/auth/");
    const finishRead = (result, credential) => {
      if (
        result.error?.status === 401 &&
        (history ||
          card ||
          loan ||
          (self && result.error.code === "AUTHENTICATION_REQUIRED") ||
          isInstructionPath(args.path)) &&
        current(stamp) &&
        state().revision === credential.revision
      )
        deny(credential.audience);
      return result;
    };
    if (!safeRead || !response.invalidBearer)
      return finishRead(response, initial);
    if (combined.aborted || !current(stamp)) return cancelled();
    if (state().revision === initial.revision) {
      await waitFor(renew(initial.audience, initial.identity), combined);
    }
    const renewed = state();
    if (combined.aborted || !current(stamp)) return cancelled();
    if (
      renewed.status !== "verified" ||
      renewed.revision <= initial.revision ||
      !sameIdentity(initial.identity, renewed.identity)
    )
      return response;
    if (
      fileGuard &&
      (!(await fileGuard(true)) ||
        combined.aborted ||
        !current(stamp) ||
        state().revision !== renewed.revision)
    )
      return cancelled();
    const result = checkProtectedResponse(
      args,
      await request(
        requestArgs,
        renewed.accessToken,
        ...(card ||
        loan ||
        self ||
        args.path === upiPinStatusPath ||
        args.responseMedia === "jpeg"
          ? [renewed.identity.role]
          : []),
      ),
      renewed,
      stamp,
      combined,
    );
    return finishRead(result, renewed);
  }

  const emailOwner = new WeakMap();
  function profileVerification({
    identity,
    kind,
    proposal,
    headers,
    customerId,
    prepareDispatch,
    beforeDispatch,
  }) {
    const owner = privateWork.signal;
    const revision = state().revision;
    const valid = () =>
      !owner.aborted &&
      state().revision === revision &&
      sameIdentity(identity, state().identity);
    if (!["link", "unlink", "email", "mobile"].includes(kind))
      throw new TypeError("Invalid verification purpose");
    proposal = proposal && Object.freeze({ ...proposal });
    headers = headers && Object.freeze({ ...headers });
    let busy = false,
      recovery,
      closed = false,
      dispatch;
    const channel = createChallengeChannel({
      kind,
      owner,
      proposal,
      headers,
      send: (raw) => dispatch(raw),
    });
    const close = () => {
      closed = true;
      owner.removeEventListener("abort", close);
      channel.close();
      recovery = undefined;
    };
    owner.addEventListener("abort", close, { once: true });
    async function run(step, code) {
      const previous = channel.end;
      const final = step === "complete";
      const replay = final && !!recovery;
      const guard = () =>
        !closed &&
        !owner.aborted &&
        channel.end === previous &&
        (replay ? live(recovery) : valid() && (!previous || live(previous)));
      if (
        busy ||
        !guard() ||
        (step === "start" && previous) ||
        !["start", "resend", "verify", "complete"].includes(step)
      )
        return { ...cancelled(), notDispatched: true };
      busy = true;
      const started = sample();
      let dispatched = false;
      const opts = {
        identity,
        audience: "customer",
        prepareDispatch: () => prepareDispatch(step, replay),
        beforeDispatch: () => {
          if (!guard() || !beforeDispatch(step, replay)) return false;
          dispatched = true;
          return true;
        },
      };
      dispatch = (raw) => {
        if (kind === "email" && final) emailOwner.set(raw, customerId);
        return protectedWriteRequest(opts, raw, owner);
      };
      try {
        const issue = () => channel.run(step, code, guard);
        const result = await (kind === "email" && final
          ? tabs.lock(issue)
          : issue());
        if (!result || !dispatched)
          return { ...cancelled(), notDispatched: true };
        if (owner.aborted || closed) return cancelled();
        if (final) {
          if (kind !== "mobile") close();
          if (kind === "mobile" && !recovery)
            recovery = deadline(started, 86400000);
          return result;
        }
        if (!valid()) return cancelled();
        return result;
      } catch {
        return { error: apiError("NETWORK"), notDispatched: !dispatched };
      } finally {
        dispatch = undefined;
        busy = false;
      }
    }
    return { run, close, valid, canRecover: () => live(recovery) };
  }

  const manager = createManagerSession({
    state,
    synchronize,
    renew,
    denyIdentity: deny,
    request,
    currentSignal: () => privateWork.signal,
    now,
  });

  const admin = createAdminSession({
    state,
    synchronize,
    renew,
    denyIdentity: deny,
    request,
    currentSignal: () => privateWork.signal,
    now,
  });

  return {
    manager,
    admin,
    profileVerification,
    returnTarget,
    restore,
    retry,
    acceptSignIn,
    passwordChangeRequest: passwords.passwordChangeRequest,
    passwordWorkflow: passwords.workflow,
    protectedWriteRequest,
    customerCardWrite,
    verifiedWorkSignal(identity) {
      synchronize();
      const active = state();
      return active.status === "verified" &&
        sameIdentity(active.identity, identity)
        ? privateWork.signal
        : null;
    },
    completePasswordChange: passwords.completePasswordChange,
    subscribeInvalidation(listener) {
      invalidations.add(listener);
      return () => invalidations.delete(listener);
    },
    signOut,
    retrySignOut,
    authorizedRequest: (args, signal) => authorizedRequest(args, signal),
    statementFile(args, signal, guard) {
      if (!isStatementFile(args) || typeof guard !== "function" || !signal)
        return { error: apiError(403) };
      return authorizedRequest({ ...args, replay: "safe-read" }, signal, guard);
    },
    dispose() {
      unsubscribe();
      tabs.dispose?.();
      invalidations.clear();
      clear({ status: "signed-out" });
    },
  };
}
