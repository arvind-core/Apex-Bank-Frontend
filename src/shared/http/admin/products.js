import { z } from "zod";
import { adminId, strip } from "../admin-fields";
import { utc, instantKey } from "../history-paths";
import { decimalSchema, exactJson, fixed, responseDecimal } from "./exact";

const strict = z.strictObject;
export const productCode = z
  .string()
  .regex(/^[A-Z0-9][A-Z0-9_-]{0,47}(?![\s\S])/, {
    message:
      "Use up to 48 letters, digits, underscores or hyphens. Start with a letter or digit.",
  });
export const productText = (limit, emptyAllowed = false) =>
  z
    .string()
    .min(emptyAllowed ? 0 : 1)
    .refine(
      (value) => value.length <= limit,
      `Use at most ${limit} characters.`,
    )
    .refine(
      (value) => value === strip(value) && !/[\p{Cc}\p{Cs}]/u.test(value),
      "Enter text without control characters.",
    );

export const productTermFields = {
  minimumAmount: ["INR", 1, 10000000, 2],
  maximumAmount: ["INR", 1, 10000000, 2],
  annualInterestRate: ["percent", 0, 60, 4],
  minimumTenureMonths: ["months", 1, 360, 0],
  maximumTenureMonths: ["months", 1, 360, 0],
  minimumAge: ["years", 18, 100, 0],
  maximumAge: ["years", 18, 100, 0],
  minimumTrustScore: ["points", 1, 100, 0],
  processingFeeRate: ["percent", 0, 10, 4],
  earlyClosureFeeRate: ["percent", 0, 10, 4],
  overdueFee: ["INR", 0, 10000, 2],
};
function termFields(wire) {
  return Object.fromEntries(
    Object.entries(productTermFields).map(([key, [, min, max, scale]]) => {
      if (!scale)
        return [
          key,
          z.int({ error: "Enter a whole number." }).min(min).max(max),
        ];
      const schema = decimalSchema(scale, min, max);
      return [key, wire ? responseDecimal(schema, scale) : schema];
    }),
  );
}
function ordered(values, ctx) {
  if (ctx.issues.length) return;
  for (const [lo, hi, name] of [
    ["minimumAmount", "maximumAmount", "amount"],
    ["minimumTenureMonths", "maximumTenureMonths", "tenure"],
    ["minimumAge", "maximumAge", "age"],
  ]) {
    if (
      lo === "minimumAmount"
        ? fixed(values[lo], 2) > fixed(values[hi], 2)
        : values[lo] > values[hi]
    )
      ctx.addIssue({
        code: "custom",
        path: [hi],
        message: `Maximum ${name} must be at least the minimum.`,
      });
  }
}
const info = {
  name: productText(120),
  description: productText(1000, true),
  active: z.boolean(),
};
export const productEdit = strict({
  ...info,
  ...termFields(false),
}).superRefine(ordered);
export const productCreate = productEdit.safeExtend({ code: productCode });
export const productPatch = strict({ ...info, ...termFields(false) })
  .partial()
  .extend({
    expectedVersion: z
      .int()
      .min(1)
      .max(Number.MAX_SAFE_INTEGER - 1),
  })
  .refine((value) => Object.keys(value).length >= 2);
const product = strict({
  productId: adminId,
  code: productCode,
  ...info,
  terms: strict(termFields(true)).superRefine(ordered),
  version: z.int().positive(),
  createdAt: utc,
  updatedAt: utc,
}).refine(
  (value) => instantKey(value.createdAt) <= instantKey(value.updatedAt),
);
export const productFilters = strict({
  page: z.int().min(0).max(10000).optional(),
  pageSize: z.int().min(1).max(100).optional(),
  active: z.boolean().optional(),
});
const page = strict({
  content: z.array(product).max(100),
  page: z.int().nonnegative(),
  pageSize: z.int().positive(),
  hasNext: z.boolean(),
});
export const productFields = ({ name, description, active, terms }) => ({
  name,
  description,
  active,
  ...terms,
});
export function proposedProduct(current, patch) {
  const changes = { ...patch };
  delete changes.expectedVersion;
  const original = productFields(current);
  return Object.keys(changes).every((key) => changes[key] !== original[key])
    ? productEdit.safeParse({ ...original, ...changes }).data
    : null;
}
export function productJson(body) {
  return exactJson(
    body,
    (_, key) =>
      Object.hasOwn(productTermFields, key) && productTermFields[key][3] > 0,
  );
}

export function productResponse(spec, args, result, context) {
  if (spec.kind === "productList") {
    const data = page.safeParse(result.data).data;
    const { page: expected = 0, pageSize = 20, active } = args.params ?? {};
    if (
      !data ||
      data.page !== expected ||
      data.pageSize !== pageSize ||
      data.content.length > pageSize ||
      (data.hasNext && data.content.length !== pageSize)
    )
      return null;
    // The query orders by code using the database's collation.
    const ids = new Set();
    const codes = new Set();
    for (const row of data.content) {
      if (
        ids.has(row.productId) ||
        codes.has(row.code) ||
        (active !== undefined && row.active !== active)
      )
        return null;
      ids.add(row.productId);
      codes.add(row.code);
    }
    return data;
  }
  const data = product.safeParse(result.data).data;
  if (!data || (spec.id && data.productId !== spec.id)) return null;
  if (spec.kind === "productDetail") return data;
  const current = context?.current;
  const create = spec.kind === "productCreate";
  if (create) {
    if (
      data.code !== args.body.code ||
      data.version !== 1 ||
      data.createdAt !== data.updatedAt ||
      (result.location !== undefined &&
        result.location !== "/api/v1/admin/loan-products/" + data.productId)
    )
      return null;
  } else if (
    !current ||
    data.version !== args.body.expectedVersion + 1 ||
    data.code !== current.code ||
    data.createdAt !== current.createdAt ||
    instantKey(data.updatedAt) < instantKey(current.updatedAt)
  )
    return null;
  const proposed = create ? args.body : context.proposed;
  return Object.entries(productFields(data)).every(
    ([key, value]) => value === proposed?.[key],
  )
    ? data
    : null;
}
