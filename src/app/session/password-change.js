import { createChallengeChannel, live } from "@/shared/http/private-challenge";
import { passwordSpec } from "@/shared/http/password-change";
import { apiError } from "@/shared/http/errors";
import { sameIdentity } from "./auth-state";

const cancelled = (restart = false) => ({
  error: apiError("CANCELLED"),
  ...(restart && { restart: true }),
});
export function createPasswordService({
  request,
  state,
  writeScope,
  current,
  expired,
  deny,
  tabs,
  complete,
}) {
  let attempt;
  function clear() {
    attempt?.dispose();
    attempt = undefined;
  }
  function renewed() {
    if (attempt && !attempt.renewing) clear();
  }
  function workflow() {
    const owner = new AbortController();
    async function perform(audience, input, signal, final) {
      const spec = passwordSpec(audience, input);
      if (
        !spec ||
        final !== (spec.step === "complete") ||
        owner.signal.aborted ||
        signal?.aborted
      )
        return cancelled();
      const start = spec.step === "start";
      const scope = writeScope(audience, signal);
      if (!scope) return cancelled();
      const { stamp, sessionSignal, combined } = scope;
      const initial = state();
      const previous = attempt;
      if (previous?.busy && !(start && previous.renewing)) return cancelled();
      if (
        !start &&
        (previous?.owner !== owner ||
          previous.revision !== initial.revision ||
          !previous.channel.matches(spec))
      )
        return cancelled(true);
      const same =
        start &&
        !previous?.busy &&
        previous?.owner === owner &&
        previous.revision === initial.revision &&
        previous.proposal.currentPassword === spec.body.currentPassword &&
        previous.proposal.newPassword === spec.body.newPassword &&
        live(previous.channel.end);
      if (start && !same) {
        clear();
        const proposal = Object.freeze(spec.body);
        const entry = { owner, proposal, revision: initial.revision };
        const channel = createChallengeChannel({
          kind: audience === "customer" ? "password" : "employee",
          owner: sessionSignal,
          proposal,
          send: (args) => entry.send(args),
        });
        const dispose = () => {
          clearTimeout(entry.timer);
          signal?.removeEventListener("abort", discard);
          owner.signal.removeEventListener("abort", discard);
          channel.close();
        };
        const discard = () => {
          if (attempt === entry) clear();
        };
        owner.signal.addEventListener("abort", discard, { once: true });
        signal?.addEventListener("abort", discard, { once: true });
        attempt = Object.assign(entry, { channel, dispose });
      }
      const active = attempt;
      active.busy = true;
      active.renewing = true;
      let dispatched = false;
      const abort = () => {
        if (attempt === active && !dispatched) clear();
      };
      signal?.addEventListener("abort", abort, { once: true });
      const valid = () =>
        attempt === active &&
        !owner.signal.aborted &&
        !combined.aborted &&
        current(stamp) &&
        state().status === "verified" &&
        sameIdentity(initial.identity, state().identity);
      const guard = () =>
        valid() && state().revision === active.revision && !expired(state());
      const dispatch = async () => {
        const credential = scope.credential(() =>
          deny(audience, false, "expired"),
        );
        if (!credential || !valid()) return cancelled(true);
        active.send = (raw) => {
          if (!guard()) return cancelled(true);
          if (raw.body.verificationChallengeId) dispatched = true;
          return request(
            Object.assign(raw, {
              signal: dispatched ? sessionSignal : combined,
            }),
            credential.accessToken,
            credential.identity.role,
          );
        };
        if (credential.revision !== active.revision) {
          if (
            !start &&
            (audience !== "employee" || !final || !active.channel.matches(spec))
          )
            return cancelled(true);
          active.revision = credential.revision;
          if (final) {
            // Employee initiation can explicitly re-establish a still-verified proof.
            const resumed = await active.channel.run("start", undefined, guard);
            if (
              !guard() ||
              !resumed ||
              resumed.error ||
              !active.channel.matches(spec)
            )
              return cancelled(true);
          }
        }
        if (!guard() || (!start && !active.channel.matches(spec)))
          return cancelled(true);
        const result = await active.channel.run(
          spec.step,
          spec.body.code,
          guard,
        );
        if (!current(stamp) || state().revision !== credential.revision)
          return cancelled(true);
        if (!dispatched && !guard()) return cancelled(true);
        if (result?.notDispatched) return cancelled(true);
        if (result?.invalidBearer) {
          deny(audience, false, "expired");
          return cancelled();
        }
        if (
          final &&
          dispatched &&
          result?.status === 204 &&
          result.data === null
        ) {
          complete(audience);
          return result;
        }
        if (!result) return cancelled(true);
        return result;
      };
      try {
        const ready = scope.prepare(true);
        if (ready !== true && !(await ready)) {
          if (attempt === active) clear();
          return cancelled();
        }
        active.renewing = false;
        const result = final ? await tabs.lock(dispatch) : await dispatch();
        if (!result) {
          if (attempt === active) clear();
          return { error: apiError("COORDINATION_UNAVAILABLE") };
        }
        if (attempt === active) {
          const error = result.error;
          const retryable =
            error &&
            (!start || same) &&
            [400, 429, 503].includes(error.status) &&
            [
              "INVALID_OTP",
              "RATE_LIMIT_EXCEEDED",
              "OTP_RATE_LIMIT_UNAVAILABLE",
              "PASSWORD_CHANGE_UNAVAILABLE",
            ].includes(error.code);
          if (final || (error && !retryable)) {
            clear();
          } else if (!error && active.channel.end) {
            clearTimeout(active.timer);
            const end = active.channel.end;
            const delay = Math.min(
              end.mono - performance.now(),
              end.wall - Date.now(),
            );
            active.timer = setTimeout(
              () => {
                if (attempt === active) clear();
              },
              Math.min(2147483647, Math.max(0, delay)),
            );
          }
        }
        return result;
      } catch {
        if (attempt === active) clear();
        return { error: apiError("NETWORK") };
      } finally {
        active.busy = false;
        active.renewing = false;
        active.send = undefined;
        signal?.removeEventListener("abort", abort);
      }
    }
    return {
      passwordChangeRequest: (audience, args, signal) =>
        perform(audience, args, signal, false),
      completePasswordChange: (audience, args, signal) =>
        perform(audience, args, signal, true),
      dispose: () => owner.abort(),
    };
  }
  const direct = workflow();
  return {
    passwordChangeRequest: direct.passwordChangeRequest,
    completePasswordChange: direct.completePasswordChange,
    workflow,
    clear,
    renewed,
  };
}
