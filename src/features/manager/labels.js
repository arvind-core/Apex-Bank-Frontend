export const workLabels = {
  ACCOUNT_CLOSURE: "Account closure",
  BRANCH_TRANSFER: "Branch transfer",
  CREDIT_CARD_APPLICATION: "Credit card application",
  CREDIT_CARD_LIMIT: "Credit card limit",
  DEBIT_CARD_LIMIT: "Debit card limit",
  LOAN_APPLICATION: "Loan application",
  PROFILE_CHANGE: "Profile change",
};

export function label(value) {
  const special = {
    PENDING_CURRENT_BRANCH_APPROVAL: "Source branch review",
    PENDING_DESTINATION_BRANCH_APPROVAL: "Destination branch review",
    PENDING_REVIEW: "Awaiting review",
    APPLICATION: "Awaiting review",
    CLOSURE_COOLING: "Closure cooling",
  };
  return (
    special[value] ??
    (value ? value[0] + value.slice(1).toLowerCase().replaceAll("_", " ") : "—")
  );
}

export const options = (values) => values.map((value) => [value, label(value)]);
export const orderChoices = (field, ascending = false) => [
  [
    field + (ascending ? ",asc" : ",desc"),
    ascending ? "A to Z" : "Newest first",
  ],
  [
    field + (ascending ? ",desc" : ",asc"),
    ascending ? "Z to A" : "Oldest first",
  ],
];
