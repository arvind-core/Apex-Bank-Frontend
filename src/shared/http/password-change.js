import { z } from "zod";
import { uuid } from "./payment-paths";
import { codeSchema } from "@/shared/verification/email-code";
import { isCanonicalUuid } from "./paths";

export const passwordPath = (audience) =>
  audience === "customer"
    ? "/auth/change-password"
    : audience === "employee"
      ? "/auth/employee/change-password"
      : null;
export const passwordVerifyPath = (audience, id) =>
  isCanonicalUuid(id) && passwordPath(audience)
    ? (audience === "customer" ? "/auth/challenges" : passwordPath(audience)) +
      "/" +
      id +
      "/verify"
    : null;
export const isPasswordPath = (path) =>
  typeof path === "string" &&
  /^\/+(?:api\/v1\/+)?auth\/+(?:employee\/+)?change-password(?:[^\w]|$)/i.test(
    path,
  );
const current = z
  .string()
  .min(1)
  .max(4096)
  .refine((value) => value.isWellFormed());
const replacement = z
  .string()
  .refine((value) => value.isWellFormed() && [...value].length <= 128);
const proposal = z.strictObject({
  currentPassword: current,
  newPassword: replacement,
});
const completion = proposal.extend({ verificationChallengeId: uuid });
const plain = (value) =>
  value &&
  Object.getPrototypeOf(value) === Object.prototype &&
  Reflect.ownKeys(value).every(
    (key) =>
      typeof key === "string" && Object.propertyIsEnumerable.call(value, key),
  );
export function passwordSpec(audience, args) {
  if (
    !passwordPath(audience) ||
    !plain(args) ||
    !plain(args.body) ||
    Object.keys(args).some(
      (key) => !["path", "body", "method"].includes(key),
    ) ||
    (args.method !== undefined && args.method !== "POST")
  )
    return null;
  const { path, body } = args;
  if (typeof path !== "string") return null;
  if (path === passwordPath(audience)) {
    const step = Object.hasOwn(body, "verificationChallengeId")
      ? "complete"
      : "start";
    const parsed = (step === "start" ? proposal : completion).safeParse(body);
    if (!parsed.success) return null;
    const { newPassword } = parsed.data;
    const employee = audience === "employee";
    if (
      [...newPassword].length < (employee ? 16 : 12) ||
      (employee && !/\S/u.test(newPassword))
    )
      return null;
    return { step, path, body: parsed.data };
  }
  const id = path.split("/").at(-2);
  const parsed = codeSchema().strict().safeParse(body);
  return path === passwordVerifyPath(audience, id) && parsed.success
    ? { step: "verify", path, body: parsed.data, id }
    : null;
}
