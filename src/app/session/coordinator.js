import { apiError } from "@/shared/http/errors";
import { createReturnTarget } from "./return-target";
import {
  cookieRoute,
  isAudience,
  parseCredential,
  parseIdentity,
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
  // Backend API §33.1 distinguishes profile eligibility from bearer expiry.
  return (
    (args.method ?? "GET").toUpperCase() === "GET" &&
    args.path === "/customers/me" &&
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
  let logoutIntent;
  let recoveryIdentity;
  let observed = tabs.read();

  const state = () => store.getState().auth;
  const publish = (value) => store.dispatch(updateSession(value));

  function clear(value) {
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

  function unavailable(audience, response, expected, recoverable) {
    recoveryIdentity = recoverable ? expected : undefined;
    tabs.rememberRestorationBlock?.("uncertain");
    clear({
      status: "unavailable",
      audience,
      retryAt: response?.retryAt ?? 0,
      recoverable,
    });
  }

  function deny(audience, forbidden = false) {
    recoveryIdentity = undefined;
    tabs.rememberRestorationBlock?.("blocked");
    clear({ status: forbidden ? "forbidden" : "signed-out", audience });
  }

  async function verify(candidate, audience, expected, stamp) {
    const verified = await request(
      { path: "/auth/me", signal: privateWork.signal },
      candidate.accessToken,
    );
    if (!current(stamp)) return null;
    if (verified.error && ![401, 403].includes(verified.error.status)) {
      unavailable(audience, verified, expected, false);
      return null;
    }
    const identity =
      verified.status === 200 ? parseIdentity(verified.data, audience) : null;
    if (!identity || (expected && !sameIdentity(expected, identity))) {
      deny(audience, verified.error?.status === 403);
      return null;
    }
    return identity;
  }

  function establish(candidate, identity, audience) {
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

  function renew(audience, expected) {
    if (renewal?.stamp === generation) return renewal.promise;
    if (!isAudience(audience)) return Promise.resolve();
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
          unavailable(audience, response, expected, eligible);
          return true;
        }
        const identity = await verify(candidate, audience, expected, stamp);
        if (identity && current(stamp))
          establish(candidate, identity, audience);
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
    return renew(snapshot.audience, recoveryIdentity);
  }

  // A future login should perform its cookie-setting request inside this callback.
  // Its credential never goes through Redux actions, RTK Query, or browser storage.
  async function acceptSignIn(audience, exchange) {
    if (!isAudience(audience) || revocation) return false;
    synchronize();
    if (!logoutIntent) clear({ status: "pending", audience });
    let stamp = generation;
    try {
      const established = await tabs.lock(async () => {
        if (!current(stamp) || revocation) return false;
        const startMarker = tabs.write(true);
        if (!startMarker.readable || !startMarker.blocked) return false;
        observed = startMarker;
        if (!current(stamp)) return false;
        if (logoutIntent) {
          // The replacement now owns the block. Its exchange may replace the cookie.
          logoutIntent = undefined;
          clear({ status: "pending", audience });
          stamp = generation;
        }
        const payload = await exchange();
        if (!current(stamp)) return false;
        const candidate = parseCredential(payload, {
          now: now(),
          renewal: false,
        });
        const identity =
          candidate && (await verify(candidate, audience, undefined, stamp));
        if (!identity || !current(stamp)) return false;
        const marker = tabs.write(false);
        if (!marker.readable || marker.blocked) return false;
        observed = marker;
        if (!current(stamp)) return false;
        establish(candidate, identity, audience);
        return true;
      });
      if (!established && current(stamp) && state().status === "pending") {
        unavailable(audience, null, undefined, false);
      }
      return established === true;
    } catch {
      if (current(stamp) && state().status === "pending") {
        unavailable(audience, null, undefined, false);
      }
      return false;
    }
  }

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
    if (snapshot.status !== "verified" || !isAudience(snapshot.audience))
      return;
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

  async function authorizedRequest(args, signal) {
    synchronize();
    const initial = state();
    if (signal?.aborted) return cancelled();
    if (initial.status !== "verified") return { error: apiError(401) };
    const stamp = generation;
    const combined = signal
      ? AbortSignal.any([privateWork.signal, signal])
      : privateWork.signal;
    const requestArgs = { ...args, signal: combined };
    const response = checkProtectedResponse(
      args,
      await request(requestArgs, initial.accessToken),
      initial,
      stamp,
      combined,
    );
    const safeRead =
      (args.method ?? "GET") === "GET" &&
      args.replay === "safe-read" &&
      !args.path.startsWith("/auth/");
    if (!safeRead || !response.invalidBearer) return response;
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
    return checkProtectedResponse(
      args,
      await request(requestArgs, renewed.accessToken),
      renewed,
      stamp,
      combined,
    );
  }

  return {
    returnTarget,
    restore,
    retry,
    acceptSignIn,
    signOut,
    retrySignOut,
    authorizedRequest,
    dispose() {
      unsubscribe();
      tabs.dispose?.();
      generation += 1;
      privateWork.abort();
    },
  };
}
