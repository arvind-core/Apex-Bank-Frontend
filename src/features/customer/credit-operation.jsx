import { useLayoutEffect, useRef, useState } from "react";
import { useSelector, useStore } from "react-redux";
import { Link, useLocation } from "react-router";
import { instantMs } from "@/shared/http/history-paths";
import { formatBankDate } from "@/shared/format";
import { creditWrites } from "@/shared/http/credit-paths";
import { creditPagePath } from "@/shared/navigation/customer-paths";
import { Button } from "@/shared/ui/button";
import { Overlay } from "@/shared/ui/overlay";
import { useClock } from "@/shared/verification/clock";
import { Money, Visibility } from "./account-presentation";
import { VerificationForm } from "./card-operation";
import { customerApi } from "./queries";
import { useCustomer } from "./workspace-context";
import { beforeEnd } from "./upi-operation";
import { setCardRecord, withinRetention } from "./card-actions";
import {
  creditAllows,
  creditDraft,
  creditEvidence,
  creditWait,
  executeCreditStep,
  freezeCredit,
  needsPin,
  applicationScope,
} from "./credit-actions";
import { AccountChoices, CreditForm, CreditPinForm } from "./credit-form";

import { titles } from "./credit-labels";
import { accountLabel } from "./labels";
const instructions = {
  apply:
    "The bank checks your eligibility and sends the application for manager review.",
  activate:
    "Activate this credit card for use. The bank may require an email code.",
  block: "A block stops purchases. You can unblock the card later.",
  unblock: "Restore card use under the current controls and limits.",
  setPin: "Use 4–12 digits. The bank checks the configured length.",
  changePin: "Use 4–12 digits. The bank checks the configured length.",
  controls: "Choose the types of purchases you want to allow.",
  purchases:
    "The bank applies any positive card balance first. The rest increases your debt. The receipt shows the actual fee.",
  "limit-requests":
    "An increase may require manager review. A pending request leaves the current limit in effect.",
  payments:
    "The bank pays the oldest billed amount first. You can make a partial payment.",
  autopay:
    "On the due date the bank attempts the full remaining statement amount. Insufficient funds can cause the entire payment to fail.",
  redeem:
    "The bank applies rewards to debt first. Any excess becomes a positive card balance.",
  settle:
    "Transfer the full positive card balance to an eligible account. All obligations must be cleared.",
  closure:
    "Closure is permanent. You cannot reopen this card. Your history stays available and pending limit requests are invalidated.",
  "number-reveal":
    "Verify your email to display the card number for up to 30 seconds.",
  "cvv-reveal": "Verify your email to display the CVV for up to 30 seconds.",
};
const amountText = (paise) =>
  paise.padStart(3, "0").slice(0, -2) + "." + paise.padStart(3, "0").slice(-2);
const fieldName = (op) => (op === "cvv-reveal" ? "CVV" : "card number");
const cyclePath = (cardId, id) =>
  creditPagePath({ kind: "billing-cycles", cardId, id });
function Review({ intent }) {
  const { body, operation, tail, lastFour } = intent;
  const entries = [
    ["Credit card", lastFour && "Ending in " + lastFour],
    [
      "Branch",
      intent.branchName && intent.branchName + " · " + intent.branchCode,
    ],
    [
      operation === "settle" ? "Destination account" : "Account",
      tail && accountLabel(intent.sourceType) + " ending in " + tail,
    ],
    [
      "Current limit",
      operation === "limit-requests" && <Money value={intent.previousLimit} />,
    ],
    [
      "Proposed limit",
      body.requestedLimit && <Money value={body.requestedLimit} />,
    ],
    ["Reason", body.reason],
    [
      "Remaining billed",
      operation === "payments" && <Money value={amountText(intent.billed)} />,
    ],
    ["Amount", body.amount && <Money value={body.amount} />],
    ["Remark", body.remark],
    ["Merchant", body.merchantName],
    ["Category", body.merchantCategory],
    [
      "Region",
      body.merchantName &&
        (body.isInternational ? "International" : "Domestic"),
    ],
    [
      "Purchase type",
      body.merchantName && (body.onlinePurchase ? "Online" : "In person"),
    ],
    [
      "Online purchases",
      body.onlineEnabled === undefined
        ? null
        : body.onlineEnabled
          ? "On"
          : "Off",
    ],
    [
      "International purchases",
      body.internationalEnabled === undefined
        ? null
        : body.internationalEnabled
          ? "On"
          : "Off",
    ],
    [
      "Automatic payments",
      operation === "autopay" &&
        (body.accountId
          ? intent.previousSource
            ? "Replace account"
            : "Set account"
          : "Remove account"),
    ],
    ["Available points", operation === "redeem" && intent.points],
    ["Points", body.points],
  ];
  return (
    <>
      {(body.amount || body.requestedLimit) && <Visibility />}
      <dl className="customer-facts credit-facts">
        {entries.map(([label, value]) =>
          value ? (
            <div key={label} className="card-fact-pair">
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ) : null,
        )}
      </dl>
    </>
  );
}
export function Receipt({ record }) {
  if (!record) return null;
  const {
    result: v,
    intent: { operation, cardId, tail },
  } = record;
  const heading = {
    apply: "Application submitted",
    purchases: "Purchase confirmed",
    payments: "Payment confirmed",
    redeem: "Rewards redeemed",
    settle: "Credit balance settled",
    closure: "Credit card closed",
    autopay: v.accountId
      ? "Automatic payment account saved"
      : "Automatic payment account removed",
    "limit-requests": v.request
      ? "Limit request awaiting manager review"
      : "Credit limit updated",
    changePin: "PIN changed",
    setPin: "PIN set",
    activate: "Card activated",
    block: "Card blocked",
    unblock: "Card unblocked",
    controls: "Controls updated",
  }[operation];
  const amounts = {
    amount: "Amount",
    feeAmount: "Fee",
    creditBalanceAppliedAmount: "Credit applied",
    outstandingAmount: "Outstanding after posting",
    availableCredit: "Available after posting",
    creditLimit: "Effective limit",
    value: "Reward value",
    debtReduction: "Debt reduction",
    creditBalance: "Credit balance",
  };
  return (
    <section
      className="customer-panel credit-receipt"
      aria-label="Last confirmed action"
    >
      <h2 role="status">{heading}</h2>
      {v.applicationId && (
        <Link
          to={creditPagePath({ kind: "applications", id: v.applicationId })}
        >
          View application
        </Link>
      )}
      {v.request && (
        <Link
          to={creditPagePath({
            kind: "limit-requests",
            cardId,
            id: v.request.requestId,
          })}
        >
          View request
        </Link>
      )}
      {v.transactionReference && (
        <p className="card-reference">
          {v.transactionReference} ·{" "}
          {formatBankDate(v.transactionAt ?? v.redeemedAt ?? v.settledAt)} IST
        </p>
      )}
      {tail && <p>Account ending in {tail}</p>}
      {v.merchantName && (
        <p>
          {v.merchantName} · {v.merchantCategory} · {v.appliedFeeRate}% fee
        </p>
      )}
      {v.points && <p>{v.points} points</p>}
      {(v.transactionReference || operation === "limit-requests") && (
        <dl className="customer-facts credit-facts">
          {Object.entries(amounts).map(
            ([key, label]) =>
              v[key] !== undefined && (
                <div className="card-fact-pair" key={key}>
                  <dt>{label}</dt>
                  <dd>
                    <Money value={v[key]} />
                  </dd>
                </div>
              ),
          )}
        </dl>
      )}
      {v.billingCycleId && (
        <Link to={cyclePath(cardId, v.billingCycleId)}>View billing cycle</Link>
      )}
      {v.allocations?.map((a, index) => (
        <div className="customer-line" key={a.billingCycleId}>
          <Link to={cyclePath(cardId, a.billingCycleId)}>
            Billing cycle {index + 1}
          </Link>
          <Money value={a.amount} />
        </div>
      ))}
    </section>
  );
}

export function CreditDialog({
  operation,
  cardId,
  service,
  trigger,
  close,
  remove,
  initialRecord,
}) {
  const { identity, userId, session } = useCustomer();
  const store = useStore();
  const { pathname } = useLocation();
  const revision = useSelector((state) => state.auth.revision);
  const authExpiry = useSelector((state) => Date.parse(state.auth.expiresAt));
  const card = useSelector((state) =>
    cardId
      ? customerApi.endpoints.creditRead.select({
          kind: "card",
          userId,
          cardId,
        })(state).data
      : null,
  );
  const [initialRevision] = useState(revision);
  const [recovery] = useState(
    initialRecord?.stage === "unknown" ? initialRecord : null,
  );
  const [view, setView] = useState({
    stage: recovery
      ? "check"
      : !remove &&
          ["apply", "autopay", "payments", "settle"].includes(operation)
        ? "choose"
        : ["purchases", "controls", "limit-requests", "redeem"].includes(
              operation,
            )
          ? "form"
          : "prepare",
    intent: recovery?.intent,
  });
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const work = useRef(null);
  const focus = useRef(null);
  const spec = creditWrites[operation];
  const { stage, proof, intent, end } = view;
  const expires = end ?? proof?.end;
  const wait = creditWait(service, {
    scope: cardId ?? applicationScope,
    operation,
  });
  const cardExpiry =
    spec.reveal && card?.clock
      ? instantMs(card.expiresAt) - card.clock.server
      : Infinity;
  const clock = useClock(
    Math.min(
      expires?.mono ?? wait?.mono ?? Infinity,
      cardExpiry === Infinity ? Infinity : card.clock.mono + cardExpiry,
    ),
    Math.min(
      expires?.wall ?? wait?.wall ?? Infinity,
      authExpiry,
      cardExpiry === Infinity ? Infinity : card.clock.wall + cardExpiry,
    ),
  );
  const waiting = wait && (clock.wall < wait.wall || clock.mono < wait.mono);
  const valid =
    revision === initialRevision &&
    clock.wall < authExpiry &&
    (!expires || beforeEnd(expires, clock)) &&
    (!spec.reveal ||
      (creditAllows(operation, card) &&
        (!intent || intent.lastFour === card.lastFour)));
  useLayoutEffect(() => {
    const controller = new AbortController();
    work.current = controller;
    const clear = () => {
      controller.abort();
      close();
    };
    const hidden = () => {
      if (document.visibilityState === "hidden") clear();
    };
    document.addEventListener("visibilitychange", hidden);
    document.addEventListener("freeze", clear);
    window.addEventListener("pagehide", clear);
    return () => {
      controller.abort();
      document.removeEventListener("visibilitychange", hidden);
      document.removeEventListener("freeze", clear);
      window.removeEventListener("pagehide", clear);
    };
  }, [close]);
  useLayoutEffect(() => {
    if (!valid) close();
  }, [valid, close]);
  useLayoutEffect(() => focus.current?.focus(), [stage]);
  const guard = () =>
    !work.current?.signal.aborted &&
    document.visibilityState !== "hidden" &&
    Date.now() < authExpiry &&
    store.getState().auth.revision === initialRevision &&
    store.getState().auth.status === "verified";
  async function run(task) {
    if (sending.current || !guard()) return;
    sending.current = true;
    setBusy(true);
    try {
      await task(work.current.signal);
    } catch {
      if (guard())
        setView({
          stage: "failed",
          message:
            "The bank details could not be confirmed. Refresh and review again.",
        });
    } finally {
      sending.current = false;
      if (guard()) setBusy(false);
    }
  }
  const review = (body, account) =>
    run(async (signal) => {
      const draft = creditDraft({
        operation,
        userId,
        cardId,
        body,
        accountId: account?.accountId,
      });
      const data = draft && (await creditEvidence(store, draft, signal));
      if (!guard()) return;
      const next = data && freezeCredit(draft, data);
      if (!next) {
        setView({
          ...view,
          message:
            operation === "closure"
              ? "Check current debt, credit and rewards. Clear outstanding obligations before closing."
              : operation === "payments"
                ? "Check the account and remaining billed amount. Refresh statements before trying again."
                : operation === "apply" ||
                    operation === "settle" ||
                    operation === "autopay"
                  ? "The bank could not confirm eligibility. Check the account, branch and current card details."
                  : "Check the amount, available credit, usage controls and latest bank details.",
        });
        return;
      }
      setView({ stage: "review", intent: next });
    });
  function choose(account) {
    if (operation === "payments") setView({ stage: "form", account });
    else if (operation === "apply")
      review({ branchId: account.branch.branchId }, account);
    else if (operation === "settle")
      review(
        {
          destinationAccountId: account.accountId,
          amount: String(card.creditBalance),
        },
        account,
      );
    else review({ accountId: account.accountId }, account);
  }
  function check() {
    run(async (signal) => {
      const evidence = await creditEvidence(store, intent, signal, {
        checking: true,
      });
      if (!guard()) return;
      if (!evidence) {
        setView({
          ...view,
          message:
            "Bank records are unavailable. The original result remains unconfirmed.",
        });
        return;
      }
      const current = evidence.card?.status;
      const message =
        (operation === "autopay"
          ? evidence.selection?.accountId
            ? "An automatic payment account is configured. "
            : "No automatic payment account is configured. "
          : "") +
        (current
          ? "The bank currently reports this card as " +
            current.toLowerCase() +
            ". "
          : "") +
        "The original result remains unconfirmed. Check the latest records and contact support if it is unclear.";
      if (!intent.key) setView({ stage: "checked", intent, message });
      else if (withinRetention(recovery))
        setView({ stage: "review", intent, message });
      else
        setView({
          stage: "failed",
          message:
            "The retry window expired. Contact support to resolve the original request.",
        });
    });
  }
  function send(next, secrets) {
    run(async (signal) => {
      const result = await executeCreditStep({
        session,
        identity,
        revision,
        store,
        service,
        signal,
        guard,
        returnPath: pathname,
        intent,
        stage: next,
        proof,
        secrets,
        recovery: !!recovery,
      });
      if (!guard()) return;
      if (result.result || result.unknown) {
        close();
        return;
      }
      if (result.proof)
        setView({
          stage: result.proof.verified ? "final" : "otp",
          proof: result.proof,
          intent,
        });
      else if (result.value)
        setView({ stage: "display", value: result.value, end: result.end });
      else if (result.keepChallenge)
        setView({ ...view, message: result.message });
      else setView({ stage: "failed", message: result.message });
    });
  }
  const label =
    stage === "resend"
      ? "Request another code"
      : stage === "final" && spec.reveal
        ? "Show " + fieldName(operation)
        : stage === "review" && spec.reveal
          ? "Request email code"
          : stage === "review" && recovery
            ? "Retry same request"
            : operation === "closure"
              ? "Close permanently"
              : "Confirm";
  const confirmStage = stage === "review" ? "start" : stage;
  return (
    <Overlay
      open
      title={titles[operation]}
      description={
        recovery
          ? "Check the original request before deciding how to proceed."
          : instructions[operation]
      }
      busy={busy}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        const element = trigger.current;
        if (element?.isConnected && !element.disabled) element.focus();
        else document.getElementById("main")?.focus();
      }}
    >
      {valid && (
        <>
          {stage === "choose" && (
            <AccountChoices
              application={operation === "apply"}
              onSelect={choose}
              busy={busy}
            />
          )}
          {stage === "prepare" && (
            <Button
              disabled={busy}
              onClick={() => review(remove ? { accountId: null } : {})}
            >
              Review
            </Button>
          )}
          {stage === "form" && (
            <CreditForm
              {...{ operation, card, busy, review }}
              account={view.account}
            />
          )}
          {["review", "final", "resend"].includes(stage) && (
            <>
              <Review intent={intent} />
              {stage === "final" && (
                <p role="status">
                  Email verified. Confirm to finish before{" "}
                  {formatBankDate(proof.expiry, { seconds: true })} IST.
                </p>
              )}
              {needsPin(operation) ? (
                <CreditPinForm
                  key={stage}
                  operation={operation}
                  submit={(secrets) => send(confirmStage, secrets)}
                  busy={busy || waiting}
                  label={label}
                />
              ) : (
                <Button
                  variant={operation === "closure" ? "destructive" : "primary"}
                  disabled={busy || waiting}
                  ref={focus}
                  onClick={() => send(confirmStage)}
                >
                  {label}
                </Button>
              )}
            </>
          )}
          {stage === "otp" && (
            <>
              <p>
                Enter the code sent to your email. It expires{" "}
                {formatBankDate(proof.expiry, { seconds: true })} IST.
              </p>
              <VerificationForm
                length={proof.codeLength}
                onVerify={(secrets) => send("verify", secrets)}
                busy={busy || waiting}
                focus={focus}
              />
              <Button
                variant="secondary"
                disabled={
                  busy ||
                  waiting ||
                  clock.wall < proof.resend.wall ||
                  clock.mono < proof.resend.mono
                }
                onClick={() =>
                  needsPin(operation)
                    ? setView({ ...view, stage: "resend", message: null })
                    : send("resend")
                }
              >
                Request another code
              </Button>
            </>
          )}
          {stage === "display" && (
            <div className="card-revelation">
              <p role="status">
                {fieldName(operation)} visible for up to 30 seconds.
              </p>
              <p className="card-credential">{view.value}</p>
              <p aria-hidden="true">
                {Math.max(
                  0,
                  Math.ceil(
                    Math.min(end.wall - clock.wall, end.mono - clock.mono) /
                      1000,
                  ),
                )}{" "}
                seconds
              </p>
              <Button ref={focus} onClick={close}>
                Hide {fieldName(operation)}
              </Button>
            </div>
          )}
          {stage === "check" && (
            <Button disabled={busy} onClick={check}>
              Check bank status
            </Button>
          )}
          {stage === "checked" && (
            <Button
              variant="secondary"
              onClick={() => {
                if (service.operations.get(intent.scope) === recovery)
                  setCardRecord(service, intent.scope, null);
                close();
              }}
            >
              Acknowledge unconfirmed result
            </Button>
          )}
          {view.message && (
            <p role="alert" className="feedback-error">
              {view.message}
            </p>
          )}
          {busy && <p role="status">Checking with the bank…</p>}
          {waiting && (
            <p role="status">The bank asked you to wait before trying again.</p>
          )}
        </>
      )}
      {stage !== "display" && (
        <Button variant="secondary" disabled={busy} onClick={close}>
          Close
        </Button>
      )}
    </Overlay>
  );
}
