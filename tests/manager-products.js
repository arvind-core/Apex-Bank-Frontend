import {
  north,
  south,
  createdAt,
  reviewedAt,
  validTill,
  employeeRef,
  customerRef,
  accountRef,
  closureRef,
  profileRef,
  transferRef,
} from "./manager-data";
import { pending, mandate, figures, offer, loanId } from "./loan-data";

export const loanReview = (application = { ...pending, ...mandate }) => ({
  review: {
    application: { ...application, branchId: north },
    customerId: customerRef,
    applicantName: "Asha Rao",
    submittedAge: 30,
    submittedTrustScore: 60,
    currentTrustScore: 65,
    destinationLastFour: application.disbursementAccountId ? "4321" : null,
    destinationStatus: application.disbursementAccountId ? "ACTIVE" : null,
    reviewingManagerId: application.review ? employeeRef : null,
  },
  requestedPreview: figures,
  revisedPreview:
    application.review?.offerAmounts ?? (application.loanId ? figures : null),
  insufficientBranchFunds: false,
});
export const loanDisbursed = loanReview({
  ...pending,
  ...mandate,
  status: "DISBURSED",
  cancellationAllowed: false,
  loanId,
  updatedAt: reviewedAt,
  review: { decision: "APPROVE", approvedAmount: 1200, reviewedAt },
});
export const loanOffer = loanReview(offer);
export const cardApplication = {
  applicationId: profileRef,
  customerId: customerRef,
  branchId: north,
  status: "APPLICATION",
  createdAt,
  validTill,
  submittedTrustScore: 65,
};
export const limits = {
  requestId: closureRef,
  cardId: transferRef,
  customerId: customerRef,
  submittedBranchId: south,
  previousLimit: 5000,
  requestedLimit: 8000.25,
  createdAt,
  validTill,
  status: "PENDING",
};
export const creditLimit = {
  ...limits,
  reviewBranchId: north,
  requestReason: "Higher monthly expenses",
};
export const debitLimit = {
  ...limits,
  branchId: north,
  accountId: accountRef,
  limitType: "DOMESTIC_MONTHLY",
};
export const limitApproval = {
  status: "APPROVED",
  reviewedAt,
  approvedLimit: 7000.01,
  reviewReason: "Within policy",
};
export const fundingRequest = {
  requestId: transferRef,
  branchId: north,
  requestedAmount: 100000.01,
  currency: "INR",
  reason: "Lending",
  status: "PENDING",
  requestPolicyVersion: 5,
  createdAt,
};
export const fundingApproved = {
  ...fundingRequest,
  status: "APPROVED",
  approvedAmount: 150000,
  decisionPolicyVersion: 6,
  decidedAt: reviewedAt,
  transactionReference: "APEX-TEST-220",
};
export const notice = {
  id: profileRef,
  read: false,
  priority: "NORMAL",
  type: "FUNDING_REQUEST_RESOLVED",
  title: "Funding update",
  message: "Your funding request has been reviewed.",
  createdAt,
  validUntil: validTill,
  deepLink: "/manager/branch-funding-requests",
};
