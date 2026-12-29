export const label = (value) =>
  value
    .toLowerCase()
    .replaceAll("_", " ")
    .replace(/^[a-z]/, (letter) => letter.toUpperCase());
export const choices = (values) => values.map((value) => [value, label(value)]);
const messages = {
  ADMIN_NO_CHANGE: "Change at least one value before reviewing.",
  CONFIGURATION_NOT_FOUND: "The bank could not find this setting.",
  CONFIGURATION_VERSION_CONFLICT:
    "The version changed. Refresh the bank record and review the proposed values again.",
  INVALID_CONFIGURATION_VALUE:
    "The bank rejected the policy values or change reason.",
  DEBIT_CARD_POLICY_UNAVAILABLE:
    "The bank configuration is unavailable. Bank operations must initialize the configuration singleton.",
  TRUST_SCORE_POLICY_UNAVAILABLE:
    "The bank could not validate the Trust Score policy history.",
  LOAN_PRODUCT_NOT_FOUND: "The bank could not find this loan product.",
  LOAN_PRODUCT_CODE_EXISTS: "A loan product already uses this code.",
  AUDIT_LOG_NOT_FOUND: "The bank could not find this audit record.",
  AUDIT_EXPORT_NOT_FOUND: "This export is unavailable for the current Admin.",
  AUDIT_EXPORT_NOT_READY:
    "The bank has not made this export available. Refresh the status.",
  AUDIT_EXPORT_EXPIRED:
    "The export access window has ended. Refresh the status.",
  AUDIT_EXPORT_RANGE_TOO_WIDE: "Choose a time range of at most 31 days.",
  AUDIT_EXPORT_ROW_LIMIT:
    "This selection exceeds 5,000 records. Narrow the date range or add a filter.",
  AUDIT_EXPORT_CSV_LIMIT:
    "The export exceeds a CSV limit. Request a narrower selection.",
  BRANCH_NOT_FOUND: "The bank could not find this branch.",
  FINANCIAL_OPERATION_FAILED:
    "The bank could not complete the financial operation. Check the current position again.",
  BRANCH_FUNDING_REQUEST_NOT_FOUND:
    "The bank could not find this funding request.",
  BRANCH_FUNDING_REQUEST_RESOLVED:
    "This funding request has already been resolved. Check the current decision.",
  BRANCH_FUNDING_BRANCH_UNAVAILABLE:
    "The bank requires an active branch for a funding decision.",
  BRANCH_FUNDING_AMOUNT_OUT_OF_RANGE:
    "The amount is outside the current branch funding limits.",
  CENTRAL_LEDGER_LIMIT:
    "The injection would exceed the maximum Central Ledger balance.",
  CENTRAL_LEDGER_SHORTAGE:
    "The current Central Ledger position is below the proposed amount. Check capacity before reviewing again.",
  ADMIN_ACTION_OPEN:
    "An open request already covers this action or record. Review its outcome before starting another change.",
  ADMIN_REVIEW_CHANGED:
    "The bank record has changed. Refresh it and review the current details before confirming.",
  VALIDATION_FAILED: "Check the required fields and their lengths.",
  BRANCH_CODE_CONFLICT: "This branch code is already in use.",
  INSUFFICIENT_CENTRAL_LEDGER_FUNDS:
    "The Central Ledger has insufficient funds for the configured allocation.",
  BRANCH_FUNDING_POLICY_UNAVAILABLE:
    "The bank’s branch funding policy is unavailable.",
  BRANCH_CREATION_UNAVAILABLE: "Branch creation is temporarily unavailable.",
  BRANCH_ASSIGNMENT_CHANGED:
    "The branch assignment changed. Review the current assignment before trying again.",
  MANAGER_NOT_ELIGIBLE:
    "The bank could not confirm that this Manager is eligible for assignment.",
  BRANCH_NOT_ACTIVE: "The bank requires an active branch for this action.",
  BRANCH_DECOMMISSION_CONFLICT:
    "One of these branches already has a consolidation reservation.",
  BRANCH_POSITIONS_UNAVAILABLE:
    "The bank could not reconcile the branch positions.",
  BRANCH_FUNDING_PENDING:
    "Pending source branch funding must be resolved through the bank’s funding workflow.",
  BRANCH_TRANSFER_PENDING:
    "Open account transfers involving the source branch must be resolved through their normal workflow.",
  MANAGER_HAS_ACTIVE_BRANCHES:
    "This Manager still has active branch assignments.",
  MANAGER_ALREADY_INACTIVE: "The Manager is already inactive.",
  MANAGER_DEACTIVATION_POLICY_UNAVAILABLE:
    "The bank’s Manager grace-period policy is temporarily unavailable.",
  MANAGER_REACTIVATION_INELIGIBLE:
    "The bank did not confirm completed deactivation eligibility for this Manager.",
  CURRENT_PASSWORD_INVALID: "The current password is incorrect.",
  INVALID_OTP:
    "The verification code is incorrect. Check the code from your email.",
  INVALID_CHALLENGE:
    "The bank could not verify this authorization or the employee’s eligibility.",
  CHALLENGE_EXPIRED:
    "The verification window has expired. Authorize the same reviewed request again.",
  OTP_ATTEMPTS_EXCEEDED:
    "The verification attempt limit was reached. Authorize the same reviewed request again when available.",
  PROVISIONING_CHALLENGE_IN_PROGRESS:
    "Another authorization for this action is still open at the bank.",
  EMPLOYEE_IDENTITY_CONFLICT:
    "The bank found a conflicting employee login ID, employee number or email.",
  PROVISIONING_STEP_UP_UNAVAILABLE:
    "Authorization is temporarily unavailable. Re-enter your password to recover the same request when available.",
  IDEMPOTENCY_CONFLICT:
    "The bank could not match the original request. Its outcome remains unconfirmed.",
};
export const errorMessage = (error) => messages[error?.code] ?? error?.message;
