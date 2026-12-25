export const accountLabel = (type) =>
  type === "SAVINGS" ? "Savings account" : "Current account";
export const readable = (value) =>
  value[0] + value.slice(1).toLowerCase().replaceAll("_", " ");
