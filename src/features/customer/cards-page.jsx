import { useCallback, useEffect, useRef, useState } from "react";
import { useSelector, useStore } from "react-redux";
import { Link, useLocation } from "react-router";
import { skipToken } from "@reduxjs/toolkit/query";
import { CreditOverview } from "./credit-page";
import { Cpu } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Skeleton, StatePanel, StatusBadge } from "@/shared/ui/feedback";
import { formatBankDate } from "@/shared/format";
import { instantMs } from "@/shared/http/history-paths";
import {
  cardsPath,
  cardIdFromPath,
  debitCardPath,
  debitCardHistoryPath,
} from "@/shared/navigation/customer-paths";
import { useClock } from "@/shared/verification/clock";
import { limitFields } from "@/shared/http/card-paths";
import { Mask, Money, Visibility } from "./account-presentation";
import {
  CardAcknowledgment,
  CardOperation,
  ReceiptLink,
} from "./card-operation";
import {
  activeAccount,
  cardAllows,
  readCardEvidence,
  supportedCardAccount,
} from "./card-actions";
import { currentCard, limitLabels } from "./card-contract";
import {
  useCardReceipt,
  useCardRecord,
  useCardScope,
  useForgetDeniedCard,
} from "./card-hooks";
import {
  useCustomerCardsQuery,
  useCustomerCardLimitsInfiniteQuery,
} from "./card-queries";
import { accountLabel } from "./labels";
import {
  isTransient,
  useCustomerAccountsInfiniteQuery,
  useCustomerAccountDetailsQuery,
} from "./queries";
import { bankNow } from "./history-queries";
import { ReadButton, Refresh } from "./read-state";
import { useCustomer } from "./workspace-context";

const queryOptions = { refetchOnMountOrArgChange: true };
const expiryFormat = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  month: "2-digit",
  year: "2-digit",
});
const oldStatus = ["ACTIVE", "BLOCKED", "EXPIRED", "PERMANENTLY_UNUSABLE"];

function MaskedCard({ card }) {
  const expiry = expiryFormat.formatToParts(new Date(card.expiresAt));
  const label = [
    expiry.find(({ type }) => type === "month").value,
    expiry.find(({ type }) => type === "year").value,
  ].join("/");
  return (
    <div className="apex-debit" aria-label="Apex Bank debit card">
      <div className="apex-debit-top">
        <strong>Apex Bank</strong>
        <span>Debit</span>
      </div>
      <Cpu aria-hidden="true" size={28} />
      <p className="apex-debit-number">
        <span className="sr-only">Card ending in {card.lastFour}</span>
        <span aria-hidden="true">•••• •••• •••• {card.lastFour}</span>
      </p>
      <div className="apex-debit-expiry">
        Expires <time dateTime={card.expiresAt}>{label}</time>
      </div>
    </div>
  );
}

export function CardReadError({ query, label, retry }) {
  return (
    <StatePanel
      error
      heading={label + " unavailable"}
      action={
        <ReadButton
          onClick={retry ?? query.refetch}
          busy={query.isFetching}
          retryAt={query.error?.retryAt}
        >
          Try again
        </ReadButton>
      }
    >
      <p role="alert">
        {query.error?.message ??
          "The latest bank details could not be confirmed."}
      </p>
    </StatePanel>
  );
}

export function CardBack() {
  return (
    <Link className="customer-link" to={cardsPath}>
      <span aria-hidden="true">←&nbsp;</span>Back to Cards
    </Link>
  );
}

function CardCollection({ cards, accounts, previous }) {
  if (!cards.length) return null;
  return (
    <section aria-label={previous ? "Previous cards" : "Current cards"}>
      <h2>{previous ? "Previous cards" : "Current cards"}</h2>
      <ul className="debit-card-grid">
        {cards.map((card) => {
          const account = accounts.get(card.accountId);
          return (
            <li key={card.cardId} className="customer-panel debit-grid-item">
              <MaskedCard card={card} />
              <div className="customer-section-heading">
                <h3>Debit card ending in {card.lastFour}</h3>
                <StatusBadge status={card.status} />
              </div>
              {account && (
                <p>
                  {accountLabel(account.accountType)}{" "}
                  <Mask value={account.maskedAccountNumber} />
                </p>
              )}
              <Button asChild variant="secondary">
                <Link
                  to={debitCardPath(card.cardId)}
                  aria-label={"View card ending in " + card.lastFour}
                >
                  View card
                </Link>
              </Button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
function IssueChoice({ list, account, onIssue, onCheck, onSelect, checking }) {
  const record = useCardRecord(account.accountId);
  const card = list?.find(
    (item) => item.accountId === account.accountId && currentCard(item.status),
  );
  return (
    <li className="customer-line">
      <div>
        <strong>
          {accountLabel(account.accountType)}{" "}
          <Mask value={account.maskedAccountNumber} />
        </strong>
        <p>
          <StatusBadge status={account.status} />
        </p>
      </div>
      {list &&
        (record?.stage === "unknown" ? (
          <Button
            variant="secondary"
            onClick={(event) => onCheck(event, account, record)}
          >
            Check bank status
          </Button>
        ) : card ? (
          <Link to={debitCardPath(card.cardId)}>View current card</Link>
        ) : (
          supportedCardAccount(account) &&
          ["ACTIVE", "SUSPENDED"].includes(account.status) && (
            <Button
              variant="secondary"
              disabled={checking || record?.stage === "sending"}
              onClick={(event) => {
                onSelect(account.accountId);
                onIssue(event, account);
              }}
            >
              {account.status === "SUSPENDED"
                ? "Check eligibility"
                : "Review request"}
            </Button>
          )
        ))}
    </li>
  );
}
function CardsOverview() {
  const { userId, historyMemory } = useCustomer();
  const store = useStore();
  const cards = useCustomerCardsQuery({ userId }, queryOptions);
  const accounts = useCustomerAccountsInfiniteQuery({ userId }, queryOptions);
  const [choosing, setChoosing] = useState(false);
  const [selection, setSelection] = useState(() =>
    historyMemory.selection.get("card-account"),
  );
  const issueRecord = useCardRecord(selection);
  useForgetDeniedCard(selection, cards.error?.status);
  const [action, setAction] = useState(null);
  const [check, setCheck] = useState(null);
  const checking = useRef(null);
  useEffect(() => () => checking.current?.abort(), []);
  const trigger = useRef(null);
  const close = useCallback(() => setAction(null), []);
  const list =
    !cards.error && Array.isArray(cards.currentData) ? cards.currentData : null;
  const accountItems = accounts.error
    ? []
    : (accounts.currentData?.pages.flatMap((page) => page.items) ?? []);
  const indexed = new Map(accountItems.map((item) => [item.accountId, item]));
  const selected = action && indexed.get(action.account.accountId);
  const current = list?.filter((item) => currentCard(item.status)) ?? [];
  const previous = list?.filter((item) => !currentCard(item.status)) ?? [];
  async function open(event, account, recovery) {
    if (checking.current) return;
    trigger.current = event.currentTarget;
    setCheck(null);
    if (recovery || account.status !== "SUSPENDED") {
      setAction({ account, recovery });
      return;
    }
    const controller = new AbortController();
    checking.current = controller;
    setCheck({ busy: true });
    const evidence = await readCardEvidence(
      store,
      { operation: "issue", userId, accountId: account.accountId },
      controller.signal,
    );
    if (controller.signal.aborted) return;
    checking.current = null;
    if (
      evidence &&
      cardAllows("issue", null, evidence.account, evidence.list)
    ) {
      setCheck(null);
      setAction({ account: evidence.account });
    } else {
      setCheck({ busy: false });
    }
  }
  return (
    <div className="customer-page">
      <header className="customer-page-header">
        <h1>Cards</h1>
        <div className="customer-actions">
          <Refresh query={cards} label="Refresh Cards" />
          <Button
            disabled={!list || cards.isFetching}
            aria-expanded={choosing}
            onClick={() => setChoosing((shown) => !shown)}
          >
            {choosing ? "Hide account choices" : "Request debit card"}
          </Button>
        </div>
      </header>
      <CreditOverview />
      <h2>Debit cards</h2>
      {cards.error ? (
        <CardReadError query={cards} label="Cards" />
      ) : !list ? (
        <Skeleton label="Loading debit cards…" />
      ) : (
        <>
          {list.length === 0 && (
            <StatePanel heading="No debit cards">
              Choose Request debit card to review your eligible accounts.
            </StatePanel>
          )}
          <CardCollection cards={current} accounts={indexed} />
          <CardCollection cards={previous} accounts={indexed} previous />
        </>
      )}
      {![401, 403, 404].includes(cards.error?.status) && (
        <CardAcknowledgment record={issueRecord} />
      )}
      {choosing && (
        <section className="customer-panel">
          <div className="customer-section-heading">
            <h2>Choose a linked account</h2>
            <Refresh query={accounts} label="Refresh account choices" />
          </div>
          {accounts.error ? (
            <CardReadError query={accounts} label="Account choices" />
          ) : !accounts.currentData ? (
            <Skeleton label="Loading account choices…" />
          ) : !accountItems.length ? (
            <p>No owned accounts are available.</p>
          ) : (
            <ul className="customer-rows">
              {accountItems.map((account) => (
                <IssueChoice
                  key={account.accountId}
                  {...{ account }}
                  list={list}
                  checking={check?.busy}
                  onSelect={(id) => {
                    historyMemory.selection.set("card-account", id);
                    setSelection(id);
                  }}
                  onIssue={open}
                  onCheck={open}
                />
              ))}
            </ul>
          )}
          {check && (
            <p role={check.busy ? "status" : "alert"}>
              {check.busy
                ? "Checking account eligibility…"
                : "The bank details do not confirm eligibility for this account. Check again or choose another account."}
            </p>
          )}
          {selection &&
            !indexed.has(selection) &&
            !accounts.isFetching &&
            !accounts.error && (
              <p role="status">
                The previous account choice is unavailable. Choose another
                account.
              </p>
            )}
          {accounts.hasNextPage && (
            <ReadButton
              busy={accounts.isFetching}
              retryAt={accounts.error?.retryAt}
              onClick={accounts.fetchNextPage}
            >
              Load more accounts
            </ReadButton>
          )}
        </section>
      )}
      {action && (
        <CardOperation
          mode="issue"
          account={action.account}
          onClose={close}
          returnsFocus={trigger}
          eligible={Boolean(
            selected &&
            list &&
            (action.recovery ||
              (issueRecord?.stage === "unknown" &&
                issueRecord.intent.accountId === selected.accountId) ||
              cardAllows("issue", null, action.account, list)),
          )}
          recovery={action.recovery}
        />
      )}
    </div>
  );
}

export function Cards() {
  const { pathname, search, hash } = useLocation();
  return pathname === cardsPath && !search && !hash ? (
    <CardsOverview />
  ) : (
    <InvalidCardRoute />
  );
}
export function InvalidCardRoute() {
  return (
    <div className="customer-page">
      <CardBack />
      <h1>Card unavailable</h1>
      <p>Choose a card from Cards.</p>
    </div>
  );
}

function PendingLimits({ card }) {
  const { userId } = useCustomer();
  const query = useCustomerCardLimitsInfiniteQuery({ userId }, queryOptions);
  const pages =
    query.error && !isTransient(query.error.status)
      ? []
      : (query.currentData?.pages ?? []);
  const scopedItems = pages
    .flatMap((page) => page.items)
    .filter((item) => item.cardId === card.cardId);
  const maskMismatch = scopedItems.some(
    ({ maskedHint }) => maskedHint !== card.maskedCardNumber,
  );
  const items = maskMismatch ? [] : scopedItems;
  const remaining = pages.length
    ? pages[0].totalElements -
      pages.reduce((count, page) => count + page.items.length, 0)
    : 0;
  return (
    <section className="customer-panel">
      <div className="customer-section-heading">
        <h2>Pending limit requests</h2>
        <Refresh query={query} label="Refresh pending limit requests" />
      </div>
      {query.error && (
        <CardReadError
          query={query}
          label="Pending limit requests"
          retry={
            query.isFetchNextPageError && pages.length
              ? query.fetchNextPage
              : query.refetch
          }
        />
      )}
      {!query.error && !pages.length && (
        <Skeleton label="Loading pending requests…" />
      )}
      {items.length > 0 && (
        <ul className="customer-rows">
          {items.map((item) => (
            <li key={item.requestId}>
              <strong>Awaiting manager review</strong>
              <p>
                <Mask value={item.maskedHint} /> · Submitted{" "}
                {formatBankDate(item.createdAt)} IST
              </p>
              <p>Valid until {formatBankDate(item.validTill)} IST</p>
              <p className="card-reference">
                Request reference {item.requestId}
              </p>
            </li>
          ))}
        </ul>
      )}
      {maskMismatch && !query.error && (
        <CardReadError query={query} label="Pending limit requests" />
      )}
      {pages.length > 0 && !query.error && !items.length && !maskMismatch && (
        <p>
          {remaining > 0
            ? "No matching requests on the pages loaded."
            : "No pending requests for this card."}
        </p>
      )}
      {query.hasNextPage && !maskMismatch && !query.isFetchNextPageError && (
        <>
          <p>
            {remaining} pending debit-card{" "}
            {remaining === 1 ? "request" : "requests"} across your cards still
            to check.
          </p>
          <ReadButton busy={query.isFetching} onClick={query.fetchNextPage}>
            Load more pending requests
          </ReadButton>
        </>
      )}
      {pages.at(-1)?.page === 1000 && pages.at(-1).totalPages > 1001 && (
        <p>
          Additional requests are outside the page range the bank makes
          available.
        </p>
      )}
    </section>
  );
}

function Spending({ card, allow, open }) {
  const { monthlyUsage } = card;
  return (
    <section className="customer-panel">
      <h2>Spending limits</h2>
      <ul className="customer-rows">
        {Object.entries(limitFields).map(([type, field]) => (
          <li key={type} className="customer-line">
            <div>
              <strong>{limitLabels[type]}</strong>
              <p>
                <Money value={card[field]} />
              </p>
            </div>
            {allow && (
              <Button
                variant="secondary"
                aria-label={"Request change to " + limitLabels[type]}
                onClick={(event) => open(event, "limit-requests", type)}
              >
                Request change
              </Button>
            )}
          </li>
        ))}
      </ul>
      <h3>Account-wide usage for {monthlyUsage.month}</h3>
      <p className="muted">
        Includes purchases on previous cards linked to this account.
      </p>
      <dl className="customer-facts">
        {["domestic", "international"].map((type) => (
          <div className="card-fact-pair" key={type}>
            <dt>
              {type === "domestic" ? "Domestic used" : "International used"}
            </dt>
            <dd>
              <Money value={monthlyUsage[type].used} />
            </dd>
            {monthlyUsage[type].remainingLimit !== undefined && (
              <>
                <dt>
                  {type === "domestic"
                    ? "Domestic monthly remaining"
                    : "International monthly remaining"}
                </dt>
                <dd>
                  <Money value={monthlyUsage[type].remainingLimit} />
                </dd>
              </>
            )}
          </div>
        ))}
      </dl>
    </section>
  );
}

export function PurchaseFacts({ item }) {
  const { revealed } = useCustomer();
  return (
    <dl className="customer-facts">
      <dt>Base amount</dt>
      <dd>
        <Money value={item.amount} />
      </dd>
      <dt>Fee</dt>
      <dd>
        <Money value={item.feeAmount} />
      </dd>
      <dt>Applied fee rate</dt>
      <dd>{revealed ? item.appliedFeeRate + "%" : "Rate hidden"}</dd>
      <dt>Total debit</dt>
      <dd>
        <Money value={item.totalDebit} />
      </dd>
      {item.balanceAfter !== undefined && (
        <>
          <dt>Balance after purchase</dt>
          <dd>
            <Money value={item.balanceAfter} />
          </dd>
        </>
      )}
    </dl>
  );
}
function PurchaseReceipt({ record }) {
  const [notice, setNotice] = useState("");
  if (record?.stage !== "confirmed" || record.intent.operation !== "purchases")
    return null;
  const item = record.result;
  return (
    <section className="customer-panel">
      <h2>Purchase receipt</h2>
      <p role="status">The bank posted this simulated purchase.</p>
      <p>
        {item.merchantName} · {item.merchantCategory}
      </p>
      <p>
        {item.isInternational ? "International" : "Domestic"} ·{" "}
        {item.onlinePurchase ? "Online" : "In person"}
      </p>
      <p>
        {formatBankDate(item.transactionAt, { seconds: true })} IST · Card
        ending in {record.intent.lastFour}
        {record.intent.accountTail &&
          " · Linked account ending in " + record.intent.accountTail}
      </p>
      <PurchaseFacts item={item} />
      <p className="card-reference">{item.transactionReference}</p>
      <div className="customer-actions">
        <Button
          variant="secondary"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(item.transactionReference);
              setNotice("Reference copied.");
            } catch {
              setNotice("Couldn’t copy the reference.");
            }
          }}
        >
          Copy reference
        </Button>
        <ReceiptLink reference={item.transactionReference} />
      </div>
      <p role="status">{notice}</p>
    </section>
  );
}
function DetailPage({ cardId }) {
  const { userId } = useCustomer();
  const { card, query } = useCardScope(cardId);
  const listQuery = useCustomerCardsQuery({ userId }, queryOptions);
  const accountQuery = useCustomerAccountDetailsQuery(
    card ? { userId, accountId: card.accountId } : skipToken,
    queryOptions,
  );
  const account =
    !accountQuery.error &&
    accountQuery.currentData?.accountId === card?.accountId
      ? accountQuery.currentData
      : null;
  const list =
    !listQuery.error && Array.isArray(listQuery.currentData)
      ? listQuery.currentData
      : null;
  const record = useCardRecord(cardId);
  const receipt = useCardReceipt(cardId);
  const [action, setAction] = useState(null);
  const close = useCallback(() => setAction(null), []);
  const trigger = useRef(null);
  const refresh = useRef(null);
  const revision = useSelector((state) => state.auth.revision);
  const duration = card ? instantMs(card.expiresAt) - card.clock.server : 0;
  const clock = useClock(
    card ? card.clock.mono + duration : 0,
    card ? card.clock.wall + duration : 0,
    1000,
  );
  const elapsed =
    card && instantMs(card.expiresAt) <= bankNow(card.clock, clock);
  useEffect(() => {
    if (
      elapsed &&
      currentCard(card.status) &&
      !query.isFetching &&
      refresh.current !== card.expiresAt
    ) {
      refresh.current = card.expiresAt;
      void query.refetch();
    }
  }, [card, elapsed, query]);
  function open(event, mode, limitType) {
    trigger.current = event.currentTarget;
    setAction({
      mode,
      limitType,
      revision,
      card,
      recovery: unresolved ? record : undefined,
    });
  }
  const allows = (operation, body) =>
    Boolean(
      card &&
      (!elapsed || operation === "replacement") &&
      cardAllows(operation, card, account, list, body),
    );
  const busy = record?.stage === "sending";
  const unresolved = record?.stage === "unknown";
  const canStart = !query.isFetching && !busy && !unresolved;
  const accountBusy = accountQuery.isFetching;
  const refreshEligibility = () => {
    void query.refetch();
    void accountQuery.refetch();
  };
  function button(mode, label, permitted) {
    return (
      permitted && (
        <Button
          variant="secondary"
          disabled={
            !canStart || (accountBusy && !["block", "lost"].includes(mode))
          }
          onClick={(event) => open(event, mode)}
        >
          {label}
        </Button>
      )
    );
  }
  const routeOwns = Boolean(action);
  const eligibilityOperation = action?.mode === "lost" ? "block" : action?.mode;
  const eligible = Boolean(
    card &&
    action &&
    action.revision === revision &&
    (action.recovery ||
      (unresolved && record.intent.operation === eligibilityOperation) ||
      allows(
        eligibilityOperation,
        action.mode === "lost" ? { reason: "LOST" } : undefined,
      )),
  );
  const safeResult = ![401, 403, 404].includes(query.error?.status);
  return (
    <div className="customer-page">
      <header>
        <CardBack />
        <div className="customer-page-header">
          <h1>Debit card</h1>
          <div className="customer-actions">
            <Visibility />
            <Refresh query={query} label="Refresh card details" />
          </div>
        </div>
      </header>
      {query.error ? (
        <CardReadError query={query} label="Card details" />
      ) : !card ? (
        <Skeleton label="Loading card details…" />
      ) : (
        <>
          <div className="customer-columns">
            <section className="customer-panel debit-grid-item">
              <h2>Card ending in {card.lastFour}</h2>
              <MaskedCard card={card} />
              <StatusBadge status={card.status} />
              {elapsed && currentCard(card.status) && (
                <p role="status">
                  The card reached its expiry time. Refresh to confirm its
                  current status.
                </p>
              )}
              <div className="customer-actions">
                <Button asChild variant="secondary">
                  <Link to={debitCardHistoryPath(cardId)}>
                    View transactions
                  </Link>
                </Button>
                {button("activate", "Activate card", allows("activate"))}
                {button("replacement", "Replace card", allows("replacement"))}
              </div>
              {oldStatus.includes(card.status) && listQuery.error && (
                <CardReadError
                  query={listQuery}
                  label="Replacement eligibility"
                />
              )}
            </section>
            <section className="customer-panel">
              <div className="customer-section-heading">
                <h2>Linked account</h2>
                {account?.status === "SUSPENDED" ? (
                  <ReadButton
                    onClick={refreshEligibility}
                    busy={accountBusy || query.isFetching}
                  >
                    Check card eligibility
                  </ReadButton>
                ) : (
                  !accountQuery.isUninitialized && (
                    <Refresh
                      query={accountQuery}
                      label="Refresh linked account"
                    />
                  )
                )}
              </div>
              {accountQuery.error ? (
                <p role="alert">Linked account information is unavailable.</p>
              ) : account ? (
                <>
                  <p>
                    {accountLabel(account.accountType)}{" "}
                    <Mask value={account.maskedAccountNumber} />
                  </p>
                  <p>
                    <StatusBadge status={account.status} />
                  </p>
                  {account.status === "SUSPENDED" && (
                    <p role="status">
                      {activeAccount(account)
                        ? "The suspension deadline has passed. The bank will check eligibility when you submit."
                        : "Check card eligibility to refresh the account and card after the suspension deadline."}
                    </p>
                  )}
                  <p>
                    Stored balance <Money value={account.balance} />
                  </p>
                </>
              ) : (
                <Skeleton label="Loading linked account…" />
              )}
            </section>
          </div>
          <section className="customer-panel">
            <h2>Security</h2>
            <div className="customer-actions">
              {button("block", "Block card temporarily", allows("block"))}
              {button(
                "lost",
                "Report lost or stolen",
                allows("block", { reason: "LOST" }),
              )}
              {button("unblock", "Unblock card", allows("unblock"))}
              {button("pin", "Manage PIN", allows("pin"))}
            </div>
            <div className="customer-actions">
              {button(
                "number-reveal",
                "Reveal card number",
                allows("number-reveal"),
              )}
              {button("cvv-reveal", "Reveal CVV", allows("cvv-reveal"))}
            </div>
            {card.status === "ACTIVE" && !allows("number-reveal") && (
              <p className="muted">
                Full card number disclosure is unavailable.
              </p>
            )}
            {card.status === "ACTIVE" && !allows("cvv-reveal") && (
              <p className="muted">CVV disclosure is unavailable.</p>
            )}
          </section>
          <section
            className="customer-panel"
            id="card-usage-controls"
            tabIndex={-1}
          >
            <h2>Usage controls</h2>
            <dl className="customer-facts">
              <dt>Online purchases</dt>
              <dd>{card.onlineEnabled ? "On" : "Off"}</dd>
              <dt>International purchases</dt>
              <dd>{card.internationalEnabled ? "On" : "Off"}</dd>
            </dl>
            <div className="customer-actions">
              {button("controls", "Edit usage controls", allows("controls"))}
              {button("purchases", "Simulate purchase", allows("purchases"))}
            </div>
          </section>
          <Spending
            card={card}
            allow={canStart && !accountBusy && allows("limit-requests")}
            open={open}
          />
          <PendingLimits card={card} />
        </>
      )}
      {safeResult && (
        <>
          <CardAcknowledgment record={record} />
          <PurchaseReceipt record={receipt} />
        </>
      )}
      {safeResult && unresolved && (
        <section className="customer-panel">
          <h2>Result not confirmed</h2>
          <p>
            Check your bank records before attempting another action on this
            card.
          </p>
          <Button
            disabled={!card || busy}
            onClick={(event) => open(event, record.intent.operation)}
          >
            Check bank status
          </Button>
        </section>
      )}
      {routeOwns && (
        <CardOperation
          mode={action.mode}
          card={card ?? action.card}
          account={account}
          onClose={close}
          returnsFocus={trigger}
          limitType={action.limitType}
          eligible={eligible}
          recovery={action.recovery}
        />
      )}
    </div>
  );
}

export function DebitCard() {
  const { pathname, search, hash } = useLocation();
  const cardId = cardIdFromPath(pathname);
  return cardId && pathname === debitCardPath(cardId) && !search && !hash ? (
    <DetailPage key={cardId} cardId={cardId} />
  ) : (
    <InvalidCardRoute />
  );
}
