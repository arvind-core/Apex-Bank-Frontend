import { z } from "zod";
export const cardPin = z.string().regex(/^[0-9]{4,12}$/);
export const cardCode = z.string().regex(/^[0-9]{4,8}$/);
export const merchantName = z
  .string()
  .min(1)
  .max(160)
  .refine((value) => value === value.trim() && !/[\p{Cc}\p{Cs}]/u.test(value));
export const merchantCategory = z.string().regex(/^[A-Z][A-Z0-9_]{0,39}$/);

export function exact(schema, value) {
  return Boolean(
    value &&
    Object.getPrototypeOf(value) === Object.prototype &&
    Reflect.ownKeys(value).every(
      (key) =>
        typeof key === "string" &&
        Object.getOwnPropertyDescriptor(value, key)?.enumerable &&
        Object.getOwnPropertyDescriptor(value, key)?.value !== undefined,
    ) &&
    schema.safeParse(value).success,
  );
}
