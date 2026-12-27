import { accountDescription, useHistoryRoute, useList } from "./history-view";
import { useLayoutEffect, useState } from "react";
import { Link, useLocation } from "react-router";
import {
  ArrowLeftRight,
  Copy,
  CreditCard,
  FileText,
  Landmark,
  Wallet,
} from "lucide-react";
import { formatBankDate } from "@/shared/format";
import { businessDay } from "@/shared/http/history-paths";
import {
  accountPath,
  cardIdFromPath,
  debitCardHistoryPath,
  historyAccountPath,
  historyPath,
  statementsPath,
  transactionPath,
} from "@/shared/navigation/customer-paths";
import { Button } from "@/shared/ui/button";
import { StatusBadge, Skeleton } from "@/shared/ui/feedback";
import { Mask, Money, Visibility } from "./account-presentation";
import { readable } from "./labels";
import { useCustomerAccountDetailsQuery } from "./queries";
import {
  useCustomerHistoryInfiniteQuery,
  useCustomerTransactionQuery,
} from "./history-queries";
import {
  BackLink,
  BankTime,
  Filters,
  InvalidPage,
  RecordLink,
  Results,
} from "./history-controls";
import { ReadFailure, Refresh } from "./read-state";
import { useCustomer } from "./workspace-context";

function Participant({ party, detail = false }) {
  if (!party) return null;
  const { accountId, accountHolderName, maskedAccountNumber, ifsc } = party;
  return (
    <>
      {accountHolderName}{" "}
      {maskedAccountNumber && <Mask value={maskedAccountNumber} />}{" "}
      {detail && ifsc && <span>{ifsc}</span>}{" "}
      {detail && accountId && (
        <Link className="customer-link" to={accountPath(accountId)}>
          View your account
        </Link>
      )}
    </>
  );
}
function Effects({ item }) {
  return item.accountEffects.map(({ accountId, direction, amount }) => {
    const debit = direction === "DEBIT";
    const party = debit ? item.sourceAccount : item.destination;
    return (
      <div className="customer-line" key={accountId}>
        <span>
          {debit ? "Outgoing" : "Incoming"}{" "}
          {party?.maskedAccountNumber && (
            <Mask value={party.maskedAccountNumber} />
          )}
        </span>
        <strong>
          <Money value={amount} />
        </strong>
      </div>
    );
  });
}
const between = (item) =>
  item.transferMethod === "OWN_ACCOUNT" || item.accountEffects.length === 2;
function TransactionRow({ item }) {
  const {
    transactionType,
    transactionReference,
    transactionAt,
    accountEffects,
    status,
  } = item;
  const Icon = transactionType.includes("CARD")
    ? CreditCard
    : transactionType.startsWith("LOAN")
      ? Landmark
      : transactionType === "ACCOUNT_INITIAL_FUNDING"
        ? Wallet
        : ArrowLeftRight;
  const party =
    accountEffects[0]?.direction === "CREDIT"
      ? item.sourceAccount
      : item.destination;
  return (
    <li>
      <RecordLink to={transactionPath(transactionReference)}>
        <div className="history-row">
          <span className="customer-icon">
            <Icon size={20} aria-hidden="true" />
          </span>
          <div>
            <strong>{readable(transactionType)}</strong>
            <p>
              {between(item) ? (
                "Between your accounts"
              ) : (
                <Participant party={party} />
              )}
            </p>
            <p className="muted">
              <BankTime value={transactionAt} />
            </p>
            <p className="muted">{transactionReference}</p>
          </div>
          <div className="history-amount">
            <StatusBadge status={status} />
            {accountEffects.length ? (
              <Effects item={item} />
            ) : (
              <strong>
                {status === "FAILED" ? "Requested " : null}
                <Money value={item.amount} />
              </strong>
            )}
          </div>
        </div>
      </RecordLink>
    </li>
  );
}
function GroupedRows({ items }) {
  const groups = new Map();
  for (const item of items) {
    const date = businessDay(item.transactionAt);
    if (!groups.has(date)) groups.set(date, []);
    groups.get(date).push(item);
  }
  return [...groups].map(([day, rows]) => (
    <section key={day} className="customer-panel">
      <h2>{formatBankDate(day)}</h2>
      <ul className="customer-rows">
        {rows.map((item) => (
          <TransactionRow key={item.transactionReference} item={item} />
        ))}
      </ul>
    </section>
  ));
}

export function AccountActivity({ account }) {
  const { userId, historyMemory } = useCustomer();
  const scope = account.accountId;
  const [open, setOpen] = useState(false);
  return (
    <section className="customer-panel">
      <div className="customer-section-heading">
        <h2>Recent account activity</h2>
        <Link className="customer-link" to={historyAccountPath(scope)}>
          View account history
        </Link>
      </div>
      <Button variant="secondary" asChild>
        <Link
          to={statementsPath}
          onClick={(event) => {
            if (
              !event.ctrlKey &&
              !event.metaKey &&
              !event.altKey &&
              !event.shiftKey
            )
              historyMemory.selection.set("account", scope);
          }}
        >
          Statements
        </Link>
      </Button>
      <details
        className="account-preview"
        onToggle={(event) => setOpen(event.currentTarget.open)}
      >
        <summary>Show recent transactions</summary>
        {open && <AccountPreview scope={scope} userId={userId} />}
      </details>
    </section>
  );
}
function AccountPreview({ scope, userId }) {
  const query = useCustomerHistoryInfiniteQuery(
    { userId, scope, filters: {}, preview: true },
    { refetchOnMountOrArgChange: true },
  );
  const items = query.currentData?.pages[0]?.items.slice(0, 5);
  return query.error ? (
    <ReadFailure
      error={query.error}
      retry={query.refetch}
      busy={query.isFetching}
    />
  ) : query.isFetching ? (
    <Skeleton label="Loading activity…" />
  ) : items?.length ? (
    <ul className="customer-rows">
      {items.map((item) => (
        <TransactionRow key={item.transactionReference} item={item} />
      ))}
    </ul>
  ) : (
    <p className="muted">No recent account activity.</p>
  );
}

export function History() {
  const path = useHistoryRoute();
  return path &&
    (path === historyPath ||
      path === historyAccountPath(path.split("/").at(-1))) ? (
    <HistoryPage
      key={path}
      scope={path === historyPath ? undefined : path.split("/").at(-1)}
    />
  ) : (
    <InvalidPage />
  );
}
function HistoryPage({ scope }) {
  const { userId, historyMemory } = useCustomer();
  const account = useCustomerAccountDetailsQuery(
    { userId, accountId: scope },
    { skip: !scope, refetchOnMountOrArgChange: true },
  );
  const [old] = useState(() => (account.isFetching ? null : account.requestId));
  const verified =
    !scope ||
    (account.isSuccess &&
      !account.isFetching &&
      account.requestId !== old &&
      account.currentData?.accountId === scope);
  const list = useList();
  const query = useCustomerHistoryInfiniteQuery(
    { userId, scope, filters: list.filters, version: list.version },
    { skip: !verified, refetchOnMountOrArgChange: true },
  );
  return (
    <div className="customer-page">
      <header>
        {scope && (
          <Link to={accountPath(scope)} className="customer-link">
            ← Back to account
          </Link>
        )}
        <div className="customer-page-header">
          <h1>{scope ? "Account history" : "Transaction history"}</h1>
          <div className="customer-actions">
            <Button asChild variant="secondary">
              <Link
                to={statementsPath}
                onClick={() => {
                  if (scope && verified)
                    historyMemory.selection.set("account", scope);
                }}
              >
                <FileText size={17} aria-hidden="true" />
                Statements
              </Link>
            </Button>
            <Visibility />
            {verified && (
              <Refresh
                label="Refresh history"
                query={{
                  ...query,
                  refetch: () => {
                    list.refresh();
                    if (scope) account.refetch();
                  },
                }}
              />
            )}
          </div>
        </div>
        {scope && verified && <p>{accountDescription(account.currentData)}</p>}
      </header>
      {account.error ? (
        <ReadFailure
          error={account.error}
          busy={account.isFetching}
          retry={account.refetch}
        />
      ) : !verified ? (
        <Skeleton label="Checking account…" />
      ) : (
        <>
          <Filters list={list} scope={scope} />
          <Results query={query} refresh={list.refresh}>
            {(items) => <GroupedRows items={items} />}
          </Results>
        </>
      )}
    </div>
  );
}

function Details({ item }) {
  const [copy, setCopy] = useState("");
  const {
    transactionReference,
    transactionType,
    status,
    transferMethod,
    amount,
    fees,
    transactionAt,
    remark,
    failureReason,
    sourceAccount,
    destination,
    accountEffects,
  } = item;
  return (
    <>
      <section className="customer-panel">
        <div className="customer-section-heading">
          <h2>{readable(transactionType)}</h2>
          <StatusBadge status={status} />
        </div>
        {between(item) && <p>Between your accounts</p>}
        <dl className="customer-facts">
          <dt>Reference</dt>
          <dd>{transactionReference}</dd>
          <dt>Transaction time</dt>
          <dd>
            <BankTime value={transactionAt} />
          </dd>
          {transferMethod && (
            <>
              <dt>Transfer method</dt>
              <dd>{readable(transferMethod)}</dd>
            </>
          )}
          <dt>{status === "FAILED" ? "Requested amount" : "Amount"}</dt>
          <dd>
            <Money value={amount} />
          </dd>
          {status === "SUCCESS" && (
            <>
              <dt>Fees</dt>
              <dd>
                <Money value={fees} />
              </dd>
            </>
          )}
          {remark && (
            <>
              <dt>Remark</dt>
              <dd>{remark}</dd>
            </>
          )}
          {failureReason && (
            <>
              <dt>Reason</dt>
              <dd>{failureReason}</dd>
            </>
          )}
        </dl>
        <div className="customer-actions">
          <Button
            variant="secondary"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(transactionReference);
                setCopy("Reference copied.");
              } catch {
                setCopy("Copy unavailable. Select the reference to copy it.");
              }
            }}
          >
            <Copy size={16} aria-hidden="true" />
            Copy reference
          </Button>
          <p role="status">{copy}</p>
        </div>
      </section>
      {[
        ["Source", sourceAccount],
        ["Destination", destination],
      ].map(
        ([label, party]) =>
          party &&
          Object.keys(party).length > 0 && (
            <section key={label} className="customer-panel">
              <h2>{label}</h2>
              <div>
                <Participant party={party} detail />
              </div>
            </section>
          ),
      )}
      {accountEffects.length > 0 && (
        <section className="customer-panel">
          <h2>Account activity</h2>
          <Effects item={item} />
        </section>
      )}
    </>
  );
}
export function Transaction() {
  const path = useHistoryRoute();
  const { pathname, key } = useLocation();
  const reference = pathname.split("/").at(-1);
  return path && path === transactionPath(reference) ? (
    <TransactionPage key={key} reference={reference} />
  ) : (
    <InvalidPage />
  );
}
function TransactionPage({ reference }) {
  const { userId, historyMemory } = useCustomer();
  const [from] = useState(() => historyMemory.back.get(reference));
  useLayoutEffect(() => {
    if (from && historyMemory.back.get(reference) === from)
      historyMemory.back.delete(reference);
  }, [from, historyMemory, reference]);
  const cardId = cardIdFromPath(from);
  const fromCard = cardId && from === debitCardHistoryPath(cardId);
  const query = useCustomerTransactionQuery(
    { userId, reference },
    { refetchOnMountOrArgChange: true },
  );
  return (
    <div className="customer-page">
      <header>
        {fromCard ? (
          <Link className="customer-link" to={from}>
            ← Back to card transactions
          </Link>
        ) : (
          <BackLink />
        )}
        <div className="customer-page-header">
          <h1>Transaction details</h1>
          <div className="customer-actions">
            <Visibility />
            <Refresh query={query} label="Refresh transaction" />
          </div>
        </div>
      </header>
      {query.error ? (
        <ReadFailure
          error={query.error}
          retry={query.refetch}
          busy={query.isFetching}
        />
      ) : query.isFetching || !query.currentData ? (
        <Skeleton label="Loading transaction…" />
      ) : (
        <Details item={query.currentData} />
      )}
    </div>
  );
}
