import { useState } from "react";
import { useOperation } from "./self-service-hooks";
import { Link } from "react-router";

import { ReadFailure, Refresh, ReadButton } from "./read-state";
import { Button } from "@/shared/ui/button";
import { Skeleton } from "@/shared/ui/feedback";
import { useClock } from "@/shared/verification/clock";
import { live } from "@/shared/http/private-challenge";
import { profilePath } from "@/shared/navigation/customer-paths";

export function Result({ kind, children, errorInDialog = false }) {
  const { self, view } = useOperation(kind);
  const wait = self.wait(kind);
  const clock = useClock(
    Math.max(wait?.mono ?? 0, view.retention?.mono ?? 0),
    Math.max(wait?.wall ?? 0, view.retention?.wall ?? 0),
    1000,
  );
  return (
    <>
      {view.busy && <p role="status">Checking bank records…</p>}
      {view.message && (view.receipt || !errorInDialog) && (
        <p role={view.receipt ? "status" : "alert"}>{view.message}</p>
      )}
      {view.receipt && view.refreshed === false && (
        <p role="alert">
          Refresh failed. Check the current records separately.
        </p>
      )}
      {view.unknown && view.canRetry && live(view.retention, clock) && (
        <Button
          disabled={view.busy || live(wait, clock)}
          onClick={() => self.run(kind)}
        >
          Retry original request
        </Button>
      )}
      {view.unknown && view.canRetry && !live(view.retention, clock) && (
        <p>Recovery expired. Contact support before repeating this action.</p>
      )}
      {view.unknown && !view.canRetry && children}
    </>
  );
}
export function ReadState({
  query,
  label = "Refresh",
  children,
  keep = false,
}) {
  return (
    <>
      <Refresh query={query} label={label} />
      {query.error ? (
        <ReadFailure
          error={query.error}
          retry={query.refetch}
          busy={query.isFetching}
        />
      ) : !query.currentData || (query.isFetching && !keep) ? (
        <Skeleton label="Checking bank records…" />
      ) : (
        <>
          {query.isFetching && <p role="status">Refreshing…</p>}
          {children}
        </>
      )}
    </>
  );
}

export function ProfileHeader({ title }) {
  return (
    <header className="customer-page-header">
      <h1>{title}</h1>
      <Link to={profilePath} className="text-link">
        Back to profile
      </Link>
    </header>
  );
}

export function CheckCurrent({ kind, read }) {
  const { self } = useOperation(kind);
  const [busy, setBusy] = useState(false);
  return (
    <ReadButton
      busy={busy}
      onClick={async () => {
        setBusy(true);
        try {
          if (await read()) self.release(kind);
        } finally {
          setBusy(false);
        }
      }}
    >
      Check current records
    </ReadButton>
  );
}
