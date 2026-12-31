import { useState } from "react";
import { Link } from "react-router";
import { skipToken } from "@reduxjs/toolkit/query";
import {
  applicationStates,
  limitStates,
  paymentMethods,
  creditFilters,
} from "@/shared/http/credit-paths";
import { creditPagePath, creditPath } from "@/shared/navigation/customer-paths";
import { formatBankDate } from "@/shared/format";
import { instantMs, istStart, nextDay } from "@/shared/http/history-paths";
import { Field, Input } from "@/shared/ui/form";
import { Button } from "@/shared/ui/button";
import { StatusBadge, Skeleton } from "@/shared/ui/feedback";
import { useClock } from "@/shared/verification/clock";
import { Money } from "./account-presentation";
import { AccountChoices } from "./credit-form";
import { readable, upiAccountLabel } from "./labels";
import { useCustomer } from "./workspace-context";
import {
  useCreditHistoryInfiniteQuery,
  useCreditReadQuery,
} from "./credit-queries";
import { creditIds } from "./credit-contract";
import { ReadButton, ReadFailure, Refresh } from "./read-state";
import { bankNow } from "./history-queries";
import { useCustomerAccountDetailsQuery } from "./queries";

const statuses = {
  applications: applicationStates,
  "limit-requests": limitStates,
  transactions: ["SUCCESS", "FAILED"],
  payments: ["SUCCESS", "FAILED"],
};
const fields = {
  applications: [
    "createdAt",
    "validTill",
    "reviewedAt",
    "approvedLimit",
    "reviewReason",
  ],
  "limit-requests": [
    "previousLimit",
    "requestedLimit",
    "requestReason",
    "createdAt",
    "validTill",
    "reviewedAt",
    "approvedLimit",
    "reviewReason",
  ],
  "billing-cycles": [
    "cycleStartDate",
    "cycleEndDate",
    "dueDate",
    "openingOutstanding",
    "spending",
    "statementAmount",
    "minimumDue",
    "paidAmount",
    "remainingAmount",
    "interest",
    "fees",
    "automaticPaymentAttemptedAt",
    "automaticPaymentOutcome",
    "assessedAt",
    "minimumDueMissed",
    "assessedInterest",
    "assessedLateFee",
  ],
  transactions: [
    "transactionAt",
    "merchantName",
    "merchantCategory",
    "amount",
    "feeAmount",
    "appliedFeeRate",
    "creditBalanceAppliedAmount",
    "isInternational",
    "onlinePurchase",
    "failureCode",
  ],
  payments: [
    "transactionAt",
    "amount",
    "paymentMethod",
    "sourceAccountId",
    "failureCode",
  ],
  "rewards/history": [
    "createdAt",
    "points",
    "value",
    "inrPerPoint",
    "earningRate",
    "expiresAt",
  ],
};
const labels = {
  validTill: "Valid until",
  cycleEndDate: "Statement date",
  cycleStartDate: "Cycle starts",
  remainingAmount: "Remaining",
  isInternational: "International",
  appliedFeeRate: "Fee rate",
  creditBalanceAppliedAmount: "Credit applied",
  sourceAccountId: "Source account",
  inrPerPoint: "INR per point",
  automaticPaymentOutcome: "Automatic payment",
  automaticPaymentAttemptedAt: "Automatic payment attempt",
  transactionAt: "Transaction time",
  requestReason: "Reason",
  reviewReason: "Review reason",
};
const amounts = new Set([
  "amount",
  "approvedLimit",
  "requestedLimit",
  "previousLimit",
  "openingOutstanding",
  "spending",
  "statementAmount",
  "minimumDue",
  "paidAmount",
  "remainingAmount",
  "interest",
  "fees",
  "assessedInterest",
  "assessedLateFee",
  "creditBalanceAppliedAmount",
  "feeAmount",
  "value",
  "inrPerPoint",
]);
const dates = new Set([
  "createdAt",
  "reviewedAt",
  "validTill",
  "cycleStartDate",
  "cycleEndDate",
  "dueDate",
  "automaticPaymentAttemptedAt",
  "assessedAt",
  "transactionAt",
  "expiresAt",
]);
export function AccountName({ accountId }) {
  const { userId } = useCustomer();
  const query = useCustomerAccountDetailsQuery(
    accountId ? { userId, accountId } : skipToken,
    { refetchOnMountOrArgChange: true },
  );
  if (query.error || query.currentData?.discarded)
    return <span>Account unavailable</span>;
  if (query.currentData && query.currentData.status !== "ACTIVE")
    return <span>Account unavailable</span>;
  return query.currentData
    ? upiAccountLabel(query.currentData)
    : "Checking account…";
}

function valueFor(key, value) {
  if (value == null) return "—";
  if (amounts.has(key)) return <Money value={value} />;
  if (dates.has(key))
    return (
      formatBankDate(value, { seconds: true }) +
      (value.includes("T") ? " IST" : "")
    );
  if (key === "sourceAccountId") return <AccountName accountId={value} />;
  if (key === "paymentMethod")
    return value === paymentMethods[0] ? "Manual payment" : "Automatic payment";
  if (key === "appliedFeeRate") return value + "%";
  if (key === "automaticPaymentOutcome" || key === "failureCode")
    return readable(value);
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return value;
}
function Facts({ kind, item, cardId }) {
  return (
    <>
      <dl className="customer-facts credit-facts">
        {fields[kind].map((key) => (
          <div className="card-fact-pair" key={key}>
            <dt>
              {labels[key] ??
                readable(
                  key[0].toUpperCase() +
                    key.slice(1).replace(/[A-Z]/g, (c) => "_" + c),
                )}
            </dt>
            <dd>{valueFor(key, item[key])}</dd>
          </div>
        ))}
      </dl>
      {item.billingCycleId && (
        <Link
          to={creditPagePath({
            kind: "billing-cycles",
            cardId,
            id: item.billingCycleId,
          })}
        >
          View billing cycle
        </Link>
      )}
      {kind === "applications" && item.status === "APPROVED" && item.cardId && (
        <Link to={creditPath(item.cardId)}>View issued card</Link>
      )}
    </>
  );
}
function Row({ kind, item, cardId, detail }) {
  const title =
    item.transactionReference ??
    (kind === "billing-cycles"
      ? formatBankDate(item.cycleEndDate)
      : kind === "rewards/history"
        ? readable(item.eventType)
        : formatBankDate(item.createdAt));
  const id = item[creditIds[kind]];
  const link = creditPagePath({ kind, cardId, id });
  const summary = (
    <span className="credit-summary">
      <strong>{title}</strong>
      {item.status && <StatusBadge status={item.status} />}
      {item.amount !== undefined && <Money value={item.amount} />}
      {item.points && <span>{item.points} points</span>}
      {item.requestedLimit && <Money value={item.requestedLimit} />}
    </span>
  );
  return (
    <article className="customer-panel credit-row">
      {detail ? (
        <>
          {summary}
          <Facts {...{ kind, item, cardId }} />
        </>
      ) : (
        <>
          <details>
            <summary>{summary}</summary>
            <Facts {...{ kind, item, cardId }} />
          </details>
          {link && (
            <Link to={link}>
              View{" "}
              {kind === "applications"
                ? "application"
                : kind === "limit-requests"
                  ? "request"
                  : "billing cycle"}
            </Link>
          )}
        </>
      )}
    </article>
  );
}
function Filters({ kind, apply }) {
  const [source, setSource] = useState(null);
  const [error, setError] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const request = kind === "applications" || kind === "limit-requests";
  const select = (key, label, values) => (
    <Field label={label}>
      <select className="input" name={key}>
        <option value="">All</option>
        {values.map((value) => (
          <option value={value} key={value}>
            {key === "method"
              ? valueFor("paymentMethod", value)
              : readable(value)}
          </option>
        ))}
      </select>
    </Field>
  );
  function submit(event) {
    event.preventDefault();
    const params = Object.fromEntries(
      [...new FormData(event.currentTarget)].filter(([, value]) => value),
    );
    if (source) params.sourceAccountId = source.accountId;
    if (request) {
      if (params.from) params.from = istStart(params.from);
      if (params.to) {
        params.until = istStart(nextDay(params.to));
        delete params.to;
      }
    }
    const ok = creditFilters(kind, { ...params, page: 0, pageSize: 20 });
    setError(!ok);
    if (ok) apply(params);
  }
  return (
    <form
      className="customer-panel"
      onSubmit={submit}
      onReset={() => {
        setSource(null);
        setChoosing(false);
        setError(false);
        apply({});
      }}
    >
      <div className="customer-filters card-filter-fields">
        <Field
          label={kind === "billing-cycles" ? "Statement from" : "From (IST)"}
        >
          <Input type="date" name="from" min="0001-01-02" max="9999-12-30" />
        </Field>
        <Field label={kind === "billing-cycles" ? "Statement to" : "To (IST)"}>
          <Input type="date" name="to" min="0001-01-02" max="9999-12-30" />
        </Field>
        {statuses[kind] && select("status", "Status", statuses[kind])}
        {kind === "transactions" && (
          <Field label="Merchant category">
            <Input name="merchantCategory" maxLength={40} />
          </Field>
        )}
        {request && (
          <Field label="Sort">
            <select className="input" name="sort">
              <option value="createdAt,desc">Newest first</option>
              <option value="createdAt,asc">Oldest first</option>
              <option value="validTill,asc">Earliest expiry</option>
              <option value="validTill,desc">Latest expiry</option>
            </select>
          </Field>
        )}
        {kind === "payments" && select("method", "Method", paymentMethods)}
      </div>
      {kind === "payments" && (
        <>
          {source && <p>{upiAccountLabel(source)}</p>}
          <Button
            variant="secondary"
            aria-expanded={choosing}
            onClick={() => setChoosing(!choosing)}
          >
            Filter by account
          </Button>
          {choosing && (
            <AccountChoices
              history
              onSelect={(a) => {
                setSource(a);
                setChoosing(false);
              }}
            />
          )}
        </>
      )}
      {error && <p role="alert">Check the date range and filter values.</p>}
      <div className="customer-actions">
        <Button type="submit">Apply filters</Button>
        <Button type="reset" variant="secondary">
          Reset filters
        </Button>
      </div>
    </form>
  );
}
function useCreditDeadline(query, items) {
  const pending = items.filter((v) =>
    ["PENDING", "APPLICATION"].includes(v.status),
  );
  const deadlines = pending.map((v) => instantMs(v.validTill));
  const bank =
    query.currentData?.clock ?? query.currentData?.pages?.at(-1)?.clock;
  const deadline = deadlines.length ? Math.min(...deadlines) : 0;
  const delta = deadline && bank?.serverConfirmed ? deadline - bank.server : 0;
  const time = useClock(
    delta ? bank.mono + delta : 0,
    delta ? bank.wall + delta : 0,
    1000,
  );
  return Boolean(
    deadline && bank?.serverConfirmed && bankNow(bank, time) >= deadline,
  );
}
export function CreditHistory({ route, customerId }) {
  const { userId } = useCustomer();
  const [filters, setFilters] = useState({});
  const { cardId, id } = route;
  const kind = route.kind === "rewards" ? "rewards/history" : route.kind;
  const arg = { userId, kind, cardId, ...(customerId && { customerId }) };
  const options = { refetchOnMountOrArgChange: true };
  const detail = useCreditReadQuery(id ? { ...arg, id } : skipToken, options);
  const history = useCreditHistoryInfiniteQuery(
    id ? skipToken : { ...arg, filters },
    options,
  );
  const query = id ? detail : history;
  const items = id
    ? detail.currentData && !detail.currentData.discarded
      ? [detail.currentData]
      : []
    : (history.currentData?.pages.flatMap((page) => page.items) ?? []);
  const reached = useCreditDeadline(query, items);
  return (
    <>
      {!id && <Filters kind={kind} apply={setFilters} />}
      {query.error ? (
        <ReadFailure
          error={query.error}
          busy={query.isFetching}
          retry={query.refetch}
        />
      ) : !query.currentData || query.currentData.discarded ? (
        <Skeleton label="Loading records…" />
      ) : (
        <>
          <div className="customer-section-heading">
            {!id && (
              <p role="status">
                {history.currentData.pages[0]?.totalElements ?? 0} records
              </p>
            )}
            <Refresh query={query} label="Refresh records" />
          </div>
          {reached && (
            <p role="status">
              A deadline passed. Use Refresh records to check the bank’s current
              status.
            </p>
          )}
          {!items.length && <p>No records found.</p>}
          {items.map((item) => (
            <Row
              key={item[creditIds[kind]]}
              {...{ kind, item, cardId }}
              detail={!!id}
            />
          ))}
          {history.hasNextPage && (
            <ReadButton
              busy={history.isFetching}
              onClick={history.fetchNextPage}
            >
              Load more
            </ReadButton>
          )}
        </>
      )}
    </>
  );
}
