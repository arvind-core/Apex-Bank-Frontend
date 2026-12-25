export const dashboardApiPath = "/api/v1/customers/me/dashboard";
export const accountsApiPath = "/api/v1/accounts";
export const typesApiPath = "/api/v1/account-types";
export const branchesApiPath = "/api/v1/branches";
export const snapshotTime = "2026-12-24T20:00:00.123456Z";
export const accountId = (index) =>
  "aaaaaaaa-aaaa-aaaa-aaaa-" + String(index).padStart(12, "0");

export function accountRow(index, fields) {
  return {
    accountId: accountId(index),
    accountNumber: "75120431" + String(index).padStart(4, "0"),
    accountType: "SAVINGS",
    status: "ACTIVE",
    branch: {
      branchId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
      branchCode: "DEMO-01",
      ifsc: "APEX0000001",
      name: "Sample Central Branch",
    },
    balance: 0,
    isPrimaryForDefaultPhoneUpi: index === 1,
    ...fields,
  };
}

export function accountDetail(index, fields) {
  return {
    ...accountRow(index),
    createdAt: snapshotTime,
    updatedAt: snapshotTime,
    ...fields,
  };
}

export const openingBranches = [
  {
    ...accountRow(1).branch,
    address: "98 Synthetic Road, Example District",
    active: true,
  },
  {
    branchId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    branchCode: "DEMO-02",
    ifsc: "APEX0000002",
    name: "Sample East Branch",
    address: "15 Fixture Lane, Test District",
    active: true,
  },
];

export function openingTypes(savings = true, current = true) {
  return {
    items: [
      { code: "SAVINGS", name: "Savings Account", available: savings },
      { code: "CURRENT", name: "Current Account", available: current },
    ],
  };
}

export function createdAccount(
  index = 1,
  { branch = openingBranches[0], ...fields } = {},
) {
  const { branchId, branchCode, ifsc, name } = branch;
  return accountRow(index, {
    accountNumber: "00123456" + String(index).padStart(4, "0"),
    branch: { branchId, branchCode, ifsc, name },
    balance: "15.23",
    ...fields,
  });
}

export function accountPage(items, page = 0, totalElements = items.length) {
  return {
    items,
    page,
    pageSize: 20,
    totalElements,
    totalPages: Math.ceil(totalElements / 20),
  };
}

const zeros = { overdueAmount: 0, nonOverdueAmount: 0 };
const totals = { creditCards: zeros, loans: zeros };

export function emptyDashboard(fields) {
  return {
    asOf: snapshotTime,
    combinedActiveBalance: 0,
    activeAccountCount: 0,
    savings: null,
    current: null,
    recentActivity: [],
    pendingRequests: { totalElements: 0, items: [] },
    upi: {
      defaultAccountId: null,
      defaultAvailable: false,
      availableCustomCount: 0,
      detailPath: "/api/v1/upis",
    },
    creditCards: [],
    activeLoans: [],
    nearestDues: [],
    dueTotals: totals,
    ...fields,
  };
}

export function fullDashboard() {
  const cardId = accountId(90);
  const loanId = accountId(91);
  const bill = {
    product: "CREDIT_CARD",
    productId: cardId,
    obligationId: accountId(92),
    dueDate: "2026-12-25",
    amount: 17.23,
    overdue: false,
    detailPath:
      "/api/v1/credit-cards/" + cardId + "/billing-cycles/" + accountId(92),
  };
  const overdue = {
    product: "LOAN",
    productId: loanId,
    obligationId: accountId(93),
    dueDate: "2026-12-24",
    amount: 213.75,
    overdue: true,
    detailPath: "/api/v1/loans/" + loanId + "/emis/" + accountId(93),
  };
  const cardDue = { overdueAmount: 0, nonOverdueAmount: 17.23 };
  const loanDue = { overdueAmount: 915.75, nonOverdueAmount: 0 };
  return emptyDashboard({
    combinedActiveBalance: 0,
    activeAccountCount: 1,
    savings: {
      accountId: accountId(1),
      accountType: "SAVINGS",
      status: "SUSPENDED",
      maskedAccountNumber: "****0001",
      primary: true,
      balance: null,
      detailPath: "/api/v1/accounts/" + accountId(1),
    },
    current: {
      accountId: accountId(2),
      accountType: "CURRENT",
      status: "ACTIVE",
      maskedAccountNumber: "****0002",
      primary: false,
      balance: 0,
      detailPath: "/api/v1/accounts/" + accountId(2),
    },
    upi: {
      defaultAccountId: accountId(1),
      defaultAvailable: false,
      availableCustomCount: 1,
      detailPath: "/api/v1/upis",
    },
    pendingRequests: {
      totalElements: 4,
      items: [
        ["MONEY_REQUEST", "Money request", "INCOMING", null],
        ["PROFILE_CHANGE", "Profile change request", null, null],
        ["ACCOUNT_CLOSURE", "Account closure request", null, "****0004"],
      ].map(([requestType, summary, direction, maskedHint], index) => ({
        requestType,
        summary,
        direction,
        maskedHint,
        requestId: accountId(30 + index),
        status: "PENDING",
        createdAt: snapshotTime,
        validTill: snapshotTime,
        cancellationAllowed: false,
        navigation: { detailPath: "/api/v1/unused", cardId: null },
      })),
    },
    recentActivity: Array.from({ length: 5 }, (_, index) => ({
      transactionReference: "FT-" + accountId(50 + index),
      transactionType: "ACCOUNT_TRANSFER",
      status: "SUCCESS",
      amount: 13.37,
      transactionAt: snapshotTime,
      detailPath: "/api/v1/transactions/FT-" + accountId(50 + index),
    })),
    nearestDues: [overdue, bill],
    dueTotals: { creditCards: cardDue, loans: loanDue },
    creditCards: [
      {
        cardId,
        status: "ACTIVE",
        maskedCardNumber: "************1111",
        outstandingAmount: 20,
        creditBalance: 0,
        due: cardDue,
        nextUnpaidBill: bill,
        detailPath: "/api/v1/credit-cards/" + cardId,
      },
      {
        cardId: accountId(94),
        status: "ISSUED",
        maskedCardNumber: "************2222",
        outstandingAmount: 0,
        creditBalance: 2.25,
        due: zeros,
        nextUnpaidBill: null,
        detailPath: "/api/v1/credit-cards/" + accountId(94),
      },
    ],
    activeLoans: [
      {
        loanId,
        outstandingPrincipal: 3000,
        due: loanDue,
        nextInstallment: null,
        detailPath: "/api/v1/loans/" + loanId,
      },
    ],
  });
}
