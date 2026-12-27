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
