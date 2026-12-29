// Ordered fields and rules from the pinned backend's PolicyCatalog.
export const categories = Object.freeze({
  "debit-cards": "Debit Cards",
  "credit-cards": "Credit Cards",
  "trust-score": "Trust Score",
  loans: "Loans",
  "branch-transfers": "Branch Transfers",
  "branch-funding": "Branch Funding",
  "profile-changes": "Profile Changes",
  authentication: "Authentication",
  "request-cleanup": "Request Cleanup",
  accounts: "Accounts",
  "branch-operations": "Branch Operations",
  "money-requests": "Money Requests",
  "scheduled-payments": "Scheduled Payments",
  beneficiaries: "Beneficiaries",
  upi: "UPI",
  statements: "Statements",
  notifications: "Notifications",
  transactions: "Transactions",
});

const maxInt = 2147483647;
const maxInr = "99999999999999999.99";
const field = (
  inputType,
  unit = null,
  minimum = null,
  maximum = null,
  fractionalDigits = null,
  options = [],
) => ({
  inputType,
  unit,
  minimum,
  maximum,
  fractionalDigits,
  optional: false,
  options,
});
const integer = (unit, minimum = 1, maximum = maxInt) =>
  field("INTEGER", unit, minimum, maximum, 0);
const decimal = (unit, minimum, maximum, scale) =>
  field("DECIMAL", unit, minimum, maximum, scale);
const inr = decimal("INR", "0.01", maxInr, 2);
const nonnegative = decimal("INR", "0", maxInr, 2);
const percent = decimal("percent", "0", "100", 4);
const boolean = field("BOOLEAN");
const activation = field("ENUM", null, null, null, null, [
  "SESSION",
  "EMAIL_OTP",
]);
const days = integer("days");
const hours = integer("hours");
const seconds = integer("seconds");
const count = integer("count");
const attempts = integer("attempts", 1, 10);
const pin = integer("digits", 4, 12);
const validity = integer("days", 1, 90);
const score = integer("points", 1, 100);
const weight = integer("points", 0, 100);
const penalty = integer("points", -100, 0);
const optional = (spec) => ({ ...spec, optional: true });
const definition = (category, fields, rules = [], future = true) => ({
  category,
  fields,
  rules,
  future,
  type: fields.$?.inputType ?? "OBJECT",
});
const scalar = (category, field, future = true) =>
  definition(category, { $: field }, [], future);
const debitRanges = [
  "domesticTransaction",
  "domesticMonthly",
  "internationalTransaction",
  "internationalMonthly",
];
const rails = ["accountIfsc", "ownAccount", "upi"];

export const policies = Object.freeze({
  debitCardPolicy: definition(
    "debit-cards",
    {
      savingsEligible: boolean,
      currentEligible: boolean,
      expiryDays: days,
      activationVerification: activation,
      pinLength: pin,
      maxPinAttempts: attempts,
      pinBlockSeconds: seconds,
      requireManagerApprovalForLimitIncrease: optional(boolean),
      limitRequestValidityHours: optional(hours),
      internationalPurchaseFeeRate: optional(percent),
      requirePurchaseOtp: optional(boolean),
      ...Object.fromEntries(
        debitRanges.flatMap((group) =>
          ["minimum", "defaultAmount", "maximum"].map((key) => [
            group + "." + key,
            nonnegative,
          ]),
        ),
      ),
    },
    [
      "Each minimum ≤ defaultAmount ≤ maximum.",
      "For each region the transaction default fits the monthly default and the transaction minimum fits the monthly maximum.",
    ],
  ),
  creditCardPolicy: definition(
    "credit-cards",
    {
      minimumAge: integer("years", 0),
      maximumAge: integer("years", 0),
      minimumTrustScore: score,
      maximumCards: count,
      applicationValidityHours: hours,
      expiryDays: days,
      limitRequestValidityHours: hours,
      requireManagerApprovalForLimitIncrease: boolean,
      internationalPurchaseFeeRate: optional(percent),
      "creditLimit.minimum": inr,
      "creditLimit.initial": inr,
      "creditLimit.maximum": inr,
      "security.activationVerification": activation,
      "security.pinLength": pin,
      "security.maxPinAttempts": attempts,
      "security.pinBlockSeconds": seconds,
      "security.requirePurchaseOtp": boolean,
      "security.requirePaymentOtp": optional(boolean),
      "billing.statementDay": integer("day-of-month", 1, 31),
      "billing.dueDateOffsetDays": days,
      "billing.minimumDuePercentage": optional(percent),
      "billing.monthlyInterestRate": optional(percent),
      "billing.lateFee": optional(nonnegative),
      rewards: optional(field("OBJECT")),
      "rewards.expiryDays": days,
      "rewards.inrPerPoint": optional(decimal("INR/point", "0.01", maxInr, 2)),
      "rewards.pointsPerRupee.*": decimal(
        "points/INR",
        "0",
        "999999999999999.9999",
        4,
      ),
    },
    [
      "Minimum age ≤ maximum age. Minimum credit limit ≤ initial credit limit ≤ maximum credit limit.",
      "Reward category keys match [A-Z][A-Z0-9_]{0,39} and the rate map must be nonempty.",
      "Reward rates and conversion must fit the supported points and INR ranges at the maximum credit limit.",
    ],
  ),
  trustScorePolicy: definition("trust-score", {
    statementPaidInFull: weight,
    statementMinimumMet: weight,
    statementMinimumMissed: penalty,
    installmentPaidOnTime: weight,
    installmentMissed: penalty,
    loanPaidOffCleanly: weight,
  }),
  loanValidityPolicy: definition("loans", {
    applicationValidityDays: validity,
    revisedOfferValidityDays: validity,
  }),
  branchTransferValidityPolicy: definition("branch-transfers", {
    validityDays: validity,
  }),
  branchFundingPolicy: definition(
    "branch-funding",
    { minimum: inr, maximum: inr },
    ["Minimum ≤ maximum."],
  ),
  profileChangeValidityPolicy: definition("profile-changes", {
    validityDays: validity,
  }),
  customerOtpPolicy: definition(
    "authentication",
    {
      length: integer("digits", 4, 8),
      validitySeconds: integer("seconds", 30, 900),
      maxAttempts: attempts,
      consumptionSeconds: integer("seconds", 30, 600),
      resendCooldownSeconds: integer("seconds", 1, 899),
    },
    ["Resend cooldown must be shorter than validity."],
    false,
  ),
  authenticationCleanupHourIst: scalar(
    "authentication",
    integer("hour-of-day", 0, 23),
  ),
  authenticationCleanupIntervalDays: scalar(
    "authentication",
    integer("days", 1, 30),
  ),
  requestCleanupHourIst: scalar(
    "request-cleanup",
    integer("hour-of-day", 0, 23),
  ),
  requestCleanupIntervalDays: scalar("request-cleanup", integer("days", 1, 30)),
  initialTrustScore: scalar("trust-score", score),
  openingFundingPolicy: definition("accounts", { savings: inr, current: inr }),
  initialBranchFunding: scalar("branch-funding", inr),
  managerDeactivationGraceDays: scalar(
    "branch-operations",
    integer("days", 15, 90),
  ),
  accountClosurePolicy: definition("accounts", {
    requestValidityHours: hours,
    coolingDays: days,
  }),
  moneyRequestValidityHours: scalar("money-requests", hours),
  scheduledPaymentPolicy: definition(
    "scheduled-payments",
    {
      minimumLeadSeconds: seconds,
      maximumLeadSeconds: seconds,
      maximumAmount: inr,
      maximumCount: count,
    },
    ["Minimum lead time ≤ maximum lead time."],
  ),
  maxBeneficiaries: scalar("beneficiaries", count),
  maxCustomUpisPerAccount: scalar("upi", count),
  statementGenerationHourIst: scalar(
    "statements",
    integer("hour-of-day", 0, 5),
  ),
  statementRequestRetentionDays: scalar("statements", integer("days", 2, 30)),
  notificationRetentionDays: scalar("notifications", integer("days", 1, 365)),
  notificationCleanupIntervalHours: scalar(
    "notifications",
    integer("hours", 1, 168),
    false,
  ),
  transferPolicy: definition(
    "transactions",
    {
      minimum: inr,
      maximum: inr,
      dailyMaximum: inr,
      dailyCount: optional(count),
      otpThreshold: nonnegative,
      ...Object.fromEntries(
        rails.flatMap((rail) => [
          [rail + ".maximum", optional(inr)],
          [rail + ".fee", nonnegative],
        ]),
      ),
    },
    [
      "Minimum ≤ global maximum, daily maximum and each explicit rail maximum.",
      "A null rail maximum uses the global maximum. A null daily count means no count cap.",
      "Global and rail maxima both apply. Daily caps use the Asia/Kolkata business date.",
    ],
    false,
  ),
});

export const categoryKeys = Object.keys(categories);
export const policyKeys = Object.keys(policies);
export const categoryPolicies = (category) =>
  policyKeys.filter((key) => policies[key].category === category);
export const unkeyedPolicy = (key) =>
  key === "debitCardPolicy" || key === "creditCardPolicy";
export const policyVersionFloor = (key) =>
  [
    "loanValidityPolicy",
    "branchTransferValidityPolicy",
    "branchFundingPolicy",
    "profileChangeValidityPolicy",
  ].includes(key)
    ? 1
    : 0;

export const cardDefaults = {
  debitCardPolicy: {
    requireManagerApprovalForLimitIncrease: true,
    limitRequestValidityHours: null,
    internationalPurchaseFeeRate: "0.0000",
    requirePurchaseOtp: true,
  },
  creditCardPolicy: {
    internationalPurchaseFeeRate: "0.0000",
    "security.requirePaymentOtp": false,
    "billing.minimumDuePercentage": "5.0000",
    "billing.monthlyInterestRate": "3.0000",
    "billing.lateFee": "500.00",
    rewards: null,
    "rewards.inrPerPoint": "0.25",
  },
};
