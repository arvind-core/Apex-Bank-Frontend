import { readable } from "./labels";
import { Button } from "@/shared/ui/button";
import { Link } from "react-router";
import { upiPagePath, payPath } from "@/shared/navigation/customer-paths";
import { Skeleton, StatePanel } from "@/shared/ui/feedback";
import { AccountCard, Visibility } from "./account-presentation";
import { accountStatuses, accountTypes } from "./contracts";
import { NewAccountFilterNotice, OpeningEntry } from "./opening-entry";
import { AccountGuidance } from "./account-guidance";
import { useOpeningTypes } from "./opening-hooks";
import { isTransient, useCustomerAccountsInfiniteQuery } from "./queries";
import { ReadButton, ReadFailure, Refresh } from "./read-state";
import { emptyFilters, useCustomer } from "./workspace-context";

function Filter({ label, name, defaultLabel, options, filters, change }) {
  return (
    <label className="customer-filter">
      {label}
      <select
        value={filters[name]}
        onChange={(event) =>
          change({
            ...filters,
            [name]: event.target.value,
          })
        }
      >
        <option value="">{defaultLabel}</option>
        {options.map((option) => (
          <option key={option} value={option}>
            {option === "CLOSURE_COOLING"
              ? "Closure in progress"
              : readable(option)}
          </option>
        ))}
      </select>
    </label>
  );
}

function uniqueAccounts(pages) {
  const seen = new Set();
  return pages.flatMap(({ items }) =>
    items.filter(({ accountId }) => {
      if (seen.has(accountId)) return false;
      seen.add(accountId);
      return true;
    }),
  );
}

export function Accounts() {
  const { userId, filters, selectFilters, version } = useCustomer();
  const filtered = Boolean(filters.status || filters.accountType);
  const query = useCustomerAccountsInfiniteQuery(
    filtered ? { userId, ...filters, version } : { userId },
  );
  const unfiltered = useCustomerAccountsInfiniteQuery(
    { userId },
    { skip: !filtered },
  );
  const types = useOpeningTypes(userId);
  const refresh = () => {
    void query.refetch();
    if (
      filtered &&
      !unfiltered.isFetching &&
      !(unfiltered.error?.retryAt > Date.now())
    )
      void unfiltered.refetch();
    if (!types.isFetching && !(types.error?.retryAt > Date.now()))
      void types.refetch();
  };
  const clear = () => {
    if (filtered) selectFilters(emptyFilters);
  };
  const pages =
    !query.error || isTransient(query.error.status)
      ? query.currentData?.pages
      : undefined;
  const lastPage = pages?.at(-1);
  const accounts = lastPage ? uniqueAccounts(pages) : [];
  const totalChanged =
    lastPage &&
    pages.some(({ totalElements }) => totalElements !== lastPage.totalElements);
  const nextPageError = query.isFetchNextPageError && Boolean(lastPage);
  return (
    <div className="customer-page">
      <header className="customer-page-header">
        <h1>Accounts</h1>
        <div className="customer-actions">
          <OpeningEntry />
          <Button asChild variant="secondary">
            <Link to={payPath}>Pay &amp; transfer</Link>
          </Button>
          <Button asChild variant="secondary">
            <Link to={upiPagePath}>Manage UPI</Link>
          </Button>
          <Visibility />
          <Refresh
            query={{ ...query, refetch: refresh }}
            label="Refresh accounts"
          />
        </div>
      </header>
      <AccountGuidance showEntry={false} filtered={filtered} />
      <div
        className="customer-panel customer-filters"
        aria-label="Account filters"
        role="group"
      >
        <Filter
          label="Status"
          name="status"
          defaultLabel="All statuses"
          options={accountStatuses}
          filters={filters}
          change={selectFilters}
        />
        <Filter
          label="Account type"
          name="accountType"
          defaultLabel="All types"
          options={accountTypes}
          filters={filters}
          change={selectFilters}
        />
        <Button variant="secondary" aria-disabled={!filtered} onClick={clear}>
          Clear filters
        </Button>
      </div>
      <NewAccountFilterNotice />
      {query.isFetching && !lastPage && <Skeleton label="Loading accounts…" />}
      {query.error && !nextPageError && (
        <ReadFailure
          error={query.error}
          busy={query.isFetching}
          retry={refresh}
          timestamp={lastPage && query.fulfilledTimeStamp}
          onResetFilters={filtered ? clear : undefined}
        />
      )}
      {lastPage && (
        <section aria-labelledby="account-results">
          <h2 id="account-results" className="sr-only">
            Account results
          </h2>
          <p className="customer-result-count muted" role="status">
            {lastPage.totalElements}{" "}
            {lastPage.totalElements === 1 ? "account" : "accounts"}
          </p>
          {totalChanged && (
            <p className="customer-result-count muted" role="status">
              The account total changed while loading. Refresh accounts to
              update the list.
            </p>
          )}
          {accounts.length > 0 ? (
            <div className="account-grid">
              {accounts.map((account) => (
                <AccountCard key={account.accountId} account={account} />
              ))}
            </div>
          ) : (
            <StatePanel
              heading={filtered ? "No matching accounts" : "No accounts yet"}
            >
              {filtered
                ? "Change or clear your filters to see other accounts."
                : "Your accounts will appear here when you have one."}
            </StatePanel>
          )}
          {nextPageError && (
            <div className="customer-pagination">
              <ReadFailure
                error={query.error}
                nextPage
                busy={query.isFetching}
                retry={query.fetchNextPage}
                timestamp={query.fulfilledTimeStamp}
              />
            </div>
          )}
          {query.hasNextPage && !query.error && (
            <div className="customer-pagination">
              <ReadButton onClick={query.fetchNextPage} busy={query.isFetching}>
                {query.isFetchingNextPage
                  ? "Loading more accounts…"
                  : "Load more"}
              </ReadButton>
            </div>
          )}
          <span role="status" className="sr-only">
            {query.isFetching && !query.isFetchingNextPage
              ? "Refreshing accounts…"
              : ""}
          </span>
        </section>
      )}
    </div>
  );
}
