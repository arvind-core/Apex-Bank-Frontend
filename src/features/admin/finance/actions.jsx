import { useEffect, useRef, useState } from "react";
import { useDispatch } from "react-redux";
import { useForm } from "react-hook-form";
import { Link } from "react-router";
import { Button } from "@/shared/ui/button";
import { Input, Field } from "@/shared/ui/form";
import { useClock } from "@/shared/verification/clock";
import { useRetryReady } from "@/shared/http/use-retry-ready";
import { positive } from "@/shared/http/payment-paths";
import { paise } from "@/shared/http/payment-receipt";
import { reason, strip } from "@/shared/http/admin-fields";
import {
  ledgerPosition,
  fundingPolicy,
  normalizeAmount,
  maxMoney,
} from "@/shared/http/admin-finance-paths";
import { ledgerHome, activityHome } from "@/shared/navigation/admin-paths";
import { useAdmin, useAdminJournal } from "../context";
import { refreshFinance, useFinanceRead } from "../queries";
import {
  BranchLink,
  DataPairs,
  ErrorText,
  ReadView,
  Ref,
  Time,
} from "../read-ui";
import { money } from "./display";

import { Position } from "./history";

function Policy({ policy }) {
  const { minimum, maximum } = policy.value;
  return (
    <p>
      Current approval limits {money(minimum)} to {money(maximum)} · Bank
      configuration version {policy.version}
    </p>
  );
}

function Review({ entry }) {
  const {
    context: { request, branch, position, policy },
    intent: { body, kind },
  } = entry;
  const inject = kind === "inject";
  return (
    <>
      <DataPairs
        entries={[
          ["Request reference", request && <Ref value={request.requestId} />],
          ["Branch", branch && <BranchLink item={branch} />],
          [
            "Original requesting Manager",
            request && <Ref value={request.requestingManagerId} />,
          ],
          ["Requested", request && money(request.requestedAmount)],
          ["Request policy version", request?.requestPolicyVersion],
          ["Request reason", request?.reason],
          ["Central Ledger position", position && money(position.balance)],
          [
            "Last position update",
            position && <Time value={position.positionAt} />,
          ],
          [
            inject ? "Capital to inject" : "Amount to approve",
            position && money(body.amount ?? body.approvedAmount),
          ],
          ["Reason", body.reason ?? "—"],
        ]}
      />
      {policy && <Policy policy={policy} />}
      <p>
        {inject
          ? "The bank will add simulated capital to the Central Ledger. Other postings can change the balance before confirmation."
          : policy
            ? "Approval moves the grant from the Central Ledger to Branch Funds. The bank checks capacity when posting. Loan decisions remain with the Manager."
            : "Rejection resolves the request and records the decision in the audit log. No funds move."}
      </p>
    </>
  );
}

function Receipt({ entry, focus }) {
  const {
    receipt,
    intent: { body, kind },
  } = entry;
  const inject = kind === "inject";
  const approved = receipt.status === "APPROVED";
  const heading = useRef(null);
  useEffect(() => {
    if (focus) heading.current?.focus();
  }, [focus]);
  return (
    <section className="manager-card admin-flow">
      <h2 tabIndex={-1} ref={heading}>
        {receipt.shortfall
          ? "Funding attempt unsuccessful"
          : inject
            ? "Capital injection confirmed"
            : approved
              ? "Funding approved"
              : "Funding rejected"}
      </h2>
      {receipt.shortfall ? (
        <>
          <p role="alert">
            Insufficient Central Ledger funds; request remains pending.
          </p>
          <p>
            Attempted {money(body.approvedAmount)}. The bank recorded a failed
            attempt without moving funds. Check capacity and start a new review
            when funds are available.
          </p>
          <Link to={activityHome}>View financial activity</Link>
        </>
      ) : (
        <DataPairs
          entries={[
            [
              "Request reference",
              receipt.requestId && <Ref value={receipt.requestId} />,
            ],
            [
              "Transaction reference",
              receipt.transactionReference && (
                <Ref value={receipt.transactionReference} />
              ),
            ],
            [
              inject ? "Injected amount" : "Approved amount",
              inject
                ? money(receipt.amount)
                : approved
                  ? money(receipt.approvedAmount)
                  : null,
            ],
            [
              "Resulting balance at posting",
              inject && money(receipt.resultingBalance),
            ],
            ["Decision policy version", receipt.decisionPolicyVersion],
            [
              "Deciding Admin account",
              receipt.decidedBy && <Ref value={receipt.decidedBy} />,
            ],
            [
              inject ? "Posted" : "Decided",
              <Time value={receipt.transactionAt ?? receipt.decidedAt} />,
            ],
            ["Reason", body.reason ?? "—"],
          ]}
        />
      )}
    </section>
  );
}

function FinanceAction({ entry, finish }) {
  const handle = useAdmin();
  const dispatch = useDispatch();
  const { ref, status, intent, context, error, busy, recoverUntil } = entry;
  const unconfirmed = status === "unconfirmed";
  const inject = intent.kind === "inject";
  const action = inject
    ? "injection"
    : intent.body.decision === "APPROVE"
      ? "approval"
      : "rejection";
  const heading = useRef(null);
  const clock = useClock(
    inject ? 0 : recoverUntil?.mono,
    inject ? 0 : recoverUntil?.wall,
    1000,
  );
  const retryReady = useRetryReady(entry.retryAt);
  const recoverable =
    unconfirmed &&
    !inject &&
    clock.mono < recoverUntil.mono &&
    clock.wall < recoverUntil.wall &&
    handle.recoverable(ref);
  useEffect(() => {
    heading.current?.focus();
  }, [unconfirmed, error]);
  async function confirm() {
    const result = await handle.submit(ref, unconfirmed);
    if (result.data || result.error?.code !== "CANCELLED")
      refreshFinance(dispatch, handle.key, context.branch?.branchId);
    finish(result);
  }
  return (
    <section className="manager-card admin-flow">
      <h2 tabIndex={-1} ref={heading}>
        {unconfirmed ? "Outcome unconfirmed" : "Review " + action}
      </h2>
      <Review entry={entry} />
      {busy && <p role="status">Checking with the bank…</p>}
      <ErrorText error={error} />
      {!retryReady && (
        <p role="status">
          Wait until <Time value={new Date(entry.retryAt).toISOString()} /> to
          continue.
        </p>
      )}
      {unconfirmed ? (
        <>
          <p>
            The original submission may have reached the bank. Further{" "}
            {inject ? "injections" : "decisions for this request"} are locked
            for this login while the outcome is uncertain.
          </p>
          {recoverable ? (
            <>
              <p>
                Recover using the original decision and key. Current records
                alone cannot establish the outcome of that submission.
              </p>
              <Button disabled={busy || !retryReady} onClick={confirm}>
                Recover original decision
              </Button>
            </>
          ) : (
            <>
              <p>
                {inject
                  ? "The bank does not publish the injection retention period. A repeat could inject capital twice."
                  : "The safe recovery period has ended."}{" "}
                Reconcile the original submission with bank operations. Matching
                records alone cannot confirm this submission.
              </p>
              <Link to={ledgerHome}>Check Central Ledger history</Link>
            </>
          )}
        </>
      ) : (
        <div className="admin-links">
          <Button disabled={busy} onClick={confirm}>
            Confirm {action}
          </Button>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => {
              if (handle.edit(ref)) finish({});
            }}
          >
            Cancel review
          </Button>
        </div>
      )}
    </section>
  );
}

function Actions({ children }) {
  const handle = useAdmin();
  const dispatch = useDispatch();
  const rows = useAdminJournal().filter((row) => row.path === handle.pathname);
  const current = rows.find((row) => row.status !== "confirmed");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [focus, setFocus] = useState(null);
  const feedback = useRef(null);
  const wasReviewing = useRef(false);
  useEffect(() => {
    if (error || (wasReviewing.current && !current && !focus))
      feedback.current?.focus();
    wasReviewing.current = Boolean(current);
  }, [error, current, focus]);
  async function review(kind, body) {
    setError(null);
    setBusy(true);
    try {
      const result = await handle.review(kind, body);
      if (result.error) {
        setError(result.error);
        refreshFinance(dispatch, handle.key);
      }
    } finally {
      setBusy(false);
    }
  }
  function finish(result) {
    setError(result.error ?? null);
    setFocus(result.data ? current.ref : null);
  }
  return (
    <>
      {rows
        .filter((row) => row.status === "confirmed")
        .map((row) => (
          <Receipt entry={row} key={row.ref} focus={row.ref === focus} />
        ))}
      {current ? (
        <FinanceAction entry={current} finish={finish} />
      ) : (
        <>
          <div tabIndex={-1} ref={feedback}>
            <ErrorText error={error} />
          </div>
          {children(review, busy)}
        </>
      )}
    </>
  );
}

function MoneyForm({ action, review, disabled, policy, position }) {
  const inject = action === "inject";
  const approve = action === "APPROVE";
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm();
  function validate(value) {
    const amount = normalizeAmount(value);
    if (!positive.safeParse(amount).success)
      return "Enter a positive INR amount with at most two effective decimal places.";
    if (inject && paise(amount) + paise(position.balance) > paise(maxMoney))
      return "This amount would exceed the maximum Central Ledger balance.";
    if (
      approve &&
      (paise(amount) < paise(policy.value.minimum) ||
        paise(amount) > paise(policy.value.maximum))
    )
      return "Choose an amount within the current approval limits.";
    return true;
  }
  function submit(values) {
    const note = strip(values.reason);
    const amount = values.amount && normalizeAmount(values.amount);
    if (inject) return review("inject", { amount, reason: note });
    return review("fundingDecision", {
      decision: action,
      ...(approve && { approvedAmount: amount }),
      ...(note && { reason: note }),
    });
  }
  return (
    <form
      className="manager-card admin-flow"
      onSubmit={handleSubmit(submit)}
      noValidate
    >
      <h2>
        {inject
          ? "Simulated capital"
          : approve
            ? "Approve funding"
            : "Reject funding"}
      </h2>
      {approve && (
        <p>
          Choose a grant below, equal to or above the request within the current
          limits. The bank assesses available funds at posting.
        </p>
      )}
      {(inject || approve) && (
        <Field
          label={inject ? "Injection amount (INR)" : "Approved amount (INR)"}
          error={errors.amount?.message}
        >
          <Input
            inputMode="decimal"
            required
            disabled={disabled}
            {...register("amount", { validate })}
          />
        </Field>
      )}
      <Field
        label={
          approve
            ? "Approval reason (optional)"
            : inject
              ? "Injection reason"
              : "Rejection reason"
        }
        error={errors.reason?.message}
      >
        <textarea
          className="input"
          rows={3}
          required={!approve}
          disabled={disabled}
          {...register("reason", {
            validate: (value) => {
              const note = strip(value);
              return (
                (approve && !note) ||
                reason.safeParse(note).success ||
                "Enter a valid reason of up to 500 UTF-16 units without control characters."
              );
            },
          })}
        />
      </Field>
      <Button disabled={disabled} type="submit">
        {inject
          ? "Review injection"
          : approve
            ? "Review approval"
            : "Review rejection"}
      </Button>
    </form>
  );
}

export function Injection() {
  const query = useFinanceRead(ledgerPosition);
  const position = query.isError ? null : query.data;
  return (
    <section className="admin-flow admin-finance">
      <h1>Inject capital</h1>
      <p>
        This simulated injection is the only Admin operation that introduces new
        money from nowhere. It adds capital to the Central Ledger.
      </p>
      <Link to={ledgerHome}>Back to Central Ledger</Link>
      <Position query={query} />
      <Actions>
        {(review, busy) => (
          <MoneyForm
            action="inject"
            {...{ position, review }}
            disabled={busy || !position || query.isFetching}
          />
        )}
      </Actions>
    </section>
  );
}

function DecisionForms({ review, disabled }) {
  const policy = useFinanceRead(fundingPolicy);
  const position = useFinanceRead(ledgerPosition);
  const configured = !policy.isError && policy.data?.state === "CONFIGURED";
  return (
    <>
      <Position query={position} />
      <ReadView query={policy} heading="Funding policy unavailable">
        {(data) =>
          configured ? (
            <Policy policy={data} />
          ) : (
            <p role="alert">
              Funding policy unavailable. Approval requires configured limits.
            </p>
          )
        }
      </ReadView>
      <div className="workspace-regions">
        <MoneyForm
          action="APPROVE"
          review={review}
          policy={policy.data}
          disabled={
            disabled ||
            !configured ||
            policy.isFetching ||
            !position.data ||
            position.isError ||
            position.isFetching
          }
        />
        <MoneyForm action="REJECT" review={review} disabled={disabled} />
      </div>
    </>
  );
}

export function Decision({ request, branch, loading }) {
  return (
    <Actions>
      {(review, busy) =>
        request?.status === "PENDING" &&
        branch &&
        (branch.status === "ACTIVE" ? (
          <DecisionForms review={review} disabled={loading || busy} />
        ) : (
          <p>Funding decisions require an active branch.</p>
        ))
      }
    </Actions>
  );
}
