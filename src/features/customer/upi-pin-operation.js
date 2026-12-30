import { z } from "zod";
import {
  isUpiUuid,
  pinActions,
  upiPinPath,
  upiPinVerifyPath,
} from "@/shared/http/upi-paths";
import { upiPagePath } from "@/shared/navigation/customer-paths";
import { codeSchema, maxCodeLength } from "@/shared/verification/email-code";
import {
  beforeEnd,
  clockSample,
  privateUpiWrite,
  waitingUntil,
} from "./upi-operation";
import { pinWait, blockPin, observePinWait } from "./payment-session";
import { pinSchema } from "./upi-contract";
import { invalidatePinStatus } from "./upi-queries";

const instant = z.iso
  .datetime()
  .refine((value) => Number.isFinite(Date.parse(value)));
const challengeShape = z.object({
  status: z.enum(["SECOND_FACTOR_REQUIRED", "VERIFIED"]),
  challengeId: z.string().refine(isUpiUuid),
  expiresAt: instant,
  serverTime: instant,
  codeLength: z.int().min(1).max(maxCodeLength).optional(),
  resendAvailableAt: instant.optional(),
  consumptionExpiresAt: instant.optional(),
  resendOutcome: z.enum(["REUSED", "REQUESTED"]).optional(),
});

const deadline = (instant, server, started, previous) => {
  const expiry = Date.parse(instant);
  const offset = expiry - server;
  const candidate = {
    expiry,
    mono: started.mono + offset,
    wall: started.wall + offset,
  };
  if (expiry !== previous?.expiry) return candidate;
  return {
    expiry,
    mono: Math.min(candidate.mono, previous.mono),
    wall: Math.min(candidate.wall, previous.wall),
  };
};

export const awaitingResend = (end, now = clockSample()) =>
  Boolean(end && (now.wall < end.wall || now.mono < end.mono));

export function parsePinChallenge(
  response,
  stage,
  started,
  previous,
  now = clockSample(),
) {
  if (response.status !== (stage === "verify" ? 200 : 202) || response.error)
    return null;
  const parsed = challengeShape.safeParse(response.data);
  if (!parsed.success) return null;
  const data = parsed.data;
  const verified = data.status === "VERIFIED";
  if (stage === "verify" && (!verified || data.challengeId !== previous?.id))
    return null;
  const server = Date.parse(data.serverTime);
  const end = deadline(data.expiresAt, server, started, previous?.end);
  if (!beforeEnd(end, now)) return null;

  if (verified) {
    if (previous?.id && previous.id !== data.challengeId) return null;
    if (
      !data.consumptionExpiresAt ||
      data.consumptionExpiresAt !== data.expiresAt ||
      data.resendOutcome === "REQUESTED"
    )
      return null;
    return { id: data.challengeId, end, verified };
  }
  if (!data.codeLength || !data.resendAvailableAt || data.consumptionExpiresAt)
    return null;
  if (previous?.id === data.challengeId && previous.end.expiry !== end.expiry)
    return null;
  const resend = deadline(
    data.resendAvailableAt,
    server,
    started,
    previous?.resend,
  );
  // A configured cooldown can outlast a code. Expiry still ends this intent.
  if (
    (data.resendOutcome === "REQUESTED" && resend.expiry < server) ||
    (data.resendOutcome === "REUSED" && resend.expiry < server)
  )
    return null;
  return {
    id: data.challengeId,
    end,
    resend,
    verified,
    codeLength: data.codeLength,
    deliveryRequested: data.resendOutcome === "REQUESTED",
  };
}

const clearMessage = {
  UPI_PIN_ALREADY_SET:
    "A UPI PIN already exists. Choose Change UPI PIN if you know it, or Reset UPI PIN.",
  UPI_PIN_NOT_SET: "The bank requires you to choose Setup UPI PIN first.",
  INVALID_UPI_PIN:
    "The current UPI PIN was incorrect. Re-enter all PIN fields to make a fresh attempt.",
  STRONG_AUTHENTICATION_REQUIRED:
    "This verification is no longer valid. Start again and request an email code.",
  INVALID_CHALLENGE:
    "This verification is no longer valid. Start again and request an email code.",
  CHALLENGE_EXPIRED: "The email verification expired. Start again.",
  OTP_ATTEMPTS_EXCEEDED:
    "The bank refused further attempts with this verification. Start again.",
  VALIDATION_FAILED:
    "The bank refused the submitted details. Start the PIN action again.",
  UPI_PIN_TEMPORARILY_BLOCKED:
    "The bank temporarily blocked operations that require the current UPI PIN. A reset does not clear that block.",
};
const pendingMessage = {
  INVALID_OTP: "That email code is incorrect. Check your email and try again.",
  RATE_LIMIT_EXCEEDED:
    "The bank is limiting verification attempts. Wait before trying again.",
  OTP_DELIVERY_UNAVAILABLE:
    "Email verification delivery is temporarily unavailable.",
  OTP_RATE_LIMIT_UNAVAILABLE: "Email verification is temporarily unavailable.",
  UPI_PIN_UNAVAILABLE: "The bank’s UPI PIN service is temporarily unavailable.",
};
const empty = Object.freeze({
  action: null,
  stage: "choose",
  busy: false,
  notice: null,
  until: null,
  resend: null,
  codeLength: null,
  verifyRetry: false,
  retryAt: 0,
  changeRetryAt: 0,
  blockNotice: false,
});
const failure = (text) => ({ kind: "error", text });
const unknownFinal = {
  kind: "unknown",
  text: "The bank’s PIN update outcome is unconfirmed. Check the current PIN status before starting a new action.",
};

export function createCustomerUpiPin() {
  let scope;
  let intent;
  let work;
  let timer;
  let view = empty;
  const listeners = new Set();
  function publish(fields) {
    view = { ...view, ...fields };
    for (const listener of listeners) listener();
  }

  function wipe(note) {
    clearTimeout(timer);
    if (work?.intent === intent && work) clearPayload(work);
    if (intent) {
      intent.body = intent.proof = intent.retryCode = null;
      intent.controller.abort();
    }
    intent = null;
    publish({
      action: null,
      stage: "choose",
      until: null,
      resend: null,
      codeLength: null,
      verifyRetry: false,
      ...(note && { notice: note }),
    });
  }

  function expire() {
    const proof = intent?.proof;
    if (!proof) return;
    clearTimeout(timer);
    const now = clockSample();
    if (!beforeEnd(proof.end, now)) {
      wipe(
        work?.finalDispatched
          ? unknownFinal
          : failure("The email verification expired. Start again."),
      );
      return;
    }
    timer = setTimeout(
      expire,
      Math.min(
        2_147_483_647,
        proof.end.wall - now.wall,
        proof.end.mono - now.mono,
      ),
    );
  }

  function connect(store, identity, signal) {
    if (!signal || signal.aborted || scope?.signal === signal) return;
    const active = { store, identity, signal };
    scope = active;
    observePinWait(signal, (changeRetryAt) => {
      if (scope === active) publish({ changeRetryAt, blockNotice: true });
    });
    window.addEventListener("focus", expire);
    window.addEventListener("pageshow", expire);
    document.addEventListener("visibilitychange", expire);
    signal.addEventListener(
      "abort",
      () => {
        window.removeEventListener("focus", expire);
        window.removeEventListener("pageshow", expire);
        document.removeEventListener("visibilitychange", expire);
        if (scope !== active) return;
        wipe();
        scope = work = null;
        publish(empty);
      },
      { once: true },
    );
  }

  const blocked = (action) =>
    view.retryAt > Date.now() ||
    (action === "change" &&
      Math.max(view.changeRetryAt, pinWait(scope?.signal)) > Date.now());

  function choose(action, route) {
    if (!scope || work || !pinActions.includes(action) || blocked(action))
      return;
    wipe();
    intent = {
      action,
      route,
      controller: new AbortController(),
      body: null,
      proof: null,
      retryCode: null,
    };
    publish({ action, stage: "edit", notice: null });
  }

  function leave(route) {
    if (intent?.route !== route) return;
    wipe(work?.finalDispatched ? unknownFinal : undefined);
  }

  function clearPayload(job) {
    job.request.body = undefined;
    job.request.path = undefined;
    job.proof = null;
  }

  function run(stage, route, values) {
    const active = scope;
    const current = intent;
    if (
      !active ||
      !current ||
      current.route !== route ||
      work ||
      blocked(current.action)
    )
      return;
    const proof = current.proof;
    if (proof && !beforeEnd(proof.end)) {
      expire();
      return;
    }
    let path = upiPinPath(current.action);
    let body;
    if (stage === "request") {
      if (
        !["edit", "request", "email"].includes(view.stage) ||
        proof?.verified ||
        (proof && awaitingResend(proof.resend))
      )
        return;
      if (view.stage === "edit") {
        const parsed = pinSchema(current.action).safeParse(values);
        if (!parsed.success) return;
        const { currentPin, newPin } = parsed.data;
        const pins =
          current.action === "change" ? { currentPin, newPin } : { newPin };
        current.body = Object.freeze(pins);
      }
      body = current.body;
      if (!body) return;
      current.retryCode = null;
    } else if (stage === "verify") {
      if (view.stage !== "email" || !proof || proof.verified) return;
      const parsed = codeSchema(proof.codeLength).safeParse(
        current.retryCode ?? values,
      );
      if (!parsed.success) return;
      path = upiPinVerifyPath(proof.id);
      body = parsed.data;
    } else {
      if (stage !== "complete" || view.stage !== "verified" || !proof?.verified)
        return;
      body = { ...current.body, verificationChallengeId: proof.id };
    }

    const job = {
      intent: current,
      proof,
      request: { method: "POST", path, body },
      started: null,
      finalDispatched: false,
    };
    work = job;
    publish({
      busy: true,
      notice: null,
      ...(stage === "request" && {
        stage: proof ? "email" : "request",
        verifyRetry: false,
      }),
    });

    return execute(stage, active, job);
  }

  async function execute(stage, active, job) {
    const { identity, store, signal } = active;
    const current = job.intent;
    const stillValid = () =>
      scope === active &&
      intent === current &&
      current.proof === job.proof &&
      !blocked(current.action) &&
      (!job.proof || beforeEnd(job.proof.end));
    try {
      const response = await privateUpiWrite(
        store,
        {
          audience: "customer",
          identity,
          reauthenticate: "restart-upi-pin",
          returnPath: upiPagePath,
          prepareDispatch: stillValid,
          beforeDispatch: () => {
            if (!stillValid()) return false;
            if (
              stage === "request" &&
              job.proof &&
              awaitingResend(job.proof.resend)
            )
              return false;
            job.started = clockSample();
            job.finalDispatched = stage === "complete";
            if (job.finalDispatched)
              queueMicrotask(() => {
                // The coordinator has handed the request to transport. Keep
                // only the deadline and the eventual receipt for this action.
                if (work !== job || intent !== current) return;
                current.body = current.retryCode = null;
                current.proof = { ...current.proof, id: null };
                clearPayload(job);
              });
            return true;
          },
        },
        job.request,
        // A completion can settle after leaving. Discard all inputs immediately
        // on leave and keep the in-flight result only for the same session.
        stage === "complete" ? signal : current.controller.signal,
      );

      if (scope !== active) return;
      const status = response.error?.status;
      const code = response.error?.code;
      if (
        job.finalDispatched ||
        (status === 409 &&
          ["UPI_PIN_ALREADY_SET", "UPI_PIN_NOT_SET"].includes(code))
      )
        invalidatePinStatus(store, identity.userId);
      const retryAt = waitingUntil(response);
      if (code === "UPI_PIN_TEMPORARILY_BLOCKED" && status === 429) {
        blockPin(signal, retryAt);
        publish({
          blockNotice: true,
          changeRetryAt: Math.max(view.changeRetryAt, retryAt),
        });
      } else if (retryAt) publish({ retryAt: Math.max(view.retryAt, retryAt) });

      if (stage === "complete" && job.finalDispatched) {
        const knownUnavailable =
          status === 503 &&
          ["UPI_PIN_UNAVAILABLE", "OTP_RATE_LIMIT_UNAVAILABLE"].includes(code);
        const refused =
          typeof status === "number" && status >= 400 && status < 500;
        let outcome;
        if (
          response.status === 204 &&
          response.data === null &&
          !response.error
        )
          outcome = {
            kind: "confirmed",
            text: "The bank confirmed the UPI PIN update.",
          };
        else if (refused || knownUnavailable)
          outcome = failure(
            clearMessage[code] ??
              pendingMessage[code] ??
              "The bank refused the PIN update. Start again when ready.",
          );
        else outcome = unknownFinal;
        if (intent === current) wipe(outcome);
        else publish({ notice: outcome });
        return;
      }

      if (intent !== current) return;
      const proof = job.proof;
      if (proof && !beforeEnd(proof.end)) {
        expire();
        return;
      }
      if (!job.started || response.notDispatched) {
        wipe(
          failure(
            "Verification could not continue. Start the PIN action again.",
          ),
        );
        return;
      }

      const challenge = parsePinChallenge(response, stage, job.started, proof);
      if (challenge) {
        if (current.action === "change") publish({ blockNotice: false });
        current.proof = challenge;
        current.retryCode = null;
        publish({
          stage: challenge.verified ? "verified" : "email",
          until: challenge.end,
          resend: challenge.resend ?? null,
          codeLength: challenge.codeLength ?? null,
          verifyRetry: false,
          notice: challenge.verified
            ? {
                kind: "info",
                text: "Email verification is complete. Confirm the PIN update below.",
              }
            : {
                kind: "info",
                text: challenge.deliveryRequested
                  ? "The bank requested email code delivery."
                  : "Use the current code from your registered email.",
              },
        });
        expire();
      } else if (clearMessage[code] && status >= 400 && status < 500) {
        wipe(failure(clearMessage[code]));
      } else if (
        stage === "request" &&
        (typeof status !== "number" || status === 429 || status >= 500)
      ) {
        // A resend may have replaced the code without returning a receipt.
        // Require a new explicit initiation before any further verification.
        if (proof) current.proof = { ...proof, id: null };
        publish({
          stage: "request",
          notice: failure(
            pendingMessage[code] ??
              "Email code request is unconfirmed. You can request verification again for the same PIN action.",
          ),
        });
      } else if (pendingMessage[code] || status === 429) {
        current.retryCode = null;
        publish({
          verifyRetry: false,
          notice: failure(
            pendingMessage[code] ?? pendingMessage.RATE_LIMIT_EXCEEDED,
          ),
        });
      } else if (["NETWORK", "CANCELLED"].includes(status) || status >= 500) {
        current.retryCode = job.request.body;
        publish({
          verifyRetry: true,
          notice: failure(
            "Verification is unconfirmed. Retry verification with the same code or restart the PIN action.",
          ),
        });
      } else {
        wipe(
          failure(
            "The bank did not return usable verification. Start the PIN action again.",
          ),
        );
      }
    } finally {
      clearPayload(job);
      if (work === job) {
        work = null;
        publish({ busy: false });
      }
    }
  }

  return {
    connect,
    choose,
    run,
    leave,
    get: () => view,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
