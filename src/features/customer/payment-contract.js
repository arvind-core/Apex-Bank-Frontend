import { z } from "zod";
import {
  accountNumber,
  ifsc,
  nickname,
  phoneNumber,
  positive,
  strip,
  upiAddress,
  uuid,
  needsPin,
} from "@/shared/http/payment-paths";
import {
  holder,
  instant,
  money,
  paise,
  parseReceipt,
} from "@/shared/http/payment-receipt";
import { profilePhotoPath } from "@/shared/http/paths";
import { beforeEnd, clockSample } from "./upi-operation";
import { parsePinChallenge } from "./upi-pin-operation";

const ascii = z.string().regex(/^[\x20-\x7e]*$/, "Use ASCII characters only.");
const inputAccount = {
  accountNumber: z.string().transform(strip).pipe(accountNumber),
  ifsc: ascii.transform((value) => strip(value).toUpperCase()).pipe(ifsc),
};
export const recipientSchemas = {
  ACCOUNT_IFSC: z.object(inputAccount),
  PHONE: z.object({
    phoneNumber: z.string().transform(strip).pipe(phoneNumber),
  }),
  UPI: z.object({
    upiAddress: ascii
      .transform((value) => strip(value).toLowerCase())
      .pipe(upiAddress),
  }),
  OWN_ACCOUNT: z.object({
    destinationAccountId: z
      .string()
      .refine(
        (value) => uuid.safeParse(value).success,
        "Select a destination account.",
      ),
  }),
  SAVED: z.object({ beneficiaryId: uuid }),
};
const textInput = (size) =>
  z
    .string()
    .refine(
      (value) => value.length <= size,
      "Use at most " + size + " characters.",
    )
    .refine(
      (value) => !/[\p{Cc}\p{Cs}]/u.test(value),
      "Remove control characters.",
    )
    .transform(strip);
export const nicknameInput = z.object({
  nickname: textInput(80).pipe(nickname),
});
export const amountInput = z
  .string()
  .regex(/^\d+(?:\.\d{1,2})?$/, "Enter rupees with up to two decimal places.")
  .transform((value) => value.replace(/^0+(?=\d)/, ""))
  .refine(
    (value) => positive.safeParse(value).success,
    "Enter a positive amount up to 17 digits before the decimal.",
  );
export const paymentInput = z.object({
  sourceAccountId: z
    .string()
    .refine(
      (value) => uuid.safeParse(value).success,
      "Select an active account.",
    ),
  amount: amountInput,
  remark: textInput(500),
});

export function instruction(method, recipient, values) {
  const { sourceAccountId, amount, remark } = paymentInput.parse(values);
  const destination = recipient.beneficiaryId
    ? { beneficiaryId: recipient.beneficiaryId }
    : {
        ACCOUNT_IFSC: {
          destinationAccountNumber: recipient.accountNumber,
          destinationIfsc: recipient.ifsc,
        },
        UPI: { destinationUpiAddress: recipient.upiAddress },
        PHONE: { destinationPhoneNumber: recipient.phoneNumber },
        OWN_ACCOUNT: { destinationAccountId: recipient.destinationAccountId },
      }[method];
  if (sourceAccountId === destination.destinationAccountId) return null;
  return Object.freeze({
    sourceAccountId,
    ...destination,
    amount,
    ...(remark && { remark }),
  });
}

export const recipientSchema = z.object({
  accountNumber,
  ifsc,
  accountHolderName: holder,
});
const beneficiary = z
  .object({
    beneficiaryId: uuid,
    status: z.enum(["COOLING", "USABLE"]),
    nickname: nickname.nullish().transform((value) => value ?? null),
    recipient: recipientSchema,
    usableAt: instant,
  })
  .refine((item) => item.status === "USABLE" || !item.nickname);
export function parseBeneficiary(data, id) {
  const parsed = beneficiary.safeParse(data);
  if (!parsed.success || (id && parsed.data.beneficiaryId !== id)) return null;
  return parsed.data;
}
const count = z.int().nonnegative();
const list = z.object({
  items: z.array(beneficiary).max(20),
  page: count,
  pageSize: z.literal(20),
  totalPages: count,
  totalElements: count,
});
export function parseBeneficiaries(data, page) {
  const result = list.safeParse(data);
  if (!result.success) return null;
  const value = result.data;
  if (
    value.page !== page ||
    value.totalPages !== Math.ceil(value.totalElements / 20) ||
    value.items.length !==
      Math.min(20, Math.max(0, value.totalElements - page * 20)) ||
    new Set(value.items.map((item) => item.beneficiaryId)).size !==
      value.items.length
  )
    return null;
  return value;
}
export const sameRecipient = (a, b) =>
  a.accountNumber === b.accountNumber &&
  a.ifsc === b.ifsc &&
  a.accountHolderName === b.accountHolderName;
export const sameBeneficiary = (a, b) =>
  a?.beneficiaryId === b?.beneficiaryId &&
  a?.status === b?.status &&
  a?.nickname === b?.nickname &&
  a?.usableAt === b?.usableAt &&
  sameRecipient(a.recipient, b.recipient);

const verified = z.object({
  transferMethod: z.string(),
  verified: z.literal(true),
  recipient: z.object({
    accountHolderName: holder,
    profilePhoto: z.unknown().optional(),
  }),
});
const grant = z.object({
  available: z.literal(true),
  url: z.string(),
  expiresAt: instant,
  updatedAt: instant,
});
export function parseVerification(response, method, input) {
  if (response.status !== 200 || response.error) return null;
  const result = verified.safeParse(response.data);
  if (!result.success || result.data.transferMethod !== method) return null;
  const raw = response.data.recipient;
  const echoed = recipientSchemas[method].safeParse(raw);
  if (
    !echoed.success ||
    Object.keys(input).some((key) => input[key] !== raw[key])
  )
    return null;
  const recipient = {
    ...input,
    accountHolderName: result.data.recipient.accountHolderName,
  };
  const photo = method === "PHONE" && grant.safeParse(raw.profilePhoto);
  const path =
    photo?.success &&
    Date.parse(photo.data.updatedAt) < Date.parse(photo.data.expiresAt) &&
    profilePhotoPath(photo.data.url);
  return {
    recipient,
    photo: path ? { path, expiresAt: photo.data.expiresAt } : null,
  };
}

export function parseBeneficiaryVerification(response, input, started) {
  if (response.status !== 200 || response.error) return null;
  const parsed = recipientSchema
    .extend({
      status: z.literal("VERIFIED"),
      verificationId: uuid,
      challengeId: uuid,
    })
    .safeParse(response.data);
  if (
    !parsed.success ||
    parsed.data.verificationId !== parsed.data.challengeId ||
    parsed.data.accountNumber !== input.accountNumber ||
    parsed.data.ifsc !== input.ifsc
  )
    return null;
  // The beneficiary controller labels recipient verification VERIFIED while the email challenge is pending.
  const challenge = parsePinChallenge(
    {
      status: 202,
      data: { ...response.data, status: "SECOND_FACTOR_REQUIRED" },
    },
    "request",
    started,
  );
  return (
    challenge && { recipient: recipientSchema.parse(parsed.data), challenge }
  );
}

export function parsePaymentChallenge(
  response,
  started,
  previous,
  verify = false,
) {
  const challenge = parsePinChallenge(
    response,
    verify ? "verify" : "request",
    started,
    previous,
  );
  if (!challenge || challenge.verified !== verify) return null;
  if (
    !verify &&
    previous &&
    previous.id === challenge.id &&
    previous.codeLength !== challenge.codeLength
  )
    return null;
  if (
    !verify &&
    previous &&
    response.data.resendOutcome === "REUSED" &&
    previous.id !== challenge.id
  )
    return null;
  if (verify && Date.parse(response.data.serverTime) >= previous.end.expiry)
    return null;
  if (
    verify &&
    (response.data.codeLength !== undefined ||
      response.data.resendAvailableAt !== undefined)
  )
    return null;
  return challenge;
}
export function deadline(instant, started, serverDate) {
  const server = Date.parse(serverDate);
  const base =
    Number.isFinite(server) && new Date(server).toUTCString() === serverDate
      ? server
      : started.wall;
  const expiry = Date.parse(instant);
  const offset = expiry - base;
  return { expiry, wall: started.wall + offset, mono: started.mono + offset };
}
const quote = z.strictObject({
  quoteId: uuid,
  principal: money,
  fee: money,
  totalDebit: money,
  recipientName: holder,
  expiresAt: instant,
});
export function parseQuote(
  response,
  body,
  recipient,
  started,
  now = clockSample(),
) {
  if (response.status !== 200 || response.error) return null;
  const parsed = quote.safeParse(response.data);
  if (!parsed.success) return null;
  const { quoteId, principal, fee, totalDebit, recipientName, expiresAt } =
    parsed.data;
  const end = deadline(expiresAt, started, response.serverDate);
  if (
    paise(principal) !== paise(body.amount) ||
    paise(totalDebit) !== paise(principal) + paise(fee) ||
    recipientName !== recipient.accountHolderName ||
    !beforeEnd(end, now)
  )
    return null;
  return { quoteId, principal, fee, totalDebit, expiresAt, end };
}

export function matchReceipt(response, review) {
  const item = parseReceipt(response.data, response.status);
  const { method, body, recipient, quote } = review;
  if (
    !item ||
    response.error ||
    item.transferMethod !== (needsPin(method) ? "UPI" : method) ||
    item.sourceAccountId !== body.sourceAccountId ||
    paise(item.amount) !== paise(body.amount) ||
    item.remark !== body.remark ||
    item.accountHolderName !== recipient.accountHolderName ||
    (item.status === "SUCCESS" && paise(item.fees) !== paise(quote.fee))
  )
    return null;
  if (
    method === "OWN_ACCOUNT" &&
    (item.destinationAccountId !== body.destinationAccountId ||
      !item.destinationAccountNumber.endsWith(
        recipient.maskedAccountNumber.slice(-4),
      ) ||
      item.destinationIfsc !== recipient.ifsc)
  )
    return null;
  if (
    method === "ACCOUNT_IFSC" &&
    (item.destinationAccountNumber !== recipient.accountNumber ||
      item.destinationIfsc !== recipient.ifsc)
  )
    return null;
  return item;
}
