import { accountId } from "./customer-data";

export const cardId = (index) =>
  "cccccccc-cccc-4ccc-8ccc-" + String(index).padStart(12, "0");
export const proofId = "dddddddd-dddd-4ddd-8ddd-000000000001";
export const cardRoot = "/api/v1/debit-cards";
export const cardRoute = (id) => "/customer/cards/debit/" + id;
export const cardApi = (id) => cardRoot + "/" + id;
export const otpCode = "0123457";
export const purchasePin = "0137";
export const sampleNumber = "0000000000000101";
export const sampleCvv = "017";

export function debitCard(
  index = 101,
  account = 1,
  status = "ACTIVE",
  overrides,
) {
  const tail = String(index).padStart(4, "0");
  return {
    cardId: cardId(index),
    accountId: accountId(account),
    maskedCardNumber: "************" + tail,
    lastFour: tail,
    status,
    expiresAt:
      status === "EXPIRED" ? "2024-01-19T15:00:00Z" : "2038-01-19T15:00:00Z",
    activated: status !== "ISSUED",
    onlineEnabled: false,
    internationalEnabled: false,
    domesticTransactionLimit: 50000,
    domesticMonthlyLimit: 100000,
    internationalTransactionLimit: 10000,
    internationalMonthlyLimit: 20000,
    ...overrides,
  };
}
export function cardDetail(view, capabilities = {}) {
  const current = ["ISSUED", "ACTIVE", "BLOCKED"].includes(view.status);
  return {
    ...view,
    monthlyUsage: {
      month: "2026-12",
      domestic: { used: 100, ...(current && { remainingLimit: 99900 }) },
      international: { used: 0, ...(current && { remainingLimit: 20000 }) },
    },
    numberRevealAvailable: false,
    cvvRevealAvailable: false,
    ...capabilities,
  };
}
export const challenge = (serverTime = Date.now(), availableAfter = 0) => ({
  status: "SECOND_FACTOR_REQUIRED",
  challengeId: proofId,
  codeLength: otpCode.length,
  serverTime: new Date(serverTime).toISOString(),
  expiresAt: new Date(serverTime + 180000).toISOString(),
  resendAvailableAt: new Date(serverTime + availableAfter).toISOString(),
});
export function verifiedProof(serverTime = Date.now()) {
  const expiresAt = new Date(serverTime + 120000).toISOString();
  return {
    status: "VERIFIED",
    challengeId: proofId,
    serverTime: new Date(serverTime).toISOString(),
    expiresAt,
    consumptionExpiresAt: expiresAt,
  };
}
export function purchaseItem(index = 1, overrides) {
  return {
    transactionReference: "CARD-SAMPLE-" + index,
    status: "SUCCESS",
    direction: "OUTGOING",
    amount: 10.25,
    feeAmount: 0,
    totalDebit: 10.25,
    appliedFeeRate: 0,
    merchantName: "Sample Store",
    merchantCategory: "GENERAL",
    isInternational: false,
    onlinePurchase: false,
    transactionAt: "2024-02-29T18:30:00.000001Z",
    ...overrides,
  };
}
export function purchaseReceipt(index = 1, overrides) {
  const item = purchaseItem(index);
  delete item.direction;
  return {
    ...item,
    cardId: cardId(101),
    accountId: accountId(1),
    balanceAfter: 89.75,
    ...overrides,
  };
}
