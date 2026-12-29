import {
  branchSummary,
  lead,
  north,
  south,
  operation,
  reference,
  time,
  page,
} from "./admin-data";
export const period = { from: "2026-06-04", until: "2026-07-03" };
export const snapshot = { asOf: time, window: period };
export const position = { balance: 1000000, currency: "INR", positionAt: time };
export const zero = { count: 0, amount: 0 };
export const flows = {
  loanDisbursements: {
    count: 1,
    amount: 100,
    creditedNetProceeds: 98,
    processingFees: 2,
  },
  loanRepayments: {
    count: 2,
    amount: 150,
    principal: 100,
    interest: 25,
    charges: 25,
    earlyClosures: { count: 1, amount: 80 },
  },
  creditCardPayments: zero,
  creditCardCreditSettlements: zero,
  initialBranchAllocations: zero,
  approvedAdditionalFunding: zero,
  returnedFunds: zero,
};
export const movements = [
  {
    transactionType: "LOAN_PAYMENT",
    positionType: "BRANCH_FUNDS",
    direction: "INCREASE",
    count: 2,
    amount: 150,
  },
  {
    transactionType: "LOAN_PAYMENT",
    positionType: "CUSTOMER_DEPOSIT_POSITION",
    direction: "DECREASE",
    count: 1,
    amount: 80,
  },
];
export const bank = {
  ...snapshot,
  currency: "INR",
  centralLedgerBalance: 1000000,
  branchCounts: { total: 3, active: 1, inactive: 1, closed: 1 },
  branchTotals: { branchFunds: 5000, customerDepositPosition: 105.05 },
  activity: flows,
  bankOnly: { centralFundInjections: { count: 1, amount: 1000000 } },
  movements,
};
const identifiers = branchSummary(south);
delete identifiers.name;
export const report = {
  ...snapshot,
  ...identifiers,
  status: "CLOSED",
  currency: "INR",
  positions: { branchFunds: 0, customerDepositPosition: 0 },
  activity: flows,
  movements,
};
export const funding = {
  requestId: reference,
  branchId: north,
  requestedAmount: 100,
  currency: "INR",
  reason: "Lending capacity",
  status: "PENDING",
  requestPolicyVersion: 3,
  createdAt: time,
  approvedAmount: null,
  decisionReason: null,
  decidedAt: null,
  decisionPolicyVersion: null,
  requestingManagerId: lead,
  decidedBy: null,
  transactionReference: null,
};
export const decision = (actor, body) => ({
  ...funding,
  status: body.decision === "APPROVE" ? "APPROVED" : "REJECTED",
  decidedBy: actor,
  decidedAt: time,
  decisionReason: body.reason ?? null,
  ...(body.decision === "APPROVE" && {
    approvedAmount: body.approvedAmount,
    transactionReference: "FT-" + operation,
    decisionPolicyVersion: 7,
  }),
});
export const policy = {
  settingKey: "branchFundingPolicy",
  category: "branch-funding",
  displayName: "Branch funding limits",
  description:
    "Minimum and maximum INR amounts for additional branch funding requests and grants.",
  inputType: "OBJECT",
  configurable: true,
  affectsFutureOperationsOnly: true,
  version: 12,
  value: { minimum: 1, maximum: 1000 },
  state: "CONFIGURED",
  effect:
    "Applies to new requests and grants. Posted principal and stored request terms are preserved.",
  fields: ["minimum", "maximum"].map((path) => ({
    path,
    inputType: "DECIMAL",
    unit: "INR",
    minimum: 0.01,
    maximum: JSON.rawJSON("99999999999999999.99"),
    fractionalDigits: 2,
    optional: false,
    options: [],
  })),
  rules: ["Minimum ≤ maximum."],
};
export const ledger = {
  transactionReference: "FT-" + operation,
  movementType: "BRANCH_FUNDS_RETURN",
  direction: "INCREASE",
  amount: 100,
  previousBalance: 500,
  resultingBalance: 600,
  reason: "Branch decommissioning funds return",
  transactionAt: time,
};
export const injected = {
  transactionReference: "FT-" + operation,
  amount: 200,
  resultingBalance: 1000200,
  transactionAt: time,
};
export const event = {
  transactionReference: "FT-" + operation,
  transactionType: "BRANCH_FUNDING_APPROVAL",
  transactionAt: time,
  currency: "INR",
  amount: 200,
  status: "SUCCESS",
  kind: "ADMINISTRATIVE_ACCOUNTING",
  branchAttribution: "BRANCH",
  branchIds: [north],
  fundingRequestId: reference,
};
export const events = (items, window = period) => ({
  ...snapshot,
  window,
  ...page(items),
});
export const noticeLink = "/admin/branch-funding-requests";
