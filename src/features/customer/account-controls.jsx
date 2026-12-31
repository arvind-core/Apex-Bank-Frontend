import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { formatBankDate } from "@/shared/format";
import { Button } from "@/shared/ui/button";
import { Field, Input } from "@/shared/ui/form";
import { useClock } from "@/shared/verification/clock";
import { codeSchema } from "@/shared/verification/email-code";
import {
  availableOperation,
  challengeExpired,
  durationHours,
  lifecycleDeadline,
  lifecycleVersion,
  millisecondsLeft,
  presets,
} from "./lifecycle-contract";
import { accountLabel } from "./labels";
import { useCustomer } from "./workspace-context";

const idle = { kind: "idle" };
const coolingWarning =
  "Reactivation stops the scheduled closure if completed before the closure cooling period ends.";
const durationSchema = z
  .object({
    choice: z.string(),
    unit: z.string(),
    quantity: z.string(),
  })
  .superRefine(({ choice, unit, quantity }, context) => {
    if (durationHours(choice, unit, quantity) !== null) return;
    context.addIssue({
      code: "custom",
      path: [choice === "custom" ? "quantity" : "choice"],
      message:
        choice === "custom"
          ? unit === "days"
            ? "Enter a whole number from 1 to 90."
            : "Enter a whole number from 1 to 2160."
          : "Choose a suspension duration.",
    });
  });

const statusText = {
  ACTIVE: "Active",
  SUSPENDED: "Suspended",
  CLOSURE_COOLING: "Closure in progress",
  CLOSED: "Closed",
};
const actionText = {
  SUSPEND: "Suspend account",
  REACTIVATE: "Reactivate account",
};
const titles = {
  review: "Review account change",
  otp: "Enter verification code",
  delivery: "Check code delivery",
  "verify-unknown": "Check verification status",
  confirm: "Confirm account change",
  unknown: "Account change unconfirmed",
  rejected: "Review the current account",
  confirmed: "Bank response received",
  reconciled: "Account checked",
};

function StepHeading({ children }) {
  const heading = useRef(null);
  useEffect(() => {
    heading.current?.focus();
  }, [children]);
  return (
    <h3 ref={heading} tabIndex={-1}>
      {children}
    </h3>
  );
}

function Time({ value }) {
  return (
    <time dateTime={value}>{formatBankDate(value, { seconds: true })} IST</time>
  );
}

function remainingText(milliseconds) {
  if (milliseconds <= 0)
    return "Deadline reached. Refresh details to check the account’s current status.";
  const minutes = Math.ceil(milliseconds / 60_000);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const parts = [
    days && days + (days === 1 ? " day" : " days"),
    hours && hours + (hours === 1 ? " hour" : " hours"),
    minutes % 60 &&
      (minutes % 60) + (minutes % 60 === 1 ? " minute" : " minutes"),
  ].filter(Boolean);
  return "Time remaining (approximate) " + parts.join(", ") + ".";
}

function Deadline({ status, deadline, remaining, showWarning }) {
  if (!["SUSPENDED", "CLOSURE_COOLING"].includes(status)) return null;
  const cooling = status === "CLOSURE_COOLING";
  if (!deadline)
    return (
      <p>
        Refresh account details to check the bank’s deadline before continuing.
      </p>
    );
  return (
    <div className="lifecycle-deadline">
      <p>
        {cooling ? "Closure cooling ends " : "Suspended until "}
        <Time value={deadline} />
      </p>
      {(cooling || remaining <= 0) && <p>{remainingText(remaining)}</p>}
      {cooling && showWarning && <p>{coolingWarning}</p>}
    </div>
  );
}

function DurationForm({ disabled, initial, onReview, onCancel }) {
  const { register, handleSubmit, formState, control } = useForm({
    resolver: zodResolver(durationSchema),
    defaultValues: initial,
  });
  const [choice, unit] = useWatch({ control, name: ["choice", "unit"] });
  const choiceError = formState.errors.choice?.message;
  return (
    <form
      className="lifecycle-flow"
      onSubmit={handleSubmit(onReview)}
      noValidate
    >
      <StepHeading>Choose suspension duration</StepHeading>
      <fieldset
        disabled={disabled}
        aria-describedby={choiceError ? "suspension-duration-error" : undefined}
      >
        <legend>Suspension duration</legend>
        <div className="lifecycle-options">
          {presets.map(([value, label]) => (
            <label key={value}>
              <input type="radio" value={value} {...register("choice")} />
              <span>{label}</span>
            </label>
          ))}
        </div>
        {choiceError && (
          <p
            id="suspension-duration-error"
            className="feedback-error"
            role="alert"
          >
            {choiceError}
          </p>
        )}
      </fieldset>
      {choice === "custom" && (
        <fieldset disabled={disabled}>
          <legend>Custom duration</legend>
          <div className="lifecycle-custom">
            <Field label="Unit">
              <select className="input" {...register("unit")}>
                <option value="hours">Hours</option>
                <option value="days">Days</option>
              </select>
            </Field>
            <Field
              label={unit === "days" ? "Whole days" : "Whole hours"}
              error={formState.errors.quantity?.message}
              help={unit === "days" ? "1–90 days" : "1–2160 hours"}
            >
              <Input
                inputMode="numeric"
                autoComplete="off"
                {...register("quantity")}
              />
            </Field>
          </div>
        </fieldset>
      )}
      <div className="customer-actions">
        <Button type="submit" disabled={disabled}>
          Review suspension
        </Button>
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function Review({ view }) {
  const { hours, label, operation } = view;
  return (
    <>
      <p>
        <strong>
          {accountLabel(label.type)} ending in {label.lastFour}
        </strong>
      </p>
      {operation === "SUSPEND" ? (
        <>
          <p>
            Duration{" "}
            <strong>
              {hours} {hours === 1 ? "hour" : "hours"}
              {hours % 24 === 0 && hours >= 24
                ? " (" + hours / 24 + (hours === 24 ? " day)" : " days)")
                : ""}
            </strong>
          </p>
          <p>
            Suspension temporarily blocks financial activity, including
            account-specific UPI sending and receiving. You can still view the
            account and its stored balance stays the same.
          </p>
          <p>
            The bank sets the exact end time when the suspension succeeds. An
            upcoming payment or linked obligation can prevent suspension.
          </p>
        </>
      ) : (
        <>
          <p>
            Reactivation restores the account’s eligibility for financial
            activity, subject to other bank checks.
          </p>
          {view.sourceStatus === "CLOSURE_COOLING" && <p>{coolingWarning}</p>}
        </>
      )}
    </>
  );
}

function VerificationForm({
  view,
  busy,
  disabled,
  onVerify,
  onResend,
  resendDisabled,
  coolingDown,
}) {
  const { register, handleSubmit, reset, formState } = useForm({
    resolver: zodResolver(codeSchema(view.length)),
    defaultValues: { code: "" },
  });
  return (
    <>
      <p>
        Enter the code from your email. If it hasn’t arrived, check your spam
        folder.
      </p>
      <form
        className="lifecycle-flow"
        aria-busy={busy}
        noValidate
        onSubmit={handleSubmit(({ code }) => {
          if (disabled) return;
          reset();
          return onVerify(code);
        })}
      >
        <Field
          label="Email verification code"
          error={formState.errors.code?.message}
          help={
            view.length
              ? "Enter all " + view.length + " digits."
              : "Use the digits from the email."
          }
        >
          <Input
            inputMode="numeric"
            autoComplete="one-time-code"
            readOnly={disabled}
            {...register("code")}
          />
        </Field>
        <div className="customer-actions">
          <Button type="submit" disabled={disabled}>
            Verify code
          </Button>
          {view.resend != null && (
            <Button
              variant="secondary"
              disabled={resendDisabled}
              onClick={onResend}
            >
              Request another code
            </Button>
          )}
        </div>
      </form>
      {coolingDown && (
        <p className="muted">
          You can request another code after the waiting period.
        </p>
      )}
      {view.resend == null && (
        <p className="muted">
          If you need another code, cancel and start a new review.
        </p>
      )}
    </>
  );
}

function Status({ value }) {
  return (
    <p>
      <strong>{statusText[value.status]}.</strong>
      {value.suspendedUntil && (
        <>
          {" "}
          Suspended until <Time value={value.suspendedUntil} />.
        </>
      )}
    </p>
  );
}

function Outcome({
  view,
  accountId,
  account,
  fresh,
  lifecycle,
  busy,
  clock,
  retryReady,
  focusControls,
}) {
  const checkReady = !(view.checkRetryAt > clock.wall);
  const currentMatches =
    fresh &&
    view.confirmed &&
    view.confirmed.status === account.status &&
    (view.confirmed.suspendedUntil ?? null) ===
      (account.suspendedUntil ?? null);
  const canReplay =
    view.kind === "unknown" &&
    view.canReplay &&
    fresh &&
    view.replayVersion === lifecycleVersion(account);
  if (view.collapsed)
    return (
      <Button onClick={() => lifecycle.expand(accountId)}>
        View account request status
      </Button>
    );
  return (
    <div className="lifecycle-flow">
      <StepHeading>{titles[view.kind]}</StepHeading>
      {account && view.confirmed && !currentMatches && (
        <div role="group" aria-label="Earlier bank response">
          <p>Earlier bank response</p>
          <Status value={view.confirmed} />
        </div>
      )}
      {currentMatches && (
        <p>The bank’s response agrees with the current account details.</p>
      )}
      {view.kind === "reconciled" && (
        <p>
          An account check found the requested status. The original request
          remains unconfirmed.
        </p>
      )}
      {!fresh && view.checkError && (
        <p role="alert">
          {checkReady
            ? "The account could not be refreshed. Check the account again."
            : "The account could not be refreshed. Wait before checking again."}
        </p>
      )}
      <div className="customer-actions">
        {(!view.checked || !fresh || view.kind === "unknown") && (
          <Button
            disabled={busy || !checkReady}
            onClick={() => lifecycle.checkAccount(accountId)}
          >
            Check account
          </Button>
        )}
        {canReplay && (
          <Button
            variant="secondary"
            disabled={busy || !retryReady}
            onClick={() => lifecycle.retryFinal(accountId)}
          >
            Retry same request
          </Button>
        )}
        {view.checked && (view.kind !== "unknown" || !view.canReplay) && (
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => {
              lifecycle.dismiss(accountId);
              focusControls();
            }}
          >
            Return to account controls
          </Button>
        )}
        <Button
          variant="ghost"
          onClick={() => {
            lifecycle.collapse(accountId);
            focusControls();
          }}
        >
          Back to details
        </Button>
      </div>
    </div>
  );
}

export function AccountControls({ accountId, account, fresh, snapshot }) {
  const { lifecycle } = useCustomer();
  const view = snapshot.views.get(accountId) ?? idle;
  const busy = Boolean(snapshot.busyAccount);
  const busyHere = snapshot.busyAccount === accountId;
  const committing = snapshot.committingAccount === accountId;
  const [selection, setSelection] = useState(null);
  const [choosing, setChoosing] = useState(false);
  const heading = useRef(null);
  const focusControls = () => heading.current?.focus();
  const deadline = lifecycleDeadline(account);
  const lifecycleClock = account?.lifecycleClock;
  const lifecycleEnd =
    deadline && lifecycleClock
      ? lifecycleClock.mono + Date.parse(deadline) - lifecycleClock.server
      : 0;
  const clock = useClock(
    Math.max(
      lifecycleEnd || 0,
      view.expires ?? 0,
      view.resend ?? 0,
      view.replayExpires ?? 0,
    ),
    Math.max(
      deadline && lifecycleClock
        ? lifecycleClock.wall + Date.parse(deadline) - lifecycleClock.server
        : 0,
      view.checkRetryAt ?? 0,
      snapshot.retryAt,
      view.expiresWall ?? 0,
      view.replayWall ?? 0,
    ),
    view.kind === "idle" ? 1000 : 250,
  );
  const observed = Boolean(deadline && lifecycle.deadlineObserved(account));
  const remaining = observed ? 0 : millisecondsLeft(account, clock);
  const operation =
    fresh && !observed ? availableOperation(account, clock) : null;
  const retryReady = clock.wall >= snapshot.retryAt;
  const disabled = busy || !operation || !retryReady;
  const outcome = ["unknown", "rejected", "confirmed", "reconciled"].includes(
    view.kind,
  );

  useLayoutEffect(
    () => () => lifecycle.leave(accountId),
    [accountId, lifecycle],
  );
  useEffect(() => {
    lifecycle.observe(accountId, account, fresh);
  }, [
    account,
    accountId,
    clock,
    fresh,
    lifecycle,
    snapshot.busyAccount,
    view.kind,
  ]);

  if (!account && view.kind === "idle") return null;
  return (
    <section
      className="customer-panel lifecycle-panel"
      aria-labelledby="account-controls-heading"
    >
      <h2 id="account-controls-heading" tabIndex={-1} ref={heading}>
        Account controls
      </h2>
      {fresh && (
        <Deadline
          status={account?.status}
          deadline={deadline}
          remaining={remaining}
          showWarning={!["review", "confirm"].includes(view.kind)}
        />
      )}
      <div role="status" className="lifecycle-notice">
        {busyHere ? (
          "Contacting the bank…"
        ) : (
          <>
            {!view.collapsed && view.message && <p>{view.message}</p>}
            {!retryReady && <p>Wait before trying another account change.</p>}
            {busy && !busyHere && (
              <p>Another account request is in progress.</p>
            )}
          </>
        )}
      </div>
      {outcome ? (
        <Outcome
          {...{
            view,
            accountId,
            account,
            fresh,
            lifecycle,
            busy,
            clock,
            retryReady,
            focusControls,
          }}
        />
      ) : view.kind === "idle" ? (
        choosing ? (
          <DurationForm
            initial={selection ?? { choice: "", unit: "hours", quantity: "" }}
            disabled={disabled}
            onCancel={() => {
              setChoosing(false);
              setSelection(null);
              focusControls();
            }}
            onReview={(input) => {
              if (
                operation === "SUSPEND" &&
                lifecycle.review(
                  account,
                  operation,
                  durationHours(input.choice, input.unit, input.quantity),
                )
              ) {
                setSelection(input);
                setChoosing(false);
              }
            }}
          />
        ) : (
          <>
            {account?.status === "CLOSED" && (
              <p>Closed accounts remain available to view.</p>
            )}
            {operation && (
              <Button
                disabled={busy || !retryReady}
                onClick={() =>
                  operation === "SUSPEND"
                    ? setChoosing(true)
                    : lifecycle.review(account, operation)
                }
              >
                {actionText[operation]}
              </Button>
            )}
            {!fresh && account && account.status !== "CLOSED" && (
              <p>Refresh account details to check available actions.</p>
            )}
          </>
        )
      ) : (
        <div className="lifecycle-flow">
          <StepHeading>{titles[view.kind]}</StepHeading>
          {["review", "confirm"].includes(view.kind) && <Review view={view} />}
          {view.kind === "otp" && (
            <VerificationForm
              key={view.rotation}
              view={view}
              busy={busyHere}
              disabled={
                disabled ||
                view.expires == null ||
                challengeExpired(view, clock)
              }
              resendDisabled={
                disabled ||
                view.expires == null ||
                challengeExpired(view, clock) ||
                clock.mono < view.resend
              }
              onVerify={(code) => lifecycle.verifyCode(accountId, code)}
              onResend={() => lifecycle.sendCode(accountId)}
              coolingDown={view.resend != null && clock.mono < view.resend}
            />
          )}
          {view.kind === "confirm" && (
            <p>
              Code verified. Confirm to send the account change to the bank.
            </p>
          )}
          {view.kind === "verify-unknown" && (
            <p>Checking verification status may request another email code.</p>
          )}
          <div className="customer-actions">
            {["review", "delivery", "verify-unknown"].includes(view.kind) && (
              <Button
                disabled={disabled}
                onClick={() => lifecycle.sendCode(accountId)}
              >
                {view.kind === "review"
                  ? "Send verification code"
                  : view.kind === "delivery"
                    ? "Retry verification request"
                    : "Check verification status"}
              </Button>
            )}
            {view.kind === "confirm" && (
              <Button
                disabled={disabled || challengeExpired(view, clock)}
                onClick={() => lifecycle.confirm(accountId)}
              >
                {view.operation === "SUSPEND"
                  ? "Confirm suspension"
                  : "Confirm reactivation"}
              </Button>
            )}
            {view.operation === "SUSPEND" && !committing && (
              <Button
                variant="secondary"
                disabled={busyHere}
                onClick={() => {
                  lifecycle.leave(accountId);
                  setChoosing(true);
                }}
              >
                Edit duration
              </Button>
            )}
            {!committing && (
              <Button
                variant="ghost"
                onClick={() => {
                  lifecycle.leave(accountId);
                  setSelection(null);
                  focusControls();
                }}
              >
                Cancel
              </Button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
