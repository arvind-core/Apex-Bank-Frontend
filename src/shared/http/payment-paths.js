import { z } from "zod";
import { isCanonicalUuid } from "./paths";
import { validUpiPin } from "./upi-paths";
import { codeSchema } from "@/shared/verification/email-code";

export const beneficiaries = "/beneficiaries";
export const moneyRequests = "/money-requests";
export const schedules = "/scheduled-payments";
export const isInstructionPath = (path) =>
  typeof path === "string" &&
  [moneyRequests, schedules].some(
    (base) => path === base || path.startsWith(base + "/"),
  );
export const instructionPath = (base, id) =>
  [moneyRequests, schedules].includes(base) && isCanonicalUuid(id)
    ? base + "/" + id
    : null;
export const isAcceptance = (path) =>
  typeof path === "string" &&
  path.startsWith(moneyRequests + "/") &&
  path === instructionPath(moneyRequests, path.split("/")[2]) + "/accept";
export const transfers = "/transfers";
export const paymentPaths = Object.freeze({
  ACCOUNT_IFSC: transfers + "/account-ifsc",
  UPI: transfers + "/upi",
  PHONE: transfers + "/phone",
  OWN_ACCOUNT: transfers + "/own-account",
});
export const paymentPath = (method) =>
  Object.hasOwn(paymentPaths, method) ? paymentPaths[method] : null;
export const beneficiaryPath = (id) =>
  isCanonicalUuid(id) ? beneficiaries + "/" + id : null;
export const challengePath = (base, id) =>
  [beneficiaries, transfers, moneyRequests, schedules].includes(base) &&
  isCanonicalUuid(id)
    ? base + "/challenges/" + id + "/verify"
    : null;
export const isPaymentApi = (path) =>
  typeof path === "string" &&
  /^\/(?:api\/v1\/)?(?:transfers|beneficiaries|money-requests|scheduled-payments)(?:[^\w-]|$)/i.test(
    path,
  );
export const isTransferWrite = (path) =>
  Object.values(paymentPaths).includes(path);
export const isBeneficiaryDetail = (path) =>
  typeof path === "string" &&
  path === beneficiaryPath(path.slice(beneficiaries.length + 1));

export const uuid = z.string().refine(isCanonicalUuid);
export const accountNumber = z
  .string()
  .regex(/^[0-9]{12}$/, "Enter a 12-digit account number.");
export const ifsc = z
  .string()
  .regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, "Enter a valid 11-character IFSC.");
export const phoneNumber = z
  .string()
  .regex(
    /^[6-9][0-9]{9}$/,
    "Enter a 10-digit mobile number starting with 6, 7, 8 or 9.",
  );
// Payment lookup accepts numeric prefixes, including default phone addresses.
export const upiAddress = z
  .string()
  .regex(
    /^[a-z0-9][a-z0-9._-]{2,29}@[a-z0-9]+(?:[.-][a-z0-9]+)*$/,
    "Enter a valid UPI ID.",
  )
  .refine(
    (value) => value.split("@")[1]?.length <= 63,
    "Check the UPI domain.",
  );
export const accountRecipient = z.strictObject({ accountNumber, ifsc });
// String.strip() uses Java whitespace, which excludes non-breaking spaces.
const whitespace =
  "[\\t-\\r\\x1c-\\x20\\u1680\\u2000-\\u2006\\u2008-\\u200a\\u2028\\u2029\\u205f\\u3000]";
const padding = new RegExp("^" + whitespace + "+|" + whitespace + "+$", "gu");
export const strip = (value) => value.replace(padding, "");
export const label = (max) =>
  z
    .string()
    .refine((value) => value.length <= max)
    .refine(
      (value) =>
        !/[\p{Cc}\p{Cs}]/u.test(value) &&
        strip(value) === value &&
        value.length > 0,
    );
export const nickname = label(80);
export const remark = label(500);
export const decimal = z.string().regex(/^(?:0|[1-9]\d{0,16})(?:\.\d{1,2})?$/);
export const positive = decimal.refine((value) => /[1-9]/.test(value));
const direct = z.discriminatedUnion("transferMethod", [
  accountRecipient.extend({ transferMethod: z.literal("ACCOUNT_IFSC") }),
  z.strictObject({ transferMethod: z.literal("UPI"), upiAddress }),
  z.strictObject({ transferMethod: z.literal("PHONE"), phoneNumber }),
]);
const destinations = {
  ACCOUNT_IFSC: [
    { destinationAccountNumber: accountNumber, destinationIfsc: ifsc },
    { beneficiaryId: uuid },
  ],
  UPI: [{ destinationUpiAddress: upiAddress }],
  PHONE: [{ destinationPhoneNumber: phoneNumber }],
  OWN_ACCOUNT: [{ destinationAccountId: uuid }],
};
export const needsPin = (method) => method === "UPI" || method === "PHONE";
export const calendarDay = z.iso
  .date()
  .refine((value) => !value.startsWith("0000"));
export const scheduledTime = z
  .string()
  .refine(
    (value) =>
      calendarDay.safeParse(value.slice(0, 10)).success &&
      /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:00\+05:30$/.test(value),
  );
export const scheduleStates = ["SCHEDULED", "PROCESSING", "SUCCESS", "FAILED"];
const paging = {
  page: z.int().min(0).max(2147483647),
  pageSize: z.literal(20),
};
const requestFilters = z.strictObject({
  ...paging,
  direction: z.enum(["INCOMING", "OUTGOING"]).optional(),
  status: z.literal("PENDING").optional(),
});
export const scheduleFilters = z
  .strictObject({
    ...paging,
    status: z.enum(scheduleStates).optional(),
    sourceAccountId: uuid.optional(),
    fromDate: calendarDay.optional(),
    toDate: calendarDay.optional(),
  })
  .refine(({ fromDate, toDate }) => !fromDate || !toDate || fromDate <= toDate);
const requestFields = {
  requesterUpiId: uuid,
  amount: positive,
  remark: remark.optional(),
};
const requestBody = z.union([
  z.strictObject({ ...requestFields, payerUpiId: upiAddress }),
  z.strictObject({ ...requestFields, payerPhoneNumber: phoneNumber }),
]);
const scheduleBody = z.strictObject({
  sourceAccountId: uuid,
  sourceUpiId: upiAddress,
  amount: positive,
  scheduledAt: scheduledTime,
  remark: remark.optional(),
  recipient: z.discriminatedUnion("type", [
    z.strictObject({ type: z.literal("UPI_ID"), value: upiAddress }),
    z.strictObject({ type: z.literal("PHONE_NUMBER"), value: phoneNumber }),
  ]),
});
const authorization = {
  quoteId: uuid,
  upiPin: z.string().refine(validUpiPin),
  verificationChallengeId: uuid.optional(),
};
const keyed = z.strictObject({ "Idempotency-Key": uuid });
function instructionWrite(path, method, body, headers) {
  const id = path.split("/")[2];
  if (
    body !== undefined &&
    (!body ||
      Object.getPrototypeOf(body) !== Object.prototype ||
      Object.values(body).includes(undefined))
  )
    return false;
  if (method === "DELETE")
    return (
      path === instructionPath(schedules, id) &&
      body === undefined &&
      headers === undefined
    );
  if (method !== "POST") return false;
  if (headers === undefined) {
    if (path === schedules + "/quote")
      return scheduleBody.safeParse(body).success;
    if (
      path.endsWith("/quote") &&
      isAcceptance(path.slice(0, -"/quote".length))
    )
      return z.strictObject({ sourceAccountId: uuid }).safeParse(body).success;
    return false;
  }
  if (!keyed.safeParse(headers).success) return false;
  if (path === moneyRequests) return requestBody.safeParse(body).success;
  if (path === schedules)
    return scheduleBody.extend(authorization).safeParse(body).success;
  if (isAcceptance(path))
    return z
      .strictObject({ sourceAccountId: uuid, ...authorization })
      .safeParse(body).success;
  return (
    body === undefined &&
    ["decline", "cancel"].some(
      (action) => path === instructionPath(moneyRequests, id) + "/" + action,
    )
  );
}
export function isPaymentRead({
  path,
  method = "GET",
  body,
  params,
  headers,
  responseMedia,
}) {
  if (
    method !== "GET" ||
    body !== undefined ||
    headers !== undefined ||
    responseMedia !== undefined
  )
    return false;
  if (typeof path !== "string") return false;
  if (path === moneyRequests) return requestFilters.safeParse(params).success;
  if (path === schedules) return scheduleFilters.safeParse(params).success;
  if (
    [moneyRequests, schedules].some(
      (base) => path === instructionPath(base, path.split("/")[2]),
    )
  )
    return params === undefined;
  if (isBeneficiaryDetail(path)) return params === undefined;
  return (
    path === beneficiaries &&
    z
      .strictObject({
        page: z.int().min(0).max(2147483647),
        pageSize: z.literal(20),
      })
      .safeParse(params).success
  );
}

export function isPaymentWrite({
  path,
  method,
  body,
  headers,
  params,
  responseMedia,
}) {
  if (params !== undefined || responseMedia !== undefined) return false;
  if (typeof path !== "string") return false;
  if (isInstructionPath(path) && !path.includes("/challenges/"))
    return instructionWrite(path, method, body, headers);
  if (isBeneficiaryDetail(path))
    return (
      headers === undefined &&
      ((method === "DELETE" && body === undefined) ||
        (method === "PATCH" &&
          z.strictObject({ nickname: nickname.nullable() }).safeParse(body)
            .success))
    );
  if (method !== "POST") return false;
  const final = isTransferWrite(path);
  if (
    final
      ? !z.strictObject({ "Idempotency-Key": uuid }).safeParse(headers).success
      : headers !== undefined
  )
    return false;
  if (path === beneficiaries)
    return (
      z
        .strictObject({ verificationId: uuid, verificationChallengeId: uuid })
        .safeParse(body).success &&
      body.verificationId === body.verificationChallengeId
    );
  if (path === beneficiaries + "/verify-recipient")
    return accountRecipient.safeParse(body).success;
  if (path === transfers + "/verify-recipient")
    return direct.safeParse(body).success;
  const [, base, , id] = path.split("/");
  if (path === challengePath("/" + base, id))
    return (
      Object.keys(body ?? {}).length === 1 &&
      Object.hasOwn(body ?? {}, "code") &&
      codeSchema().safeParse(body).success
    );
  const rail = Object.keys(paymentPaths).find(
    (key) => path === paymentPaths[key] + (final ? "" : "/quote"),
  );
  if (!rail) return false;
  const fields = {
    sourceAccountId: uuid,
    amount: positive,
    remark: remark.optional(),
    ...(final && {
      quoteId: uuid,
      verificationChallengeId: uuid.optional(),
      ...(needsPin(rail) && { upiPin: z.string().refine(validUpiPin) }),
    }),
  };
  return (
    destinations[rail].some(
      (destination) =>
        z.strictObject({ ...fields, ...destination }).safeParse(body).success,
    ) && body.sourceAccountId !== body.destinationAccountId
  );
}

// Amounts remain canonical decimal text until this JSON boundary.
export function exactNumericJson(body, field, schema) {
  if (!Object.hasOwn(body, field)) return JSON.stringify(body);
  const value = schema.parse(body[field]);
  return JSON.stringify({ ...body, [field]: JSON.rawJSON(value) });
}

export function paymentJson(body) {
  return exactNumericJson(body, "amount", positive);
}
