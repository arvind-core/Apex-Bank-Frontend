import { useEffect, useState } from "react";
import { useRetryReady } from "@/shared/http/use-retry-ready";
import { useSelector } from "react-redux";
import { Link, Navigate, useLocation } from "react-router";
import { Button } from "@/shared/ui/button";
import { Skeleton, StatePanel, Toast } from "@/shared/ui/feedback";
import { dashboards, entryPath } from "./paths";

export function SessionNotice({ session }) {
  const auth = useSelector((state) => state.auth);
  const retryReady = useRetryReady(auth.retryAt);
  const [dismissed, setDismissed] = useState(false);
  if (auth.reauthenticate === "check-cards")
    return (
      <p role="alert" className="session-notice">
        Sign in again and check your cards and transactions before starting
        another card action.
      </p>
    );
  if (auth.reauthenticate === "check-statements")
    return (
      <p role="alert" className="session-notice">
        Sign in again and check your statement requests before trying again.
      </p>
    );
  if (auth.reauthenticate === "check-payments")
    return (
      <p role="alert" className="session-notice">
        Sign in again and check your bank records before attempting another
        payment or beneficiary change.
      </p>
    );
  if (auth.reauthenticate === "expired")
    return (
      <p role="alert" className="session-notice">
        Your session expired. Sign in again to change your password.
      </p>
    );
  if (auth.reauthenticate === "check-accounts")
    return (
      <p role="alert" className="session-notice">
        Sign in again and check your accounts before trying to open an account.
      </p>
    );
  if (auth.reauthenticate === "check-account-controls")
    return (
      <p role="alert" className="session-notice">
        Sign in again and check the account’s current status before trying
        another change.
      </p>
    );
  if (auth.reauthenticate === "check-branch-transfer")
    return (
      <p role="alert" className="session-notice">
        Sign in again and check the account’s branch transfer before trying
        another change.
      </p>
    );
  if (auth.reauthenticate === "check-account-closure")
    return (
      <p role="alert" className="session-notice">
        Sign in again and check the account’s closure requests before trying
        another change.
      </p>
    );
  if (
    auth.reauthenticate === "check-upis" ||
    auth.reauthenticate === "restart-upi-pin"
  )
    return (
      <p role="alert" className="session-notice">
        {auth.reauthenticate === "check-upis"
          ? "Sign in again and check the current UPI list before another change."
          : "Sign in again and start the UPI PIN action from the beginning."}
      </p>
    );
  if (auth.emailChange)
    return (
      <p role="status" className="session-notice">
        {auth.emailChange === "confirmed"
          ? "Primary email changed. Sign in with your User ID. Your code will go to your new email."
          : "Email change unconfirmed. Sign in with your User ID and check your profile."}
      </p>
    );
  if (auth.passwordChanged)
    return (
      <p role="status" className="session-notice">
        Password changed. Sign in with your new password.
      </p>
    );
  if (auth.logout === "pending")
    return (
      <p role="status" className="session-notice">
        Signing out on the server…
      </p>
    );
  if (auth.logout === "unconfirmed" || auth.logout === "superseded")
    return (
      <div className="session-notice">
        <p role="alert">
          You’ve signed out on this device. Server sign-out is unconfirmed.
        </p>
        {auth.logout === "unconfirmed" && (
          <Button
            variant="secondary"
            disabled={!retryReady}
            onClick={() => session.retrySignOut(auth.logoutMarker)}
          >
            Retry server sign-out
          </Button>
        )}
      </div>
    );
  if (auth.logout === "confirmed" && !dismissed)
    return <Toast message="Signed out" onDismiss={() => setDismissed(true)} />;
  return null;
}

export function RoleGate({ role, audience, session, children }) {
  const auth = useSelector((state) => state.auth);
  const { pathname, search, hash } = useLocation();
  const destination = role === "CUSTOMER" ? pathname + search + hash : pathname;
  const retryReady = useRetryReady(auth.retryAt);
  useEffect(() => {
    if (auth.status === "unresolved") void session.restore(audience);
  }, [audience, auth.status, session]);
  useEffect(() => {
    if (
      auth.status === "signed-out" &&
      auth.audience === audience &&
      !auth.logout &&
      !auth.passwordChanged &&
      !auth.emailChange &&
      !auth.reauthenticate
    )
      session.returnTarget.remember(destination, role);
  }, [
    audience,
    auth.audience,
    auth.logout,
    auth.passwordChanged,
    auth.emailChange,
    auth.reauthenticate,
    auth.status,
    destination,
    role,
    session,
  ]);
  const entry = entryPath(audience);
  const main = (content) => (
    <main id="main" className="page-width route-state" tabIndex={-1}>
      {content}
    </main>
  );
  if (auth.status === "unresolved" || auth.status === "pending")
    return main(<Skeleton label="Checking your session…" />);
  if (auth.status === "signed-out") return <Navigate to={entry} replace />;
  if (auth.status === "unavailable")
    return main(
      <StatePanel
        level={1}
        error
        heading="Session unavailable"
        action={
          <div className="state-actions">
            {auth.recoverable && (
              <Button disabled={!retryReady} onClick={session.retry}>
                Try again
              </Button>
            )}
            <Button asChild variant="secondary">
              <Link to={entry}>Back to sign in</Link>
            </Button>
          </div>
        }
      >
        {auth.recoverable
          ? retryReady
            ? "Your workspace is temporarily unavailable."
            : "Please wait before trying again."
          : "Your session could not be confirmed. Return to sign in to recover access."}
      </StatePanel>,
    );
  if (auth.status === "forbidden" || auth.identity?.role !== role)
    return main(
      <StatePanel
        level={1}
        error
        heading="Access forbidden"
        action={
          <Button asChild variant="secondary">
            <Link to={dashboards[auth.identity?.role] ?? entry}>
              {auth.identity ? "Return to your workspace" : "Back to sign in"}
            </Link>
          </Button>
        }
      >
        This workspace requires a different verified role.
      </StatePanel>,
    );
  return children(auth.identity, auth.revision);
}
