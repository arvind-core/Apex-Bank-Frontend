import { z } from "zod";
import { isCanonicalUuid } from "./paths";
import { calendarDay, uuid } from "./payment-paths";
import { exact } from "./card-fields";
import { codeSchema } from "@/shared/verification/email-code";

export const portfolioApi = "/loans";
export const issuedLoanApi = (id) =>
  isCanonicalUuid(id) ? portfolioApi + "/" + id : null;
export const loanStates = ["ACTIVE", "CLOSED"];
export const emiStates = [
  "PENDING",
  "OVERDUE",
  "PAID",
  "EARLY_SETTLED",
  "WAIVED",
];
export const servicingVersion = z.int().nonnegative();
export const installmentCount = z.int().min(1).max(360);
const nextDay = calendarDay.optional();
const paging = z.strictObject({
  page: z.int().min(0).max(10000).optional(),
  pageSize: z.int().min(1).max(100).optional(),
});
const dates = { fromDate: nextDay, toDate: nextDay };
export const servicingFilters = {
  portfolio: paging
    .extend({
      ...dates,
      loanProductId: uuid.optional(),
      status: z.enum(loanStates).optional(),
    })
    .refine(
      ({ fromDate, toDate }) => !fromDate || !toDate || fromDate <= toDate,
    ),
  emis: paging
    .extend({
      dueFrom: nextDay,
      dueTo: nextDay,
      status: z.enum(emiStates).optional(),
    })
    .refine(({ dueFrom, dueTo }) => !dueFrom || !dueTo || dueFrom <= dueTo),
  payments: paging
    .extend(dates)
    .refine(
      ({ fromDate, toDate }) => !fromDate || !toDate || fromDate <= toDate,
    ),
};

export function servicingReadPath(kind, id, emiId) {
  if (kind === "portfolio") return portfolioApi;
  const target = issuedLoanApi(id);
  if (!target) return null;
  if (kind === "detail") return target;
  if (kind === "emi")
    return isCanonicalUuid(emiId) ? target + "/emis/" + emiId : null;
  return ["summary", "emis", "payments", "early-closure-quote"].includes(kind)
    ? target + "/" + kind
    : null;
}

export function servicingReadKind(path) {
  if (path === portfolioApi) return "portfolio";
  const [, , id, section, emiId] = path.split("/");
  const kind = section === "emis" && emiId ? "emi" : (section ?? "detail");
  return path === servicingReadPath(kind, id, emiId) ? kind : null;
}

export function isServicingRead(path, params) {
  const kind = servicingReadKind(path);
  return Boolean(
    kind &&
    (params === undefined ||
      (Object.hasOwn(servicingFilters, kind) &&
        exact(servicingFilters[kind], params))),
  );
}

const segments = {
  mandate: "emi-payment-account",
  payment: "emi-payments",
  closure: "early-closure",
};
const source = { sourceAccountId: uuid };
const fields = {
  mandate: [z.strictObject({ accountId: uuid })],
  payment: [
    z.strictObject({ ...source, paymentMode: z.literal("DUE") }),
    z.strictObject({
      ...source,
      paymentMode: z.literal("ADVANCE"),
      numberOfEmis: installmentCount,
    }),
  ],
  closure: [z.strictObject({ ...source, asOf: calendarDay, servicingVersion })],
};
const keyed = z.strictObject({ "Idempotency-Key": uuid });

export function servicingCommandPath(operation, id, stage, challengeId) {
  const loan = issuedLoanApi(id);
  if (!loan || !Object.hasOwn(segments, operation)) return null;
  const path = loan + "/" + segments[operation];
  if (stage === "final") return path;
  if (stage === "start") return path + "/challenges";
  return stage === "verify" && isCanonicalUuid(challengeId)
    ? path + "/challenges/" + challengeId + "/verify"
    : null;
}

export function servicingWriteSpec({
  path,
  method,
  headers,
  body,
  params,
  responseMedia,
}) {
  if (
    params !== undefined ||
    responseMedia !== undefined ||
    !exact(keyed, headers)
  )
    return null;
  const [, , id, segment, , challengeId] = path.split("/");
  const operation = Object.keys(segments).find(
    (op) => segments[op] === segment,
  );
  if (!operation) return null;
  const stage = path.endsWith("/verify")
    ? "verify"
    : path.endsWith("/challenges")
      ? "start"
      : "final";
  if (
    path !== servicingCommandPath(operation, id, stage, challengeId) ||
    method !== (stage === "final" && operation === "mandate" ? "PUT" : "POST")
  )
    return null;
  const extra =
    stage === "final"
      ? { verificationChallengeId: uuid }
      : stage === "verify"
        ? codeSchema().shape
        : {};
  return fields[operation].some((schema) => exact(schema.extend(extra), body))
    ? { stage, operation, servicing: true }
    : null;
}

const pageNumbers = ["page", "pageSize"];
const loanNumbers = [
  "productVersion",
  "principal",
  "outstandingPrincipal",
  "processingFee",
  "netProceeds",
  "annualInterestRate",
  "processingFeeRate",
  "earlyClosureFeeRate",
  "overdueFee",
  "tenureMonths",
  "regularEmi",
  "finalEmi",
  "totalInterest",
  "amount",
];
const quoteNumbers = [
  "principal",
  "earnedUnpaidInterest",
  "overdueCharges",
  "closureFee",
  "amount",
];
const emiNumbers = [
  "installmentNumber",
  "amount",
  "principal",
  "interest",
  "remainingPrincipal",
  "lateCharge",
];
export const servicingIntegers = [
  "servicingVersion",
  "installmentNumber",
  "installmentsPaid",
  "installmentsRemaining",
  "overdueInstallments",
];
export function servicingNumbers(path, write) {
  if (write) {
    if (write.stage !== "final") return ["codeLength"];
    if (write.operation === "mandate") return ["servicingVersion"];
    if (write.operation === "payment")
      return ["totalPaid", "loanOutstandingPrincipal"];
    return ["totalPaid", "servicingVersion", ...quoteNumbers];
  }
  switch (servicingReadKind(path)) {
    case "portfolio":
      return [...pageNumbers, ...loanNumbers];
    case "emis":
      return [...pageNumbers, ...emiNumbers];
    case "emi":
      return emiNumbers;
    case "payments":
      return [
        ...pageNumbers,
        "amount",
        "principal",
        "interest",
        "charges",
        "closureFee",
      ];
    case "early-closure-quote":
      return ["servicingVersion", ...quoteNumbers];
    case "detail":
    case "summary":
      return [
        ...loanNumbers,
        ...quoteNumbers,
        "totalPaid",
        "installmentsPaid",
        "installmentsRemaining",
        "overdueInstallments",
        "remainingScheduledAmount",
        "outstandingAmount",
      ];
    default:
      return [];
  }
}
