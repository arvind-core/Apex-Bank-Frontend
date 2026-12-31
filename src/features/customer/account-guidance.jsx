import { useLocation, Link } from "react-router";
import {
  accountsPath,
  beneficiariesPath,
  cardsPath,
  isCardsPath,
  isHistoryPath,
  isLoansPath,
  moneyRequestsPath,
  payPath,
  scheduledPaymentsPath,
  statementsPath,
  upiPagePath,
} from "@/shared/navigation/customer-paths";
import { Skeleton } from "@/shared/ui/feedback";
import { OpeningEntry } from "./opening-entry";
import {
  useCustomerAccountsInfiniteQuery,
  useCustomerDashboardQuery,
} from "./queries";
import { ReadFailure } from "./read-state";
import { useReadRefresh } from "./use-read-refresh";
import { useCustomer } from "./workspace-context";

const payments = [
  payPath,
  beneficiariesPath,
  moneyRequestsPath,
  scheduledPaymentsPath,
];
const fresh = (query) => query.isSuccess && !query.isFetching && !query.error;

export function AccountGuidance({
  showEntry = true,
  dashboard = false,
  filtered = false,
}) {
  const { userId } = useCustomer();
  const { pathname } = useLocation();
  const payment = payments.includes(pathname);
  const options = { refetchOnMountOrArgChange: true };
  const active = useCustomerAccountsInfiniteQuery(
    { userId, status: "ACTIVE", payment: true },
    { ...options, skip: !payment },
  );
  const checkOwnership =
    !payment ||
    (!active.error && active.currentData?.pages?.[0]?.totalElements === 0);
  const owned = useCustomerAccountsInfiniteQuery(
    { userId },
    { ...options, skip: !checkOwnership },
  );
  const first = !owned.error ? owned.currentData?.pages?.[0] : undefined;
  const hasActive = first?.items.some(({ status }) => status === "ACTIVE");
  // A stored suspension may have expired. The dashboard applies the bank's
  // effective status rules and covers accounts beyond the first page.
  const needsCount =
    !dashboard &&
    first &&
    !hasActive &&
    (first.totalPages > 1 ||
      first.items.some(({ status }) => status === "SUSPENDED"));
  const count = useCustomerDashboardQuery(
    { userId },
    { ...options, skip: !needsCount },
  );
  useReadRefresh(active, payment);
  useReadRefresh(owned, checkOwnership);
  useReadRefresh(count, Boolean(needsCount));

  const checking =
    payment && (!checkOwnership || !fresh(active))
      ? active
      : !fresh(owned)
        ? owned
        : needsCount
          ? count
          : owned;
  if (!fresh(checking)) {
    if (
      checking === owned &&
      (pathname === upiPagePath || (pathname === accountsPath && !filtered))
    )
      return null;
    return (
      <>
        {dashboard && <OpeningEntry />}
        {checking.error ? (
          <ReadFailure
            error={checking.error}
            busy={checking.isFetching}
            retry={checking.refetch}
          />
        ) : (
          <Skeleton label="Checking account availability…" />
        )}
      </>
    );
  }
  if (
    !first ||
    hasActive ||
    (needsCount && count.currentData?.activeAccountCount !== 0)
  )
    return dashboard ? <OpeningEntry /> : null;
  const empty = first.totalElements === 0;
  const description = payment
    ? "Open an account to send money and make payments."
    : pathname.startsWith(cardsPath)
      ? "Open an account to get started with account-dependent card services."
      : pathname.startsWith(statementsPath)
        ? "Open an account to start using account services."
        : "Open a bank account to start using banking services.";
  return (
    <section
      className="customer-panel account-guidance"
      aria-labelledby="account-guidance"
    >
      <div role="status">
        <h2 id="account-guidance">
          {empty
            ? "You don’t have an active account yet"
            : "You don’t have an active account"}
        </h2>
        <p>
          {empty
            ? description
            : "Review your existing accounts or check availability for a new account."}
        </p>
        {first.items.some(({ status }) => status === "SUSPENDED") && (
          <p>Check your suspended account for reactivation options.</p>
        )}
        {first.items.some(({ status }) => status === "CLOSURE_COOLING") && (
          <p>
            Check your account for closure details and cancellation options.
          </p>
        )}
      </div>
      {(showEntry || pathname !== accountsPath) && (
        <div className="customer-actions">
          {showEntry && <OpeningEntry />}
          {!dashboard && pathname !== accountsPath && (
            <Link className="customer-link" to={accountsPath}>
              View accounts
            </Link>
          )}
        </div>
      )}
    </section>
  );
}

export function FeatureAccountGuidance() {
  const { pathname } = useLocation();
  return payments.includes(pathname) ||
    pathname === upiPagePath ||
    isHistoryPath(pathname) ||
    isCardsPath(pathname) ||
    isLoansPath(pathname) ? (
    <AccountGuidance key={pathname} />
  ) : null;
}
