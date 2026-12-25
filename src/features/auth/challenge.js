import { canonicalId } from "./commands";

import { monotonic } from "@/shared/verification/clock";
export { monotonic };

function instant(value) {
  const time =
    typeof value === "string" && /T.*(?:Z|[+-][0-9]{2}:[0-9]{2})$/.test(value)
      ? Date.parse(value)
      : NaN;
  return Number.isFinite(time) ? time : null;
}

export function readChallenge(
  response,
  expectedStatus,
  business,
  { previous, purpose, proof = false, received = monotonic() } = {},
) {
  const data = response?.data;
  if (
    response?.status !== expectedStatus ||
    data?.status !== business ||
    typeof data.challengeId !== "string" ||
    !canonicalId.test(data.challengeId) ||
    (previous && data.challengeId !== previous.id) ||
    (purpose && data.purpose !== purpose)
  )
    return null;
  const server = instant(data.serverTime);
  const expiryValue = proof
    ? (data.consumptionExpiresAt ?? data.expiresAt)
    : data.expiresAt;
  const expiry = instant(expiryValue);
  const resend = instant(data.resendAvailableAt);
  if (
    (data.serverTime !== undefined && server === null) ||
    (expiryValue !== undefined && expiry === null) ||
    (data.resendAvailableAt !== undefined && resend === null)
  )
    return null;
  const deadline =
    server === null || expiry === null ? null : received + (expiry - server);
  // Resending a code preserves its initial verification deadline.
  const expires =
    !proof && previous?.expires != null
      ? Math.min(previous.expires, deadline ?? Infinity)
      : deadline;
  const length = data.codeLength;
  if (
    length !== undefined &&
    (!Number.isInteger(length) || length < 1 || length > 12)
  )
    return null;
  const outcome = ["REUSED", "REQUESTED"].includes(data.resendOutcome)
    ? data.resendOutcome
    : undefined;
  return {
    id: data.challengeId,
    length: length ?? (outcome === "REUSED" ? previous?.length : undefined),
    expires,
    resend:
      server === null || resend === null ? null : received + (resend - server),
    outcome,
  };
}

export function describeError(result, stage) {
  const { status, code } = result?.error ?? {};
  if (status === 429) return "Too many attempts. Wait before trying again.";
  if (status === 503)
    return "The service is temporarily unavailable. Please try again when it is available.";
  if (status === "NETWORK")
    return navigator.onLine === false
      ? "You appear to be offline. Check your connection."
      : "The connection was interrupted. The result could not be confirmed.";
  if (status === "INVALID_RESPONSE")
    return "The service returned an unexpected response.";
  if (status === "COORDINATION_UNAVAILABLE")
    return "This browser could not coordinate your session. Try signing in from a browser with site storage and Web Locks enabled.";
  if (code === "INVALID_OTP")
    return "That code did not match. Check it and try again.";
  if (code === "OTP_ATTEMPTS_EXCEEDED")
    return "The code has no attempts left. Start again to request a new challenge.";
  if (code === "CHALLENGE_EXPIRED")
    return "This verification window has expired. Start again.";
  if (code === "INVALID_CHALLENGE")
    return "This verification request is no longer usable. Start again.";
  if (code === "CURRENT_PASSWORD_INVALID")
    return "Check your current password and try again.";
  if (code === "PASSWORD_POLICY_VIOLATION")
    return "Choose a new password that meets the stated requirements.";
  if (code === "INVALID_EMPLOYEE_INVITATION")
    return "Check the reference and secret. If the invitation has expired, contact your bank administrator.";
  if (stage === "login")
    return "Check your User ID and password and try again.";
  if (status === 409)
    return "The request conflicts with an earlier attempt. Its completion was not confirmed.";
  return "The request could not be completed. Check your entries and try again.";
}

export const ended = (result) =>
  [
    "OTP_ATTEMPTS_EXCEEDED",
    "CHALLENGE_EXPIRED",
    "INVALID_CHALLENGE",
    "CHALLENGE_ALREADY_CONSUMED",
  ].includes(result?.error?.code);

export const uncertain = (result) =>
  ["NETWORK", "INVALID_RESPONSE", "CANCELLED"].includes(result?.error?.status);
