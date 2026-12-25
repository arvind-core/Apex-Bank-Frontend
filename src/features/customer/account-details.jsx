import { accountLabel } from "./labels";
import { Link, useLocation } from "react-router";
import { skipToken } from "@reduxjs/toolkit/query";
import { formatBankDate } from "@/shared/format";
import {
  accountIdFromPath,
  accountsPath,
} from "@/shared/navigation/customer-paths";
import { Skeleton, StatePanel, StatusBadge } from "@/shared/ui/feedback";
import { AccountBalance, Mask, Visibility } from "./account-presentation";
import { AccountControls } from "./account-controls";
import { isTransient, useCustomerAccountDetailsQuery } from "./queries";
import { ReadFailure, Refresh } from "./read-state";
import { useCustomer } from "./workspace-context";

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

function Summary({ account }) {
  return (
    <section className="customer-panel detail-summary">
      <div className="customer-section-heading">
        <h2>{accountLabel(account.accountType)}</h2>
        <StatusBadge status={account.status} />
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

function DetailsFacts({ account }) {
  return (
    <div className="customer-columns">
      <section className="customer-panel">
        <h2>Branch information</h2>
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
  const { userId } = useCustomer();
  const { pathname } = useLocation();
  const accountId = accountIdFromPath(pathname);
  const query = useCustomerAccountDetailsQuery(
    accountId ? { userId, accountId } : skipToken,
    { refetchOnMountOrArgChange: true },
  );
  const account =
    query.currentData?.accountId === accountId &&
    (!query.error || isTransient(query.error.status))
      ? query.currentData
      : null;
  const unavailable = !accountId || query.error?.status === 404;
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
              <Visibility />
              <Refresh query={query} label="Refresh account details" />
            </div>
          )}
        </div>
      </header>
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
              retry={query.refetch}
              timestamp={account && query.fulfilledTimeStamp}
            />
          )}
          {account && <Summary account={account} />}
          <span className="sr-only" role="status">
            {query.isFetching && account ? "Refreshing account details…" : ""}
          </span>
        </>
      )}
      {accountId && (
        <AccountControls
          key={accountId}
          accountId={accountId}
          account={account}
          fresh={Boolean(
            account && query.isSuccess && !query.isFetching && !query.error,
          )}
        />
      )}
      {account && <DetailsFacts account={account} />}
    </div>
  );
}
