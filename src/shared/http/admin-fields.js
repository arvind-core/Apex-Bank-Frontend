import { z } from "zod";
import { isCanonicalUuid } from "./paths";
export const adminId = z.string().refine(isCanonicalUuid);
export const branchStatuses = ["ACTIVE", "INACTIVE", "CLOSED"];
// Match Java String.strip and trim for bank request normalization.
/* eslint-disable no-control-regex */
export const strip = (value) =>
  value.replace(
    /^[\u0009-\u000d\u001c-\u0020\u1680\u2000-\u2006\u2008-\u200a\u2028\u2029\u205f\u3000]+|[\u0009-\u000d\u001c-\u0020\u1680\u2000-\u2006\u2008-\u200a\u2028\u2029\u205f\u3000]+$/gu,
    "",
  );
export const javaTrim = (value) =>
  value.replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g, "");
const invalidText = /[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u;
/* eslint-enable no-control-regex */
export const normalizeAdminSearch = strip;
export const bankText = (limit) =>
  z
    .string()
    .min(1)
    .max(limit)
    .refine((value) => !invalidText.test(value) && /\P{Z}/u.test(value));
export const normalized = (limit, trim = strip) =>
  bankText(limit).refine((value) => trim(value) === value);
export const branchCode = z
  .string()
  .regex(/^[A-Z0-9][A-Z0-9_-]{0,31}(?![\s\S])/);

export const reason = normalized(500).refine((value) => value.length <= 500);
