import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Link, useLocation } from "react-router";
import { Button } from "@/shared/ui/button";
import { Field, Input } from "@/shared/ui/form";
import { Skeleton } from "@/shared/ui/feedback";
import { formatBankDate } from "@/shared/format";
import { businessDay, directions, outcomes } from "@/shared/http/history-paths";
import { cardHistoryFilters } from "@/shared/http/card-paths";
import {
  cardIdFromPath,
  debitCardPath,
  debitCardHistoryPath,
  transactionPath,
} from "@/shared/navigation/customer-paths";
import { Visibility } from "./account-presentation";
import {
  CardBack,
  CardReadError,
  InvalidCardRoute,
  PurchaseFacts,
} from "./cards-page";
import { useCustomerCardTransactionsInfiniteQuery } from "./card-queries";
import { isTransient } from "./queries";
import { readable } from "./labels";
import { ReadButton } from "./read-state";
import { useCustomer } from "./workspace-context";
import { useCardScope } from "./card-hooks";

const unmodified = (event) =>
  event.button === 0 &&
  !event.ctrlKey &&
  !event.metaKey &&
  !event.altKey &&
  !event.shiftKey;

function Filters({ filters, apply }) {
  const [error, setError] = useState("");
  return (
    <form
      className="customer-panel"
      onSubmit={(event) => {
        event.preventDefault();
        const next = Object.fromEntries(
          [...new FormData(event.currentTarget)].filter(([, value]) => value),
        );
        if (
          !cardHistoryFilters.safeParse({ ...next, page: 0, pageSize: 20 })
            .success
        ) {
          setError(
            "Choose valid dates and ensure the start date is on or before the end date.",
          );
          return;
        }
        setError("");
        apply(next);
      }}
    >
      <div className="customer-actions card-filter-fields">
        <Field label="From date (IST)">
          <Input type="date" name="from" defaultValue={filters.from} />
        </Field>
        <Field label="To date (IST)">
          <Input type="date" name="to" defaultValue={filters.to} />
        </Field>
        <Field label="Direction">
          <select
            className="input"
            name="direction"
            defaultValue={filters.direction ?? ""}
          >
            <option value="">All directions</option>
            {directions.map((value) => (
              <option key={value} value={value}>
                {readable(value)}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Status">
          <select
            className="input"
            name="status"
            defaultValue={filters.status ?? ""}
          >
            <option value="">All statuses</option>
            {outcomes.map((value) => (
              <option key={value} value={value}>
                {readable(value)}
              </option>
            ))}
          </select>
        </Field>
      </div>
      {error && (
        <p role="alert" className="feedback-error">
          {error}
        </p>
      )}
      <div className="customer-actions">
        <Button type="submit">Apply filters</Button>
        <Button
          variant="secondary"
          type="reset"
          onClick={(event) => {
            event.preventDefault();
            setError("");
            apply({});
          }}
        >
          Reset filters
        </Button>
      </div>
    </form>
  );
}

function groupByBankDay(items) {
  const groups = [];
  for (const item of items) {
    const day = businessDay(item.transactionAt);
    if (groups.at(-1)?.day === day) groups.at(-1).items.push(item);
    else groups.push({ day, items: [item] });
  }
  return groups;
}
function HistoryResults({ card, filters, nonce, onRefresh, scrollTarget }) {
  const { userId, historyMemory } = useCustomer();
  const cardId = card.cardId;
  const query = useCustomerCardTransactionsInfiniteQuery(
    { userId, cardId, filters, nonce },
    { refetchOnMountOrArgChange: true },
  );
  const sentinel = useRef(null);
  const flight = useRef(false);
  const scrollKey = "card-scroll/" + cardId;
  const pages =
    query.error &&
    (!query.isFetchNextPageError || !isTransient(query.error.status))
      ? []
      : (query.currentData?.pages ?? []);
  const lastPage = pages.at(-1)?.page;
  const more = lastPage !== undefined && query.hasNextPage;
  const canLoad = more && !query.isFetching && !query.error;
  const items = pages.flatMap((page) => page.items);
  const { fetchNextPage } = query;
  const next = useCallback(() => {
    if (flight.current || !canLoad) return;
    flight.current = true;
    void fetchNextPage().finally(() => {
      flight.current = false;
    });
  }, [canLoad, fetchNextPage]);
  const pageByReference = new Map(
    pages.flatMap(({ page, items }) =>
      items.map(({ transactionReference }) => [transactionReference, page]),
    ),
  );
  useLayoutEffect(() => {
    if (
      !scrollTarget ||
      historyMemory.selection.get(scrollKey) !== scrollTarget ||
      query.isFetching ||
      (lastPage === undefined && !query.error)
    )
      return;
    const target = document.getElementById(
      "card-purchase-" + scrollTarget.reference,
    );
    if (target) target.scrollIntoView({ block: "nearest" });
    if (
      target ||
      (query.error && lastPage === undefined) ||
      !more ||
      lastPage >= scrollTarget.page
    )
      historyMemory.selection.delete(scrollKey);
    else next();
  }, [
    historyMemory,
    more,
    next,
    lastPage,
    query.error,
    query.isFetching,
    scrollKey,
    scrollTarget,
  ]);

  useEffect(() => {
    if (!canLoad || !sentinel.current || !window.IntersectionObserver) return;
    let attached = true;
    const observer = new IntersectionObserver((entries) => {
      if (attached && entries.some(({ isIntersecting }) => isIntersecting))
        next();
    });
    observer.observe(sentinel.current);
    return () => {
      attached = false;
      observer.disconnect();
    };
  }, [canLoad, next]);
  return (
    <section aria-label="Debit card purchases" className="customer-page">
      <div className="customer-actions">
        <ReadButton
          onClick={onRefresh}
          busy={query.isFetching}
          retryAt={query.error?.retryAt}
          label="Refresh card transactions"
        >
          Refresh
        </ReadButton>
      </div>
      {query.error && (
        <CardReadError
          query={query}
          label={
            query.isFetchNextPageError ? "More purchases" : "Card transactions"
          }
          retry={
            query.isFetchNextPageError && pages.length
              ? query.fetchNextPage
              : onRefresh
          }
        />
      )}
      {!query.error && !pages.length && (
        <Skeleton label="Loading card transactions…" />
      )}
      {pages.length > 0 && items.length === 0 && !query.error && (
        <p>No posted purchases match these filters.</p>
      )}
      {groupByBankDay(items).map(({ day, items }) => (
        <section className="customer-panel" key={day}>
          <h2>
            <time dateTime={day}>{day}</time>
          </h2>
          <ul className="customer-rows">
            {items.map((item) => (
              <li
                id={"card-purchase-" + item.transactionReference}
                key={item.transactionReference}
              >
                <h3>{item.merchantName}</h3>
                <p>
                  {item.merchantCategory} ·{" "}
                  {item.isInternational ? "International" : "Domestic"} ·{" "}
                  {item.onlinePurchase ? "Online" : "In person"}
                </p>
                <p>
                  {formatBankDate(item.transactionAt, { seconds: true })} IST
                </p>
                <PurchaseFacts item={item} />
                <Link
                  to={transactionPath(item.transactionReference)}
                  onClick={(event) => {
                    if (!unmodified(event)) return;
                    historyMemory.back.set(
                      item.transactionReference,
                      debitCardHistoryPath(cardId),
                    );
                    historyMemory.selection.set("card-scroll/" + cardId, {
                      reference: item.transactionReference,
                      page: pageByReference.get(item.transactionReference),
                    });
                  }}
                >
                  View transaction{" "}
                  <span className="card-reference">
                    {item.transactionReference}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {more && !query.error && (
        <div ref={sentinel} className="customer-actions">
          <ReadButton onClick={next} busy={!canLoad}>
            Load more purchases
          </ReadButton>
        </div>
      )}
      {items.length > 0 && !more && !query.error && (
        <p>All matching purchases loaded.</p>
      )}
    </section>
  );
}

function CardHistoryPage({ cardId }) {
  const { historyMemory } = useCustomer();
  const memoryKey = "card-filters/" + cardId;
  const [filters, setFilters] = useState(
    () => historyMemory.selection.get(memoryKey) ?? {},
  );
  const [scrollTarget] = useState(() =>
    historyMemory.selection.get("card-scroll/" + cardId),
  );
  const [nonce, setNonce] = useState(0);
  const { card, query } = useCardScope(cardId);
  return (
    <div className="customer-page">
      <header>
        <CardBack />
        <div className="customer-page-header">
          <h1>Card transactions</h1>
          <Visibility />
        </div>
        <Link className="customer-link" to={debitCardPath(cardId)}>
          Back to debit card
        </Link>
      </header>
      {query.error ? (
        <CardReadError query={query} label="Card details" />
      ) : !card || query.isFetching ? (
        <Skeleton label="Checking card access…" />
      ) : (
        <>
          <p>Debit card ending in {card.lastFour}</p>
          <Filters
            key={JSON.stringify(filters)}
            filters={filters}
            apply={(value) => {
              historyMemory.selection.set(memoryKey, value);
              historyMemory.selection.delete("card-scroll/" + cardId);
              setFilters(value);
              setNonce((current) => current + 1);
            }}
          />
          <HistoryResults
            key={nonce}
            {...{ card, filters, nonce, scrollTarget }}
            onRefresh={() => {
              historyMemory.selection.delete("card-scroll/" + cardId);
              setNonce((current) => current + 1);
            }}
          />
        </>
      )}
    </div>
  );
}
export function CardTransactions() {
  const { pathname, search, hash } = useLocation();
  const cardId = cardIdFromPath(pathname);
  return cardId &&
    pathname === debitCardHistoryPath(cardId) &&
    !search &&
    !hash ? (
    <CardHistoryPage key={cardId} cardId={cardId} />
  ) : (
    <InvalidCardRoute />
  );
}
