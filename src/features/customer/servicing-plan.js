import { businessDay } from "@/shared/http/history-paths";
import { installmentCount } from "@/shared/http/servicing-paths";
import { isCanonicalUuid } from "@/shared/http/paths";
import { paise } from "@/shared/http/payment-receipt";
import { customerApi, freshCustomerSnapshot } from "./queries";
import { freshClosureRead } from "./closure-queries";
import { activeAccount } from "./card-actions";
import { bankNow } from "./history-queries";
import { clockSample } from "./upi-operation";
import { issuedDetailArg } from "./servicing-queries";
import { quoteMatches, sameQuote, unpaidEmi } from "./servicing-contract";

export const reviewChanged =
  "The bank could not confirm the reviewed details. Refresh and review again.";
const maxClockAge = 60_000;
export function hasBankDay({ clock, lowerClock }, day, now = clockSample()) {
  return (
    !!clock &&
    !!lowerClock &&
    now.wall >= clock.wall &&
    now.mono >= clock.mono &&
    Math.max(now.wall - clock.wall, now.mono - clock.mono) < maxClockAge &&
    businessDay(bankNow(clock, now)) === day &&
    businessDay(bankNow(lowerClock, now)) === day
  );
}

const plain = ({ clock: _clock, lowerClock: _lower, ...value }) => value;
const cents = (amount) => {
  const fraction = String(amount % 100n)
    .padStart(2, "0")
    .replace(/0+$/, "");
  return String(amount / 100n) + (fraction ? "." + fraction : "");
};
const sum = (rows, key) =>
  rows.reduce((total, row) => total + paise(row[key]), 0n);
const isDue = (emi, day) =>
  emi.dueDate <= day &&
  emi.status === (emi.dueDate < day ? "OVERDUE" : "PENDING");
const matchesNext = (next, item) =>
  next?.emiId === item.emiId &&
  next.dueDate === item.dueDate &&
  next.amount === item.amount;

export function repaymentPlan(loan, rows, day, mode, count) {
  if (
    rows.length !== count ||
    !rows.length ||
    !matchesNext(loan.nextEmi, rows[0])
  )
    return null;
  const seen = new Set();
  for (const [i, row] of rows.entries()) {
    const prior = rows[i - 1];
    const contractual =
      row.installmentNumber === loan.tenureMonths
        ? loan.finalEmi
        : loan.regularEmi;
    if (
      seen.has(row.emiId) ||
      row.amount !== contractual ||
      row.dueDate <= loan.originationDate ||
      row.installmentNumber > loan.tenureMonths ||
      paise(row.lateCharge) > paise(loan.overdueFee) ||
      (mode === "DUE"
        ? !isDue(row, day)
        : row.status !== "PENDING" ||
          row.dueDate <= day ||
          paise(row.lateCharge) !== 0n) ||
      (prior &&
        (row.installmentNumber !== prior.installmentNumber + 1 ||
          row.dueDate <= prior.dueDate ||
          paise(prior.remainingPrincipal) !==
            paise(row.remainingPrincipal) + paise(row.principal)))
    )
      return null;
    seen.add(row.emiId);
  }
  const principal = sum(rows, "principal");
  const interest = sum(rows, "interest");
  const charges = sum(rows, "lateCharge");
  const remaining = paise(loan.outstandingPrincipal) - principal;
  if (remaining < 0n) return null;
  return {
    principal: cents(principal),
    interest: cents(interest),
    charges: cents(charges),
    total: cents(principal + interest + charges),
    remaining: cents(remaining),
  };
}

async function readRows(read, selection, { loan, summary }, day) {
  const { mode, count, userId, id } = selection;
  const next = loan.nextEmi;
  if (!next || !summary.installmentsRemaining) return null;
  if (mode === "DUE" && next.dueDate <= day) {
    const item = await read(
      "issuedDetail",
      issuedDetailArg(userId, id, "emi", next.emiId),
    );
    return item && unpaidEmi(item) ? [plain(item)] : null;
  }
  if (
    mode !== "ADVANCE" ||
    next.dueDate <= day ||
    summary.overdueInstallments ||
    count > summary.installmentsRemaining
  )
    return null;
  const rows = [];
  const pageSize = Math.min(count, 100);
  for (let page = 0; rows.length < count; page++) {
    const slice = await read("issuedReviewRows", {
      userId,
      id,
      page,
      pageSize,
    });
    if (!slice?.content.length) return null;
    rows.push(...slice.content.slice(0, count - rows.length));
    if (!slice.hasNext && rows.length < count) return null;
  }
  return rows;
}

export function selectionValid({
  userId,
  id,
  operation,
  mode,
  count,
  accountId,
}) {
  return Boolean(
    userId &&
    isCanonicalUuid(id) &&
    isCanonicalUuid(accountId) &&
    (["mandate", "closure"].includes(operation) ||
      (operation === "payment" &&
        (mode === "DUE"
          ? count === 1
          : mode === "ADVANCE" && installmentCount.safeParse(count).success))),
  );
}

export async function servicingReview(store, selection, signal) {
  if (!selectionValid(selection) || signal.aborted) return null;
  const { userId, id, operation, mode, count, accountId } = selection;
  const quoteArg = issuedDetailArg(userId, id, "early-closure-quote");
  const watched = [];
  let error;
  async function read(name, arg) {
    if (signal.aborted) return null;
    const result = await freshCustomerSnapshot(store, name, arg, signal);
    if (result.data) watched.push([name, arg, result.requestId]);
    else error = result.error;
    return result.data;
  }
  const unavailable = (message = reviewChanged) => ({ message, error });
  const openingQuote = await read("issuedDetail", quoteArg);
  if (
    !openingQuote ||
    !hasBankDay(openingQuote, openingQuote.asOf) ||
    (operation === "mandate" &&
      openingQuote.servicingVersion === Number.MAX_SAFE_INTEGER)
  )
    return unavailable();
  watched.pop();
  const details = await read("issuedDetail", issuedDetailArg(userId, id));
  if (
    !details ||
    details.loan.status !== "ACTIVE" ||
    !quoteMatches(details, openingQuote)
  )
    return unavailable();
  const { loan } = details;
  if (operation === "mandate" && accountId === loan.emiPaymentAccountId)
    return unavailable("Choose a different account for automatic debits.");
  const arg = { userId, accountId };
  const account = await read("customerAccountDetails", arg);
  if (!account?.branch?.branchId || !activeAccount(account))
    return unavailable("Choose an account the bank can confirm is active.");
  if (operation === "mandate") {
    const pending = await freshClosureRead(
      store,
      "closurePending",
      arg,
      signal,
    );
    if (pending.verified?.totalElements !== 0)
      return unavailable(
        "Choose an active account without a pending closure request.",
      );
    watched.push(["closurePending", arg, pending.requestId]);
  }

  const rows =
    operation === "payment"
      ? await readRows(read, selection, details, openingQuote.asOf)
      : [];
  const plan =
    operation === "payment" && rows
      ? repaymentPlan(loan, rows, openingQuote.asOf, mode, count)
      : null;
  if (operation === "payment" && !plan)
    return unavailable(
      mode === "DUE"
        ? "The bank could not confirm the oldest due installment."
        : "Choose a count of consecutive future installments. Any due installments must be paid first.",
    );
  const endingQuote = await read("issuedDetail", quoteArg);
  if (!endingQuote || !sameQuote(plain(openingQuote), plain(endingQuote)))
    return unavailable();
  const asOf = endingQuote.asOf;
  const current = () => {
    const state = store.getState();
    return (
      !signal.aborted &&
      state.auth.status === "verified" &&
      state.auth.identity.role === "CUSTOMER" &&
      state.auth.identity.userId === userId &&
      hasBankDay(endingQuote, asOf) &&
      watched.every(([name, arg, generation]) => {
        const query = customerApi.endpoints[name].select(arg)(state);
        return (
          query.isSuccess &&
          query.requestId === generation &&
          !query.data?.discarded
        );
      })
    );
  };
  if (!current()) return unavailable();
  const price = Object.freeze(plain(endingQuote));
  const body =
    operation === "mandate"
      ? { accountId }
      : operation === "closure"
        ? {
            sourceAccountId: accountId,
            asOf,
            servicingVersion: price.servicingVersion,
          }
        : {
            sourceAccountId: accountId,
            paymentMode: mode,
            ...(mode === "ADVANCE" && { numberOfEmis: count }),
          };
  const routing = Object.freeze({
    accountId,
    branchId: account.branch.branchId,
    ifsc: account.branch.ifsc,
    maskedAccountNumber: account.maskedAccountNumber,
    accountType: account.accountType,
    status: account.status,
    suspendedUntil: account.suspendedUntil,
  });
  const intent = Object.freeze({
    ...selection,
    body: Object.freeze(body),
    price,
    contract: Object.freeze(loan),
    rows: Object.freeze(rows.map(Object.freeze)),
    routing,
    ...plan,
    ...(operation === "closure" && { total: price.amount }),
  });
  return { intent, current, bankFloor: endingQuote.lowerClock.server, account };
}

export function sameServicingReview(previous, latest) {
  return JSON.stringify(previous) === JSON.stringify(latest);
}
