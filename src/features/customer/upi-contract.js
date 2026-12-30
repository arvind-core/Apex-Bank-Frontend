import { z } from "zod";
import {
  isUpiUuid,
  validUpiPin,
  validUpiPrefix,
} from "@/shared/http/upi-paths";

const id = z.string().refine(isUpiUuid);
const address = z
  .string()
  .regex(/^[a-z0-9][a-z0-9._-]{2,29}@[a-z0-9]+(?:[.-][a-z0-9]+)*(?![\s\S])/)
  .refine((value) => value.split("@")[1]?.length <= 63);

const details = z
  .object({
    upiId: id,
    upiAddress: address,
    type: z.enum(["DEFAULT_PHONE", "CUSTOM"]),
    accountId: id.nullable(),
    status: z.enum(["RESERVED", "ACTIVE"]),
    isPrimary: z.boolean(),
  })
  .refine((item) => {
    const prefix = upiPrefix(item);
    if (item.type === "CUSTOM")
      return (
        item.status === "ACTIVE" &&
        item.accountId !== null &&
        validUpiPrefix(prefix)
      );
    return (
      /^[6-9][0-9]{9}$/.test(prefix) &&
      !item.isPrimary &&
      (item.status === "ACTIVE") === (item.accountId !== null)
    );
  });

const list = z.object({ items: z.array(details) }).refine(({ items }) => {
  const unique = (entries) => new Set(entries).size === entries.length;
  return (
    unique(items.map((item) => item.upiId)) &&
    unique(items.map((item) => item.upiAddress)) &&
    items.filter((item) => item.type === "DEFAULT_PHONE").length <= 1 &&
    unique(items.filter((item) => item.isPrimary).map((item) => item.accountId))
  );
});

const destination = z.object({ accountId: id, upiAddress: address });
const parse = (schema, data) => {
  const result = schema.safeParse(data);
  return result.success ? result.data : null;
};

export const parseUpis = (data) => parse(list, data);
const pinStatus = z.strictObject({ configured: z.boolean() });
export const parsePinStatus = (data) => parse(pinStatus, data);
export const parseUpi = (data) => parse(details, data);
export const parseUpiDestination = (data) => parse(destination, data);
export const defaultUpi = (items) =>
  items.find(({ type }) => type === "DEFAULT_PHONE");
export const customPrimary = (items, accountId) =>
  items.find((item) => item.isPrimary && item.accountId === accountId);
export const upiPrefix = ({ upiAddress }) => upiAddress.split("@")[0];

export const sameUpi = (left, right) =>
  left === right ||
  Boolean(
    left &&
    right &&
    left.upiId === right.upiId &&
    left.upiAddress === right.upiAddress &&
    left.accountId === right.accountId &&
    left.type === right.type &&
    left.status === right.status &&
    left.isPrimary === right.isPrimary,
  );

export function reviewedUpiStillListed(review, items) {
  if (!review || !items) return false;
  const { kind, target, previous, account } = review;
  if (kind === "create") return true;
  if (kind === "map") return sameUpi(defaultUpi(items), target);
  const current = items.find((item) => item.upiId === target.upiId);
  return (
    sameUpi(current, target) &&
    (kind !== "primary" ||
      sameUpi(customPrimary(items, account.accountId), previous))
  );
}

export const prefixSchema = z.object({
  prefix: z
    .string()
    .refine(
      validUpiPrefix,
      "Enter 3–30 ASCII letters, digits, dots, underscores or hyphens. Start with a letter or digit. A prefix of 8–12 digits is reserved.",
    )
    .transform((value) => value.toLowerCase()),
});
const pin = z.string().refine(validUpiPin, "Enter six digits from 0 to 9.");
export const pinSchema = (action) =>
  z
    .object({
      ...(action === "change" && { currentPin: pin }),
      newPin: pin,
      confirmation: pin,
    })
    .refine(({ newPin, confirmation }) => newPin === confirmation, {
      path: ["confirmation"],
      message: "The new PINs must match.",
    });
