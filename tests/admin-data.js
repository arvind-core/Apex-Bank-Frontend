export const north = "a4100001-0000-4000-8000-000000000001";
export const south = "a4100001-0000-4000-8000-000000000002";
export const lead = "a4100001-0000-4000-8000-000000000003";
export const candidate = "a4100001-0000-4000-8000-000000000004";
export const account = "a4100001-0000-4000-8000-000000000005";
export const assignment = "a4100001-0000-4000-8000-000000000006";
export const operation = "a4100001-0000-4000-8000-000000000007";
export const challenge = "a4100001-0000-4000-8000-000000000008";
export const note = "a4100001-0000-4000-8000-000000000009";
export const reference = "a4100001-0000-4000-8000-000000000010";
export const time = "2026-07-03T12:00:00.123456Z";
export const scheduledAt = "2026-07-03T20:30:00Z";
export const deadline = "2026-08-03T12:00:00Z";

export const summary = (managerId = lead) => ({
  managerId,
  employeeNumber: managerId === lead ? "E100" : "E200",
  fullName: managerId === lead ? "Asha Sen" : "Ravi Kumar",
  employeeStatus: "ACTIVE",
});
export const branchSummary = (branchId = north) => ({
  branchId,
  branchCode: branchId === north ? "BR001" : "BR002",
  ifsc: branchId === north ? "APEX0000001" : "APEX0000002",
  name: branchId === north ? "Central Branch" : "South Branch",
  status: "ACTIVE",
});
export const branch = (id = north, fields = {}) => ({
  ...branchSummary(id),
  location: { address: "100 Main Road" },
  currentManager: summary(),
  branchFunds: 2500,
  customerDepositPosition: 105.05,
  financialPositionAt: time,
  createdAt: time,
  updatedAt: time,
  ...fields,
});
export const manager = (id = lead, fields = {}) => ({
  ...summary(id),
  userId: id === lead ? "asha-manager" : "ravi-manager",
  email: "staff@example.com",
  accountStatus: "ACTIVE",
  createdAt: time,
  updatedAt: time,
  deactivationDeadline: null,
  currentBranches: [branchSummary(), branchSummary(south)],
  assignmentCount: 2,
  ...fields,
});
export function managerListRow(id = lead, fields = {}) {
  const row = manager(id, fields);
  delete row.email;
  return row;
}
export const page = (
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
export const branchIntent = {
  branchCode: "BR003",
  name: "East Branch",
  location: { address: "10 Side Road" },
  managerId: lead,
};
export const creation = {
  ...branchIntent,
  branchId: reference,
  ifsc: "APEX0000003",
  status: "ACTIVE",
  initialBranchFunds: 2500,
  customerDepositPosition: 0,
  createdAt: time,
  fundingTransactionReference: "FT-" + operation,
};
export const accepted = {
  operationId: operation,
  sourceBranchId: north,
  destinationBranchId: south,
  status: "SCHEDULED",
  scheduledAt,
};
export const status = (status = "SCHEDULED", fields = {}) => ({
  ...accepted,
  requestedAt: time,
  updatedAt: time,
  status,
  attempts: 0,
  outcome: null,
  fundsReturnEventId: null,
  depositRelocationEventId: null,
  ...fields,
});
export const employee = {
  loginId: "ravi-new",
  employeeNumber: "E300",
  fullName: "Ravi Kumar",
  email: "new@example.com",
};
export const pending = (id = challenge) => ({
  challengeId: id,
  status: "SECOND_FACTOR_REQUIRED",
  serverTime: "2026-07-03T12:00:00Z",
  expiresAt: "2026-07-03T12:05:00Z",
  codeLength: 6,
  resendAvailableAt: "2026-07-03T12:00:00Z",
});
export const proof = (id = challenge) => ({
  challengeId: id,
  status: "VERIFIED",
  serverTime: "2026-07-03T12:01:00Z",
  expiresAt: "2026-07-03T12:02:00Z",
  consumptionExpiresAt: "2026-07-03T12:02:00Z",
});
export const provisioned = (role = "MANAGER", employeeId = candidate) => ({
  employeeId,
  userId: account,
  role,
  status: "PENDING_CREDENTIALS",
});
export const notice = {
  id: note,
  priority: "HIGH",
  read: false,
  type: "FUNDING_REQUEST_PENDING",
  title: "Branch funding request",
  message: "A request is awaiting a funding decision.",
  createdAt: time,
  validUntil: "2026-07-04T12:00:00Z",
  deepLink: "/admin/finance/funding/" + reference,
};

export const initialAllocation = {
  settingKey: "initialBranchFunding",
  category: "branch-funding",
  displayName: "Initial branch funding",
  description: "Initial INR allocation for a newly created branch.",
  inputType: "DECIMAL",
  configurable: true,
  affectsFutureOperationsOnly: true,
  version: 12,
  value: 2500,
  state: "CONFIGURED",
  effect: "Existing branch allocations are preserved.",
  fields: [
    {
      path: "$",
      inputType: "DECIMAL",
      unit: "INR",
      minimum: 0.01,
      maximum: 99999999999999999n,
      fractionalDigits: 2,
      optional: false,
      options: [],
    },
  ],
  rules: [],
};
export const initialAllocationWire = (fields = {}) =>
  JSON.stringify({ ...initialAllocation, ...fields }, (_, value) =>
    typeof value === "bigint" ? "BANK_MAX_AMOUNT" : value,
  ).replace('"BANK_MAX_AMOUNT"', "99999999999999999.99");
