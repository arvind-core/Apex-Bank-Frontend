export const lifecycleNow = Date.parse("2026-12-26T12:00:00Z");
export const proofId = "836278aa-06ea-4609-a028-a28156fdeb0a";
export const nextProofId = "011678aa-06ea-4609-a028-a28156fdeb0a";
export const otp = "001234";
export const instant = (milliseconds) => new Date(milliseconds).toISOString();

export function pendingCode(now = lifecycleNow, fields = {}) {
  return {
    status: "SECOND_FACTOR_REQUIRED",
    challengeId: proofId,
    expiresAt: instant(now + 300_000),
    codeLength: otp.length,
    resendAvailableAt: instant(now + 20_000),
    serverTime: instant(now),
    ...fields,
  };
}

export function verifiedCode(now = lifecycleNow, fields = {}) {
  const consumptionExpiresAt = instant(now + 120_000);
  return {
    status: "VERIFIED",
    challengeId: proofId,
    expiresAt: consumptionExpiresAt,
    serverTime: instant(now),
    consumptionExpiresAt,
    ...fields,
  };
}
