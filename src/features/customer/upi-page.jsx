import { skipToken } from "@reduxjs/toolkit/query";
import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import {
  accountOpeningPath,
  accountsPath,
  upiPagePath,
} from "@/shared/navigation/customer-paths";
import { Button } from "@/shared/ui/button";
import { Skeleton, StatePanel, StatusBadge } from "@/shared/ui/feedback";
import { useClosureClock } from "./closure-clock";
import { upiAccountLabel } from "./labels";
import { lifecycleDeadline, millisecondsLeft } from "./lifecycle-contract";
import {
  customerApi,
  isTransient,
  useCustomerAccountDetailsQuery,
  useCustomerAccountsInfiniteQuery,
} from "./queries";
import { ReadButton, ReadFailure } from "./read-state";
import { defaultUpi, reviewedUpiStillListed } from "./upi-contract";
import {
  AccountName,
  AccountUpiGroup,
  CopyAddress,
  UpiReviewDialog,
} from "./upi-identity-controls";
import { UpiPinPanel } from "./upi-pin";
import { useCustomerUpisQuery } from "./upi-queries";
import { useUpiActions } from "./use-upi-actions";
import { useCustomer } from "./workspace-context";

const listOptions = { refetchOnMountOrArgChange: true };
const usable = (query) => !query.error || isTransient(query.error.status);
const fresh = (query) => query.isSuccess && !query.isFetching && !query.error;
const eligible = (account, verified) =>
  verified && account?.status === "ACTIVE";
const timedAccount = (account) =>
  account?.status === "SUSPENDED" || account?.status === "CLOSURE_COOLING";

function useUpiLifecycle(account, isFresh) {
  const { lifecycle } = useCustomer();
  const deadline = lifecycleDeadline(account);
  const anchor = account?.lifecycleClock;
  const offset = deadline && anchor ? Date.parse(deadline) - anchor.server : 0;
  const clock = useClosureClock(
    anchor && deadline
      ? [{ mono: anchor.mono + offset, wall: anchor.wall + offset }]
      : [],
  );
  const due = Boolean(deadline && millisecondsLeft(account, clock) <= 0);
  useEffect(() => {
    if (due && isFresh) lifecycle.observe(account.accountId, account, true);
  }, [account, due, isFresh, lifecycle]);
  return due || Boolean(deadline && lifecycle.deadlineObserved(account));
}

function useUpiAccountEvidence(query, summary, summaryFresh = true) {
  const detail = query?.currentData?.accountId ? query.currentData : null;
  const detailFresh = Boolean(query && fresh(query) && detail);
  const deadlinePending = useUpiLifecycle(detail, detailFresh);
  const denied = Boolean(query && !usable(query));
  const account = denied ? null : detail || summary;
  const consistent =
    !summary ||
    !detail ||
    (summary.status === detail.status && summary.primary === detail.primary);
  const verified = Boolean(
    account &&
    summaryFresh &&
    consistent &&
    !deadlinePending &&
    (!query ||
      (detailFresh && (!timedAccount(detail) || lifecycleDeadline(detail)))),
  );
  return { account, verified, deadlinePending, denied };
}

function OverviewUpiGroup({
  id,
  summary,
  summaryFresh,
  shared,
  items,
  actions,
  identitiesFresh,
}) {
  const { userId } = useCustomer();
  const arg = { userId, accountId: id };
  const cached = customerApi.endpoints.customerAccountDetails.useQueryState(
    shared ? skipToken : arg,
  );
  // Keep the detail subscription when a related account enters the loaded pages,
  // or when a refreshed summary arrives before its exact detail.
  const needsDetail =
    !shared && (!summary || timedAccount(summary) || !cached.isUninitialized);
  const detail = useCustomerAccountDetailsQuery(
    needsDetail ? arg : skipToken,
    listOptions,
  );
  const { account, verified, deadlinePending, denied } = useUpiAccountEvidence(
    shared ?? (needsDetail ? detail : null),
    summary,
    summaryFresh,
  );
  if (denied)
    return (
      <p role="status">
        Account details unavailable. Eligibility could not be verified.
      </p>
    );
  return (
    <AccountUpiGroup
      id={id}
      account={account}
      accountIsFresh={verified}
      deadlinePending={deadlinePending}
      identitiesFresh={identitiesFresh}
      items={items}
      actions={actions}
    />
  );
}

function DefaultPhoneUpi({
  item,
  itemsKnown,
  lastKnown,
  account,
  accountFresh,
  deadlinePending,
  focusFallback,
  children,
}) {
  const name = useId();
  const consistent =
    accountFresh && account?.primary && account.status !== "CLOSED";
  return (
    <section className="customer-panel upi-default" aria-labelledby={name}>
      <div className="customer-section-heading">
        <h2 id={name}>Default phone UPI</h2>
        <span className="muted">Bank managed</span>
      </div>
      <p>
        The bank maintains this address for phone-number payments. Choose which
        active account receives them.
      </p>
      {item && (
        <>
          <CopyAddress
            key={item.upiId}
            address={item.upiAddress}
            lastKnown={lastKnown || (item.accountId !== null && !consistent)}
            focusFallback={focusFallback}
          />
          {item.accountId === null ? (
            <p>
              {lastKnown
                ? "Last known status is reserved"
                : "Reserved without a destination"}
            </p>
          ) : (
            <>
              {account && (
                <p>
                  {consistent && !lastKnown
                    ? "Destination"
                    : "Last known destination"}{" "}
                  <AccountName account={account} />
                </p>
              )}
              <p>
                {deadlinePending
                  ? "Account deadline reached. Waiting for current bank records."
                  : !consistent || lastKnown
                    ? "Eligibility could not be verified."
                    : account.status === "ACTIVE"
                      ? "Available for phone payments"
                      : "Mapped but unavailable for phone payments"}
              </p>
            </>
          )}
        </>
      )}
      {!item && itemsKnown && <p>The bank did not list a default phone UPI.</p>}
      {children}
    </section>
  );
}

function UpiReadState({
  list,
  actions,
  accountIds,
  relatedError,
  relatedBusy,
}) {
  const { view, upi } = actions;
  return (
    <>
      <ReadButton
        onClick={() => {
          actions.clearMessage();
          void upi.check(accountIds);
        }}
        busy={list.isFetching || view.busy || relatedBusy}
        retryAt={list.error?.retryAt}
      >
        Check again
      </ReadButton>
      {list.isFetching && !list.currentData?.items && (
        <Skeleton label="Loading UPI IDs…" />
      )}
      {list.error && (
        <ReadFailure
          error={list.error}
          busy={list.isFetching}
          retry={() => upi.check(accountIds)}
          timestamp={list.currentData?.items && list.fulfilledTimeStamp}
        />
      )}
      {view.busy && <p role="status">A UPI operation is in progress.</p>}
      {!actions.ready && (
        <p role="status">
          Wait for the bank’s retry period before making another change.
        </p>
      )}
      {view.notice && (
        <p role={view.notice.kind === "unknown" ? "alert" : "status"}>
          {view.notice.text}
        </p>
      )}
      {view.observation && <p role="status">{view.observation}</p>}
      {view.notice && (list.error || relatedError) && (
        <p role="alert">
          The latest bank records could not be refreshed. Use Check again.
        </p>
      )}
      {view.recoverable && (
        <div className="upi-form">
          <p>
            Use Check again to look for the address before retrying. If the
            original request is still eligible, review its retry from that
            account.
          </p>
          <Button
            variant="secondary"
            disabled={view.busy}
            onClick={upi.forgetRetry}
          >
            Discard original creation retry
          </Button>
        </div>
      )}
      {actions.message && (
        <p role="alert" className="feedback-error">
          {actions.message}
        </p>
      )}
    </>
  );
}

function useUpiData({
  scopedQuery,
  scoped,
  accountFresh,
  summaries,
  summariesFresh,
} = {}) {
  const { userId } = useCustomer();
  const list = useCustomerUpisQuery({ userId }, listOptions);
  const items = usable(list) ? list.currentData?.items : undefined;
  const item = items && defaultUpi(items);
  const shared =
    item?.accountId && item.accountId === scoped?.accountId
      ? scopedQuery
      : null;
  const query = useCustomerAccountDetailsQuery(
    item?.accountId && !shared
      ? { userId, accountId: item.accountId }
      : skipToken,
    listOptions,
  );
  const destination = shared ?? query;
  const summary = shared ? scoped : summaries?.get(item?.accountId);
  const destinationEvidence = useUpiAccountEvidence(
    destination,
    summary,
    !summary || (shared ? accountFresh : summariesFresh),
  );
  const { account, verified } = destinationEvidence;
  const mappingVerified = Boolean(
    item &&
    (item.accountId === null ||
      (verified && account.primary && account.status !== "CLOSED")),
  );
  const suffixes = new Set(
    items?.map(({ upiAddress }) => upiAddress.split("@")[1]),
  );
  return {
    list,
    items,
    item,
    destination,
    account,
    mappingVerified,
    destinationEvidence,
    suffix: suffixes.size === 1 ? suffixes.values().next().value : undefined,
  };
}

const operationAllowed = (actions, verified) => verified && !actions.blocked;

export function UpiPage() {
  const { userId } = useCustomer();
  const fallback = useRef(null);
  const actions = useUpiActions(fallback);
  const accounts = useCustomerAccountsInfiniteQuery(
    { userId, status: "", accountType: "", version: "upi" },
    listOptions,
  );
  const pages = usable(accounts) ? accounts.currentData?.pages : undefined;
  const summaries = new Map(
    pages?.flatMap(({ items }) => items).map((row) => [row.accountId, row]),
  );
  const {
    list,
    items,
    item,
    destination,
    account,
    mappingVerified,
    destinationEvidence,
    suffix,
  } = useUpiData({ summaries, summariesFresh: fresh(accounts) });
  const shown = [...summaries.values()];
  const customIds = new Set(
    items?.filter((row) => row.type === "CUSTOM").map((row) => row.accountId),
  );
  const groupIds = [...new Set([...summaries.keys(), ...customIds])];
  const [selection, select] = useState("");
  const selectionArg =
    selection && selection !== item?.accountId
      ? { userId, accountId: selection }
      : skipToken;
  const selectedQuery = useCustomerAccountDetailsQuery(
    selectionArg,
    listOptions,
  );
  const selected =
    selection && selection === item?.accountId ? destination : selectedQuery;
  const { account: selectedAccount, verified: selectionVerified } =
    useUpiAccountEvidence(selected, summaries.get(selection), fresh(accounts));
  const eligibleAccounts = shown.filter((row) => row.status === "ACTIVE");
  const canMap = operationAllowed(
    actions,
    fresh(list) &&
      fresh(accounts) &&
      mappingVerified &&
      !actions.view.accountFailures.has(selection) &&
      eligible(selectedAccount, selectionVerified) &&
      selection !== item?.accountId &&
      !selectedAccount?.primary,
  );
  const readIds = [
    ...new Set([...groupIds, item?.accountId, selection].filter(Boolean)),
  ];
  const identitiesFresh = fresh(list);
  const review = actions.dialog?.review;
  const dialogKind = review?.kind;
  const reviewId = review?.account.accountId;
  const cachedReview =
    customerApi.endpoints.customerAccountDetails.useQueryState(
      reviewId ? { userId, accountId: reviewId } : skipToken,
    );
  const reviewedAccount = useUpiAccountEvidence(
    cachedReview.isUninitialized ? null : cachedReview,
    summaries.get(reviewId),
    !summaries.has(reviewId) || fresh(accounts),
  );
  const reviewCurrent = reviewedUpiStillListed(
    review,
    identitiesFresh ? items : undefined,
  );
  return (
    <div className="customer-page">
      <header className="customer-page-header">
        <h1 tabIndex={-1} ref={fallback}>
          UPI management
        </h1>
        <div className="customer-actions">
          <Button asChild variant="secondary">
            <Link to={accountsPath}>Accounts</Link>
          </Button>
        </div>
      </header>
      <UpiReadState
        list={list}
        actions={actions}
        accountIds={readIds}
        relatedError={destination.error || accounts.error || selected.error}
        relatedBusy={accounts.isFetching || destination.isFetching}
      />
      <DefaultPhoneUpi
        item={item}
        itemsKnown={Boolean(items)}
        lastKnown={!fresh(list)}
        account={account}
        accountFresh={destinationEvidence.verified}
        deadlinePending={destinationEvidence.deadlinePending}
        focusFallback={actions.focusFallback}
      >
        {accounts.isFetching && !pages && (
          <Skeleton label="Loading owned accounts…" />
        )}
        {accounts.error && (
          <p role="alert">
            Eligibility could not be verified for the account list. Use Check
            again.
          </p>
        )}
        {eligibleAccounts.length > 0 && item && (
          <div className="upi-form">
            <label className="customer-filter">
              New default destination
              <select
                value={selection}
                onChange={(event) => select(event.target.value)}
              >
                <option value="">Choose an active account</option>
                {eligibleAccounts.map((row) => (
                  <option key={row.accountId} value={row.accountId}>
                    {upiAccountLabel(row)}
                  </option>
                ))}
              </select>
            </label>
            {selection &&
              (selected.isFetching ? (
                <p role="status">Checking account eligibility…</p>
              ) : !fresh(selected) ? (
                <p role="status">
                  Eligibility could not be verified for this account.
                </p>
              ) : selection === item.accountId ? (
                <p role="status">This is the current destination.</p>
              ) : (
                selectedAccount?.status !== "ACTIVE" && (
                  <p role="status">Choose an active destination account.</p>
                )
              ))}
            <Button
              variant="secondary"
              disabled={!canMap}
              onClick={(event) =>
                actions.open(event, {
                  kind: "map",
                  account: selectedAccount,
                  target: item,
                  oldAccount: account,
                })
              }
            >
              Review default destination
            </Button>
          </div>
        )}
        {accounts.hasNextPage && (
          <ReadButton
            busy={accounts.isFetching}
            retryAt={accounts.error?.retryAt}
            onClick={() => void accounts.fetchNextPage()}
          >
            Load more accounts
          </ReadButton>
        )}
        {pages &&
          fresh(accounts) &&
          !accounts.hasNextPage &&
          eligibleAccounts.length === 0 && (
            <div className="upi-form">
              <p>No active destination accounts are available.</p>
              <Button asChild variant="secondary">
                <Link to={accountOpeningPath}>Open account</Link>
              </Button>
            </div>
          )}
      </DefaultPhoneUpi>

      <section className="customer-panel" aria-labelledby="custom-upis">
        <h2 id="custom-upis">Custom UPI IDs</h2>
        {items && !items.length && (
          <StatePanel heading="No UPI identities listed">
            Your PIN options are available below.
          </StatePanel>
        )}
        {accounts.error && pages && (
          <p className="muted">Previously loaded accounts</p>
        )}
        {items &&
          groupIds
            .filter(
              (id) =>
                summaries.get(id)?.status !== "CLOSED" || customIds.has(id),
            )
            .map((id) => (
              <OverviewUpiGroup
                key={id}
                id={id}
                summary={summaries.get(id)}
                summaryFresh={!summaries.has(id) || fresh(accounts)}
                shared={
                  id === item?.accountId
                    ? destination
                    : id === selection
                      ? selected
                      : null
                }
                items={items}
                identitiesFresh={identitiesFresh}
                actions={actions}
              />
            ))}
        {items && accounts.isSuccess && !groupIds.length && (
          <p>No accounts are available for custom UPI IDs.</p>
        )}
      </section>
      <UpiPinPanel />
      <UpiReviewDialog
        actions={actions}
        suffix={suffix}
        canSubmit={
          reviewCurrent &&
          (dialogKind === "map"
            ? canMap
            : !actions.blocked &&
              reviewedAccount.verified &&
              reviewedAccount.account?.status !== "CLOSED")
        }
      />
    </div>
  );
}

export function AccountUpiSection({
  account: scoped,
  fresh: accountFresh,
  detailQuery,
}) {
  const fallback = useRef(null);
  const actions = useUpiActions(fallback);
  const { list, items, item, destination, account, mappingVerified, suffix } =
    useUpiData({ scopedQuery: detailQuery, scoped, accountFresh });
  const { verified, deadlinePending } = useUpiAccountEvidence(
    detailQuery,
    scoped,
    accountFresh,
  );
  const canUse = fresh(list) && verified;
  const useAsDefault = Boolean(
    item &&
    item.accountId !== scoped.accountId &&
    !actions.view.accountFailures.has(scoped.accountId) &&
    eligible(scoped, verified) &&
    !scoped.primary &&
    mappingVerified,
  );
  return (
    <section
      className="customer-panel upi-default"
      aria-labelledby="account-upis"
    >
      <div className="customer-section-heading">
        <h2 id="account-upis" tabIndex={-1} ref={fallback}>
          UPI
        </h2>
        <Button asChild variant="secondary">
          <Link to={upiPagePath}>Manage UPI</Link>
        </Button>
      </div>
      <UpiReadState
        list={list}
        actions={actions}
        accountIds={[scoped.accountId, item?.accountId].filter(Boolean)}
        relatedError={detailQuery.error || destination.error}
        relatedBusy={destination.isFetching}
      />
      <AccountUpiGroup
        id={scoped.accountId}
        account={scoped}
        accountIsFresh={verified}
        deadlinePending={deadlinePending}
        items={items}
        identitiesFresh={fresh(list)}
        actions={actions}
        showAccount={false}
      />
      {fresh(list) &&
        verified &&
        item?.accountId === scoped.accountId &&
        scoped.primary && (
          <p>
            Default phone UPI destination <StatusBadge status={scoped.status} />
          </p>
        )}
      {item &&
        Boolean(scoped.primary) !== (item.accountId === scoped.accountId) && (
          <p role="status">
            The UPI and account records differ. Eligibility could not be
            verified. Use Check again.
          </p>
        )}
      {item &&
        item.accountId !== scoped.accountId &&
        scoped.status === "ACTIVE" && (
          <Button
            variant="secondary"
            disabled={!canUse || !useAsDefault || actions.blocked}
            onClick={(event) =>
              actions.open(event, {
                kind: "map",
                account: scoped,
                oldAccount: account,
                target: item,
              })
            }
          >
            Use this account for default phone UPI
          </Button>
        )}
      <UpiReviewDialog
        actions={actions}
        suffix={suffix}
        canSubmit={
          reviewedUpiStillListed(
            actions.dialog?.review,
            fresh(list) ? items : undefined,
          ) &&
          !actions.blocked &&
          verified &&
          scoped.status !== "CLOSED" &&
          (actions.dialog?.review.kind !== "map" || useAsDefault)
        }
      />
    </section>
  );
}
