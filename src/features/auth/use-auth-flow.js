import { useEffect } from "react";
import { useClock } from "@/shared/verification/clock";
import { useWorkflow } from "./workflow";
import { createAuthCommands, unexpected } from "./commands";
import {
  describeError,
  ended,
  monotonic,
  readChallenge,
  uncertain,
} from "./challenge";

const resendNotice = (challenge) =>
  challenge.outcome === "REUSED"
    ? "You can still use your current code."
    : "Code request processed. Check your email.";

const purposes = {
  register: "REGISTER_CUSTOMER",
  id: "FORGOT_USER_ID",
  reset: "FORGOT_PASSWORD",
  change: "CHANGE_PASSWORD",
};

export function useAuthFlow({ flow, audience, session, registrationErrors }) {
  const { view, update, restart, expire, run, privateValues, put, forget } =
    useWorkflow(session);
  const commands = createAuthCommands(
    session.publicRequest,
    privateValues.current.passwordWorkflow ?? session,
  );
  const employee = audience === "employee";
  const { challenge, retryAt = 0 } = view;
  const deadline = view.proof
    ? view.proof.expires
    : flow === "change"
      ? challenge?.expires
      : undefined;
  const clock = useClock(deadline, retryAt);
  const limited = retryAt > clock.wall;
  const proofExpired =
    view.proof?.expires != null && clock.mono >= view.proof.expires;
  const changeExpired =
    flow === "change" && deadline != null && clock.mono >= deadline;
  useEffect(() => {
    if (changeExpired) expire();
  }, [changeExpired, expire]);

  const fail = (result, set, phase, patch) => {
    if (flow === "change" && result?.restart) {
      restart();
      return;
    }
    const issue = result?.error ? result : unexpected();
    if (flow === "change" && ended(issue)) forget();
    set({
      error: describeError(issue, phase),
      retryAt: issue.retryAt ?? 0,
      ...(ended(issue) && { blocked: true }),
      ...patch,
    });
  };

  function enterCode(result, set, status, business) {
    const parsed = readChallenge(result, status, business);
    if (!parsed) {
      fail(result, set, flow);
      return false;
    }
    set({ step: "code", challenge: parsed, rotation: view.rotation + 1 });
    return true;
  }

  function acceptPasswordChallenge(result, passwords, set, previous) {
    if (
      employee &&
      result.status === 202 &&
      result.data?.status === "VERIFIED"
    ) {
      const received = monotonic();
      const proof = readChallenge(result, 202, "VERIFIED", {
        previous,
        proof: true,
        received,
      });
      if (proof?.expires == null || proof.expires <= received) {
        forget();
        set({
          step: "uncertain",
          challenge: undefined,
          proof: undefined,
          error:
            "The verified password change is no longer usable. Start again.",
        });
        return;
      }
      put("passwords", passwords);
      set({ step: "finish", proof });
      return;
    }

    const pending = readChallenge(result, 202, "SECOND_FACTOR_REQUIRED", {
      previous,
    });
    if (!pending) {
      fail(result, set, previous ? "resend" : flow, {
        ...(previous &&
          (!result.error || uncertain(result)) && {
            rotation: view.rotation + 1,
          }),
      });
      return;
    }
    put("passwords", passwords);
    set({
      step: "code",
      challenge: pending,
      rotation:
        pending.outcome === "REUSED" ? view.rotation : view.rotation + 1,
      ...(previous && { notice: resendNotice(pending) }),
    });
  }

  function initiate(values) {
    return run(async (signal, set) => {
      if (flow === "login") {
        const pending = commands.login(audience, values, signal);
        set({ rotation: view.rotation + 1 });
        enterCode(await pending, set, 200, "SECOND_FACTOR_REQUIRED");
      } else if (flow === "invitation") {
        const result = await commands.invite(values, signal);
        if (result.status === 204) set({ step: "done" });
        else
          fail(result, set, flow, {
            ...(uncertain(result) && { step: "uncertain" }),
          });
      } else if (flow === "change") {
        const workflow = session.passwordWorkflow?.();
        if (workflow) {
          privateValues.current.passwordWorkflow?.dispose();
          put("passwordWorkflow", workflow);
        }
        const result = await (
          workflow
            ? createAuthCommands(session.publicRequest, workflow)
            : commands
        ).change(audience, values, signal);
        if (signal.aborted) return;
        const { currentPassword, newPassword } = values;
        acceptPasswordChallenge(result, { currentPassword, newPassword }, set);
      } else {
        const result = await commands.recover(
          audience,
          flow,
          values.email ?? values.loginId,
          signal,
        );
        enterCode(result, set, employee ? 200 : 202, "VERIFICATION_REQUIRED");
      }
    });
  }

  function register() {
    return run(async (signal, set) => {
      const { identity, address, credentials } = privateValues.current;
      if (!identity || !address || !credentials) return;
      const result = await commands.register(
        {
          ...identity,
          address,
          loginId: credentials.loginId,
          password: credentials.newPassword,
        },
        signal,
      );
      if (signal.aborted) return;
      if (enterCode(result, set, 202, "VERIFICATION_REQUIRED")) {
        put("credentials", { loginId: credentials.loginId });
      } else {
        const errors = registrationErrors(result);
        if (errors) {
          put("credentials", { loginId: credentials.loginId });
          set(errors);
        } else if (!result.error || uncertain(result)) {
          forget();
          set({ step: "uncertain" });
        }
      }
    });
  }

  function resend() {
    return run(async (signal, set) => {
      if (flow === "change") {
        const passwords = privateValues.current.passwords;
        if (!passwords) return;
        const result = await commands.change(audience, passwords, signal);
        if (!signal.aborted)
          acceptPasswordChallenge(result, passwords, set, challenge);
        return;
      }
      const result = await commands.resend(
        audience,
        flow,
        challenge.id,
        signal,
      );
      if (signal.aborted) return;
      const business = employee
        ? flow === "login"
          ? "SECOND_FACTOR_REQUIRED"
          : "VERIFICATION_REQUIRED"
        : "RESENT";
      const parsed = readChallenge(result, 200, business, {
        previous: challenge,
      });
      if (!parsed) {
        fail(result, set, "resend", {
          ...((!result.error || uncertain(result)) && {
            rotation: view.rotation + 1,
          }),
        });
        return;
      }
      set({
        challenge: parsed,
        rotation:
          parsed.outcome === "REUSED" ? view.rotation : view.rotation + 1,
        notice: resendNotice(parsed),
      });
    });
  }

  function verify(code) {
    return run(async (signal, set) => {
      if (flow === "login") {
        const outcome = await commands.signIn(
          audience,
          challenge.id,
          code,
          signal,
        );
        if (outcome === true || signal.aborted) return;
        if (outcome)
          fail(outcome, set, "code", {
            rotation: view.rotation + 1,
            ...(outcome.restart && { step: "uncertain" }),
          });
        else
          set({
            step: "uncertain",
            error:
              "Sign-in could not be confirmed. Start again. If this continues, check that your browser supports Web Locks and allows site storage.",
          });
        return;
      }
      const started = monotonic();
      const result = await commands.verify(
        audience,
        flow,
        challenge.id,
        code,
        signal,
      );
      if (signal.aborted) return;
      const employeeRecovery = employee && flow !== "change";
      const proof = employeeRecovery
        ? result.status === 204
          ? { id: challenge.id, expires: started + 60_000 }
          : null
        : readChallenge(result, 200, "VERIFIED", {
            previous: challenge,
            purpose: employee ? undefined : purposes[flow],
            proof: true,
          });
      if (!proof) {
        if (flow === "change" && uncertain(result)) forget();
        fail(result, set, "code", {
          rotation: view.rotation + 1,
          ...((!result.error || uncertain(result)) && { step: "uncertain" }),
        });
        return;
      }
      if (flow === "register") put("key", crypto.randomUUID());
      set(flow === "id" ? { step: "done" } : { step: "finish", proof });
    });
  }

  function finish(values) {
    if (!view.proof) return;
    return run(async (signal, set) => {
      if (
        view.proof.expires != null &&
        monotonic() >= view.proof.expires &&
        !(flow === "register" && view.attempted)
      )
        return;
      const id = view.proof.id;
      let result;
      if (flow === "register") {
        set({ attempted: true });
        result = await commands.finishRegistration(
          id,
          privateValues.current.key,
          signal,
        );
      } else if (flow === "change") {
        const passwords = privateValues.current.passwords;
        if (!passwords) return;
        result = await commands.finishChange(audience, passwords, id, signal);
      } else {
        result = await commands.reset(audience, id, values.newPassword, signal);
      }
      if (signal.aborted) return;
      if (
        flow === "register"
          ? result.status === 201 && result.data?.status === "REGISTERED"
          : result.status === 204
      ) {
        forget();
        set({
          step: "done",
          ...(flow === "change" && { challenge: undefined, proof: undefined }),
        });
        return;
      }
      if (flow === "register") {
        const errors = registrationErrors(result);
        if (errors) {
          put("key", undefined);
          set({
            ...errors,
            step: "start",
            proof: undefined,
            challenge: undefined,
            attempted: false,
          });
          return;
        }
      }
      const unknown = !result.error || uncertain(result);
      if (flow !== "register" && unknown) forget();
      fail(result, set, "finish", {
        ...(flow !== "register" && unknown && { step: "uncertain" }),
        ...(flow === "register" &&
          result.error?.status === 409 && { blocked: true }),
      });
    });
  }

  return {
    view,
    update,
    restart,
    privateValues,
    put,
    limited,
    proofExpired,
    initiate,
    register,
    resend,
    verify,
    finish,
  };
}
