import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import { accountDescription, dates, useReadableAccounts } from "./history-view";

import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Button } from "@/shared/ui/button";
import { Field, Input } from "@/shared/ui/form";
import { Skeleton, StatePanel } from "@/shared/ui/feedback";
import { formatBankDate } from "@/shared/format";

import {
  directions,
  types,
  methods,
  outcomes,
  statuses,
  formats,
  sorts,
  istStart,
  nextDay,
} from "@/shared/http/history-paths";
import {
  historyPath,
  statementsPath,
} from "@/shared/navigation/customer-paths";
import { isTransient } from "./queries";
import { ReadButton, ReadFailure } from "./read-state";
import { readable } from "./labels";
import { useCustomer } from "./workspace-context";
import { combinePages } from "./history-contract";

export function InvalidPage() {
  return (
    <StatePanel
      level={1}
      heading="Page unavailable"
      action={
        <Link className="customer-link" to={historyPath}>
          Back to History
        </Link>
      }
    >
      Check the address or choose a record from History.
    </StatePanel>
  );
}
export function BankTime({ value }) {
  return (
    <time dateTime={value}>{formatBankDate(value, { seconds: true })} IST</time>
  );
}
export function AccountPages({ query }) {
  if (query.error)
    return (
      <ReadFailure
        error={query.error}
        busy={query.isFetching}
        retry={query.isFetchNextPageError ? query.fetchNextPage : query.refetch}
      />
    );
  if (query.isFetching) return <p role="status">Checking accounts…</p>;
  if (query.hasNextPage)
    return (
      <Button variant="secondary" onClick={() => query.fetchNextPage()}>
        Load more accounts
      </Button>
    );
  return null;
}

export function DateFields({ form, required = false, max, requested = false }) {
  return ["from", "to"].map((name) => (
    <Field
      key={name}
      label={
        (requested ? "Requested " : "") +
        (name === "from" ? "Start date (IST)" : "End date (IST)")
      }
      error={form.formState.errors[name]?.message}
    >
      <Input
        type="date"
        min="0001-01-01"
        max={max ?? (requested ? "9999-12-30" : "9999-12-31")}
        required={required}
        {...form.register(name)}
      />
    </Field>
  ));
}
export function Choice({ form, name, label, options, empty }) {
  return (
    <label className="customer-filter">
      {label}
      <select {...form.register(name)}>
        {empty && <option value="">{empty}</option>}
        {options.map((option) => (
          <option key={option} value={option}>
            {option === sorts[0]
              ? "Newest first"
              : option === sorts[1]
                ? "Oldest first"
                : formats.includes(option)
                  ? option
                  : readable(option)}
          </option>
        ))}
      </select>
    </label>
  );
}
function AccountFilter({ form, accounts }) {
  const { query, items } = accounts;
  const selected = form.watch("accountId");
  return (
    <>
      <label className="customer-filter">
        Account
        <select
          {...form.register("accountId")}
          value={selected}
          disabled={!query.isSuccess || query.isFetching}
        >
          <option value="">All accounts</option>
          {selected && !items.some((a) => a.accountId === selected) && (
            <option value={selected}>Selected account</option>
          )}
          {items.map((a) => (
            <option key={a.accountId} value={a.accountId}>
              {accountDescription(a)}
            </option>
          ))}
        </select>
      </label>
      {form.formState.errors.accountId && (
        <p role="alert" className="feedback-error">
          {form.formState.errors.accountId.message}
        </p>
      )}
      <AccountPages query={query} />
    </>
  );
}
const defaults = {
  from: "",
  to: "",
  status: "",
  accountId: "",
  transferMethod: "",
  direction: "",
  transactionType: "",
  format: "",
  sort: sorts[0],
};
export function Filters({ list, scope, statement = false }) {
  const form = useForm({
    defaultValues: { ...defaults, ...list.values },
    resolver: zodResolver(dates.passthrough()),
  });
  const { handleSubmit, reset } = form;
  const accounts = useReadableAccounts(!scope && !statement);
  const apply = (values) => {
    if (
      values.accountId &&
      !scope &&
      !statement &&
      (!accounts.query.isSuccess ||
        accounts.query.isFetching ||
        !accounts.items.some((a) => a.accountId === values.accountId))
    )
      return form.setError(
        "accountId",
        { message: "Choose an available account." },
        { shouldFocus: true },
      );
    const fields = statement
      ? ["status", "format", "sort", "from", "to"]
      : [
          "status",
          "transactionType",
          "transferMethod",
          "direction",
          "accountId",
          "from",
          "to",
        ];
    if (statement && values.to === "9999-12-31") {
      form.setError(
        "to",
        { message: "Choose an earlier end date." },
        { shouldFocus: true },
      );
      return;
    }
    const filters = Object.fromEntries(
      fields.filter((name) => values[name]).map((name) => [name, values[name]]),
    );
    if (statement) {
      if (filters.from) filters.from = istStart(filters.from);
      if (filters.to) {
        filters.until = istStart(nextDay(filters.to));
        delete filters.to;
      }
    }
    const account = accounts.items.find(
      (a) => a.accountId === filters.accountId,
    );
    list.apply(
      { ...values, accountLabel: account ? accountDescription(account) : "" },
      filters,
    );
  };
  return (
    <form
      className="customer-panel history-filters"
      onSubmit={handleSubmit(apply)}
      noValidate
    >
      <h2>Filters</h2>
      <div className="history-fields">
        {!statement && !scope && (
          <AccountFilter form={form} accounts={accounts} />
        )}
        <Choice
          form={form}
          name="status"
          label="Status"
          options={statement ? statuses : outcomes}
          empty="All statuses"
        />
        {statement ? (
          <>
            <Choice
              form={form}
              name="format"
              label="Statement format"
              options={formats}
              empty="All formats"
            />
            <Choice form={form} name="sort" label="Sort" options={sorts} />
          </>
        ) : (
          <>
            <Choice
              form={form}
              name="direction"
              label="Direction"
              options={directions}
              empty="Both directions"
            />
            <Choice
              form={form}
              name="transactionType"
              label="Transaction type"
              options={types}
              empty="All types"
            />
            <Choice
              form={form}
              name="transferMethod"
              label="Transfer method"
              options={methods}
              empty="All methods"
            />
          </>
        )}
        <DateFields form={form} requested={statement} />
      </div>
      <div className="customer-actions">
        <Button type="submit">Apply</Button>
        <Button
          variant="secondary"
          onClick={() => {
            reset(defaults);
            apply(defaults);
          }}
        >
          Reset
        </Button>
      </div>
      <p className="muted" role="status">
        {list.context}
      </p>
    </form>
  );
}

export function RecordLink({ to, children, className = "history-link" }) {
  const { historyMemory } = useCustomer();
  const { pathname } = useLocation();
  return (
    <Link
      className={className}
      to={to}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
          return;
        historyMemory.back.set(to, pathname);
        historyMemory.selection.set("scroll", {
          path: pathname,
          top: window.scrollY,
        });
      }}
    >
      {children}
    </Link>
  );
}
export function BackLink({ statement = false }) {
  const { pathname } = useLocation();
  const { historyMemory } = useCustomer();
  const to =
    historyMemory.back.get(pathname) ??
    (statement ? statementsPath : historyPath);
  return (
    <Link className="customer-link" to={to}>
      ← Back to{" "}
      {statement
        ? "statements"
        : to === historyPath
          ? "History"
          : to.startsWith(historyPath)
            ? "account history"
            : "account"}
    </Link>
  );
}
export function Results({ query, refresh, children, statement = false }) {
  const { historyMemory } = useCustomer();
  const { pathname } = useLocation();
  const sentinel = useRef(null);
  const flight = useRef(false);
  const [scroll] = useState(() => historyMemory.selection.get("scroll"));
  const pages = query.currentData?.pages;
  const items =
    pages && (!query.error || isTransient(query.error.status))
      ? combinePages(pages)
      : null;
  const canLoad = query.hasNextPage && !query.error && !query.isFetching;
  const { fetchNextPage } = query;
  const next = () => {
    if (!flight.current && canLoad) {
      flight.current = true;
      void fetchNextPage().finally(() => {
        flight.current = false;
      });
    }
  };
  useLayoutEffect(() => {
    if (
      !scroll ||
      historyMemory.selection.get("scroll") !== scroll ||
      scroll.path !== pathname ||
      !items ||
      query.isFetching
    )
      return;
    window.scrollTo(0, scroll.top);
    if (window.scrollY >= scroll.top || !canLoad || pages.length >= 5) {
      historyMemory.selection.delete("scroll");
    } else if (!flight.current) {
      flight.current = true;
      void fetchNextPage().finally(() => {
        flight.current = false;
      });
    }
  }, [
    scroll,
    items,
    query.isFetching,
    canLoad,
    pages,
    fetchNextPage,
    historyMemory,
    pathname,
  ]);
  useEffect(() => {
    if (
      statement ||
      !canLoad ||
      !sentinel.current ||
      !window.IntersectionObserver
    )
      return;
    let active = true;
    const observer = new IntersectionObserver((entries) => {
      if (!active) return;
      if (entries.some((entry) => entry.isIntersecting) && !flight.current) {
        flight.current = true;
        void fetchNextPage().finally(() => {
          flight.current = false;
        });
      }
    });
    observer.observe(sentinel.current);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [statement, canLoad, fetchNextPage]);
  const label = statement ? "statements" : "transactions";
  const more = query.isFetchNextPageError && items?.length;
  const invalid = query.error?.status === "INVALID_RESPONSE";
  const end = pages?.at(-1);
  return (
    <>
      {query.isFetching && !items && (
        <Skeleton label={"Loading " + label + "…"} />
      )}
      {query.error && (
        <StatePanel
          heading={
            more ? "Couldn’t load more " + label : "Unable to load " + label
          }
          error
          action={
            <ReadButton
              onClick={more ? fetchNextPage : refresh}
              busy={query.isFetching}
              retryAt={query.error.retryAt}
            >
              {more ? "Retry loading more" : "Try again"}
            </ReadButton>
          }
        >
          <p role="alert">
            {invalid
              ? "The bank returned inconsistent results. Refresh from the first page."
              : query.error.message}{" "}
            {more ? "Previously loaded results may be out of date." : ""}{" "}
            {query.error.retryAt
              ? "Retry becomes available after the waiting period."
              : ""}
          </p>
        </StatePanel>
      )}
      {items && (
        <section
          className="history-results"
          aria-label={statement ? "Statement requests" : "Transactions"}
        >
          <p className="muted" role="status">
            {query.isFetching
              ? query.isFetchingNextPage
                ? "Loading more…"
                : "Refreshing…"
              : items.length
                ? items.length + " of " + end.totalElements + " " + label
                : "No matching " + label}
          </p>
          {items.length > 0 && children(items)}
          {query.hasNextPage && !query.error && (
            <div ref={sentinel} className="customer-actions">
              <ReadButton busy={!canLoad} onClick={next}>
                Load more
              </ReadButton>
            </div>
          )}
          {items.length > 0 && !query.hasNextPage && !query.error && (
            <p className="muted">
              {end.page + 1 < end.totalPages
                ? "Page limit reached. Narrow your filters to see more."
                : "End of " + label}
            </p>
          )}
        </section>
      )}
    </>
  );
}
