import { useLayoutEffect, useRef, useState } from "react";
import { useDispatch } from "react-redux";
import { Button } from "@/shared/ui/button";
import { Overlay } from "@/shared/ui/overlay";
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
    "The original key is outside the bank’s retention window. The action’s outcome remains unconfirmed.",
};

export function ActionPanel({
  proposal,
  section,
  customerId,
  control: Control,
  eligible = true,
  refresh,
}) {
  const { handle, selected, branchId } = useBranch();
  const id =
    proposal.accountId && section === "accounts"
      ? proposal.accountId
      : proposal.requestId;
  const [dialog, setDialog] = useState(null);
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const screen = useRef(null);
  const lock = useRef(false);
  const opener = useRef(null);
  const dispatch = useDispatch();
  useLayoutEffect(() => {
    const controller = new AbortController();
    screen.current = controller;
    return () => controller.abort();
  }, [handle, section, id]);

  function review({ operation, body, summary, description, title }, element) {
    if (busy) return;
    const attempt = handle?.review(
      { section, id, customerId, operation, proposal, body },
      screen.current.signal,
    );
    if (!attempt) {
      setResult({ error: { code: "REQUEST_STATE_CONFLICT" } });
      return;
    }
    opener.current = element;
    setDialog({ attempt, summary, description, title, body });
    setResult(null);
  }

  async function submit(recover) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    const signal = screen.current.signal;
    try {
      const next = recover
        ? await handle.recover(section, id, signal)
        : await dialog.attempt.confirm();
      if (signal.aborted) return;
      setDialog(null);
      setResult(next);
      if (next.data) {
        refreshAfterDecision(
          dispatch,
          handle.key,
          branchId,
          section,
          id,
          customerId,
        );
      } else if (!next.unknown) {
        refresh?.();
      }
    } finally {
      lock.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }

  const pending = result?.unknown || handle?.receiptPending(section, id);
  return (
    <>
      {eligible &&
        !pending &&
        (!result?.data ||
          (section === "accounts" &&
            result.data.status === proposal.status)) && (
          <Control row={proposal} section={section} review={review} />
        )}
      {result?.data && (
        <section
          className="manager-card manager-flow"
          aria-label="Bank receipt"
        >
          <div role="status">
            <h3>Bank response confirmed</h3>
          </div>
          <DataPairs
            entries={[
              ["Status", label(result.data.status)],
              [
                "Suspended until (IST)",
                result.data.suspendedUntil && (
                  <BankTime value={result.data.suspendedUntil} />
                ),
              ],
              [
                "Reviewed (IST)",
                (result.data.reviewedAt ?? result.data.decidedAt) && (
                  <BankTime
                    value={result.data.reviewedAt ?? result.data.decidedAt}
                  />
                ),
              ],
              [
                "Scheduled execution (IST)",
                result.data.scheduledAt && (
                  <BankTime value={result.data.scheduledAt} />
                ),
              ],
            ]}
          />
          {result.data.status === "SCHEDULED" && (
            <p>Migration is scheduled for the time shown.</p>
          )}
          {section === "account-closure-requests" &&
            result.data.status === "APPROVED" && (
              <p>The bank approved the request and started closure cooling.</p>
            )}
        </section>
      )}
      {pending && (
        <section
          className="manager-card manager-flow"
          aria-label="Unconfirmed action"
        >
          <div role="alert">
            <h3>The bank response could not be confirmed</h3>
          </div>
          <p>
            {conflictMessages[result?.error?.code] ??
              "Check the current record and retry the original action with the same key. The current state alone cannot confirm this attempt."}
          </p>
          <Button
            variant="secondary"
            disabled={busy || result?.error?.code === "RECOVERY_EXPIRED"}
            onClick={() => void submit(true)}
          >
            {busy
              ? "Checking the bank…"
              : "Check and recover original response"}
          </Button>
        </section>
      )}
      {result?.error && !pending && (
        <p role="alert" className="feedback-error">
          {conflictMessages[result.error.code] ??
            result.error.message ??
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
