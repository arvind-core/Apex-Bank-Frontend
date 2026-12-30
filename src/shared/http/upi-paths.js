import { maxCodeLength } from "@/shared/verification/email-code";
import { isCanonicalUuid as isUpiUuid } from "./paths";

export { isUpiUuid };
export const upisPath = "/upis";
export const defaultUpiPath = "/customers/me/default-upi";
const pinBase = upisPath + "/pin";
export const upiPinStatusPath = pinBase + "/status";
export const pinActions = ["setup", "change", "reset"];

export const upiDetailPath = (id) =>
  isUpiUuid(id) ? upisPath + "/" + id : null;
export const primaryUpiPath = (id) =>
  isUpiUuid(id) ? upiDetailPath(id) + "/set-primary" : null;
export const createUpiPath = (id) =>
  isUpiUuid(id) ? "/accounts/" + id + "/upis" : null;
export const upiPinPath = (action) =>
  pinActions.includes(action) ? pinBase + "/" + action : null;
export const upiPinVerifyPath = (id) =>
  isUpiUuid(id) ? pinBase + "/challenges/" + id + "/verify" : null;

export const validUpiPrefix = (value) =>
  typeof value === "string" &&
  /^[a-zA-Z0-9][a-zA-Z0-9._-]{2,29}(?![\s\S])/.test(value) &&
  !/^[0-9]{8,12}(?![\s\S])/.test(value);
export const validUpiPin = (value) =>
  typeof value === "string" && /^[0-9]{6}(?![\s\S])/.test(value);

const verifyCode = new RegExp("^[0-9]{1," + maxCodeLength + "}(?![\\s\\S])");
const record = (value, keys) =>
  value != null &&
  Object.getPrototypeOf(value) === Object.prototype &&
  Reflect.ownKeys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));

export function isUpiApiPath(path) {
  return (
    typeof path === "string" &&
    /^\/(?:api\/v1\/)?(?:upis|customers\/me\/default-upi|accounts\/.*\/upis)(?:[^\w-]|$)/i.test(
      path,
    )
  );
}

export function isCustomerUpiRead({
  path,
  method = "GET",
  body,
  params,
  headers,
  responseMedia,
}) {
  return (
    (path === upisPath || path === upiPinStatusPath) &&
    method === "GET" &&
    body === undefined &&
    params === undefined &&
    headers === undefined &&
    responseMedia === undefined
  );
}

export function isCustomerUpiWrite({
  path,
  method,
  body,
  params,
  headers,
  responseMedia,
}) {
  if (responseMedia !== undefined) return false;
  const parts = path.split("/");
  if (method === "DELETE" && path === upiDetailPath(parts[2]))
    return (
      body === undefined &&
      headers === undefined &&
      (params === undefined ||
        (record(params, ["confirmScheduledPaymentDeletion"]) &&
          params.confirmScheduledPaymentDeletion === true))
    );

  if (params !== undefined) return false;
  if (method === "POST" && path === createUpiPath(parts[2]))
    return (
      record(headers, ["Idempotency-Key"]) &&
      isUpiUuid(headers["Idempotency-Key"]) &&
      record(body, ["prefix"]) &&
      validUpiPrefix(body.prefix) &&
      body.prefix === body.prefix.toLowerCase()
    );

  if (headers !== undefined) return false;
  if (method === "PATCH" && path === defaultUpiPath)
    return record(body, ["accountId"]) && isUpiUuid(body.accountId);

  if (method !== "POST") return false;
  if (path === primaryUpiPath(parts[2])) return body === undefined;
  if (path === upiPinVerifyPath(parts[4]))
    return (
      record(body, ["code"]) &&
      typeof body.code === "string" &&
      verifyCode.test(body.code)
    );

  const action = parts[3];
  if (path !== upiPinPath(action)) return false;
  const keys = action === "change" ? ["currentPin", "newPin"] : ["newPin"];
  const completing = Object.hasOwn(body ?? {}, "verificationChallengeId");
  if (completing) keys.push("verificationChallengeId");
  return (
    record(body, keys) &&
    validUpiPin(body.newPin) &&
    (action !== "change" || validUpiPin(body.currentPin)) &&
    (!completing || isUpiUuid(body.verificationChallengeId))
  );
}
