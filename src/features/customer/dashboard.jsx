import { useExpiry } from "./self-service-hooks";
import { useState, useSyncExternalStore } from "react";
import { ShieldCheck } from "lucide-react";
import { formatBankDate } from "@/shared/format";
import { Skeleton } from "@/shared/ui/feedback";
import { Money, Visibility } from "./account-presentation";
import {
  CreditAndLoans,
  DashboardAccounts,
  RecentActivity,
  RequestsAndDues,
  Shortcuts,
} from "./dashboard-sections";
import { isTransient, useCustomerDashboardQuery } from "./queries";
import { ReadFailure, Refresh } from "./read-state";
import { useCustomer } from "./workspace-context";
import { useReadRefresh } from "./use-read-refresh";
import { OpeningEntry } from "./opening-entry";
import { AccountGuidance } from "./account-guidance";

const indiaHour = new Intl.DateTimeFormat("en-IN", {
  hour: "numeric",
  hourCycle: "h23",
  timeZone: "Asia/Kolkata",
});
const emptyGreeting = Object.freeze({});
const greetingFallback = {
  subscribe: () => () => {},
  get: () => emptyGreeting,
};

function Greeting() {
  const { avatar = greetingFallback } = useCustomer();
  const { label } = useSyncExternalStore(avatar.subscribe, avatar.get);
  const [greeting] = useState(() => {
    const hour = Number(indiaHour.format(new Date()));
    return hour < 12
      ? "Good morning"
      : hour < 17
        ? "Good afternoon"
        : "Good evening";
  });
  return (
    <p className="customer-greeting">
      {label ? `${greeting}, ${label}` : greeting}
    </p>
  );
}

export function Dashboard() {
  const { userId } = useCustomer();
  const query = useCustomerDashboardQuery(
    { userId },
    { refetchOnMountOrArgChange: true },
  );
  const pendingExpired = useExpiry(
    query.currentData,
    query.currentData?.pendingRequests?.items,
    "validTill",
  );
  useReadRefresh(query);
  const snapshot =
    query.currentData?.asOf && (!query.error || isTransient(query.error.status))
      ? query.currentData
      : null;
  return (
    <div className="customer-page">
      <header>
        <h1>Customer dashboard</h1>
        <Greeting />
        {!snapshot && <OpeningEntry />}
        {snapshot && (
          <p className="muted">
            Bank snapshot as of{" "}
            <time dateTime={snapshot.asOf}>
              {formatBankDate(snapshot.asOf)} IST
            </time>
          </p>
        )}
      </header>
      {query.error && (
        <ReadFailure
          error={query.error}
          busy={query.isFetching}
          retry={query.refetch}
          timestamp={snapshot && query.fulfilledTimeStamp}
        />
      )}
      {query.isFetching && !snapshot && <Skeleton label="Loading dashboard…" />}
      {snapshot && (
        <>
          {query.isSuccess &&
            !query.isFetching &&
            snapshot.activeAccountCount === 0 && <AccountGuidance dashboard />}
          <section
            className="customer-overview"
            aria-labelledby="active-balance"
          >
            <div>
              <div className="overview-label">
                <ShieldCheck size={19} aria-hidden="true" />
                <h2 id="active-balance">Combined active balance</h2>
              </div>
              {snapshot.activeAccountCount > 0 ? (
                <>
                  <div className="overview-balance">
                    <Money value={snapshot.combinedActiveBalance} />
                  </div>
                  <p className="muted">
                    {snapshot.activeAccountCount} active{" "}
                    {snapshot.activeAccountCount === 1 ? "account" : "accounts"}
                  </p>
                </>
              ) : (
                <p className="overview-balance">No active accounts</p>
              )}
            </div>
            <div className="customer-actions">
              <Visibility />
              <Refresh query={query} label="Refresh dashboard" />
            </div>
            <span className="sr-only" role="status">
              {query.isFetching ? "Refreshing dashboard…" : ""}
            </span>
          </section>
          <DashboardAccounts
            showEntry={
              snapshot.activeAccountCount > 0 ||
              !query.isSuccess ||
              query.isFetching
            }
            accounts={[snapshot.savings, snapshot.current].filter(Boolean)}
          />
          <Shortcuts upi={snapshot.upi} />
          <RequestsAndDues
            snapshot={snapshot}
            pendingExpired={pendingExpired}
          />
          <RecentActivity items={snapshot.recentActivity} />
          <CreditAndLoans snapshot={snapshot} />
        </>
      )}
    </div>
  );
}
