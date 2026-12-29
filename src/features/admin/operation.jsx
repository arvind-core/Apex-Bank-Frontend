import { useEffect, useRef, useState } from "react";
import { useDispatch } from "react-redux";
import { Link } from "react-router";
import { Button } from "@/shared/ui/button";
import { useClock } from "@/shared/verification/clock";
import { useRetryReady } from "@/shared/http/use-retry-ready";
import { configurationHistory } from "@/shared/navigation/admin-paths";
import { useAdmin, useAdminJournal } from "./context";
import { ErrorText, Time } from "./read-ui";
import { refreshAdminOperations } from "./queries";

function Review({ entry, children, refresh, report }) {
  const handle = useAdmin();
  const dispatch = useDispatch();
  const heading = useRef(null);
  const [pending, setPending] = useState(false);
  const uncertain = entry.status === "unconfirmed";
  const { kind, keyed } = entry.intent;
  const retryReady = useRetryReady(entry.retryAt);
  useClock(entry.recoverUntil?.mono ?? 0, entry.recoverUntil?.wall ?? 0, 1000);
  const canRecover = handle.recoverable(entry.ref);
  const busy = pending || entry.busy || !retryReady;
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [uncertain]);

  async function send(recover) {
    setPending(true);
    try {
      const result = await handle.submit(entry.ref, recover);
      report(result.error ?? null);
      if (!result.error) refreshAdminOperations(dispatch, handle.key, kind);
      if (
        ["ADMIN_REVIEW_CHANGED", "CONFIGURATION_VERSION_CONFLICT"].includes(
          result.error?.code,
        )
      )
        refresh?.();
    } finally {
      setPending(false);
    }
  }

  return (
    <section
      className="manager-card admin-flow"
      aria-labelledby="admin-operation-review"
    >
      <h2 id="admin-operation-review" ref={heading} tabIndex={-1}>
        {uncertain ? "Outcome unconfirmed" : "Review before confirming"}
      </h2>
      {children}
      {uncertain && (
        <p>
          The original request may have reached the bank. Related changes are
          locked while the outcome is unresolved.
        </p>
      )}
      {uncertain && !keyed && (
        <p>
          Check the current policy and{" "}
          <Link to={configurationHistory}>configuration history</Link> to
          reconcile with bank operations. Those records cannot identify the
          outcome of this submission.
        </p>
      )}
      {uncertain && keyed && !canRecover && (
        <p>
          The safe receipt recovery window has ended. Reconcile the original
          request with bank operations.
        </p>
      )}
      {pending && <p role="status">Checking with the bank…</p>}
      {!retryReady && (
        <p role="status">
          Try again after <Time value={new Date(entry.retryAt).toISOString()} />
          .
        </p>
      )}
      <div className="admin-links">
        {!uncertain && (
          <Button disabled={busy} onClick={() => send(false)}>
            Confirm
          </Button>
        )}
        {uncertain && canRecover && (
          <Button disabled={busy} onClick={() => send(true)}>
            Recover original request
          </Button>
        )}
        {uncertain && !keyed && (
          <Button variant="secondary" disabled={busy} onClick={refresh}>
            Refresh current policy
          </Button>
        )}
        {!uncertain && (
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => handle.edit(entry.ref)}
          >
            Cancel review
          </Button>
        )}
      </div>
    </section>
  );
}

export function BankOperation({
  children,
  review,
  receipt,
  refresh,
  canEdit = true,
}) {
  const handle = useAdmin();
  const journal = useAdminJournal();
  const rows = journal.filter((entry) => entry.path === handle.pathname);
  const active = rows.find((entry) => entry.status !== "confirmed");
  const confirmed = rows.filter((entry) => entry.status === "confirmed").at(-1);
  const [error, report] = useState(null);
  const [reviewing, setReviewing] = useState(false);
  const lock = handle.configurationLock();
  async function begin(kind, body, basis) {
    setReviewing(true);
    report(null);
    try {
      const result = await handle.review(kind, body, basis);
      report(result.error ?? null);
      if (result.error?.code === "ADMIN_REVIEW_CHANGED") refresh?.();
    } finally {
      setReviewing(false);
    }
  }
  return (
    <div className="admin-flow">
      {confirmed && (
        <section
          className="manager-card admin-flow"
          aria-label="Confirmed bank receipt"
        >
          <h2>Confirmed bank receipt</h2>
          {receipt(confirmed)}
        </section>
      )}
      {lock && (
        <p role="status">
          Configuration changes are locked.{" "}
          <Link to={lock}>Review the open configuration request</Link>.
        </p>
      )}
      <ErrorText error={error ?? active?.error} />
      {active && (
        <Review
          key={active.ref}
          entry={active}
          refresh={refresh}
          report={report}
        >
          {review(active)}
        </Review>
      )}
      <div hidden={Boolean(active) || Boolean(lock) || !canEdit}>
        {children(begin, reviewing)}
      </div>
    </div>
  );
}
