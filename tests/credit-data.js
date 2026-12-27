import { cardId } from "./card-data";
import { accountId, accountRow } from "./customer-data";
export const card = cardId(101),
  owner = cardId(200),
  cycle = cardId(201),
  application = cardId(202),
  limit = cardId(203);
export const api = "/credit-cards/" + card;
export const route = "/customer/cards/credit/" + card;
export const time = "2025-05-05T08:00:00.123456Z";
export const reference = "FT-" + cardId(405);
export function creditView(changes = {}) {
  return {
    cardId: card,
    maskedCardNumber: "************0101",
    lastFour: "0101",
    status: "ACTIVE",
    expiresAt: "2038-01-19T15:00:00Z",
    creditLimit: 1000,
    availableCredit: 900,
    outstandingAmount: 100,
    creditBalance: 0,
    onlineEnabled: true,
    internationalEnabled: true,
    automaticPaymentAccountId: null,
    ...changes,
  };
}
export function statement(changes = {}) {
  return {
    cycleId: cycle,
    cycleStartDate: "2025-04-05",
    cycleEndDate: "2025-05-05",
    dueDate: "2025-05-20",
    status: "BILLED",
    openingOutstanding: 0,
    spending: 100,
    statementAmount: 100,
    minimumDue: 5,
    paidAmount: 0,
    remainingAmount: 100,
    interest: 0,
    fees: 0,
    automaticPaymentAttemptedAt: null,
    automaticPaymentOutcome: null,
    assessedAt: null,
    minimumDueMissed: null,
    assessedInterest: null,
    assessedLateFee: null,
    ...changes,
  };
}
export function applicationView(changes = {}) {
  return {
    applicationId: application,
    customerId: owner,
    branchId: accountRow(1).branch.branchId,
    status: "APPLICATION",
    validTill: "2038-05-06T08:00:00Z",
    createdAt: time,
    reviewedAt: null,
    reviewReason: null,
    approvedLimit: null,
    cardId: null,
    submittedTrustScore: null,
    ...changes,
  };
}
export function limitView(changes = {}) {
  return {
    requestId: limit,
    customerId: owner,
    cardId: card,
    submittedBranchId: accountRow(1).branch.branchId,
    reviewBranchId: accountRow(1).branch.branchId,
    status: "PENDING",
    validTill: "2038-05-06T08:00:00Z",
    createdAt: time,
    reviewedAt: null,
    reviewReason: null,
    approvedLimit: null,
    previousLimit: 1000,
    requestedLimit: 1500,
    requestReason: null,
    ...changes,
  };
}
export const purchase = {
  amount: "10.25",
  merchantName: "Sample Store",
  merchantCategory: "GENERAL",
  isInternational: false,
  onlinePurchase: false,
};
export const purchaseResult = {
  ...purchase,
  transactionReference: reference,
  transactionAt: time,
  status: "SUCCESS",
  cardId: card,
  billingCycleId: cycle,
  feeAmount: 0,
  appliedFeeRate: 0,
  creditBalanceAppliedAmount: 0,
  outstandingAmount: "110.25",
  availableCredit: "889.75",
  paymentMethod: "CREDIT_CARD",
};
export const payment = { sourceAccountId: accountId(1), amount: 20 };
export const paymentResult = {
  ...payment,
  transactionReference: reference,
  status: "SUCCESS",
  transactionAt: time,
  outstandingAmount: 80,
  allocations: [{ billingCycleId: cycle, amount: 20 }],
};
export const reward = { availablePoints: 20, availableValue: 5 };
export const redemption = {
  points: 20,
  value: 5,
  debtReduction: 5,
  creditBalance: 0,
  redeemedAt: time,
  transactionReference: reference,
};
export const settlement = { amount: 5, destinationAccountId: accountId(1) };
export const settlementResult = {
  ...settlement,
  transactionReference: reference,
  settledAt: time,
};
export const pageOf = (
  items,
  page = 0,
  pageSize = 20,
  totalElements = items.length,
) => ({
  items,
  page,
  pageSize,
  totalElements,
  totalPages: Math.ceil(totalElements / pageSize),
});
