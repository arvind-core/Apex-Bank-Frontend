import { z } from "zod";
import { canonicalId } from "./commands";

const clean = (limit, label) =>
  z
    .string()
    .trim()
    .min(1, `Enter ${label}.`)
    .max(limit)
    .refine((text) => text.isWellFormed(), "Enter valid text.");
const optional = (limit) =>
  z
    .string()
    .trim()
    .max(limit)
    .refine((text) => text.isWellFormed(), "Enter valid text.");
const loginId = clean(64, "your User ID").refine(
  (text) => !/[\p{Cc}]/u.test(text),
  "Remove control characters from your User ID.",
);
const email = clean(254, "your email address").pipe(
  z.email("Enter a valid email address."),
);
const currentPassword = z
  .string()
  .min(1, "Enter your password.")
  .max(4096)
  .refine((text) => text.isWellFormed(), "Enter a valid password.");
export const password = (audience) => {
  const minimum = audience === "employee" ? 16 : 12;
  return z
    .string()
    .refine((text) => text.isWellFormed(), "Enter a valid password.")
    .refine((text) => {
      const length = [...text].length;
      return length >= minimum && length <= 128;
    }, `Use ${minimum}–128 characters.`)
    .refine(
      (text) => audience !== "employee" || /\S/u.test(text),
      "Enter a password with a non-space character.",
    );
};
export const newPasswords = (audience) => ({
  newPassword: password(audience),
  confirmation: z.string(),
});
export const confirmed = (fields) =>
  z
    .object(fields)
    .refine(({ newPassword, confirmation }) => newPassword === confirmation, {
      path: ["confirmation"],
      message: "The passwords must match.",
    });
export const schemas = {
  login: z.object({ loginId, password: currentPassword }),
  id: z.object({ email }),
  reset: z.object({ loginId }),
  identity: z.object({
    fullName: clean(150, "your full name"),
    nickname: optional(150),
    dateOfBirth: z.iso
      .date("Enter a valid date of birth.")
      .refine(
        (value) => value <= new Date().toISOString().slice(0, 10),
        "Enter a date that is today or earlier.",
      ),
    email,
    phoneNumber: z
      .string()
      .regex(
        /^[6-9][0-9]{9}$/,
        "Enter a ten-digit mobile number beginning with 6, 7, 8 or 9.",
      ),
  }),
  address: z.object({
    line1: clean(255, "your street address"),
    line2: optional(255),
    city: clean(100, "your city"),
    state: clean(100, "your state or region"),
    postalCode: clean(32, "your postal code"),
    country: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{2}$/, "Enter a two-letter country code."),
  }),
  credentials: confirmed({ loginId, ...newPasswords("customer") }),
  invitation: confirmed({
    invitationReference: z
      .string()
      .trim()
      .regex(canonicalId, "Enter the invitation reference from your email."),
    invitationSecret: z
      .string()
      .min(1, "Enter the secret from your invitation.")
      .refine(
        (text) => text.isWellFormed(),
        "Enter a valid invitation secret.",
      ),
    ...newPasswords("employee"),
  }),
};
export const changeSchema = (audience) =>
  confirmed({ currentPassword, ...newPasswords(audience) });
export const codeSchema = (length) =>
  z.object({
    code: z
      .string()
      .regex(
        length ? new RegExp(`^[0-9]{${length}}$`) : /^[0-9]{1,12}$/,
        length
          ? `Enter all ${length} digits.`
          : "Enter the code using 1–12 digits.",
      ),
  });
