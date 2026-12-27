import { z } from "zod";
import {
  accountNumber,
  decimal,
  ifsc,
  label,
  positive,
  remark,
  uuid,
} from "./payment-paths";

export const instant = z.iso
  .datetime()
  .refine(
    (value) => !value.startsWith("0000") && Number.isFinite(Date.parse(value)),
  );
export const holder = label(150);
export const money = z.union([z.int().nonnegative(), decimal]);
export const paise = (value) => {
  const [integer, fraction = ""] = String(value).split(".");
  return BigInt(integer + fraction.padEnd(2, "0"));
};

const acceptance = z.strictObject({
  status: z.enum(["PAID", "FAILED"]),
  transactionId: z
    .string()
    .regex(/^FT-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/),
  amount: money.refine((value) => positive.safeParse(String(value)).success),
  processedAt: instant,
  failureReason: z.literal("INSUFFICIENT_FUNDS").optional(),
});
export function parseAcceptance(data, status) {
  const result = acceptance.safeParse(data);
  if (!result.success) return null;
  const item = result.data;
  return (status === 200 && item.status === "PAID" && !item.failureReason) ||
    (status === 409 && item.status === "FAILED" && item.failureReason)
    ? item
    : null;
}
const receipt = z.object({
  transactionReference: z
    .string()
    .regex(/^FT-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/),
  status: z.enum(["SUCCESS", "FAILED"]),
  transferMethod: z.enum(["ACCOUNT_IFSC", "UPI", "OWN_ACCOUNT"]),
  amount: money.refine((value) => positive.safeParse(String(value)).success),
  fees: money,
  transactionAt: instant,
  sourceAccountId: uuid,
  destinationAccountId: uuid.optional(),
  destinationAccountNumber: accountNumber.optional(),
  destinationIfsc: ifsc.optional(),
  accountHolderName: holder,
  remark: remark.optional(),
  failureReason: z.literal("INSUFFICIENT_FUNDS").optional(),
});

export function parseReceipt(data, status) {
  const result = receipt.safeParse(data);
  if (!result.success) return null;
  const item = result.data;
  if (
    item.status === "FAILED"
      ? status !== 409 || !item.failureReason || paise(item.fees) !== 0n
      : status !== 201 || item.failureReason
  )
    return null;
  const own = item.transferMethod === "OWN_ACCOUNT";
  if (
    own !== Boolean(item.destinationAccountId) ||
    item.destinationAccountId === item.sourceAccountId
  )
    return null;
  const exposed = item.transferMethod !== "UPI";
  if (
    exposed !== Boolean(item.destinationAccountNumber) ||
    exposed !== Boolean(item.destinationIfsc)
  )
    return null;
  return item;
}
