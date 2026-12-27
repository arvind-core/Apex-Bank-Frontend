import { z } from "zod";
import { isCanonicalUuid } from "./paths";
import { validUpiPin } from "./upi-paths";
import { codeSchema } from "@/shared/verification/email-code";

export const beneficiaries = "/beneficiaries";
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
  [beneficiaries, transfers].includes(base) && isCanonicalUuid(id)
    ? base + "/challenges/" + id + "/verify"
    : null;
export const isPaymentApi = (path) =>
  typeof path === "string" &&
  /^\/(?:api\/v1\/)?(?:transfers|beneficiaries)(?:[^\w-]|$)/i.test(path);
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
    .max(max)
    .refine(
      (value) =>
        !/\p{Cc}/u.test(value) && strip(value) === value && value.length > 0,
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
export function paymentJson(body) {
  if (!Object.hasOwn(body, "amount")) return JSON.stringify(body);
  const amount = positive.parse(body.amount);
  return JSON.stringify({ ...body, amount: JSON.rawJSON(amount) });
}
