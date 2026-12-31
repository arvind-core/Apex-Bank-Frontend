import { useRetryReady } from "@/shared/http/use-retry-ready";
import { useOnline } from "@/shared/http/use-online";
import { RefreshCw } from "lucide-react";
import { formatBankDate } from "@/shared/format";
import { Button } from "@/shared/ui/button";
import { StatePanel } from "@/shared/ui/feedback";
import { isTransient } from "./queries";
import { useCustomer } from "./workspace-context";

export function ReadButton({ onClick, busy, retryAt, label, children }) {
  const ready = useRetryReady(retryAt);
  const online = useOnline();
  return (
    <Button
      variant="secondary"
      aria-label={label}
      aria-disabled={busy || !ready || !online}
      onClick={() => {
        if (!busy && ready && !(retryAt > Date.now()) && navigator.onLine)
          onClick();
      }}
    >
      {children}
    </Button>
  );
}

export function Refresh({
  query,
  label,
  retryAt = query.error?.retryAt,
  showLabel = false,
}) {
  return (
    <ReadButton
      onClick={query.refetch}
      busy={query.isFetching}
      retryAt={retryAt}
      label={label}
    >
      <RefreshCw size={17} aria-hidden="true" />
      {showLabel ? label : "Refresh"}
    </ReadButton>
  );
}

export function ReadFailure({
  error,
  busy,
  retry,
  timestamp,
  nextPage,
  onResetFilters,
}) {
  const { onSignOut } = useCustomer();
  const retryReady = useRetryReady(error.retryAt);
  const status = error.status;
  const heading = nextPage
    ? "Couldn’t load more accounts"
    : status === 401
      ? "Sign in again"
      : status === 403
        ? "Access unavailable"
        : "Information unavailable";
  let description = error.message;
  if (timestamp && isTransient(status)) {
    description = nextPage
      ? "Previously loaded accounts are still shown."
      : "Refresh failed. You’re viewing previously loaded information.";
  }
  if ((status === 429 || status === 503) && !retryReady)
    description += " Retry becomes available after the waiting period.";
  return (
    <StatePanel
      heading={heading}
      error
      action={
        <div className="state-actions">
          {status === 401 ? (
            <Button onClick={onSignOut}>Return to sign in</Button>
          ) : (
            status !== 403 && (
              <ReadButton onClick={retry} busy={busy} retryAt={error.retryAt}>
                {nextPage ? "Retry loading more" : "Try again"}
              </ReadButton>
            )
          )}
          {status === 400 && onResetFilters && (
            <Button variant="secondary" onClick={onResetFilters}>
              Reset filters
            </Button>
          )}
        </div>
      }
    >
      <div role="alert">
        <p>{description}</p>
        {!!timestamp && (
          <p>
            Last successful read on{" "}
            {formatBankDate(new Date(timestamp).toISOString())} IST.
          </p>
        )}
      </div>
    </StatePanel>
  );
}
