import { accountId } from "./customer-data";
export const productId = accountId(501),
  applicationId = accountId(502),
  offerId = accountId(503),
  loanId = accountId(504),
  challengeId = accountId(505);
export const branchId = accountId(506);
export const createdAt = "2024-01-31T00:00:00Z",
  validTill = "2099-02-28T05:00:00Z";
export const terms = {
  minimumAmount: 1,
  maximumAmount: 10000000,
  annualInterestRate: 0,
  minimumTenureMonths: 1,
  maximumTenureMonths: 360,
  processingFeeRate: 1,
  earlyClosureFeeRate: 0,
  minimumAge: 18,
  maximumAge: 100,
  minimumTrustScore: 1,
  overdueFee: 0,
};
export const product = {
  productId,
  code: "HOME",
  name: "Home loan",
  description: "",
  active: true,
  version: 1,
  terms,
  createdAt,
  updatedAt: createdAt,
};
export const figures = {
  processingFee: 12,
  netProceeds: 1188,
  regularEmi: 100,
  finalEmi: 100,
  totalInterest: 0,
  totalInstallmentsPayable: 1200,
};
export const preview = {
  productId,
  productVersion: 1,
  assumedDisbursementDate: "2024-01-31",
  firstDueDate: "2024-02-29",
  tenureMonths: 12,
  annualInterestRate: 0,
  grossAmount: 1200,
  ...figures,
};
export const page = (content, number = 0, hasNext = false) => ({
  content,
  page: number,
  pageSize: 20,
  hasNext,
});
export const pending = {
  applicationId,
  loanProductId: productId,
  branchId,
  productVersion: 1,
  requestedAmount: 1200,
  requestedTenureMonths: 12,
  terms,
  status: "PENDING_REVIEW",
  cancellationAllowed: true,
  replacementRequired: false,
  createdAt,
  updatedAt: createdAt,
  validTill,
};
export const mandate = {
  disbursementAccountId: accountId(1),
  proposedEmiAccountId: accountId(1),
  mandateVerifiedAt: createdAt,
};
export const offer = {
  ...pending,
  ...mandate,
  status: "OFFER_PENDING",
  cancellationAllowed: false,
  review: {
    decision: "APPROVE_WITH_DIFFERENT_AMOUNT",
    reason: "Lower limit",
    reviewedAt: createdAt,
    offerId,
    approvedAmount: 600,
    offerAmounts: {
      ...figures,
      processingFee: 6,
      netProceeds: 594,
      totalInstallmentsPayable: 600,
      regularEmi: 50,
      finalEmi: 50,
    },
  },
};
export const answered = (status, extra = {}) => ({
  ...offer,
  status,
  review: { ...offer.review, offerRespondedAt: createdAt },
  ...(status === "DISBURSED" && { loanId }),
  ...extra,
});
