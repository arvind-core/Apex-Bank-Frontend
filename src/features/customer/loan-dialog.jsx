import { useLayoutEffect, useRef, useState } from "react";
import { useStore } from "react-redux";
import { Link } from "react-router";
import { Overlay } from "@/shared/ui/overlay";
import { Button } from "@/shared/ui/button";
import { instantMs, istStart, nextDay } from "@/shared/http/history-paths";
import { bankNow } from "./history-queries";
import { useClock } from "@/shared/verification/clock";
import {
  loanApplicationPath,
  issuedLoanPath,
  loansPath,
} from "@/shared/navigation/customer-paths";
import { VerificationForm } from "./card-operation";
import { useCustomer } from "./workspace-context";
import { Money } from "./account-presentation";
import { upiAccountLabel } from "./labels";
import { dateTime, statusLabel } from "./loan-display";
import { Facts, Figures } from "./loan-views";
import {
  executeLoan,
  checkLoan,
  withinRetention,
  retentionEnd,
} from "./loan-actions";
import { beforeEnd } from "./upi-operation";
import { formatBankDate } from "@/shared/format";

const labels = {
  apply: [
    "Review application",
    "The bank will review your request. Verify a destination before disbursement.",
    "Submit application",
  ],
  cancel: [
    "Cancel application?",
    "This ends your pending request. You can apply again with a new preview.",
    "Confirm cancellation",
  ],
  change: [
    "Review disbursement account",
    "This changes your destination and initial automatic EMI account.",
    "Confirm account change",
  ],
  accept: [
    "Accept revised offer?",
    "Acceptance may immediately create and disburse your loan. Your decision is final.",
    "Accept offer",
  ],
  decline: [
    "Decline revised offer?",
    "Declining ends this application. You cannot accept this offer later.",
    "Decline offer",
  ],
};
function Review({ intent }) {
  const { operation, product, preview, account, application, verify } = intent;
  const offer = application?.review;
  const branch = account?.branch;
  return (
    <div className="loan-review">
      <Facts
        rows={[
          ["Product", product?.name ?? application.loanProductId],
          ["Version", product?.version ?? application.productVersion],
          [
            "Requested",
            <Money
              value={preview?.grossAmount ?? application.requestedAmount}
            />,
          ],
          ...(offer
            ? [["Revised amount", <Money value={offer.approvedAmount} />]]
            : []),
          [
            "Tenure",
            (preview?.tenureMonths ?? application.requestedTenureMonths) +
              " months",
          ],
          [
            "Annual interest",
            (product ?? application).terms.annualInterestRate + "%",
          ],
          [
            "Review branch",
            branch
              ? branch.name + " · " + branch.branchCode
              : application.branchId,
          ],
          ...(preview
            ? [
                [
                  "Assumed disbursement",
                  formatBankDate(preview.assumedDisbursementDate) + " IST",
                ],
                ["First due", formatBankDate(preview.firstDueDate) + " IST"],
              ]
            : [["Deadline", dateTime(application.validTill)]]),
          ...(verify
            ? [
                ["Destination", upiAccountLabel(account)],
                ["Automatic EMI debits", "Agreed"],
              ]
            : operation === "apply"
              ? [["Destination", "Choose later"]]
              : []),
        ]}
      />
      {(preview || offer) && (
        <Figures figures={preview ?? offer.offerAmounts} />
      )}
    </div>
  );
}
function Recovery({
  record,
  checked,
  run,
  proof,
  busy,
  wait,
  refused,
  error,
  focus,
}) {
  const allowed = withinRetention(record);
  const lookup = record.intent.verify && !proof;
  return (
    <>
      <p role="alert">
        Result not confirmed. Check the bank’s current records before any retry.
      </p>
      {checked && (
        <p role="status">
          {checked.error
            ? "Status unavailable. Try again."
            : checked.status
              ? "Current bank status · " + statusLabel(checked.status)
              : "Application list refreshed. A list entry cannot confirm this request."}
        </p>
      )}
      <div className="dialog-actions">
        <Button
          variant="secondary"
          disabled={busy}
          onClick={() => run("check")}
        >
          Check bank status
        </Button>
        {allowed && refused && (
          <Button
            ref={focus}
            disabled={busy || wait}
            onClick={() => run("review")}
          >
            Review original request
          </Button>
        )}
        {checked && !checked.error && allowed && !refused && (
          <Button
            ref={error ? undefined : focus}
            disabled={busy || wait}
            onClick={() => run(lookup ? "lookup" : "final")}
          >
            {lookup ? "Recover original response" : "Retry original request"}
          </Button>
        )}
      </div>
      {!allowed && (
        <p className="muted">
          The retry window has ended. Check the latest status.
        </p>
      )}
      {allowed && lookup && !refused && (
        <p className="muted">
          Ask the bank for its earlier response using the original request and
          key. A new action requires verification.
        </p>
      )}
      {refused && (
        <p>
          The bank requires verification. Review the same request to check
          whether it is still eligible.
        </p>
      )}
      {error && (
        <p role="alert" tabIndex={-1} ref={focus} className="feedback-error">
          {error}
        </p>
      )}
    </>
  );
}
export function LoanDialog({
  intent,
  service,
  close,
  trigger,
  record,
  finish,
  latest,
}) {
  const store = useStore();
  const { session, identity, historyMemory } = useCustomer();
  const [proof, setProof] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [blocked, setBlocked] = useState(false);
  const [checked, setChecked] = useState(null);
  const [code, setCode] = useState("");
  const [receipt, setReceipt] = useState(null);
  const sending = useRef(false);
  const controller = useRef(null);
  const focus = useRef(null);
  const [outstanding, setOutstanding] = useState(
    record?.stage === "unknown" ? record : null,
  );
  const [refused, setRefused] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const recovery = !!outstanding;
  const recovering = recovery && !reviewing;
  const wait = service.waits.get(intent.scope);
  const end = proof?.end;
  const retention = outstanding && retentionEnd(outstanding);
  const deadline =
    intent.application?.validTill ??
    istStart(nextDay(intent.preview.assumedDisbursementDate));
  const clock = latest?.clock;
  const remaining = clock ? instantMs(deadline) - clock.server : 0;
  const time = useClock(
    Math.max(
      end?.mono ?? 0,
      retention?.mono ?? 0,
      wait?.mono ?? 0,
      clock ? clock.mono + remaining : 0,
    ),
    Math.max(
      end?.wall ?? 0,
      retention?.wall ?? 0,
      wait?.wall ?? 0,
      clock ? clock.wall + remaining : 0,
    ),
    proof || wait ? 500 : 30000,
  );
  const expired = proof && !beforeEnd(end, time);
  const elapsed = !!retention && !beforeEnd(retention, time);
  const passed = !!clock && bankNow(clock, time) >= instantMs(deadline);
  const stale =
    !recovering &&
    !receipt &&
    !busy &&
    !blocked &&
    (elapsed ||
      passed ||
      !clock ||
      latest?.updatedAt !== (intent.application ?? intent.product).updatedAt ||
      latest?.status !== intent.application?.status ||
      latest?.version !== intent.product?.version);
  const waiting = wait && (time.wall < wait.wall || time.mono < wait.mono);
  const cooling =
    proof?.resend &&
    (time.wall < proof.resend.wall || time.mono < proof.resend.mono);
  const [title, description, confirm] = labels[intent.operation];
  useLayoutEffect(() => {
    const task = new AbortController();
    controller.current = task;
    return () => task.abort();
  }, []);
  useLayoutEffect(() => {
    if (expired || stale) {
      queueMicrotask(() => {
        setProof(null);
        if (!recovery) setBlocked(true);
        if (recovery && reviewing) {
          setReviewing(false);
          setRefused(false);
          setChecked(null);
        }
        setError(
          stale
            ? "Review the current details before continuing."
            : recovery
              ? "Verification expired. Check bank status to recover the earlier response."
              : "Verification expired. Start a new review.",
        );
      });
    }
  }, [expired, stale, recovery, reviewing]);
  useLayoutEffect(() => {
    if (!busy) focus.current?.focus();
  }, [busy, proof, error, receipt, checked, refused, reviewing]);
  async function run(stage, secret) {
    if (
      sending.current ||
      (stage !== "check" && (blocked || expired || waiting || stale))
    )
      return;
    const signal = controller.current.signal;
    const guard = () => !signal.aborted && controller.current.signal === signal;
    sending.current = true;
    setBusy(true);
    setError("");
    const result =
      stage === "check"
        ? await checkLoan(store, outstanding, signal)
        : await executeLoan({
            session,
            identity,
            store,
            service,
            guard,
            signal,
            intent,
            stage,
            proof,
            code: secret,
            recovery,
          });
    if (!guard()) return;
    sending.current = false;
    setBusy(false);
    if (stage === "check") {
      setRefused(false);
      setChecked(result);
      return;
    }
    if (result.reviewed) {
      setReviewing(true);
      setRefused(false);
      return;
    }
    if (result.unknown) {
      setOutstanding(result.unknown);
      setChecked(null);
      setRefused(!!result.refused);
      setReviewing(false);
      if (result.refused || reviewing) setProof(null);
      if (!result.refused && recovery)
        setError(
          "The bank could not confirm the original response. " +
            (result.message ?? "Check bank status again."),
        );
      return;
    }
    if (result.proof) setProof(result.proof);
    if (result.message) {
      setError(result.message);
      if (!result.keep) {
        setProof(null);
        if (recovery) {
          setReviewing(false);
          setRefused(false);
          setChecked(null);
          setError(
            "The original request could not be verified. Check the current details before trying again.",
          );
        } else setBlocked(true);
      }
      if (result.stale) finish(result);
      if (result.code) setCode(result.code);
    }
    if (result.receipt) {
      setReceipt(result.receipt);
      setProof(null);
      finish(result);
    }
  }
  return (
    <Overlay
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title={
        receipt ? "Bank response" : recovering ? "Check bank status" : title
      }
      description={
        receipt
          ? statusLabel(receipt.status)
          : recovering
            ? "A retry uses the same request and key."
            : description
      }
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        const button = trigger.current;
        if (button?.isConnected && !button.disabled) button.focus();
        else
          (
            document.querySelector("#loan-status:not(:empty)") ??
            document.getElementById("main")
          )?.focus();
      }}
    >
      <div className="loan-review">
        {receipt ? (
          <div role="status" tabIndex={-1} ref={focus}>
            {recovery && <p>Original bank response</p>}
            {receipt.status === "ACCEPTED_AWAITING_FUNDS" && (
              <p>
                {recovery
                  ? "The bank was awaiting funds at the time of this response."
                  : "Funds have yet to be disbursed. The bank can process the offer before its deadline."}
              </p>
            )}
            {receipt.loanId && <p>Loan reference {receipt.loanId}</p>}
            {receipt.status === "DISBURSED" && receipt.loanId && (
              <Link
                className="customer-link"
                to={issuedLoanPath(receipt.loanId)}
              >
                View issued loan
              </Link>
            )}
            <Button asChild onClick={close}>
              <Link to={loanApplicationPath(receipt.applicationId)}>
                View current application
              </Link>
            </Button>
          </div>
        ) : (
          <>
            <Review intent={intent} />
            {recovering ? (
              <Recovery
                record={outstanding}
                checked={checked}
                run={run}
                refused={refused}
                error={error}
                focus={focus}
                proof={expired ? null : proof}
                busy={busy}
                wait={waiting}
              />
            ) : (
              <>
                {reviewing && (
                  <p role="status">
                    Result not confirmed. Review the unchanged request and
                    verify again before confirming.
                  </p>
                )}
                {proof && !expired && (
                  <p role="status">
                    {proof.verified
                      ? "Email verified. Confirm before"
                      : "Check your email. Code valid until"}{" "}
                    {dateTime(proof.expiry)}
                  </p>
                )}
                {error && (
                  <p
                    tabIndex={-1}
                    ref={focus}
                    role="alert"
                    className="feedback-error"
                  >
                    {error}
                  </p>
                )}
                {code === "ACTIVE_LOAN_APPLICATION_EXISTS" && (
                  <Link
                    className="text-link"
                    to={loansPath}
                    onClick={() =>
                      historyMemory.selection.set("loanProduct", {
                        loanProductId: intent.product.productId,
                      })
                    }
                  >
                    View applications for this product
                  </Link>
                )}
                {!blocked && !expired && (
                  <>
                    {proof && !proof.verified ? (
                      <>
                        <VerificationForm
                          length={proof.codeLength}
                          onVerify={({ code }) => run("verify", code)}
                          busy={busy || waiting}
                          focus={error ? undefined : focus}
                        />
                        <Button
                          variant="secondary"
                          disabled={busy || cooling || waiting}
                          onClick={() => run("start")}
                        >
                          Resend code
                        </Button>
                      </>
                    ) : (
                      <div className="dialog-actions">
                        <Button
                          ref={error ? undefined : focus}
                          disabled={busy || waiting}
                          onClick={() =>
                            run(intent.verify && !proof ? "start" : "final")
                          }
                        >
                          {busy
                            ? "Checking…"
                            : intent.verify && !proof
                              ? "Send code"
                              : confirm}
                        </Button>
                      </div>
                    )}
                  </>
                )}
              </>
            )}
            {waiting && <p role="status">Please wait before trying again.</p>}
          </>
        )}
        <div className="dialog-actions">
          <Button variant="secondary" onClick={close}>
            Close review
          </Button>
        </div>
      </div>
    </Overlay>
  );
}
