import { useLayoutEffect, useRef, useState } from "react";
import { useDispatch } from "react-redux";
import { Link } from "react-router";
import { formatInr } from "@/shared/format";
import { loan, funding } from "@/shared/http/manager-paths";
import { branchPath } from "./branch-context";
import { Button } from "@/shared/ui/button";
import { Overlay } from "@/shared/ui/overlay";
import { useClock } from "@/shared/verification/clock";
import { useBranch } from "./branch-context";
import { refreshAfterDecision } from "./queries";
import { BankTime, DataPairs } from "./read-ui";
import { label } from "./labels";

const conflictMessages = {
  INSUFFICIENT_BRANCH_FUNDS:
    "Branch Funds are insufficient. The bank recorded a failed review. No approval or disbursement occurred. Check funding and review again when sufficient funds are available.",
  BRANCH_FUNDING_PENDING: "This branch already has a pending funding request.",
  BRANCH_FUNDING_AMOUNT_OUT_OF_RANGE:
    "The requested amount is outside the bank’s current funding policy.",
  LOAN_APPLICATION_ALREADY_RESOLVED:
    "This application is no longer open for review.",
  LOAN_APPROVAL_POLICY_CONFLICT:
    "The amount or tenure is outside current lending policy.",
  LOAN_INSTALLMENTS_INFEASIBLE:
    "The bank cannot schedule instalments for this amount and tenure.",
  LOAN_TENURE_OUT_OF_RANGE: "This tenure is outside the bank’s lending limits.",
  LOAN_AMOUNT_OUT_OF_RANGE: "The proposed amount is outside the loan terms.",
  LOAN_NOT_ELIGIBLE:
    "The applicant no longer meets the bank’s eligibility criteria.",
  LOAN_PRODUCT_NOT_AVAILABLE: "This loan product is unavailable for approval.",
  INVALID_PAYMENT_ACCOUNT:
    "The customer must verify an eligible disbursement account before approval.",
  CARD_NOT_ELIGIBLE:
    "The bank’s current card eligibility requirements are unmet.",
  CARD_NOT_ACTIVE: "The debit card must be active.",
  CARD_STATE_CHANGED: "The card or its limit changed. Check the request again.",
  INVALID_CARD_LIMIT:
    "The bank’s current card limit rules prevent this approval.",
  CREDIT_CARD_APPLICATION_EXPIRED: "The credit card application expired.",
  IDEMPOTENCY_CONFLICT:
    "The bank reported a conflict with this request key. Contact bank operations to reconcile the outcome.",
  BRANCH_TRANSFER_SHARED_MANAGER:
    "Destination approval requires a different Manager. The bank must reassign that branch before approval can proceed.",
  CONCURRENT_PROFILE_CHANGE:
    "The original profile fields changed after submission. Check the request again before reviewing it.",
  REQUEST_ALREADY_EXPIRED:
    "The request expired before the bank could apply the decision.",
  REQUEST_ALREADY_RESOLVED: "The bank had already resolved this request.",
  REQUEST_STATE_CONFLICT:
    "The record changed. Check the current details and review the action again.",
  ACCOUNT_SUSPENSION_NOT_ALLOWED:
    "A linked automatic credit-card payment or active loan EMI mandate can prevent account suspension.",
  ACCOUNT_NOT_REACTIVATABLE:
    "The current account state does not allow Manager reactivation.",
  ACCOUNT_NOT_ELIGIBLE_FOR_CLOSURE:
    "Approval requires an active account with zero balance.",
  ACCOUNT_NOT_ELIGIBLE_FOR_SUSPENSION:
    "The current account state does not allow suspension.",
  BRANCH_TRANSFER_STATE_CONFLICT:
    "The transfer stage expired or the account eligibility changed.",
  ACCOUNT_REACTIVATION_UNCONFIRMED:
    "The account is currently active. The bank’s response cannot confirm which action reactivated it.",
  RECOVERY_EXPIRED:
    "The bank’s 24-hour recovery window has ended. Review the current record and contact bank operations to reconcile the unconfirmed action.",
};

export function ActionPanel({
  proposal,
  section,
  id,
  customerId,
  action,
  control: Control,
  eligible = true,
  refresh,
}) {
  const { handle, selected, branchId } = useBranch();
  const [dialog, setDialog] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const screen = useRef(null);
  const lock = useRef(false);
  const opener = useRef(null);
  const outcome = useRef(null);
  const dispatch = useDispatch();
  useLayoutEffect(() => {
    const controller = new AbortController();
    screen.current = controller;
    return () => controller.abort();
  }, [handle, section, id, customerId]);

  function review({ operation, body, summary, description, title }, element) {
    if (busy) return;
    const attempt = handle?.review(
      { section, id, customerId, operation, proposal, body },
      screen.current.signal,
    );
    if (!attempt) {
      setError({ code: "REQUEST_STATE_CONFLICT" });
      return;
    }
    opener.current = element;
    setDialog({ attempt, summary, description, title, body });
    setError(null);
  }

  async function submit(recover) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    const signal = screen.current.signal;
    try {
      const next = recover
        ? await handle.recover(section, id, signal, customerId)
        : await dialog.attempt.confirm();
      if (signal.aborted) return;
      setDialog(null);
      setError(next.error ?? null);
      if (next.data) {
        refreshAfterDecision(
          dispatch,
          handle.key,
          branchId,
          section,
          id,
          customerId ?? next.data.customerId,
          next.data,
        );
      } else if (!recover && !next.unknown) {
        refresh?.();
      }
    } finally {
      lock.current = false;
      if (!signal.aborted) {
        setBusy(false);
        if (recover)
          requestAnimationFrame(() => {
            if (!signal.aborted && document.activeElement === document.body)
              outcome.current?.focus();
          });
      }
    }
  }

  const pending = action?.pending;
  const receipt = action?.receipt;
  const failure = action?.failure ?? error;
  const expiresMessage =
    section === loan
      ? "The bank’s 91-day recovery window has ended. Contact bank operations to reconcile the unconfirmed review."
      : conflictMessages.RECOVERY_EXPIRED;
  const { mono, wall } = useClock(
    action?.expiresAt,
    action?.wallExpiresAt,
    86400000,
  );
  const expired =
    action?.expired ||
    error?.code === "RECOVERY_EXPIRED" ||
    (action?.expiresAt !== undefined && mono >= action.expiresAt) ||
    (action?.wallExpiresAt !== undefined && wall >= action.wallExpiresAt);
  return (
    <>
      {eligible &&
        proposal &&
        !pending &&
        (!receipt ||
          section === funding ||
          (section === "accounts" && receipt.status === proposal.status)) && (
          <Control row={proposal} section={section} review={review} />
        )}
      {receipt && (
        <section
          className="manager-card manager-flow"
          aria-label="Bank receipt"
        >
          <div role="status">
            <h3 tabIndex={-1} ref={outcome}>
              Bank response confirmed
            </h3>
          </div>
          <DataPairs
            entries={[
              ["Status", label(receipt.status)],
              [
                "Request reference",
                (section === funding && receipt.requestId) || undefined,
              ],
              [
                "Requested amount",
                receipt.requestedAmount && formatInr(receipt.requestedAmount),
              ],
              ["Funding policy version", receipt.requestPolicyVersion],
              [
                "Submitted (IST)",
                receipt.createdAt && <BankTime value={receipt.createdAt} />,
              ],
              [
                "Reason",
                receipt.reason ??
                  receipt.reviewReason ??
                  receipt.review?.reason,
              ],
              [
                "Approved limit",
                receipt.approvedLimit && formatInr(receipt.approvedLimit),
              ],
              [
                "Issued card reference",
                receipt.applicationId && receipt.cardId,
              ],
              ["Loan reference", receipt.loanId],
              ["Offer reference", receipt.review?.offerId],
              [
                "Approved amount",
                receipt.review?.approvedAmount &&
                  formatInr(receipt.review.approvedAmount),
              ],
              [
                "Regular EMI",
                receipt.revisedPreview &&
                  formatInr(receipt.revisedPreview.regularEmi),
              ],
              [
                "Final EMI",
                receipt.revisedPreview &&
                  formatInr(receipt.revisedPreview.finalEmi),
              ],
              [
                "Net proceeds",
                receipt.revisedPreview &&
                  formatInr(receipt.revisedPreview.netProceeds),
              ],
              [
                "Offer valid until (IST)",
                receipt.review?.offerId && (
                  <BankTime value={receipt.validTill} />
                ),
              ],
              [
                "Suspended until (IST)",
                receipt.suspendedUntil && (
                  <BankTime value={receipt.suspendedUntil} />
                ),
              ],
              [
                "Reviewed (IST)",
                (receipt.reviewedAt ?? receipt.review?.reviewedAt) && (
                  <BankTime
                    value={receipt.reviewedAt ?? receipt.review.reviewedAt}
                  />
                ),
              ],
              [
                "Scheduled execution (IST)",
                receipt.scheduledAt && <BankTime value={receipt.scheduledAt} />,
              ],
            ]}
          />
          {section === funding && (
            <p>
              Creation awaits Admin review.{" "}
              <Link to={branchPath(branchId, section, receipt.requestId)}>
                View current request
              </Link>
            </p>
          )}
          {receipt.status === "DISBURSED" && (
            <p>The bank disbursed the loan.</p>
          )}
          {receipt.status === "OFFER_PENDING" && (
            <p>
              The revised offer awaits customer acceptance. No funds were
              reserved or disbursed.
            </p>
          )}
          {receipt.status === "SCHEDULED" && (
            <p>Migration is scheduled for the time shown.</p>
          )}
          {section === "account-closure-requests" &&
            receipt.status === "APPROVED" && (
              <p>The bank approved the request and started closure cooling.</p>
            )}
        </section>
      )}
      {pending === "working" && (
        <section
          className="manager-card manager-flow"
          aria-label="Action in progress"
        >
          <div role="status">
            <h3 tabIndex={-1} ref={outcome}>
              Checking the bank…
            </h3>
          </div>
          <p>Wait for the current action to finish before trying again.</p>
        </section>
      )}
      {pending === "unknown" && (
        <section
          className="manager-card manager-flow"
          aria-label="Unconfirmed action"
        >
          <div role="alert">
            <h3 tabIndex={-1} ref={outcome}>
              The bank response could not be confirmed
            </h3>
          </div>
          <p>
            {action.recoverable === false
              ? "The bank provides no replay receipt for this decision. Check the application and contact bank operations to reconcile the outcome."
              : expired
                ? expiresMessage
                : (conflictMessages[error?.code] ??
                  "Check the current record and recover the original bank response. The current state alone cannot confirm this attempt.")}
          </p>
          {!expired && action.recoverable !== false && (
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => void submit(true)}
            >
              Check and recover original response
            </Button>
          )}
        </section>
      )}
      {failure && !pending && !receipt && (
        <p role="alert" className="feedback-error">
          {conflictMessages[failure.code] ??
            failure.message ??
            "The bank could not confirm the action. Check the record again."}
        </p>
      )}
      {failure?.code === "INSUFFICIENT_BRANCH_FUNDS" && !pending && (
        <Link to={branchPath(branchId, funding)}>Funding requests</Link>
      )}
      <Overlay
        title={dialog?.title}
        description={dialog?.description}
        busy={busy}
        open={!!dialog}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (opener.current?.isConnected) opener.current.focus();
          else document.querySelector("main")?.focus();
        }}
      >
        {dialog && (
          <>
            <DataPairs
              entries={[
                ["Branch", selected.name],
                ...dialog.summary,
                ["Review reason", dialog.body?.reason],
              ]}
            />
            <div className="dialog-actions">
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => setDialog(null)}
              >
                Cancel
              </Button>
              <Button disabled={busy} onClick={() => void submit(false)}>
                {busy ? "Checking the bank…" : "Confirm action"}
              </Button>
            </div>
          </>
        )}
      </Overlay>
    </>
  );
}
