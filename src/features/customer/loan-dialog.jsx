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
  loansPath,
} from "@/shared/navigation/customer-paths";
import { VerificationForm } from "./card-operation";
import { useCustomer } from "./workspace-context";
import { Money } from "./account-presentation";
import { upiAccountLabel } from "./labels";
import { dateTime, statusLabel } from "./loan-display";
import { Facts, Figures } from "./loan-views";
import { executeLoan, checkLoan, withinRetention } from "./loan-actions";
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
function Recovery({ record, checked, onCheck, onRetry, proof, busy, wait }) {
  const allowed = withinRetention(record) && (!record.intent.verify || proof);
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
        <Button variant="secondary" disabled={busy} onClick={onCheck}>
          Check bank status
        </Button>
        {checked && !checked.error && allowed && (
          <Button disabled={busy || wait} onClick={onRetry}>
            Retry original request
          </Button>
        )}
      </div>
      {!allowed && (
        <p className="muted">
          {withinRetention(record)
            ? "The verification is no longer available. Check the latest status."
            : "The retry window has ended. Check the latest status."}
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
  const recovery = record?.stage === "unknown";
  const wait = service.waits.get(intent.scope);
  const end = proof?.end;
  const deadline =
    intent.application?.validTill ??
    istStart(nextDay(intent.preview.assumedDisbursementDate));
  const clock = latest?.clock;
  const remaining = clock ? instantMs(deadline) - clock.server : 0;
  const time = useClock(
    Math.max(
      end?.mono ?? 0,
      wait?.mono ?? 0,
      clock ? clock.mono + remaining : 0,
    ),
    Math.max(
      end?.wall ?? 0,
      wait?.wall ?? 0,
      clock ? clock.wall + remaining : 0,
    ),
    proof || wait ? 500 : 30000,
  );
  const expired = proof && !beforeEnd(end, time);
  const passed = !!clock && bankNow(clock, time) >= instantMs(deadline);
  const stale =
    !recovery &&
    !receipt &&
    !busy &&
    !blocked &&
    (passed ||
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
        setError(
          stale
            ? "Review the current details before continuing."
            : "Verification expired. Start a new review.",
        );
      });
    }
  }, [expired, stale, recovery]);
  useLayoutEffect(() => {
    if (!busy) focus.current?.focus();
  }, [busy, proof, error, receipt, checked]);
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
        ? await checkLoan(store, record, signal)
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
      setChecked(result);
      return;
    }
    if (result.proof) setProof(result.proof);
    if (result.message) {
      setError(result.message);
      if (!result.keep) {
        setProof(null);
        setBlocked(true);
      }
      if (result.stale) finish(result);
      if (result.code) setCode(result.code);
    }
    if (result.unknown) setChecked(null);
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
      title={receipt ? "Bank response" : recovery ? "Check bank status" : title}
      description={
        receipt
          ? statusLabel(receipt.status)
          : recovery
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
            {receipt.status === "ACCEPTED_AWAITING_FUNDS" && (
              <p>
                Funds have yet to be disbursed. The bank can process the offer
                before its deadline.
              </p>
            )}
            {receipt.loanId && <p>Loan reference {receipt.loanId}</p>}
            <Button asChild onClick={close}>
              <Link to={loanApplicationPath(receipt.applicationId)}>
                View current application
              </Link>
            </Button>
          </div>
        ) : (
          <>
            <Review intent={intent} />
            {recovery ? (
              <Recovery
                record={record}
                checked={checked}
                onCheck={() => run("check")}
                onRetry={() => run("final")}
                proof={expired ? null : proof}
                busy={busy}
                wait={waiting}
              />
            ) : (
              <>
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
