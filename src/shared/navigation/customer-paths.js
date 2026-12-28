import { isCanonicalUuid } from "@/shared/http/paths";

export const profilePath = "/customer/profile";
export const newProfileChangePath = profilePath + "/changes/new";
export const preferencesPath = profilePath + "/preferences";
export const notificationsPath = "/customer/notifications";
export const pendingPath = "/customer/pending-requests";
export const profileChangePath = (id) =>
  isCanonicalUuid(id) ? profilePath + "/changes/" + id : null;
export const notificationPath = (id) =>
  isCanonicalUuid(id) ? notificationsPath + "/" + id : null;
export const requestSegments = {
  ACCOUNT_CLOSURE: "account-closure",
  BRANCH_TRANSFER: "branch-transfer",
  MONEY_REQUEST: "money-request",
  SCHEDULED_PAYMENT: "scheduled-payment",
};
export const pendingDetailPath = (type, id) =>
  Object.hasOwn(requestSegments, type) && isCanonicalUuid(id)
    ? pendingPath + "/" + requestSegments[type] + "/" + id
    : null;
export function isSelfServicePath(path) {
  if (typeof path !== "string") return false;
  const id = path.split("/").at(-1);
  return [
    profilePath,
    newProfileChangePath,
    preferencesPath,
    notificationsPath,
    pendingPath,
    profileChangePath(id),
    notificationPath(id),
    ...Object.keys(requestSegments).map((type) => pendingDetailPath(type, id)),
  ].includes(path);
}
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

export const loansPath = "/customer/loans";
export const loanProductsPath = loansPath + "/products";
export const loanPortfolioPath = loansPath + "/portfolio";
export const issuedLoanPath = (id) =>
  isCanonicalUuid(id) ? loansPath + "/" + id : null;
export const issuedSchedulePath = (id) =>
  issuedLoanPath(id) ? issuedLoanPath(id) + "/emis" : null;
export const issuedEmiPath = (id, emiId) =>
  issuedSchedulePath(id) && isCanonicalUuid(emiId)
    ? issuedSchedulePath(id) + "/" + emiId
    : null;
export const issuedPaymentsPath = (id) =>
  issuedLoanPath(id) ? issuedLoanPath(id) + "/payments" : null;
export function issuedLoanRoute(path) {
  if (path === loanPortfolioPath) return { kind: "portfolio" };
  if (typeof path !== "string") return null;
  const [, , , id, , emiId] = path.split("/");
  if (!isCanonicalUuid(id)) return null;
  if (path === issuedLoanPath(id)) return { kind: "detail", id };
  if (path === issuedSchedulePath(id)) return { kind: "emis", id };
  if (path === issuedPaymentsPath(id)) return { kind: "payments", id };
  return path === issuedEmiPath(id, emiId) ? { kind: "emi", id, emiId } : null;
}
export const loanProductPath = (id) =>
  isCanonicalUuid(id) ? loanProductsPath + "/" + id : null;
export const loanApplicationPath = (id) =>
  isCanonicalUuid(id) ? loansPath + "/applications/" + id : null;
export function isLoansPath(path) {
  if (typeof path !== "string") return false;
  const id = path.split("/").at(-1);
  return (
    Boolean(issuedLoanRoute(path)) ||
    [
      loansPath,
      loanProductsPath,
      loanProductPath(id),
      loanApplicationPath(id),
    ].includes(path)
  );
}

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
export const applicationsPath = cardsPath + "/applications";
export const creditPath = (cardId) =>
  isCanonicalUuid(cardId) ? cardsPath + "/credit/" + cardId : null;
export function creditPagePath({ kind, cardId, id }) {
  const base =
    kind === "applications" && cardId === undefined
      ? applicationsPath
      : creditPath(cardId);
  if (!base) return null;
  if (kind === "card") return id === undefined ? base : null;
  if (
    ![
      "applications",
      "transactions",
      "billing-cycles",
      "payments",
      "rewards",
      "limit-requests",
    ].includes(kind) ||
    (kind === "applications" && cardId !== undefined)
  )
    return null;
  const path = kind === "applications" ? base : base + "/" + kind;
  if (id === undefined) return path;
  return ["applications", "billing-cycles", "limit-requests"].includes(kind) &&
    isCanonicalUuid(id)
    ? path + "/" + id
    : null;
}
export function creditRoute(path) {
  if (typeof path !== "string") return null;
  const parts = path.split("/");
  const application = parts[3] === "applications";
  const route = application
    ? { kind: "applications", id: parts[4] }
    : { cardId: parts[4], kind: parts[5] ?? "card", id: parts[6] };
  return path === creditPagePath(route) ? route : null;
}
export const isCardsPath = (path) =>
  path === cardsPath || Boolean(cardIdFromPath(path) || creditRoute(path));
