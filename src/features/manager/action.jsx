import { useLayoutEffect, useRef, useState } from "react";
import { useDispatch } from "react-redux";
import { Button } from "@/shared/ui/button";
import { Overlay } from "@/shared/ui/overlay";
import { useClock } from "@/shared/verification/clock";
import { useBranch } from "./branch-context";
import { refreshAfterDecision } from "./queries";
import { BankTime, DataPairs } from "./read-ui";
import { label } from "./labels";

const conflictMessages = {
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
          customerId,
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
                "Suspended until (IST)",
                receipt.suspendedUntil && (
                  <BankTime value={receipt.suspendedUntil} />
                ),
              ],
              [
                "Reviewed (IST)",
                receipt.reviewedAt && <BankTime value={receipt.reviewedAt} />,
              ],
              [
                "Scheduled execution (IST)",
                receipt.scheduledAt && <BankTime value={receipt.scheduledAt} />,
              ],
            ]}
          />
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
            {expired
              ? conflictMessages.RECOVERY_EXPIRED
              : (conflictMessages[error?.code] ??
                "Check the current record and recover the original bank response. The current state alone cannot confirm this attempt.")}
          </p>
          {!expired && (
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
      {error && !pending && !receipt && (
        <p role="alert" className="feedback-error">
          {conflictMessages[error.code] ??
            error.message ??
            "The bank could not confirm the action. Check the record again."}
        </p>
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
