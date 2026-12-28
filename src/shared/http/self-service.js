import { z } from "zod";
import { uuid, phoneNumber, calendarDay } from "./payment-paths";
import { utc, instantKey } from "./history-paths";
import { profilePhotoPath, isCanonicalUuid } from "./paths";
import { codeSchema } from "@/shared/verification/email-code";

export const profile = "/customers/me";
export const preferences = profile + "/preferences";
export const photo = profile + "/profile-photo";
export const changes = "/customer-profile-change-requests";
export const mobile = profile + "/mobile-number/change";
export const email = profile + "/email";
export const telegram = profile + "/telegram-link";
export const pending = profile + "/pending-requests";
export const notifications = "/notifications";
export const unread = notifications + "/unread-count";
export const readAll = notifications + "/read-all";
export const idPath = (base, id) =>
  isCanonicalUuid(id) ? base + "/" + id : null;
export const notificationTypes =
  "PASSWORD_CHANGED UPI_PIN_CHANGED EMAIL_CHANGED MOBILE_CHANGED PROFILE_CHANGED PROFILE_REQUEST_DECIDED TELEGRAM_LINKED TELEGRAM_UNLINKED ACCOUNT_SUSPENDED ACCOUNT_REACTIVATED ACCOUNT_CLOSURE_DECIDED ACCOUNT_CLOSURE_COMPLETED TRANSACTION_SUCCESS TRANSACTION_FAILED MONEY_REQUEST_CREATED MONEY_REQUEST_RESOLVED MONEY_REQUEST_RECIPIENT_INVALID SCHEDULE_CREATED SCHEDULE_SUCCEEDED SCHEDULE_FAILED SCHEDULE_MISSED SCHEDULE_RECIPIENT_INVALID SCHEDULE_REMOVED CARD_PURCHASE_SUCCEEDED CARD_PURCHASE_FAILED CARD_PAYMENT_SUCCEEDED CARD_PAYMENT_FAILED CARD_PAYMENT_OVERDUE CARD_PAYMENT_SOURCE_UNAVAILABLE LOAN_PAYMENT_SUCCEEDED LOAN_PAYMENT_FAILED LOAN_PAYMENT_OVERDUE LOAN_COLLECTION_FAILED LOAN_OFFER_REVISED LOAN_APPLICATION_DECIDED BRANCH_TRANSFER_DECIDED BRANCH_TRANSFER_COMPLETED BRANCH_TRANSFER_FAILED FUNDING_REQUEST_PENDING FUNDING_REQUEST_RESOLVED".split(
    " ",
  );
export const priorities = ["LOW", "NORMAL", "HIGH"];
export const pendingStagesByType = {
  ACCOUNT_CLOSURE: ["PENDING"],
  BRANCH_TRANSFER: [
    "PENDING_CURRENT_BRANCH_APPROVAL",
    "PENDING_DESTINATION_BRANCH_APPROVAL",
    "SCHEDULED",
    "PROCESSING",
  ],
  PROFILE_CHANGE: ["PENDING"],
  LOAN_APPLICATION: [
    "PENDING_REVIEW",
    "OFFER_PENDING",
    "ACCEPTED_AWAITING_FUNDS",
  ],
  CREDIT_CARD_APPLICATION: ["APPLICATION"],
  DEBIT_CARD_LIMIT: ["PENDING"],
  CREDIT_CARD_LIMIT: ["PENDING"],
  MONEY_REQUEST: ["PENDING"],
  SCHEDULED_PAYMENT: ["SCHEDULED", "PROCESSING"],
};
export const requestTypes = Object.keys(pendingStagesByType);
export const requestStatuses = [
  ...new Set(Object.values(pendingStagesByType).flat()),
];
export const count = z.int().nonnegative();
const paging = {
  page: count.max(1000).optional(),
  pageSize: count.min(1).max(100).optional(),
};
export const pendingFilters = z.strictObject({
  ...paging,
  requestType: z.enum(requestTypes).optional(),
  status: z.enum(requestStatuses).optional(),
  sort: z.enum(["createdAt,desc", "createdAt,asc"]).optional(),
});
export const noticeFilters = z
  .strictObject({
    ...paging,
    read: z.boolean().optional(),
    priority: z.enum(priorities).optional(),
    notificationType: z.enum(notificationTypes).optional(),
    from: utc.optional(),
    until: utc.optional(),
  })
  .refine(
    ({ from, until }) =>
      !from || !until || instantKey(from) < instantKey(until),
  );
export const normalizeText = (value) => value.replace(/^ +| +$/g, "");
export const text = (max) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine(
      (v) =>
        normalizeText(v) === v &&
        !/[\p{Cc}\p{Cs}]/u.test(v) &&
        !/^[\p{Z}]+$/u.test(v),
    );
export const name = text(150);
export const address = z.strictObject({
  line1: text(255),
  line2: text(255).nullable(),
  city: text(100),
  state: text(100),
  postalCode: text(32),
  country: z.string().regex(/^[A-Z]{2}$/),
});
export const emailValue = text(254).refine(
  (v) =>
    v === v.toLowerCase() &&
    /^[^@\s]+@[^@\s]+$/u.test(v) &&
    v.split("@")[0].length <= 64,
);
export const profileFields = z.strictObject({
  customerId: uuid,
  userId: text(64),
  fullName: name,
  dateOfBirth: calendarDay,
  email: emailValue,
  mobileNumber: phoneNumber,
  address,
  nickname: name.nullable(),
  telegram: z.strictObject({ linked: z.boolean() }),
});
const grant = z.strictObject({
  available: z.literal(true),
  url: z.string().refine(profilePhotoPath),
  updatedAt: utc,
});
export const profileSchema = profileFields.extend({
  profilePhoto: z.union([
    grant,
    z.strictObject({ available: z.literal(false) }),
  ]),
});
export const photoReceipt = z.union([
  grant,
  z.strictObject({ available: z.literal(false), updatedAt: utc }),
]);
export const preferenceSchema = z.strictObject({
  marketingEmailEnabled: z.boolean(),
  nonCriticalTelegramEnabled: z.boolean(),
});
const partialPreferences = preferenceSchema
  .partial()
  .refine((body) => Object.keys(body).length > 0);
export const requestedChanges = z
  .strictObject({
    fullName: name.optional(),
    address: address.partial({ line2: true }).optional(),
  })
  .refine((v) => v.fullName !== undefined || v.address !== undefined);
export const proposal = z.strictObject({
  branchId: uuid,
  changes: requestedChanges,
  reason: text(500),
});
export const mobileProposal = z.strictObject({
  mobileNumber: phoneNumber,
  confirmScheduledPaymentDeletion: z.boolean(),
});
const proof = { verificationChallengeId: uuid };
const keyed = z.strictObject({ "Idempotency-Key": uuid });
const empty = (value) => value === undefined;
const plain = (value) =>
  value !== null &&
  typeof value === "object" &&
  Object.getPrototypeOf(value) === Object.prototype &&
  Reflect.ownKeys(value).every(
    (key) =>
      typeof key === "string" &&
      Object.propertyIsEnumerable.call(value, key) &&
      value[key] !== undefined &&
      (typeof value[key] !== "object" ||
        value[key] === null ||
        plain(value[key])),
  );
export const isSharedChallenge = (path) =>
  typeof path === "string" &&
  /^\/+(?:api\/v1\/+)?auth\/+challenges(?:[^\w]|$)/i.test(path);
export const isSelfService = (path) =>
  typeof path === "string" &&
  /^\/+(?:api\/v1\/+)?(?:customers\/+me(?!\/(?:dashboard|default-upi)$)|customer-profile-change-requests|customer-profile-photos|notifications)(?:[^\w]|$)/i.test(
    path,
  );
export function selfRead({
  path,
  method = "GET",
  body,
  params,
  headers,
  responseMedia,
}) {
  if (
    method !== "GET" ||
    !empty(body) ||
    !empty(headers) ||
    !empty(responseMedia) ||
    !isSelfService(path)
  )
    return false;
  if (path === pending || path === notifications)
    return (
      empty(params) ||
      (plain(params) &&
        (path === pending ? pendingFilters : noticeFilters).safeParse(params)
          .success)
    );
  return (
    empty(params) &&
    ([profile, preferences, unread].includes(path) ||
      [changes, notifications].some(
        (base) => path === idPath(base, path.split("/")[2]),
      ))
  );
}
export const fileTypes = ["image/jpeg", "image/png", "image/webp"];
export function validFile(file) {
  return (
    file instanceof File &&
    file.size > 0 &&
    file.size <= 2097152 &&
    fileTypes.includes(file.type)
  );
}
export function selfWrite({
  path,
  method,
  body,
  params,
  headers,
  responseMedia,
}) {
  if (!empty(params) || !empty(responseMedia) || typeof path !== "string")
    return false;
  const key = plain(headers) && keyed.safeParse(headers).success;
  const matches = (schema) => plain(body) && schema.safeParse(body).success;
  const id = path.split("/")[2];
  if (path === photo) {
    if (!key) return false;
    if (method === "DELETE") return empty(body);
    if (!["POST", "PUT"].includes(method) || !(body instanceof FormData))
      return false;
    const entries = [...body.entries()];
    return (
      entries.length === 1 &&
      entries[0][0] === "photo" &&
      validFile(entries[0][1])
    );
  }
  if (path === changes) return method === "POST" && key && matches(proposal);
  if (path === idPath(changes, id))
    return method === "DELETE" && empty(headers) && empty(body);
  if (path === mobile || path.startsWith(mobile + "/")) {
    if (!key || method !== "POST") return false;
    if (path === mobile + "/challenges") return matches(mobileProposal);
    if (path === mobile) return matches(mobileProposal.extend(proof));
    const challenge = path.split("/")[6];
    return (
      isCanonicalUuid(challenge) &&
      path === mobile + "/challenges/" + challenge + "/verify" &&
      matches(mobileProposal.extend(codeSchema().shape))
    );
  }
  if (!empty(headers)) return false;
  if (path === profile)
    return (
      method === "PATCH" &&
      matches(z.strictObject({ nickname: name.nullable() }))
    );
  if (path === preferences)
    return method === "PATCH" && matches(partialPreferences);
  if (path === email)
    return (
      method === "PUT" &&
      matches(z.strictObject({ email: emailValue, ...proof }))
    );
  if (method !== "POST") return false;
  if (path === email + "/change")
    return matches(z.strictObject({ newEmail: emailValue }));
  if (path === telegram || path === telegram + "/unlink")
    return empty(body) || matches(z.strictObject(proof));
  if (
    path === telegram + "/verify" ||
    path === readAll ||
    path === idPath(notifications, id) + "/read"
  )
    return empty(body);
  if (isSharedChallenge(path)) {
    const base = idPath("/auth/challenges", path.split("/")[3]);
    return (
      Boolean(base) &&
      (path === base + "/verify"
        ? matches(codeSchema().strict())
        : path === base + "/resend" && empty(body))
    );
  }
  return false;
}
export function expectedStatus({ method, path, body }) {
  if (method === "GET") return [200];
  if (
    method === "DELETE" ||
    path === email ||
    (path === telegram + "/unlink" && body)
  )
    return [204];
  if (
    path === changes ||
    (path === photo && method === "POST") ||
    (path === telegram && body)
  )
    return [201];
  if (
    path === mobile + "/challenges" ||
    path === email + "/change" ||
    [telegram, telegram + "/unlink"].includes(path)
  )
    return [202];
  return path === telegram + "/verify" ? [200, 202] : [200];
}
export function privateChallenge(args) {
  return (
    isSharedChallenge(args.path) ||
    args.path === email ||
    args.path === mobile ||
    args.path?.startsWith(mobile + "/challenges/") ||
    ([telegram, telegram + "/unlink"].includes(args.path) &&
      args.body !== undefined)
  );
}
