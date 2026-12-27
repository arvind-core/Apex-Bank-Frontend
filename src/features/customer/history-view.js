import { useState, useLayoutEffect } from "react";
import { useLocation } from "react-router";
import { useStore } from "react-redux";
import { z } from "zod";
import { calendarDay } from "@/shared/http/payment-paths";
import {
  isHistoryPath,
  statementsPath,
} from "@/shared/navigation/customer-paths";
import { formats, sorts } from "@/shared/http/history-paths";
import { formatBankDate } from "@/shared/format";
import { customerApi, useCustomerAccountsInfiniteQuery } from "./queries";
import { useCustomer } from "./workspace-context";
import { accountLabel, readable } from "./labels";
export function useHistoryRoute() {
  const { pathname, search, hash } = useLocation();
  return !search && !hash && isHistoryPath(pathname) ? pathname : null;
}

export function accountDescription(account) {
  return (
    accountLabel(account.accountType) +
    " · •••• " +
    account.maskedAccountNumber.slice(-4) +
    " · " +
    readable(account.status)
  );
}

export function useReadableAccounts(enabled = true) {
  const { userId } = useCustomer();
  const query = useCustomerAccountsInfiniteQuery(
    { userId, historyPicker: true },
    { refetchOnMountOrArgChange: true, skip: !enabled },
  );
  const pages = query.currentData?.pages;
  const items =
    pages && !query.error
      ? [
          ...new Map(
            pages.flatMap((p) => p.items.map((a) => [a.accountId, a])),
          ).values(),
        ]
      : [];
  return { query, items };
}

const date = z.union([z.literal(""), calendarDay]);
export const dates = z
  .object({ from: date, to: date })
  .refine(({ from, to }) => !from || !to || from <= to, {
    path: ["to"],
    message: "End date must be on or after start date.",
  });

export function useList() {
  const { historyMemory } = useCustomer();
  const { pathname } = useLocation();
  const [state, setState] = useState(
    () =>
      historyMemory.lists.get(pathname) ?? {
        filters: {},
        values: {},
        version: 0,
      },
  );
  const store = useStore();
  useLayoutEffect(() => {
    historyMemory.lists.set(pathname, state);
  }, [historyMemory, pathname, state]);
  function apply(values, filters) {
    const name =
      pathname === statementsPath ? "customerStatements" : "customerHistory";
    for (const arg of customerApi.util.selectCachedArgsForQuery(
      store.getState(),
      name,
    )) {
      const pending = store.dispatch(
        customerApi.util.getRunningQueryThunk(name, arg),
      );
      pending?.abort();
    }
    setState({ values, filters, version: state.version + 1 });
    window.scrollTo(0, 0);
  }
  const { values } = state;
  const context = [
    values.status,
    values.format,
    values.direction,
    values.transactionType,
    values.transferMethod,
  ]
    .filter(Boolean)
    .map((v) => (formats.includes(v) ? v : readable(v)));
  if (values.accountId) context.unshift(values.accountLabel);
  if (values.from) context.push("From " + formatBankDate(values.from));
  if (values.to) context.push("Through " + formatBankDate(values.to));
  if (pathname === statementsPath)
    context.push(values.sort === sorts[1] ? "Oldest first" : "Newest first");
  return {
    ...state,
    apply,
    refresh: () => apply(values, state.filters),
    context: context.join(" · ") || "All transactions",
  };
}
