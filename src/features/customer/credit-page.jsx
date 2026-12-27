import { useLocation, Link } from "react-router";
import { skipToken } from "@reduxjs/toolkit/query";
import { CreditCard } from "lucide-react";
import {
  creditRoute,
  creditPath,
  creditPagePath,
  cardsPath,
  applicationsPath,
} from "@/shared/navigation/customer-paths";
import { formatBankDate } from "@/shared/format";
import { Button } from "@/shared/ui/button";
import { Skeleton, StatusBadge } from "@/shared/ui/feedback";
import { paise } from "@/shared/http/payment-receipt";
import { useCustomer } from "./workspace-context";
import { Money, Visibility } from "./account-presentation";
import { currentCard } from "./card-contract";
import {
  useCreditReadQuery,
  useCreditHistoryInfiniteQuery,
  useCreditOwnerQuery,
} from "./credit-queries";
import { useCreditActions } from "./credit-hooks";
import { creditAllows } from "./credit-actions";
import { CreditHistory, AccountName } from "./credit-history";
import { Refresh, ReadFailure } from "./read-state";

const creditTitles = {
  applications: "Applications",
  "billing-cycles": "Billing cycles",
  "limit-requests": "Limit requests",
  payments: "Payments",
  transactions: "Purchases",
  rewards: "Rewards",
};
const options = { refetchOnMountOrArgChange: true };
const denied = (query) => [401, 403, 404].includes(query.error?.status);
function Load({ query, children }) {
  if (query.error)
    return (
      <ReadFailure
        error={query.error}
        retry={query.refetch}
        busy={query.isFetching}
      />
    );
  if (!query.currentData || query.currentData.discarded)
    return <Skeleton label="Loading credit card details…" />;
  return children(query.currentData);
}
function CardLabel({ card }) {
  return (
    <div className="customer-section-heading">
      <h3>
        <CreditCard aria-hidden="true" size={22} /> Credit card ending in{" "}
        {card.lastFour}
      </h3>
      <StatusBadge status={card.status} />
    </div>
  );
}
function Collection({ cards, previous }) {
  const rows = cards.filter((card) => currentCard(card.status) !== previous);
  if (!rows.length) return null;
  return (
    <section className="credit-collection">
      <h3>{previous ? "Previous credit cards" : "Current credit cards"}</h3>
      <ul className="debit-card-grid">
        {rows.map((card) => (
          <li key={card.cardId} className="customer-panel debit-grid-item">
            <CardLabel card={card} />
            <p>Expires {formatBankDate(card.expiresAt)}</p>
            <p>
              Available credit <Money value={card.availableCredit} />
            </p>
            <Button asChild variant="secondary">
              <Link
                to={creditPath(card.cardId)}
                aria-label={"View credit card ending in " + card.lastFour}
              >
                View credit card
              </Link>
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
export function CreditOverview() {
  const { userId } = useCustomer();
  const list = useCreditReadQuery({ userId, kind: "cards" }, options);
  const actions = useCreditActions(undefined, denied(list));
  return (
    <section className="credit-collection" aria-label="Credit cards">
      <div className="customer-section-heading">
        <h2>Credit cards</h2>
        <div className="customer-actions">
          <Refresh query={list} label="Refresh credit cards" />
          <Button variant="secondary" asChild>
            <Link to={applicationsPath}>Applications</Link>
          </Button>
          {actions.button("apply", {
            variant: "primary",
            disabled: denied(list),
          })}
        </div>
      </div>
      {actions.notice}
      <Load query={list}>
        {(cards) =>
          cards.length ? (
            <>
              <Visibility />
              <Collection cards={cards} />
              <Collection cards={cards} previous />
            </>
          ) : (
            <p>No credit cards yet.</p>
          )
        }
      </Load>
      {actions.dialog}
    </section>
  );
}
function PaymentPanel({ card, actions }) {
  const { userId } = useCustomer();
  const base = { userId, cardId: card.cardId };
  const cycles = useCreditHistoryInfiniteQuery(
    { ...base, kind: "billing-cycles", filters: {} },
    options,
  );
  const selection = useCreditReadQuery(
    { ...base, kind: "automatic-payment-account" },
    options,
  );
  const closed = card.status === "CLOSED";
  return (
    <section className="customer-panel">
      <h2>Billing and payments</h2>
      <Load query={cycles}>
        {(data) => {
          const rows = data.pages.flatMap((p) => p.items);
          const billed = rows.find((c) => c.statementAmount !== null);
          const open = rows.find((c) => c.status === "OPEN");
          return (
            <dl className="customer-facts credit-facts">
              {open && (
                <>
                  <dt>Unbilled spending</dt>
                  <dd>
                    <Money value={open.spending} />
                  </dd>
                </>
              )}
              {billed && (
                <>
                  <dt>Latest statement</dt>
                  <dd>{formatBankDate(billed.cycleEndDate)}</dd>
                  <dt>Due date</dt>
                  <dd>{formatBankDate(billed.dueDate)}</dd>
                  <dt>Minimum due</dt>
                  <dd>
                    <Money value={billed.minimumDue} />
                  </dd>
                  <dt>Remaining on statement</dt>
                  <dd>
                    <Money value={billed.remainingAmount} />
                  </dd>
                </>
              )}
              {!billed && !cycles.hasNextPage && (
                <>
                  <dt>Statements</dt>
                  <dd>No billed cycles</dd>
                </>
              )}
            </dl>
          );
        }}
      </Load>
      <div className="customer-actions">
        {!closed &&
          actions.button("payments", {
            variant: "primary",
            disabled: !!cycles.error,
          })}
        <Link to={creditPagePath({ ...base, kind: "billing-cycles" })}>
          Billing cycles
        </Link>
        <Link to={creditPagePath({ ...base, kind: "payments" })}>
          Payment history
        </Link>
      </div>
      <h3>Automatic payments</h3>
      <Load query={selection}>
        {(v) => (
          <>
            <p>
              {v.accountId ? (
                <AccountName accountId={v.accountId} />
              ) : (
                "No automatic payment account"
              )}
            </p>
            {!closed && (
              <>
                <p className="muted">
                  The bank attempts the full remaining statement on its due
                  date. Insufficient funds can cause the entire payment to fail.
                </p>
                <div className="customer-actions">
                  {actions.button("autopay", {
                    label: v.accountId ? "Replace account" : "Set account",
                  })}
                  {v.accountId &&
                    actions.button("autopay", {
                      label: "Remove account",
                      remove: true,
                    })}
                </div>
              </>
            )}
          </>
        )}
      </Load>
    </section>
  );
}
function Rewards({ card, actions }) {
  const { userId } = useCustomer();
  const query = useCreditReadQuery(
    { userId, cardId: card.cardId, kind: "rewards" },
    options,
  );
  return (
    <section className="customer-panel">
      <h2>Rewards</h2>
      <Load query={query}>
        {(v) => (
          <>
            <dl className="customer-facts">
              <dt>Available points</dt>
              <dd>{v.availablePoints}</dd>
              <dt>Available value</dt>
              <dd>
                <Money value={v.availableValue} />
              </dd>
            </dl>
            {card.status !== "CLOSED" &&
              actions.button("redeem", { disabled: !v.availablePoints })}
          </>
        )}
      </Load>
    </section>
  );
}
function Detail({ card, actions, query }) {
  const { cardId, status } = card;
  const allowed = (op) => creditAllows(op, card);
  const active = allowed("controls");
  const link = (kind, title) => (
    <Link to={creditPagePath({ kind, cardId })}>{title}</Link>
  );
  return (
    <>
      <section className="customer-panel">
        <CardLabel card={card} />
        <div className="customer-actions">
          <Visibility />
          <Refresh query={query} label="Refresh credit card" />
        </div>
        <dl className="customer-facts credit-facts">
          <dt>Card number</dt>
          <dd>•••• •••• •••• {card.lastFour}</dd>
          <dt>Expires</dt>
          <dd>{formatBankDate(card.expiresAt)}</dd>
          <dt>Available credit</dt>
          <dd>
            <Money value={card.availableCredit} />
          </dd>
        </dl>
        <div className="customer-actions">
          {[
            "activate",
            "block",
            "unblock",
            "setPin",
            "changePin",
            "number-reveal",
            "cvv-reveal",
          ].map(
            (op) => allowed(op) && <span key={op}>{actions.button(op)}</span>,
          )}
        </div>
      </section>
      <section className="customer-panel">
        <h2>Credit and balances</h2>
        <dl className="customer-facts credit-facts">
          <dt>Credit limit</dt>
          <dd>
            <Money value={card.creditLimit} />
          </dd>
          <dt>Total outstanding</dt>
          <dd>
            <Money value={card.outstandingAmount} />
          </dd>
          <dt>Positive credit balance</dt>
          <dd>
            <Money value={card.creditBalance} />
          </dd>
        </dl>
        <div className="customer-actions">
          {active && actions.button("limit-requests")}
          {link("limit-requests", "Limit requests")}
        </div>
      </section>
      <section className="customer-panel">
        <h2>Usage controls</h2>
        <dl className="customer-facts">
          <dt>Online purchases</dt>
          <dd>{card.onlineEnabled ? "On" : "Off"}</dd>
          <dt>International purchases</dt>
          <dd>{card.internationalEnabled ? "On" : "Off"}</dd>
        </dl>
        <div className="customer-actions">
          {active && actions.button("controls")}
          {active && actions.button("purchases")}
          {link("transactions", "Purchase history")}
        </div>
      </section>
      <PaymentPanel {...{ card, actions }} />
      <Rewards {...{ card, actions }} />
      {link("rewards", "Reward history")}
      {status !== "CLOSED" && (
        <section className="customer-panel">
          <h2>Settlement and closure</h2>
          <p>
            Clear debt, eligible rewards and positive credit before closing.
            Closure is permanent.
          </p>
          <div className="customer-actions">
            {paise(card.creditBalance) > 0n &&
              actions.button("settle", {
                disabled: paise(card.outstandingAmount) > 0n,
              })}
            {actions.button("closure")}
          </div>
        </section>
      )}
    </>
  );
}
function CreditContent({ route }) {
  const { userId } = useCustomer();
  const { cardId, kind, id } = route;
  const card = useCreditReadQuery(
    cardId ? { userId, kind: "card", cardId } : skipToken,
    options,
  );
  const owner = useCreditOwnerQuery(
    ["applications", "limit-requests"].includes(kind) ? { userId } : skipToken,
    options,
  );
  const actions = useCreditActions(cardId, denied(card) || denied(owner));
  const title = id
    ? {
        applications: "Credit card application",
        "limit-requests": "Limit request",
        "billing-cycles": "Billing cycle",
      }[kind]
    : (creditTitles[kind] ?? "Credit card");
  const back = id
    ? creditPagePath({ kind, cardId })
    : cardId
      ? creditPath(cardId)
      : cardsPath;
  return (
    <div className="customer-page credit-page">
      <Link className="customer-link" to={back}>
        ← Back to {id ? creditTitles[kind] : cardId ? "credit card" : "Cards"}
      </Link>
      <header className="customer-page-header">
        <h1>{title}</h1>
        {kind !== "card" && <Visibility />}
        {kind === "applications" &&
          !id &&
          actions.button("apply", {
            disabled: !owner.currentData || !!owner.error,
          })}
      </header>
      {actions.notice}
      {kind === "applications" ? (
        <Load query={owner}>
          {(customerId) => <CreditHistory {...{ route, customerId }} />}
        </Load>
      ) : (
        <Load query={card}>
          {(value) =>
            kind === "card" ? (
              <Detail card={value} actions={actions} query={card} />
            ) : (
              <>
                <CardLabel card={value} />
                {kind === "rewards" && (
                  <Rewards card={value} actions={actions} />
                )}
                {kind === "payments" &&
                  creditAllows("payments", value) &&
                  actions.button("payments")}
                {kind === "limit-requests" &&
                  creditAllows("limit-requests", value) &&
                  actions.button("limit-requests")}
                {kind === "limit-requests" ? (
                  <Load query={owner}>
                    {(customerId) => (
                      <CreditHistory {...{ route, customerId }} />
                    )}
                  </Load>
                ) : (
                  <CreditHistory route={route} />
                )}
              </>
            )
          }
        </Load>
      )}
      {actions.dialog}
    </div>
  );
}
export function Credit() {
  const { pathname, search, hash } = useLocation();
  const route = creditRoute(pathname);
  if (!route || search || hash)
    return (
      <section className="customer-panel">
        <h1>Card unavailable</h1>
        <Link to={cardsPath}>Back to Cards</Link>
      </section>
    );
  return <CreditContent key={pathname} route={route} />;
}
