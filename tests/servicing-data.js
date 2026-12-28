import { accountId } from "./customer-data";
import { applicationId, branchId, loanId, productId } from "./loan-data";

export const dayDue = "2024-02-29";
export const advanceDay = "2024-02-01";
export const sourceId = accountId(2);
export const reference = "FT-" + accountId(820);
export const servicingRoot = "/loans/" + loanId;
export const servicingRoute = "/customer" + servicingRoot;
export const dateHeader = (day) => new Date(day + "T08:00:00Z").toUTCString();
const dueDate = (index) =>
  new Date(Date.UTC(2024, index + 1, 0)).toISOString().slice(0, 10);
const planTime = (day, plus, time = "05:00:00") =>
  new Date(Date.parse(day + "T" + time + "Z") + plus * 86400000).toISOString();

export function installment(index, asOf = dayDue, overrides) {
  const due = dueDate(index);
  return {
    emiId: accountId(900 + index),
    installmentNumber: index,
    dueDate: due,
    amount: 100,
    principal: 100,
    interest: 0,
    remainingPrincipal: 1200 - index * 100,
    status: due < asOf ? "OVERDUE" : "PENDING",
    paidAt: null,
    lateCharge: due < asOf ? 10 : 0,
    firstAttemptAt: planTime(due, 0),
    firstRetryAt: planTime(due, 1),
    finalRetryAt: planTime(due, 3),
    lateChargeAt: planTime(due, 0, "18:30:00"),
    ...overrides,
  };
}
export function closurePrice(asOf, paid = 0, closed = false) {
  const principal = closed ? 0 : 1200 - paid * 100;
  const overdueCharges = !closed && !paid && asOf > dayDue ? 10 : 0;
  const closureFee = principal / 100;
  return {
    asOf,
    principal,
    earnedUnpaidInterest: 0,
    overdueCharges,
    closureFee,
    amount: principal + closureFee + overdueCharges,
  };
}
export function issued(
  asOf = dayDue,
  paid = 0,
  closed = false,
  account = accountId(1),
) {
  const price = closurePrice(asOf, paid, closed);
  const row = installment(paid + 1, asOf);
  return {
    loan: {
      loanId,
      applicationId,
      loanProductId: productId,
      productVersion: 1,
      originationBranchId: branchId,
      servicingBranchId: branchId,
      disbursementAccountId: accountId(1),
      emiPaymentAccountId: account,
      emiPaymentAccountLastFour: account === sourceId ? "0002" : "0001",
      status: closed ? "CLOSED" : "ACTIVE",
      originationDate: "2024-01-31",
      originatedAt: "2024-01-30T18:30:00Z",
      principal: 1200,
      outstandingPrincipal: price.principal,
      processingFee: 12,
      netProceeds: 1188,
      annualInterestRate: 0,
      processingFeeRate: 1,
      earlyClosureFeeRate: 1,
      overdueFee: 10,
      tenureMonths: 12,
      regularEmi: 100,
      finalEmi: 100,
      totalInterest: 0,
      nextEmi: closed
        ? null
        : { emiId: row.emiId, amount: row.amount, dueDate: row.dueDate },
    },
    summary: {
      totalPaid: paid * 100,
      installmentsPaid: paid,
      installmentsRemaining: closed ? 0 : 12 - paid,
      overdueInstallments: +(!closed && !paid && asOf > dayDue),
      remainingScheduledAmount: closed ? 0 : 1200 - paid * 100,
      outstandingAmount: price.amount - price.closureFee,
      earlyClosure: price,
    },
  };
}
export function payment(overrides) {
  return {
    paymentReference: reference,
    status: "SUCCESS",
    postedAt: dayDue + "T08:02:00Z",
    method: "LOAN_EMI_AUTOMATIC",
    failureReason: null,
    sourceAccountId: sourceId,
    amount: 100,
    principal: 100,
    interest: 0,
    charges: 0,
    closureFee: null,
    installments: [installment(1).emiId],
    ...overrides,
  };
}
export const servicingPage = (
  content,
  page = 0,
  pageSize = 20,
  hasNext = false,
) => ({ content, page, pageSize, hasNext });
