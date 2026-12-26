export const accountLabel = (type) =>
  type === "SAVINGS" ? "Savings account" : "Current account";
export const readable = (value) =>
  value[0] + value.slice(1).toLowerCase().replaceAll("_", " ");

export const upiAccountLabel = (account) =>
  accountLabel(account.accountType) +
  " ending in " +
  account.maskedAccountNumber.slice(-4) +
  " · " +
  account.branch.name;
