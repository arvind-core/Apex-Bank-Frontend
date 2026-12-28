import { issuedEmiPath } from "@/shared/navigation/customer-paths";
import { servicingReadPath } from "@/shared/http/servicing-paths";
import { apiPrefix, isCanonicalUuid } from "@/shared/http/paths";
import { loanApplicationApi } from "@/shared/http/loan-paths";
import { debitCardApi } from "@/shared/http/card-paths";
import * as z from "zod/mini";
import { formatBankDate, formatInr } from "@/shared/format";
import { isAccountId } from "@/shared/navigation/customer-paths";

export const accountTypes = ["SAVINGS", "CURRENT"];
export const accountStatuses = [
  "ACTIVE",
  "SUSPENDED",
  "CLOSURE_COOLING",
  "CLOSED",
];
export const pageSize = 20;
const accountType = z.enum(accountTypes);
const id = z.pipe(
  z.string().check(z.refine(isAccountId)),
  z.transform((value) => value.toLowerCase()),
);
const count = z.int().check(z.gte(0));
const amount = z
  .union([z.number(), z.string()])
  .check(
    z.refine(
      (value) =>
        formatInr(value) !== "Unavailable" &&
        value !== "masked" &&
        !/\s/.test(String(value)),
    ),
  );
const instant = z.iso
  .datetime()
  .check(z.refine((value) => formatBankDate(value) !== "Unavailable"));
const maskedAccount = z.string().check(z.regex(/^\*{4}[0-9]{4}$(?![\s\S])/));
const maskedCard = z.string().check(z.regex(/^\*{12}[0-9]{4}$(?![\s\S])/));
const branchName = z.string().check(
  z.maxLength(150),
  z.refine((value) => value.trim().length > 0 && !/\p{Cc}/u.test(value)),
);
const branch = z.object({
  branchId: z.optional(z.catch(id, undefined)),
  name: branchName,
  branchCode: z.string().check(z.regex(/^[A-Z0-9][A-Z0-9_-]{0,31}$(?![\s\S])/)),
  ifsc: z.string().check(z.length(11), z.regex(/^APEX0[0-9]{6}$/)),
});
const accountFields = {
  accountId: id,
  accountNumber: z.string().check(z.regex(/^[0-9]{12}$(?![\s\S])/)),
  accountType,
  status: z.enum(accountStatuses),
  branch,
  balance: amount,
  isPrimaryForDefaultPhoneUpi: z.boolean(),
};
function accountView({
  accountNumber,
  isPrimaryForDefaultPhoneUpi,
  ...fields
}) {
  return {
    ...fields,
    maskedAccountNumber: "****" + accountNumber.slice(-4),
    primary: isPrimaryForDefaultPhoneUpi,
  };
}
const summary = z.pipe(z.object(accountFields), z.transform(accountView));
const details = z.pipe(
  z.object({
    ...accountFields,
    branch: z.object({
      ...branch.shape,
      branchId: z.optional(z.catch(id, undefined)),
    }),
    createdAt: instant,
    updatedAt: instant,
    suspendedUntil: z.optional(instant),
    closureCoolingEndsAt: z.optional(instant),
    closedAt: z.optional(instant),
  }),
  z.transform(accountView),
);

const namedOption = z.object({
  code: accountType,
  name: branchName,
  available: z.boolean(),
});
const openingBranch = z.object({
  ...branch.shape,
  branchId: id,
  address: z.string().check(
    z.maxLength(255),
    z.refine((value) => value.trim().length > 0 && !/\p{Cc}/u.test(value)),
  ),
  active: z.boolean(),
});
const itemList = (item, field) =>
  z
    .object({ items: z.array(item) })
    .check(
      z.refine(
        ({ items }) =>
          new Set(items.map((item) => item[field])).size === items.length,
      ),
    );
const openingTypes = itemList(namedOption, "code");
const openingBranches = itemList(openingBranch, "branchId");

export function parseOpeningTypes(payload) {
  const result = z.safeParse(openingTypes, payload);
  return result.success ? result.data : null;
}

export function parseOpeningBranches(payload) {
  const result = z.safeParse(openingBranches, payload);
  return result.success
    ? { items: result.data.items.filter(({ active }) => active) }
    : null;
}

const openingReceipt = z.object({
  ...accountFields,
  status: z.literal("ACTIVE"),
  branch: z.object({ ...branch.shape, branchId: id }),
  balance: amount.check(
    z.refine(
      (value) =>
        /^\d{1,17}(?:\.\d{1,2})?$/.test(String(value)) &&
        /[1-9]/.test(String(value)),
    ),
  ),
});

export function parseOpeningReceipt(payload, body) {
  const result = z.safeParse(openingReceipt, payload);
  if (
    !result.success ||
    result.data.accountType !== body.accountType ||
    result.data.branch.branchId !== body.branchId
  )
    return null;
  const {
    accountId,
    accountNumber,
    accountType,
    branch,
    balance,
    isPrimaryForDefaultPhoneUpi,
  } = result.data;
  return {
    accountId,
    accountType,
    branch,
    maskedAccountNumber: "****" + accountNumber.slice(-4),
    openingBalance: balance,
    primaryAtOpening: isPrimaryForDefaultPhoneUpi,
  };
}
const page = z.object({
  items: z.array(summary).check(z.maxLength(pageSize)),
  page: count,
  pageSize: z.literal(pageSize),
  totalElements: count,
  totalPages: count,
});

export function parseAccounts(payload, requestedPage, filters) {
  const result = z.safeParse(page, payload);
  if (!result.success) return null;
  const value = result.data;
  if (
    value.page !== requestedPage ||
    value.totalPages !== Math.ceil(value.totalElements / pageSize) ||
    value.items.length !==
      Math.min(
        pageSize,
        Math.max(0, value.totalElements - requestedPage * pageSize),
      ) ||
    value.items.some(
      (item) =>
        (filters.status && filters.status !== item.status) ||
        (filters.accountType && filters.accountType !== item.accountType),
    )
  )
    return null;
  return value;
}

export function parseAccountDetails(payload, requestedId) {
  const result = z.safeParse(details, payload);
  return result.success && result.data.accountId === requestedId
    ? result.data
    : null;
}

const dashboardAccount = z
  .object({
    accountId: id,
    accountType,
    status: z.enum(["ACTIVE", "SUSPENDED", "CLOSURE_COOLING"]),
    maskedAccountNumber: maskedAccount,
    primary: z.boolean(),
    balance: z.nullable(amount),
  })
  .check(
    z.refine(
      ({ status, balance }) => (status === "ACTIVE") === (balance !== null),
    ),
  );

const amountsDue = z.object({
  overdueAmount: amount,
  nonOverdueAmount: amount,
});
const due = z.pipe(
  z.object({
    product: z.enum(["CREDIT_CARD", "LOAN"]),
    obligationId: id,
    dueDate: z.iso.date(),
    amount,
    overdue: z.boolean(),
    productId: z.optional(z.unknown()),
    detailPath: z.optional(z.unknown()),
  }),
  z.transform(({ productId, detailPath, ...item }) => {
    const path =
      item.product === "LOAN" && issuedEmiPath(productId, item.obligationId);
    return path &&
      detailPath ===
        apiPrefix + servicingReadPath("emi", productId, item.obligationId)
      ? { ...item, loanEmiPath: path }
      : item;
  }),
);
const request = z.object({
  requestId: id,
  requestType: z.enum([
    "ACCOUNT_CLOSURE",
    "BRANCH_TRANSFER",
    "PROFILE_CHANGE",
    "LOAN_APPLICATION",
    "CREDIT_CARD_APPLICATION",
    "DEBIT_CARD_LIMIT",
    "CREDIT_CARD_LIMIT",
    "MONEY_REQUEST",
    "SCHEDULED_PAYMENT",
  ]),
  status: z.enum([
    "PENDING",
    "PENDING_CURRENT_BRANCH_APPROVAL",
    "PENDING_DESTINATION_BRANCH_APPROVAL",
    "SCHEDULED",
    "PROCESSING",
    "PENDING_REVIEW",
    "OFFER_PENDING",
    "ACCEPTED_AWAITING_FUNDS",
    "APPLICATION",
  ]),
  summary: z.enum([
    "Account closure request",
    "Account branch transfer",
    "Profile change request",
    "Loan offer",
    "Accepted loan offer awaiting funds",
    "Loan application",
    "Credit card application",
    "Debit card limit request",
    "Credit card limit request",
    "Money request",
    "Scheduled payment",
  ]),
  validTill: z.nullish(instant),
  direction: z.nullish(z.enum(["INCOMING", "OUTGOING"])),
  maskedHint: z.nullish(z.union([maskedAccount, maskedCard])),
  navigation: z.optional(z.unknown()),
});
// Keep inconsistent loan navigation as plain dashboard text. Other
// request families still require their original identifiers.
const loanRequest = z.object({
  requestType: z.literal("LOAN_APPLICATION"),
  requestId: z.unknown(),
  status: z.string().check(z.maxLength(64)),
  summary: z.enum([
    "Loan application",
    "Loan offer",
    "Accepted loan offer awaiting funds",
  ]),
  validTill: z.nullish(instant),
  navigation: z.optional(z.unknown()),
});
const activity = z.object({
  transactionReference: z
    .string()
    .check(z.regex(/^[A-Za-z0-9_-]{1,64}$(?![\s\S])/)),
  transactionType: z.enum([
    "ACCOUNT_INITIAL_FUNDING",
    "ACCOUNT_TRANSFER",
    "DEBIT_CARD_PURCHASE",
    "CREDIT_CARD_PAYMENT",
    "CREDIT_CARD_CREDIT_SETTLEMENT",
    "LOAN_DISBURSEMENT",
    "LOAN_PAYMENT",
  ]),
  status: z.enum(["SUCCESS", "FAILED"]),
  amount,
  transactionAt: instant,
});
const dashboard = z
  .object({
    asOf: instant,
    combinedActiveBalance: amount,
    activeAccountCount: count,
    savings: z.nullable(dashboardAccount),
    current: z.nullable(dashboardAccount),
    upi: z.object({
      defaultAccountId: z.nullable(id),
      defaultAvailable: z.boolean(),
      availableCustomCount: count,
    }),
    pendingRequests: z
      .object({
        totalElements: count,
        items: z.array(z.union([loanRequest, request])).check(z.maxLength(3)),
      })
      .check(
        z.refine(
          ({ totalElements, items }) =>
            items.length === Math.min(3, totalElements),
        ),
      ),
    recentActivity: z.array(activity).check(z.maxLength(5)),
    nearestDues: z.array(due).check(z.maxLength(3)),
    dueTotals: z.object({ creditCards: amountsDue, loans: amountsDue }),
    creditCards: z.array(
      z.object({
        cardId: id,
        maskedCardNumber: maskedCard,
        status: z.enum(["ISSUED", "ACTIVE", "BLOCKED", "EXPIRED"]),
        outstandingAmount: amount,
        creditBalance: amount,
        due: amountsDue,
        nextUnpaidBill: z.nullable(
          due.check(z.refine(({ product }) => product === "CREDIT_CARD")),
        ),
      }),
    ),
    activeLoans: z.array(
      z.object({
        loanId: id,
        outstandingPrincipal: amount,
        due: amountsDue,
        nextInstallment: z.nullable(
          due.check(z.refine(({ product }) => product === "LOAN")),
        ),
      }),
    ),
  })
  .check(
    z.refine(
      ({ savings, current, upi }) =>
        (!savings || savings.accountType === "SAVINGS") &&
        (!current || current.accountType === "CURRENT") &&
        (!savings || !current || savings.accountId !== current.accountId) &&
        (!upi.defaultAvailable || upi.defaultAccountId !== null),
    ),
  );

export function parseDashboard(payload) {
  const result = z.safeParse(dashboard, payload);
  if (!result.success) return null;
  const data = result.data;
  data.pendingRequests.items = data.pendingRequests.items.map(
    ({ navigation, ...item }) => {
      if (
        item.requestType === "LOAN_APPLICATION" &&
        ["PENDING_REVIEW", "OFFER_PENDING", "ACCEPTED_AWAITING_FUNDS"].includes(
          item.status,
        ) &&
        isCanonicalUuid(item.requestId) &&
        (navigation == null ||
          (typeof navigation === "object" &&
            !Array.isArray(navigation) &&
            (!Object.hasOwn(navigation, "detailPath") ||
              navigation.detailPath ===
                apiPrefix + loanApplicationApi(item.requestId))))
      )
        return { ...item, loanApplicationId: item.requestId };
      if (item.requestType === "LOAN_APPLICATION")
        return { ...item, requestId: undefined, status: "UNAVAILABLE" };
      const cardId = navigation?.cardId;
      return item.requestType === "DEBIT_CARD_LIMIT" &&
        item.status === "PENDING" &&
        isCanonicalUuid(cardId) &&
        navigation.detailPath === apiPrefix + debitCardApi(cardId)
        ? { ...item, cardId }
        : item;
    },
  );
  return data;
}
