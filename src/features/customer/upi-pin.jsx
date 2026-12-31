import { zodResolver } from "@hookform/resolvers/zod";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useForm } from "react-hook-form";
import { useRetryReady } from "@/shared/http/use-retry-ready";
import { Button } from "@/shared/ui/button";
import { Field, Input } from "@/shared/ui/form";
import { useClock } from "@/shared/verification/clock";
import { codeSchema } from "@/shared/verification/email-code";
import { pinSchema } from "./upi-contract";
import { awaitingResend } from "./upi-pin-operation";
import { beforeEnd } from "./upi-operation";
import { useCustomer } from "./workspace-context";
import { useCustomerUpiPinStatusQuery } from "./upi-queries";
import { useReadRefresh } from "./use-read-refresh";
import { ReadButton, ReadFailure } from "./read-state";

const configuredActions = ["change", "reset"];
const initialActions = ["setup"];
const noActions = [];
const actions = {
  setup: {
    label: "Setup UPI PIN",
    description: "Create a UPI PIN for the first time.",
  },
  change: {
    label: "Change UPI PIN",
    description:
      "Use your current UPI PIN and an email code to choose a new PIN.",
  },
  reset: {
    label: "Reset UPI PIN",
    description: "Use an email code if you have forgotten your UPI PIN.",
  },
};
const stageTitles = {
  request: "Request an email code",
  email: "Verify your email code",
  verified: "Confirm the PIN update",
};

function EnterPins({ action, busy, submit }) {
  const form = useForm({
    resolver: zodResolver(pinSchema(action)),
    defaultValues: { currentPin: "", newPin: "", confirmation: "" },
  });
  const { errors } = form.formState;
  const fields = [
    ...(action === "change" ? [["currentPin", "Current UPI PIN"]] : []),
    ["newPin", "New UPI PIN"],
    ["confirmation", "Confirm new UPI PIN"],
  ];
  return (
    <form
      className="upi-form"
      noValidate
      onSubmit={form.handleSubmit((data) => {
        void submit(data);
        form.reset();
      })}
    >
      {fields.map(([name, label]) => (
        <Field key={name} label={label} error={errors[name]?.message}>
          <Input
            type="password"
            inputMode="numeric"
            autoComplete="off"
            disabled={busy}
            {...form.register(name)}
          />
        </Field>
      ))}
      <Button type="submit" disabled={busy}>
        Request email code
      </Button>
    </form>
  );
}

function EmailCode({ view, busy, canUseCode, resend, verify, canResend }) {
  const form = useForm({
    resolver: zodResolver(codeSchema(view.codeLength)),
    defaultValues: { code: "" },
  });
  return (
    <>
      {view.verifyRetry ? (
        <Button disabled={busy || !canUseCode} onClick={() => verify()}>
          Retry verification
        </Button>
      ) : (
        <form
          className="upi-form"
          noValidate
          onSubmit={form.handleSubmit((data) => {
            void verify(data);
            form.reset();
          })}
        >
          <Field
            label="Email verification code"
            error={form.formState.errors.code?.message}
          >
            <Input
              inputMode="numeric"
              autoComplete="one-time-code"
              disabled={busy || !canUseCode}
              {...form.register("code")}
            />
          </Field>
          <Button type="submit" disabled={busy || !canUseCode}>
            Verify email code
          </Button>
        </form>
      )}
      <Button
        variant="secondary"
        disabled={!canResend || busy}
        onClick={() => {
          form.reset();
          void resend();
        }}
      >
        Request email code again
      </Button>
      {!canResend && canUseCode && (
        <p className="muted">Wait for the bank’s resend window.</p>
      )}
    </>
  );
}

export function UpiPinPanel() {
  const { upiPin, userId } = useCustomer();
  const [route] = useState(() => Symbol());
  const view = useSyncExternalStore(upiPin.subscribe, upiPin.get);
  const status = useCustomerUpiPinStatusQuery(
    { userId },
    { refetchOnMountOrArgChange: true },
  );
  useReadRefresh(status, !view.busy);
  const configured =
    status.isSuccess && !status.isFetching && !view.busy
      ? status.currentData?.configured
      : undefined;
  const choices =
    configured === true
      ? configuredActions
      : configured === false
        ? initialActions
        : noActions;
  const heading = useRef(null);
  const previous = useRef(null);
  const clock = useClock(
    Math.max(view.until?.mono ?? 0, view.resend?.mono ?? 0),
    Math.max(view.until?.wall ?? 0, view.resend?.wall ?? 0),
  );
  const ready = useRetryReady(view.retryAt);
  const changeReady = useRetryReady(view.changeRetryAt);
  const canUseCode =
    ready &&
    (view.action !== "change" || changeReady) &&
    beforeEnd(view.until, clock);
  const run = (stage, values) => upiPin.run(stage, route, values);

  useLayoutEffect(() => () => upiPin.leave(route), [route, upiPin]);
  useLayoutEffect(() => {
    if (
      view.stage === "edit" &&
      configured !== undefined &&
      !choices.includes(view.action)
    )
      upiPin.leave(route);
  }, [configured, route, upiPin, view.action, view.stage, choices]);
  useLayoutEffect(() => {
    const current = view.stage + (view.action ?? "");
    if (previous.current && previous.current !== current)
      heading.current?.focus();
    previous.current = current;
  }, [view.stage, view.action]);

  return (
    <section className="customer-panel upi-pin" aria-labelledby="upi-pin">
      <h2 id="upi-pin">UPI PIN</h2>
      <p>
        One six-digit UPI PIN authorizes UPI payments across your accounts. Each
        action requires an email code.
      </p>
      <p className="muted">
        Use a dedicated UPI PIN. Keep your account password, sign-in codes and
        card PIN separate.
      </p>
      {configured === true &&
        view.blockNotice &&
        (!view.changeRetryAt || !changeReady) && (
          <p role="status">
            The bank has temporarily blocked current-PIN verification. Resetting
            a PIN does not clear the block.
          </p>
        )}
      {!ready && (
        <p role="status">
          Wait for the bank’s retry period before requesting verification.
        </p>
      )}
      {view.notice && (
        <p
          className={
            view.notice.kind === "error" ? "feedback-error" : undefined
          }
          role={
            ["error", "unknown"].includes(view.notice.kind) ? "alert" : "status"
          }
        >
          {view.notice.text}
        </p>
      )}
      {view.busy && <p role="status">Waiting for the bank…</p>}
      {view.stage === "choose" ||
      (view.stage === "edit" && !choices.includes(view.action)) ? (
        <div className="upi-pin-choices">
          <h3 tabIndex={-1} ref={heading}>
            Choose a PIN action
          </h3>
          {status.error && (
            <ReadFailure
              error={status.error}
              busy={status.isFetching}
              retry={status.refetch}
            />
          )}
          {!status.error && configured === undefined && (
            <p role="status">Checking UPI PIN status…</p>
          )}
          {choices.map((action) => (
            <div key={action} className="upi-pin-choice">
              <Button
                variant="secondary"
                disabled={
                  view.busy || !ready || (action === "change" && !changeReady)
                }
                onClick={() => upiPin.choose(action, route)}
              >
                {actions[action].label}
              </Button>
              <p className="muted">{actions[action].description}</p>
            </div>
          ))}
          {view.stage === "edit" && (
            <Button variant="secondary" onClick={() => upiPin.leave(route)}>
              Cancel PIN action
            </Button>
          )}
          {choices.length > 0 && (
            <ReadButton
              onClick={status.refetch}
              busy={view.busy || status.isFetching}
            >
              Refresh PIN status
            </ReadButton>
          )}
        </div>
      ) : (
        <div className="upi-form">
          <h3 tabIndex={-1} ref={heading}>
            {view.stage === "edit"
              ? actions[view.action].label
              : stageTitles[view.stage]}
          </h3>
          {view.stage === "edit" && (
            <EnterPins
              key={view.action}
              action={view.action}
              busy={view.busy || !choices.includes(view.action)}
              submit={(values) => run("request", values)}
            />
          )}
          {view.stage === "request" && (
            <Button
              disabled={
                view.busy ||
                !ready ||
                (view.resend && awaitingResend(view.resend, clock))
              }
              onClick={() => run("request")}
            >
              Request email code again
            </Button>
          )}
          {view.stage === "email" && (
            <EmailCode
              key={view.codeLength}
              view={view}
              busy={view.busy}
              canUseCode={canUseCode}
              canResend={canUseCode && !awaitingResend(view.resend, clock)}
              verify={(values) => run("verify", values)}
              resend={() => run("request")}
            />
          )}
          {view.stage === "verified" && (
            <>
              <p>
                Complete {actions[view.action].label.toLowerCase()} with the PIN
                details you entered.
              </p>
              <Button
                disabled={!canUseCode || view.busy}
                onClick={() => run("complete")}
              >
                Confirm UPI PIN update
              </Button>
            </>
          )}
          <Button variant="secondary" onClick={() => upiPin.leave(route)}>
            {view.busy ? "Leave PIN action" : "Cancel PIN action"}
          </Button>
        </div>
      )}
    </section>
  );
}
