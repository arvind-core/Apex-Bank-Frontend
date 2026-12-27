import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useSelector, useStore } from "react-redux";
import { Link, useLocation } from "react-router";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import {
  cardPin,
  limitFields,
  merchantCategory,
  merchantName,
  cardWrites,
} from "@/shared/http/card-paths";
import { decimal, positive } from "@/shared/http/payment-paths";
import {
  debitCardPath,
  transactionPath,
} from "@/shared/navigation/customer-paths";
import { Button } from "@/shared/ui/button";
import { Field, Input } from "@/shared/ui/form";
import { Overlay } from "@/shared/ui/overlay";
import { useClock } from "@/shared/verification/clock";
import { formatBankDate } from "@/shared/format";
import { codeSchema } from "@/shared/verification/email-code";
import { Money, Visibility } from "./account-presentation";
import { accountLabel } from "./labels";
import { beforeEnd } from "./upi-operation";
import {
  cardAllows,
  cardSession,
  cardWait,
  createCardIntent,
  executeCardStep,
  readCardEvidence,
  setCardRecord,
  withinRetention,
} from "./card-actions";
import { useCustomer } from "./workspace-context";
import { limitLabels } from "./card-contract";
import { customerApi } from "./queries";

const titles = {
  issue: "Request debit card",
  activate: "Activate card",
  pin: "Manage PIN",
  block: "Block card temporarily",
  lost: "Report lost or stolen",
  unblock: "Unblock card",
  controls: "Edit usage controls",
  "limit-requests": "Request limit change",
  replacement: "Replace card",
  purchases: "Simulate purchase",
  "number-reveal": "Reveal card number",
  "cvv-reveal": "Reveal CVV",
};
const fieldName = (operation) =>
  operation === "number-reveal" ? "card number" : "CVV";
const help = {
  issue:
    "The bank issues an eligible card immediately. Online and international purchases start off. Activate the card and set a debit-card PIN before using it.",
  activate:
    "Review the card and confirm activation. The bank may require an email code.",
  pin: "Use 4–12 digits. The bank checks its configured length for your new PIN. Your debit-card PIN is separate from your UPI PIN.",
  block:
    "A temporary block stops card purchases and keeps the existing PIN, limits and controls.",
  lost: "The card will become permanently unusable and cannot be unblocked. You can still view its history. An eligible card can be replaced.",
  unblock:
    "Unblocking restores card use under its existing controls and limits.",
  controls:
    "The bank may require email verification when enabling online or international purchases.",
  "limit-requests":
    "The bank may send an increase for manager review. Your effective limit remains in place while a request is pending.",
  replacement:
    "Replacement permanently stops the old card from being used. Its history stays available. The successor starts with both controls off and needs activation and its own PIN.",
  purchases:
    "This simulated purchase debits the linked account in the bank. The bank determines the applicable fee and final debit. Any international fee appears in the receipt.",
  "number-reveal": "Verify your email to display the full card number briefly.",
  "cvv-reveal": "Verify your email to display the CVV briefly.",
};
const pinText = cardPin;
const support =
  "Check your latest card and account records. Contact support if the result remains unclear.";
const isPast = (end, now) => end && !beforeEnd(end, now);

function schemaFor(mode) {
  switch (mode) {
    case "set":
    case "change":
      return z
        .object({
          ...(mode === "change" && { currentPin: pinText }),
          newPin: pinText,
          confirmPin: pinText,
        })
        .refine(({ newPin, confirmPin }) => newPin === confirmPin, {
          path: ["confirmPin"],
          message: "Enter the same new PIN.",
        });
    case "block":
      return z.object({
        reason: z.enum(["CUSTOMER_REQUEST", "SUSPECTED_FRAUD"]),
      });
    case "lost":
      return z.object({ reason: z.enum(["LOST", "STOLEN"]) });
    case "controls":
      return z.object({
        onlineEnabled: z.boolean(),
        internationalEnabled: z.boolean(),
      });
    case "limit-requests":
      return z.object({
        limitType: z.enum(Object.keys(limitFields)),
        requestedLimit: decimal,
      });
    case "purchases":
      return z.object({
        amount: positive,
        merchantName: z
          .string()
          .transform((value) => value.trim())
          .pipe(merchantName),
        merchantCategory,
        isInternational: z.enum(["domestic", "international"]),
        onlinePurchase: z.enum(["in-person", "online"]),
        pin: pinText,
      });
    case "retry":
      return z.object({ pin: pinText });
    default:
      return z.object({});
  }
}
function PinInput({ name, label, register, errors }) {
  return (
    <Field
      label={label}
      error={
        errors[name] && "Enter 4–12 digits and check that the new PINs match."
      }
    >
      <Input
        {...register(name)}
        type="password"
        inputMode="numeric"
        autoComplete="off"
      />
    </Field>
  );
}
function ActionForm({ mode, card, limitType, onReview, onControls }) {
  const schema = schemaFor(mode);
  const {
    register,
    handleSubmit,
    reset,
    setError,
    formState: { errors },
  } = useForm({
    resolver: zodResolver(schema),
    defaultValues: {
      reason: "",
      limitType,
      onlineEnabled: card?.onlineEnabled,
      internationalEnabled: card?.internationalEnabled,
      isInternational: "",
      onlinePurchase: "",
    },
  });
  const pin = (name, label) => (
    <PinInput {...{ name, label, register, errors }} />
  );
  const select = (name, label, options) => (
    <Field label={label} error={errors[name] && "Choose a value."}>
      <select className="input" {...register(name)}>
        <option value="">Choose</option>
        {options.map(([value, text]) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </select>
    </Field>
  );
  function review(values) {
    const body = { ...values };
    delete body.confirmPin;
    if (mode === "controls") {
      for (const key of Object.keys(body))
        if (body[key] === card[key]) delete body[key];
      if (!Object.keys(body).length) {
        setError("root", { message: "Change at least one control." });
        return;
      }
    }
    if (mode === "purchases") {
      body.isInternational = body.isInternational === "international";
      body.onlinePurchase = body.onlinePurchase === "online";
      if (
        (body.isInternational && !card.internationalEnabled) ||
        (body.onlinePurchase && !card.onlineEnabled)
      ) {
        setError("root", {
          message:
            "This purchase requires a control that is off. Review Usage controls first.",
        });
        return;
      }
    }
    reset();
    onReview(body);
  }
  return (
    <form className="customer-form" noValidate onSubmit={handleSubmit(review)}>
      {mode === "change" && pin("currentPin", "Current debit-card PIN")}
      {["set", "change"].includes(mode) && (
        <>
          {pin("newPin", "New debit-card PIN")}
          {pin("confirmPin", "Confirm new PIN")}
        </>
      )}
      {mode === "block" &&
        select("reason", "Reason", [
          ["CUSTOMER_REQUEST", "Customer request"],
          ["SUSPECTED_FRAUD", "Suspected fraud"],
        ])}
      {mode === "lost" &&
        select("reason", "Reason", [
          ["LOST", "Lost"],
          ["STOLEN", "Stolen"],
        ])}
      {mode === "controls" && (
        <>
          <label className="card-check">
            <input type="checkbox" {...register("onlineEnabled")} /> Online
            purchases
          </label>
          <label className="card-check">
            <input type="checkbox" {...register("internationalEnabled")} />{" "}
            International purchases
          </label>
        </>
      )}
      {mode === "limit-requests" && (
        <>
          {!limitType &&
            select("limitType", "Limit", Object.entries(limitLabels))}
          <Field
            label="Proposed limit (INR)"
            error={
              errors.requestedLimit &&
              "Enter an amount with up to two decimal places."
            }
          >
            <Input {...register("requestedLimit")} inputMode="decimal" />
          </Field>
        </>
      )}
      {mode === "purchases" && (
        <>
          <Field
            label="Amount (INR)"
            error={
              errors.amount &&
              "Enter a positive amount with up to two decimal places."
            }
          >
            <Input {...register("amount")} inputMode="decimal" />
          </Field>
          <Field
            label="Merchant name"
            error={
              errors.merchantName &&
              "Enter a merchant name of 1–160 characters."
            }
          >
            <Input {...register("merchantName")} />
          </Field>
          <Field
            label="Merchant category"
            help="Use a code such as GENERAL."
            error={
              errors.merchantCategory &&
              "Use 1–40 uppercase letters, digits or underscores, starting with a letter."
            }
          >
            <Input {...register("merchantCategory")} />
          </Field>
          {select("isInternational", "Region", [
            ["domestic", "Domestic"],
            ["international", "International"],
          ])}
          {select("onlinePurchase", "Purchase type", [
            ["in-person", "In person"],
            ["online", "Online"],
          ])}
        </>
      )}
      {["purchases", "retry"].includes(mode) && pin("pin", "Debit-card PIN")}
      {errors.root && (
        <p role="alert" className="feedback-error">
          {errors.root.message}
        </p>
      )}
      {mode === "purchases" && errors.root && (
        <Button type="button" variant="secondary" onClick={onControls}>
          Review usage controls
        </Button>
      )}
      <Button type="submit">Review</Button>
    </form>
  );
}

function Review({ intent, card, account, mode }) {
  const body = intent.body;
  return (
    <dl className="customer-facts">
      {intent.lastFour && (
        <>
          <dt>Debit card</dt>
          <dd>Ending in {intent.lastFour}</dd>
        </>
      )}
      {account && (
        <>
          <dt>Linked account</dt>
          <dd>
            {accountLabel(account.accountType)} ending in{" "}
            {account.maskedAccountNumber.slice(-4)}
          </dd>
        </>
      )}
      {mode === "set" || mode === "change" ? (
        <>
          <dt>Action</dt>
          <dd>{mode === "set" ? "Set PIN" : "Change PIN"}</dd>
        </>
      ) : null}
      {body.reason && (
        <>
          <dt>Reason</dt>
          <dd>
            {
              {
                CUSTOMER_REQUEST: "Customer request",
                SUSPECTED_FRAUD: "Suspected fraud",
                LOST: "Lost",
                STOLEN: "Stolen",
              }[body.reason]
            }
          </dd>
        </>
      )}
      {["onlineEnabled", "internationalEnabled"].map(
        (key) =>
          body[key] !== undefined && (
            <div className="card-fact-pair" key={key}>
              <dt>
                {key === "onlineEnabled"
                  ? "Online purchases"
                  : "International purchases"}
              </dt>
              <dd>{body[key] ? "On" : "Off"}</dd>
            </div>
          ),
      )}
      {body.limitType && (
        <>
          <dt>Limit</dt>
          <dd>{limitLabels[body.limitType]}</dd>
          {card && (
            <>
              <dt>Current effective amount</dt>
              <dd>
                <Money value={card[limitFields[body.limitType]]} />
              </dd>
            </>
          )}
          <dt>Proposed amount</dt>
          <dd>
            <Money value={body.requestedLimit} />
          </dd>
        </>
      )}
      {body.amount && (
        <>
          <dt>Base amount</dt>
          <dd>
            <Money value={body.amount} />
          </dd>
          <dt>Merchant</dt>
          <dd>
            {body.merchantName} · {body.merchantCategory}
          </dd>
          <dt>Purchase type</dt>
          <dd>
            {body.isInternational ? "International" : "Domestic"} ·{" "}
            {body.onlinePurchase ? "Online" : "In person"}
          </dd>
        </>
      )}
    </dl>
  );
}
export function VerificationForm({ length, onVerify, busy, focus }) {
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm({
    resolver: zodResolver(codeSchema(length)),
  });
  return (
    <form
      className="customer-form"
      onSubmit={handleSubmit(({ code }) => {
        reset();
        onVerify({ code });
      })}
      noValidate
    >
      <Field label="Email verification code" error={errors.code?.message}>
        <Input
          {...register("code")}
          type="password"
          inputMode="numeric"
          autoComplete="off"
        />
      </Field>
      <Button type="submit" disabled={busy} ref={focus}>
        Verify code
      </Button>
    </form>
  );
}

export function CardOperation({
  mode,
  card,
  account,
  limitType,
  onClose,
  returnsFocus,
  eligible = true,
  recovery,
}) {
  const store = useStore();
  const { identity, session, userId } = useCustomer();
  const revision = useSelector((state) => state.auth.revision);
  const authExpiry = useSelector((state) => state.auth.expiresAt);
  const { pathname } = useLocation();
  const [view, setView] = useState({
    stage: recovery
      ? "recovery"
      : mode === "pin"
        ? "choose"
        : [
              "issue",
              "activate",
              "unblock",
              "replacement",
              "number-reveal",
              "cvv-reveal",
            ].includes(mode)
          ? "simple"
          : "form",
  });
  const [pinMode, setPinMode] = useState(null);
  const [busy, setBusy] = useState(false);
  const work = useRef(null);
  const inputs = useRef({});
  const focus = useRef(null);
  const [initialRevision] = useState(revision);
  const reveal = Boolean(cardWrites[mode]?.reveal);
  const operation = ["pin", "lost"].includes(mode)
    ? mode === "lost"
      ? "block"
      : "pin"
    : mode;
  const service = cardSession(session, identity);
  const wait = cardWait(
    service,
    view.intent ?? {
      reveal,
      operation,
      cardId: card?.cardId,
      scope: card?.cardId ?? account?.accountId,
    },
  );
  const timeout = view.secret ? view.end : view.proof?.end;
  const clock = useClock(
    timeout?.mono || wait?.mono,
    timeout?.wall || wait?.wall || Date.parse(authExpiry),
  );
  const valid = eligible && revision === initialRevision;
  const guard = useRef(valid);
  const busyRef = useRef(false);

  const close = useCallback(() => {
    work.current?.abort();
    inputs.current = {};
    onClose();
  }, [onClose]);
  useLayoutEffect(() => {
    const controller = new AbortController();
    work.current = controller;
    const hidden = () => {
      if (document.visibilityState === "hidden") close();
    };
    document.addEventListener("visibilitychange", hidden);
    document.addEventListener("freeze", close);
    window.addEventListener("pagehide", close);
    return () => {
      controller.abort();
      inputs.current = {};
      document.removeEventListener("visibilitychange", hidden);
      document.removeEventListener("freeze", close);
      window.removeEventListener("pagehide", close);
    };
  }, [close]);
  useLayoutEffect(() => {
    guard.current = valid;
  }, [valid]);
  useLayoutEffect(() => {
    if (!valid || isPast(timeout) || Date.now() >= Date.parse(authExpiry))
      close();
  });
  useEffect(() => {
    const clear = () => {
      if (
        Date.now() >= Date.parse(authExpiry) ||
        (timeout && !beforeEnd(timeout))
      )
        close();
    };
    const delay = timeout
      ? 250
      : Math.min(1000, Math.max(0, Date.parse(authExpiry) - Date.now()));
    const id = setInterval(clear, delay);
    window.addEventListener("pageshow", clear);
    return () => {
      clearInterval(id);
      window.removeEventListener("pageshow", clear);
    };
  }, [authExpiry, close, timeout]);
  useLayoutEffect(() => {
    focus.current?.focus();
  }, [view.stage]);

  async function send(stage, proof, otp) {
    const signal = work.current?.signal;
    const intent = view.intent;
    const allowed = () => {
      const state = store.getState();
      if (
        signal?.aborted ||
        !guard.current ||
        document.visibilityState === "hidden" ||
        Date.now() >= Date.parse(authExpiry) ||
        state.auth.status !== "verified" ||
        state.auth.revision !== revision
      )
        return false;
      if (!reveal) return true;
      const currentCard = customerApi.endpoints.customerCard.select({
        userId,
        cardId: card.cardId,
      })(state);
      const linked = customerApi.endpoints.customerAccountDetails.select({
        userId,
        accountId: card.accountId,
      })(state);
      return (
        !currentCard.error &&
        !linked.error &&
        cardAllows(mode, currentCard.data, linked.data)
      );
    };
    if (!service || !signal || busyRef.current || !allowed()) return;
    busyRef.current = true;
    setBusy(true);
    let outcome;
    try {
      outcome = await executeCardStep({
        store,
        session,
        service,
        identity,
        revision,
        guard: allowed,
        signal,
        returnPath: pathname,
        intent,
        stage,
        proof,
        secrets: otp ?? inputs.current,
        recovery: Boolean(recovery),
      });
    } finally {
      busyRef.current = false;
      if (!signal.aborted) setBusy(false);
    }
    if (!allowed()) return;
    if (outcome.proof) {
      setView({
        intent,
        stage: outcome.proof.verified ? "final" : "otp",
        proof: outcome.proof,
      });
    } else if (outcome.value) {
      inputs.current = {};
      setView({
        intent,
        stage: "display",
        secret: outcome.value,
        end: outcome.end,
      });
    } else if (outcome.result) {
      close();
    } else if (outcome.keepChallenge && beforeEnd(proof?.end)) {
      setView((value) => ({ ...value, message: outcome.message }));
    } else {
      inputs.current = {};
      setView({
        intent,
        stage: outcome.unknown ? "unknown" : "failed",
        message: outcome.message,
      });
    }
  }

  function review(body) {
    const { currentPin, newPin, pin } = body;
    inputs.current = {
      ...(currentPin && { currentPin }),
      ...(newPin && { newPin }),
      ...(pin && { pin }),
    };
    const intent =
      recovery?.intent ??
      createCardIntent({
        operation,
        card,
        account,
        userId,
        body: operation === "issue" ? { accountId: account.accountId } : body,
      });
    setView({ stage: "review", intent });
  }
  async function checkRecovery() {
    const signal = work.current?.signal;
    if (!signal || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    const evidence = await readCardEvidence(
      store,
      recovery.intent,
      signal,
      true,
    );
    busyRef.current = false;
    if (signal.aborted) return;
    setBusy(false);
    if (evidence && recovery.intent.key && withinRetention(recovery)) {
      if (recovery.intent.operation === "purchases")
        setView({ stage: "retry" });
      else review({});
    } else {
      setView({
        stage: evidence ? "checked" : "failed",
        message: evidence
          ? recovery.intent.operation === "pin"
            ? "A masked card read cannot confirm a PIN update. " + support
            : support
          : "The bank records needed to review the result are unavailable. " +
            support,
      });
    }
  }
  const waiting = Boolean(
    wait && (clock.wall < wait.wall || clock.mono < wait.mono),
  );
  const timedOut =
    isPast(timeout, clock) || clock.wall >= Date.parse(authExpiry);
  const title = recovery ? "Check card action" : titles[mode];
  const summary = recovery
    ? "The original result is unconfirmed. Checking bank records may help review the action."
    : help[mode];
  return (
    <Overlay
      open
      title={title}
      description={summary}
      busy={busy}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      onCloseAutoFocus={(event) => {
        const trigger = returnsFocus?.current;
        event.preventDefault();
        if (trigger?.isConnected && !trigger.disabled) trigger.focus();
        else document.getElementById("main")?.focus();
      }}
    >
      {!valid || timedOut ? (
        <p role="alert">
          This card action is no longer available. Close and refresh card
          details.
        </p>
      ) : (
        <>
          {view.stage === "choose" && (
            <div className="dialog-actions">
              <Button
                onClick={() => {
                  setPinMode("set");
                  setView({ stage: "form" });
                }}
              >
                Set PIN
              </Button>
              <Button
                variant="secondary"
                onClick={() => {
                  setPinMode("change");
                  setView({ stage: "form" });
                }}
              >
                Change PIN
              </Button>
            </div>
          )}
          {view.stage === "simple" && (
            <Button onClick={() => review({})}>Review</Button>
          )}
          {["form", "retry"].includes(view.stage) && (
            <ActionForm
              mode={view.stage === "retry" ? "retry" : (pinMode ?? mode)}
              {...{ card, limitType }}
              onReview={review}
              onControls={() => {
                close();
                requestAnimationFrame(() =>
                  document.getElementById("card-usage-controls")?.focus(),
                );
              }}
            />
          )}
          {["review", "final"].includes(view.stage) && (
            <>
              {(view.intent.body.amount || view.intent.body.limitType) && (
                <Visibility />
              )}
              <Review
                {...{ card, account }}
                intent={view.intent}
                mode={pinMode}
              />
              {view.stage === "final" && (
                <>
                  <p role="status">Email verified. Confirm to finish.</p>
                  <p>
                    Verification expires{" "}
                    {formatBankDate(view.proof.expiry, { seconds: true })} IST.
                  </p>
                </>
              )}
              <Button
                ref={focus}
                disabled={busy || waiting}
                onClick={() =>
                  send(view.stage === "final" ? "final" : "start", view.proof)
                }
              >
                {busy
                  ? "Checking with the bank…"
                  : view.stage === "final" && reveal
                    ? "Show " + fieldName(mode)
                    : view.stage === "review" && reveal
                      ? "Request email code"
                      : recovery && view.stage === "review"
                        ? "Retry same request"
                        : "Confirm"}
              </Button>
            </>
          )}
          {view.stage === "otp" && (
            <>
              <p role="status">
                Enter the verification code from your bank email.
              </p>
              <VerificationForm
                length={view.proof.codeLength}
                onVerify={(values) => send("verify", view.proof, values)}
                busy={busy || waiting}
                focus={focus}
              />
              <Button
                variant="secondary"
                disabled={
                  busy ||
                  waiting ||
                  clock.wall < view.proof.resend.wall ||
                  clock.mono < view.proof.resend.mono
                }
                onClick={() => send("resend", view.proof)}
              >
                Request another code
              </Button>
            </>
          )}
          {view.stage === "display" && (
            <div className="card-revelation">
              <p role="status">
                {mode === "number-reveal" ? "Card number" : "CVV"} visible for
                up to 30 seconds.
              </p>
              <p className="card-credential">{view.secret}</p>
              <p aria-hidden="true">
                {Math.max(
                  0,
                  Math.ceil(
                    Math.min(
                      view.end.wall - clock.wall,
                      view.end.mono - clock.mono,
                    ) / 1000,
                  ),
                )}{" "}
                seconds
              </p>
              <Button ref={focus} onClick={close}>
                Hide {fieldName(mode)}
              </Button>
            </div>
          )}
          {view.stage === "recovery" && (
            <Button disabled={busy} onClick={checkRecovery}>
              Check bank status
            </Button>
          )}
          {view.stage === "checked" && (
            <Button
              variant="secondary"
              onClick={() => {
                if (
                  service.operations.get(recovery.intent.scope) === recovery
                ) {
                  setCardRecord(service, recovery.intent.scope, null);
                  close();
                }
              }}
            >
              Acknowledge unconfirmed result
            </Button>
          )}
          {view.stage === "unknown" && (
            <p role="alert">
              Result not confirmed. Check bank status before attempting another
              card action.
            </p>
          )}
          {view.message && (
            <p role="alert" className="feedback-error">
              {view.message}
            </p>
          )}
          {waiting && (
            <p role="status">The bank asked you to wait before trying again.</p>
          )}
        </>
      )}
      {view.stage !== "display" && (
        <div className="dialog-actions">
          <Button variant="secondary" onClick={close}>
            Close
          </Button>
        </div>
      )}
    </Overlay>
  );
}

export function CardAcknowledgment({ record }) {
  if (record?.stage !== "confirmed") return null;
  const { result, intent } = record;
  if (intent.operation === "purchases") return null;
  const next = ["issue", "replacement"].includes(intent.operation);
  return (
    <section className="customer-panel" aria-label="Card action result">
      <p role="status">
        {next
          ? "Debit card issued."
          : result.status === "PENDING_MANAGER_REVIEW"
            ? "Limit request submitted for manager review."
            : result.status === "UNCHANGED"
              ? "The bank kept the existing limit."
              : result.status === "PIN_UPDATED"
                ? "Debit-card PIN updated."
                : "The bank confirmed your card change."}
      </p>
      {result.requestId && (
        <p className="card-reference">Request reference {result.requestId}</p>
      )}
      {result.validTill && (
        <p>
          Submitted request valid until {formatBankDate(result.validTill)} IST.
        </p>
      )}
      {next && <Link to={debitCardPath(result.cardId)}>View issued card</Link>}
    </section>
  );
}

export function ReceiptLink({ reference }) {
  return (
    <Link to={transactionPath(reference)}>View transaction {reference}</Link>
  );
}
