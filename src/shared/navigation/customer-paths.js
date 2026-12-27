import { isCanonicalUuid } from "@/shared/http/paths";

export const historyPath = "/customer/history";
export const statementsPath = historyPath + "/statements";
export const isReference = (value) =>
  typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value);
export const historyAccountPath = (id) =>
  isCanonicalUuid(id) ? historyPath + "/accounts/" + id : null;
export const transactionPath = (reference) =>
  isReference(reference) ? historyPath + "/transactions/" + reference : null;
export const statementPath = (id) =>
  isCanonicalUuid(id) ? statementsPath + "/" + id : null;
export function isHistoryPath(path) {
  if (typeof path !== "string") return false;
  const id = path.split("/").at(-1);
  return [
    historyPath,
    statementsPath,
    historyAccountPath(id),
    transactionPath(id),
    statementPath(id),
  ].includes(path);
}

export const accountsPath = "/customer/accounts";
export const accountOpeningPath = accountsPath + "/open";
export const upiPagePath = "/customer/upi";
export const moneyRequestsPath = "/customer/money-requests";
export const scheduledPaymentsPath = "/customer/scheduled-payments";
export const payPath = "/customer/pay";
export const beneficiariesPath = "/customer/beneficiaries";

export const isAccountId = (value) =>
  typeof value === "string" &&
  value.length === 36 &&
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);

export function accountIdFromPath(path) {
  if (!path.startsWith(accountsPath + "/")) return null;
  const id = path.slice(accountsPath.length + 1);
  return isAccountId(id) ? id.toLowerCase() : null;
}

export const accountPath = (id) =>
  isAccountId(id) ? accountsPath + "/" + id.toLowerCase() : null;

export const cardsPath = "/customer/cards";
export const debitCardPath = (id) =>
  isCanonicalUuid(id) ? cardsPath + "/debit/" + id : null;
export const debitCardHistoryPath = (id) =>
  isCanonicalUuid(id) ? debitCardPath(id) + "/transactions" : null;
export function cardIdFromPath(path) {
  if (typeof path !== "string") return null;
  const id = path.split("/")[4];
  return isCanonicalUuid(id) &&
    [debitCardPath(id), debitCardHistoryPath(id)].includes(path)
    ? id
    : null;
}
export const isCardsPath = (path) =>
  path === cardsPath || Boolean(cardIdFromPath(path));
