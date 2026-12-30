import { AccountActivity } from "./history-page";
import { accountLabel } from "./labels";
import { useLayoutEffect, useState, useSyncExternalStore } from "react";
import { Link, useLocation } from "react-router";
import { skipToken } from "@reduxjs/toolkit/query";
import { formatBankDate } from "@/shared/format";
import {
  accountIdFromPath,
  accountsPath,
  cardsPath,
  payPath,
} from "@/shared/navigation/customer-paths";
import { Button } from "@/shared/ui/button";
import { Skeleton, StatePanel, StatusBadge } from "@/shared/ui/feedback";
import { AccountBalance, Mask, Visibility } from "./account-presentation";
import { AccountControls } from "./account-controls";
import { AccountBranchTransfer } from "./account-branch-transfer";
import { AccountClosure } from "./account-closure";
import { isTransient, useCustomerAccountDetailsQuery } from "./queries";
import { ReadFailure, Refresh } from "./read-state";
import { AccountUpiSection } from "./upi-page";
import { useCustomer } from "./workspace-context";
import { AccountGuidance } from "./account-guidance";

function DateFact({ label, value }) {
  if (!value) return null;
  return (
    <>
      <dt>{label}</dt>
      <dd>
        <time dateTime={value}>
          {formatBankDate(value, { seconds: true })} IST
        </time>
      </dd>
    </>
  );
}

function Summary({ account, fresh }) {
  return (
    <section className="customer-panel detail-summary">
      <div className="customer-section-heading">
        <h2>{accountLabel(account.accountType)}</h2>
        <div
          role="group"
          aria-label={
            fresh ? "Current account status" : "Last known account status"
          }
        >
          {!fresh && <span className="muted">Last known status </span>}
          <StatusBadge status={account.status} />
        </div>
      </div>
      <Mask value={account.maskedAccountNumber} />
      <AccountBalance account={account} />
      <p>
        {account.primary
          ? "Primary for default phone UPI"
          : "No primary default phone UPI mapping for this account"}
      </p>
    </section>
  );
}

function DetailsFacts({ account, fresh }) {
  return (
    <div className="customer-columns">
      <section className="customer-panel">
        <h2>Branch information</h2>
        {!fresh && <p className="muted">Last known branch routing</p>}
        <dl className="customer-facts">
          <dt>Branch name</dt>
          <dd>{account.branch.name}</dd>
          <dt>Branch code</dt>
          <dd>{account.branch.branchCode}</dd>
          <dt>IFSC</dt>
          <dd>{account.branch.ifsc}</dd>
        </dl>
      </section>
      <section className="customer-panel">
        <h2>Lifecycle dates</h2>
        <dl className="customer-facts">
          <DateFact label="Created" value={account.createdAt} />
          <DateFact label="Last updated" value={account.updatedAt} />
          {account.status === "CLOSED" && (
            <DateFact label="Closed" value={account.closedAt} />
          )}
        </dl>
      </section>
    </div>
  );
}

export function AccountDetails() {
  const { pathname } = useLocation();
  const accountId = accountIdFromPath(pathname);
  return <AccountDetailsPage key={accountId} accountId={accountId} />;
}

function AccountDetailsPage({ accountId }) {
  const { userId, lifecycle, closure, transfer } = useCustomer();
  const query = useCustomerAccountDetailsQuery(
    accountId ? { userId, accountId } : skipToken,
    { refetchOnMountOrArgChange: true },
  );
  const [readOnEntry] = useState(() =>
    query.isFetching ? undefined : query.requestId,
  );
  const snapshot = useSyncExternalStore(lifecycle.subscribe, lifecycle.get);
  const closureSnapshot = useSyncExternalStore(closure.subscribe, closure.get);
  const closureDispatching = closureSnapshot.busy.get(accountId) === "dispatch";
  const transferViews = useSyncExternalStore(transfer.subscribe, transfer.get);
  const transferDispatching = transferViews.get(accountId)?.busy === "dispatch";
  const view = snapshot.views.get(accountId);
  const account =
    query.currentData?.accountId === accountId &&
    (!query.error || isTransient(query.error.status))
      ? query.currentData
      : null;
  const unavailable = !accountId || query.error?.status === 404;
  const accessDenied = [401, 403, 404].includes(query.error?.status);
  const fresh = Boolean(
    account &&
    query.isSuccess &&
    !query.isFetching &&
    !query.error &&
    query.requestId !== readOnEntry &&
    query.requestId !== view?.readBeforeResult &&
    snapshot.committingAccount !== accountId &&
    !closureDispatching &&
    !transferDispatching,
  );
  useLayoutEffect(() => {
    if (
      accountId &&
      (accessDenied || query.error?.status === "INVALID_RESPONSE")
    ) {
      closure.leave(accountId, true);
      transfer.leave(accountId, true);
    }
  }, [accessDenied, accountId, closure, query.error?.status, transfer]);
  return (
    <div className="customer-page">
      <header>
        <Link className="customer-link" to={accountsPath}>
          <span aria-hidden="true">←&nbsp;</span>Back to accounts
        </Link>
        <div className="customer-page-header">
          <h1>Account details</h1>
          {account && (
            <div className="customer-actions">
              {account.status === "ACTIVE" && (
                <Button asChild variant="secondary">
                  <Link to={payPath}>Pay &amp; transfer</Link>
                </Button>
              )}
              <Visibility />
              <Refresh
                query={{
                  ...query,
                  refetch: () => closure.refreshVisible(accountId),
                }}
                label="Refresh account details"
              />
            </div>
          )}
        </div>
      </header>
      {fresh && account.status !== "ACTIVE" && <AccountGuidance />}
      {unavailable ? (
        <StatePanel heading="Account unavailable">
          Return to your accounts to choose a different account.
        </StatePanel>
      ) : (
        <>
          {query.isFetching && !account && (
            <Skeleton label="Loading account details…" />
          )}
          {query.error && (
            <ReadFailure
              error={query.error}
              busy={query.isFetching}
              retry={() => closure.refreshVisible(accountId)}
              timestamp={account && query.fulfilledTimeStamp}
            />
          )}
          {account && <Summary account={account} fresh={fresh} />}
          <span className="sr-only" role="status">
            {query.isFetching && account ? "Refreshing account details…" : ""}
          </span>
        </>
      )}
      {fresh && (
        <section className="customer-panel">
          <h2>Debit card</h2>
          <Button asChild variant="secondary">
            <Link to={cardsPath}>View Cards</Link>
          </Button>
        </section>
      )}
      {fresh && <AccountActivity account={account} />}
      {accountId && !accessDenied && (
        <AccountControls
          accountId={accountId}
          account={account}
          fresh={fresh}
          snapshot={snapshot}
        />
      )}
      {account && <AccountBranchTransfer account={account} fresh={fresh} />}
      {account && (
        <AccountClosure
          account={account}
          accountReadFailed={Boolean(query.error)}
          fresh={fresh}
          lifecycleBusy={snapshot.busyAccount === accountId}
        />
      )}
      {account && <DetailsFacts account={account} fresh={fresh} />}
      {account && (
        <AccountUpiSection
          account={account}
          fresh={fresh}
          detailQuery={query}
        />
      )}
    </div>
  );
}
