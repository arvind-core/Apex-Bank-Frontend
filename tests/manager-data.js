export const north = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
export const south = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
export const customerRef = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
export const accountRef = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
export const profileRef = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
export const closureRef = "ffffffff-ffff-4fff-8fff-ffffffffffff";
export const transferRef = "17171717-1717-4717-8717-171717171717";
export const employeeRef = "18181818-1818-4818-8818-181818181818";
export const createdAt = "2025-12-23T10:15:00.123456Z";
export const reviewedAt = "2025-12-24T11:12:00Z";
export const validTill = "2090-01-01T00:00:00Z";
export const assignedPath = "/api/v1/manager/branches";
export const scoped = (branch, resource) =>
  `${assignedPath}/${branch}/${resource}`;
export const ui = (branch, resource) => scoped(branch, resource).slice(7);

export const branches = [
  {
    branchId: north,
    branchCode: "1001",
    name: "Test North",
    ifsc: "APEX0001001",
    status: "ACTIVE",
  },
  {
    branchId: south,
    branchCode: "1002",
    name: "Test South",
    ifsc: "APEX0001002",
    status: "ACTIVE",
  },
];
export const moneyPosition = (branchId = north) => ({
  branchId,
  currency: "INR",
  branchFunds: 419080001.23,
  customerDepositPosition: 150.25,
  financialPositionAt: reviewedAt,
});
export const counts = {
  ACCOUNT_CLOSURE: 1,
  BRANCH_TRANSFER: 1,
  CREDIT_CARD_APPLICATION: 0,
  CREDIT_CARD_LIMIT: 0,
  DEBIT_CARD_LIMIT: 0,
  LOAN_APPLICATION: 0,
  PROFILE_CHANGE: 1,
};
export const queueRows = (branchId = north) =>
  [
    ["ACCOUNT_CLOSURE", "account-closure-requests", closureRef, "PENDING"],
    [
      "BRANCH_TRANSFER",
      "branch-transfer-requests",
      transferRef,
      branchId === north
        ? "PENDING_CURRENT_BRANCH_APPROVAL"
        : "PENDING_DESTINATION_BRANCH_APPROVAL",
    ],
    ["PROFILE_CHANGE", "profile-change-requests", profileRef, "PENDING"],
  ].map(([type, segment, requestId, status]) => ({
    type,
    requestId,
    status,
    branchId,
    customerId: customerRef,
    createdAt,
    validTill,
    detailPath: scoped(branchId, segment + "/" + requestId),
  }));

export const movement = {
  movementType: "ACCOUNT_INITIAL_FUNDING",
  positionType: "CUSTOMER_DEPOSIT_POSITION",
  direction: "INCREASE",
  transactionReference: "APEX-001-TEST",
  amount: 150.25,
  previousPosition: 0,
  resultingPosition: 150.25,
  transactionAt: createdAt,
};
export const snapshot = (branchId = north) => ({
  branch: branches.find((item) => item.branchId === branchId),
  asOf: reviewedAt,
  totalPending: 3,
  countsByType: counts,
  workQueue: queueRows(branchId),
  financialPosition: moneyPosition(branchId),
  recentMovements: [movement],
  workQueuePath: scoped(branchId, "work-queue"),
  financialMovementsPath: scoped(branchId, "financial-movements"),
});
export const customerRow = {
  customerId: customerRef,
  displayName: "Test Customer",
  userId: "TEST_100",
  status: "ACTIVE",
  accountCount: 1,
  activeAccountCount: 1,
};
export const activeAccount = {
  accountId: accountRef,
  accountType: "SAVINGS",
  status: "ACTIVE",
  maskedAccountNumber: "****7311",
};
export const profileRequest = {
  requestId: profileRef,
  branchId: north,
  customerId: customerRef,
  requestType: "FULL_NAME_AND_ADDRESS",
  status: "PENDING",
  createdAt,
  validTill,
  requestedChanges: {
    fullName: "Proposed Customer",
    address: {
      line1: "10 Synthetic Street",
      line2: null,
      city: "Test City",
      state: "Maharashtra",
      country: "IN",
      postalCode: "400001",
    },
  },
  reason: "Correct registered name and address",
  decidedAt: null,
  decisionReason: null,
};
export const closureRequest = {
  requestId: closureRef,
  customerId: customerRef,
  accountId: accountRef,
  status: "PENDING",
  createdAt,
  validTill,
  reason: "No longer needed",
};
export const transferRequest = {
  requestId: transferRef,
  accountId: accountRef,
  status: "PENDING_CURRENT_BRANCH_APPROVAL",
  reason: "Residential move",
  currentBranch: { branchId: north, branchCode: "1001" },
  destinationBranch: { branchId: south, branchCode: "1002" },
  createdAt,
  validTill,
  cancellationAllowed: true,
};
export const activity = {
  activityId: "11111111-aaaa-4aaa-8aaa-111111111111",
  customerId: customerRef,
  accountId: accountRef,
  maskedAccountNumber: "****7311",
  direction: "CREDIT",
  activityType: "ACCOUNT_TRANSFER",
  amount: 20.25,
  transactionReference: "APEX-002-TEST",
  transactionAt: createdAt,
};
export function records(
  items,
  page = 0,
  pageSize = 20,
  totalElements = items.length,
) {
  return {
    items,
    page,
    pageSize,
    totalElements,
    totalPages: Math.ceil(totalElements / pageSize),
  };
}
