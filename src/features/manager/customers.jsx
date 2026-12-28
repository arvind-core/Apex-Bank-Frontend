import { useState } from "react";
import { Link, useLocation } from "react-router";
import { formatInr } from "@/shared/format";
import { Button } from "@/shared/ui/button";
import { branchPath } from "@/shared/navigation/manager-paths";
import {
  activityTypes,
  control,
  integer,
  managerFilters,
  plainReason,
} from "@/shared/http/manager-paths";
import { useBranch, useManagerActions } from "./branch-context";
import { ActionPanel } from "./action";
import { useBranchQuery } from "./queries";
import {
  BankTime,
  DataPairs,
  DataTable,
  FilterBar,
  Pager,
  ReadView,
  WorkTable,
} from "./read-ui";
import { label, options, orderChoices } from "./labels";

export function Customers() {
  const { branchId } = useBranch();
  const [filter, setFilter] = useState({ page: 0 });
  const query = useBranchQuery("customers", undefined, filter);
  return (
    <div className="manager-flow">
      <FilterBar
        section="customers"
        fields={[
          {
            key: "q",
            title: "Display name or exact User ID",
            preserveWhitespace: true,
            normalize: (value) => (control.test(value) ? value : value.trim()),
          },
          {
            key: "sort",
            title: "Order",
            choices: orderChoices("displayName", true),
            initial: "displayName,asc",
          },
        ]}
        applied={filter}
        onApply={(params) => setFilter({ ...params, page: 0 })}
      />
      <ReadView query={query}>
        {(data) => (
          <>
            <DataTable
              caption="Customers in this branch"
              rows={data.items}
              empty={
                filter.q
                  ? "No customers matched your search"
                  : "No customers in this branch"
              }
              rowKey={(row) => row.customerId}
              columns={[
                {
                  title: "Customer",
                  render: (row) => (
                    <Link
                      to={branchPath(branchId, "customers", row.customerId)}
                    >
                      {row.displayName}
                    </Link>
                  ),
                },
                { title: "User ID", render: (row) => row.userId },
                { title: "Login status", render: (row) => label(row.status) },
                { title: "Branch accounts", render: (row) => row.accountCount },
                {
                  title: "Active accounts",
                  render: (row) => row.activeAccountCount,
                },
              ]}
            />
            <Pager
              data={data}
              change={(page) => setFilter({ ...filter, page })}
            />
          </>
        )}
      </ReadView>
    </div>
  );
}

function StateControl({ row: account, review }) {
  const [error, setError] = useState("");
  if (!["ACTIVE", "SUSPENDED"].includes(account.status)) return null;
  const suspending = account.status === "ACTIVE";
  function submit(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const unit = form.get("unit");
    const raw = form.get("duration");
    const value = Number(raw);
    const reason = form.get("reason");
    if (
      suspending &&
      (!/^[1-9]\d*$/.test(raw) ||
        !integer(value, unit === "HOURS" ? 2160 : 90, 1) ||
        !plainReason(reason, true))
    ) {
      setError(
        "Enter a whole duration of 1–2160 hours or 1–90 days and a reason of up to 500 characters.",
      );
      return;
    }
    setError("");
    review(
      {
        operation: suspending ? "suspension" : "reactivation",
        body: suspending
          ? { duration: { unit, value }, reason: reason.trim() }
          : undefined,
        title: suspending
          ? "Review account suspension"
          : "Review account reactivation",
        description: suspending
          ? "Suspension may remove outgoing instructions scheduled before the suspension ends. Incoming instructions remain with their senders. A linked automatic credit-card payment or active loan EMI mandate can block suspension."
          : "The bank will check the account’s current status before reactivating it.",
        summary: [
          ["Account", account.maskedAccountNumber],
          ["Current status", label(account.status)],
          [
            "Suspension duration",
            suspending ? value + " " + unit.toLowerCase() : undefined,
          ],
        ],
      },
      event.nativeEvent.submitter,
    );
  }
  return (
    <form
      className="manager-filters"
      onSubmit={submit}
      aria-label={suspending ? "Suspend account" : "Reactivate account"}
    >
      {suspending && (
        <>
          <label>
            Duration
            <input
              name="duration"
              className="input"
              inputMode="numeric"
              required
            />
          </label>
          <label>
            Time unit
            <select className="input" name="unit">
              <option value="HOURS">Hours</option>
              <option value="DAYS">Days</option>
            </select>
          </label>
          <label>
            Suspension reason
            <textarea
              name="reason"
              className="input"
              required
              maxLength={500}
              rows={2}
            />
          </label>
        </>
      )}
      <Button type="submit" variant="secondary">
        {suspending ? "Review suspension" : "Review reactivation"}
      </Button>
      {error && (
        <p role="alert" className="feedback-error">
          {error}
        </p>
      )}
    </form>
  );
}

export function CustomerDetail({ resourceId }) {
  const { branchId } = useBranch();
  const query = useBranchQuery("customers", resourceId);
  const accounts = useBranchQuery("customer-accounts", resourceId);
  const actions = useManagerActions().filter(
    (item) => item.section === "accounts",
  );
  const visibleAccounts =
    query.isError || accounts.isError || !query.data
      ? []
      : (accounts.data?.accounts ?? []);
  const missing = actions.filter(
    ({ id }) => !visibleAccounts.some(({ accountId }) => accountId === id),
  );
  return (
    <div className="manager-flow">
      <Link to={branchPath(branchId, "customers")}>Back to customers</Link>
      <ReadView query={accounts.error?.status === 404 ? accounts : query}>
        {({ customer, pendingRequests }) => (
          <>
            <section className="manager-card manager-flow">
              <div className="manager-bar">
                <h2>{customer.displayName}</h2>
                <Link
                  to={branchPath(branchId, "customer-activity")}
                  state={{ customerId: resourceId }}
                >
                  View customer activity
                </Link>
              </div>
              <DataPairs
                entries={[
                  ["User ID", customer.userId],
                  ["Customer reference", customer.customerId],
                  ["Login status", label(customer.status)],
                  ["Branch accounts", customer.accountCount],
                  ["Active accounts", customer.activeAccountCount],
                ]}
              />
            </section>
            <section
              className="manager-flow"
              aria-label="Local account controls"
            >
              <h2>Accounts in this branch</h2>
              <ReadView query={accounts}>
                {({ accounts: items }) =>
                  items.map((account) => (
                    <article
                      className="manager-card manager-flow"
                      key={account.accountId}
                    >
                      <div className="manager-bar">
                        <h3>
                          {label(account.accountType)} ·{" "}
                          {account.maskedAccountNumber}
                        </h3>
                        <Link
                          to={branchPath(branchId, "customer-activity")}
                          state={{
                            customerId: resourceId,
                            accountId: account.accountId,
                          }}
                        >
                          View account activity
                        </Link>
                      </div>
                      <p>Account state: {label(account.status)}</p>
                      <ActionPanel
                        proposal={account}
                        id={account.accountId}
                        action={actions.find(
                          (item) => item.id === account.accountId,
                        )}
                        section="accounts"
                        customerId={resourceId}
                        refresh={accounts.refresh}
                        control={StateControl}
                      />
                    </article>
                  ))
                }
              </ReadView>
            </section>
            <section
              className="manager-flow"
              aria-label="Pending customer requests"
            >
              <h2>Pending branch requests</h2>
              <WorkTable rows={pendingRequests} />
            </section>
          </>
        )}
      </ReadView>
      {missing.map((action, index) => (
        <section
          className="manager-card manager-flow"
          aria-label="Account action"
          key={action.id}
        >
          <h2>
            {missing.length === 1
              ? "Account action"
              : `Account action ${index + 1}`}
          </h2>
          <ActionPanel
            id={action.id}
            action={action}
            section="accounts"
            customerId={resourceId}
          />
        </section>
      ))}
    </div>
  );
}

export function CustomerActivity() {
  const location = useLocation();
  const [filter, setFilter] = useState(() => {
    const { customerId, accountId } = location.state ?? {};
    const applied = {
      ...(customerId && { customerId }),
      ...(accountId && { accountId }),
    };
    return {
      ...(managerFilters("customer-activity", applied) && applied),
      page: 0,
    };
  });
  const query = useBranchQuery("customer-activity", undefined, filter);
  return (
    <div className="manager-flow">
      <FilterBar
        section="customer-activity"
        applied={filter}
        onApply={(params) => setFilter({ ...params, page: 0 })}
        fields={[
          { key: "customerId", title: "Customer reference" },
          { key: "accountId", title: "Account reference" },
          {
            key: "activityType",
            title: "Activity type",
            choices: options(activityTypes),
          },
          { key: "from", title: "From (IST)", inputType: "date" },
          { key: "until", title: "Through (IST)", inputType: "date" },
          {
            key: "sort",
            title: "Order",
            choices: orderChoices("transactionAt"),
            initial: "transactionAt,desc",
          },
        ]}
      />
      <ReadView query={query}>
        {(data) => (
          <>
            <DataTable
              caption="Posted customer account effects"
              rows={data.items}
              empty="No matching customer activity"
              rowKey={(row) => row.activityId}
              columns={[
                {
                  title: "Activity",
                  render: (row) => (
                    <>
                      <strong>{label(row.activityType)}</strong>
                      <small>{row.transactionReference}</small>
                    </>
                  ),
                },
                { title: "Account", render: (row) => row.maskedAccountNumber },
                { title: "Direction", render: (row) => label(row.direction) },
                { title: "Amount", render: (row) => formatInr(row.amount) },
                {
                  title: "Posted (IST)",
                  render: (row) => <BankTime value={row.transactionAt} />,
                },
              ]}
            />
            <Pager
              data={data}
              change={(page) => setFilter({ ...filter, page })}
            />
          </>
        )}
      </ReadView>
    </div>
  );
}
