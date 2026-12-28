import {
  privateChallenge,
  selfWrite,
  mobile,
  email,
  telegram,
  idPath,
  count,
} from "./self-service";
import { utc, instantKey, instantMs } from "./history-paths";
import { uuid } from "./payment-paths";
import { codeSchema, maxCodeLength } from "@/shared/verification/email-code";
import { monotonic } from "@/shared/verification/clock";
import { z } from "zod";

const permits = new WeakMap();
export function permitted(args, owner) {
  const permit = permits.get(args);
  return (
    !!permit &&
    (!owner || owner === permit.owner) &&
    permit.guard() &&
    permit.payload === JSON.stringify({ ...args, signal: undefined })
  );
}
export function sendPrivate(args, owner, guard, send) {
  const copy = { ...args };
  if (!selfWrite(copy) || !privateChallenge(copy) || !guard()) return null;
  permits.set(copy, {
    owner,
    guard,
    payload: JSON.stringify({ ...copy, signal: undefined }),
  });
  return send(copy);
}
export const sample = () => ({ wall: Date.now(), mono: monotonic() });
export function live(end, now = sample()) {
  return !!end && end.wall > now.wall && end.mono > now.mono;
}
export const deadline = (start, delay) => ({
  wall: start.wall + delay,
  mono: start.mono + delay,
});
const base = { challengeId: uuid, expiresAt: utc, serverTime: utc };
const verified = z.strictObject({
  ...base,
  status: z.literal("VERIFIED"),
  consumptionExpiresAt: utc,
});
const pending = z.strictObject({
  ...base,
  codeLength: count.min(1).max(maxCodeLength),
  resendAvailableAt: utc,
});
const next = "NEW_EMAIL_VERIFICATION_REQUIRED";
const newPurpose = "CUSTOMER_EMAIL_CHANGE_NEW";
const statuses = {
  mobile: "SECOND_FACTOR_REQUIRED",
  email: "VERIFICATION_REQUIRED",
  link: "SECOND_FACTOR_REQUIRED",
  unlink: "SECOND_FACTOR_REQUIRED",
};
const purpose = {
  email: "CUSTOMER_EMAIL_CHANGE_CURRENT",
  link: "TELEGRAM_LINK",
  unlink: "TELEGRAM_UNLINK",
};
export function readStage(result, kind, step, previous, started) {
  const start = step === "start" || step === "mobileResend";
  const resend = step === "resend";
  const proof = result?.data?.status === "VERIFIED";
  const advanced = kind === "email" && result?.data?.status === next;
  const transition = step === "verify" && previous?.purpose === purpose.email;
  if (
    result?.status !== (start ? 202 : 200) ||
    (!start && !resend && (transition ? !advanced : !proof)) ||
    (start && proof && kind !== "email")
  )
    return null;
  const status = start
    ? advanced
      ? next
      : statuses[kind]
    : resend
      ? "RESENT"
      : transition
        ? next
        : "VERIFIED";
  const expectedPurpose =
    kind === "email" && (advanced || proof) ? newPurpose : purpose[kind];
  const schema = (proof ? verified : pending).extend({
    status: z.literal(proof ? "VERIFIED" : status),
    ...(step === "verify" &&
      kind !== "mobile" && { purpose: z.literal(expectedPurpose) }),
    ...(resend && { resendOutcome: z.enum(["REUSED", "REQUESTED"]) }),
    ...(start &&
      kind === "mobile" && {
        affectedScheduledPaymentCount: count.max(2147483647),
      }),
  });
  const parsed = schema.safeParse(result.data);
  if (!parsed.success) return null;
  const data = parsed.data;
  if (
    previous &&
    ((transition
      ? data.challengeId === previous.id
      : data.challengeId !== previous.id) ||
      instantKey(data.serverTime) < instantKey(previous.serverTime) ||
      (!proof &&
        !transition &&
        (data.codeLength !== previous.length ||
          instantKey(data.expiresAt) !== instantKey(previous.expiresAt))))
  )
    return null;
  if (
    proof &&
    instantKey(data.expiresAt) !== instantKey(data.consumptionExpiresAt)
  )
    return null;
  const end = deadline(
    started,
    Date.parse(data.expiresAt) - instantMs(data.serverTime),
  );
  if (!live(end)) return null;
  const received = sample();
  const wait = proof
    ? null
    : deadline(
        received,
        Math.max(
          0,
          instantMs(data.resendAvailableAt) - Date.parse(data.serverTime),
        ),
      );
  return {
    id: data.challengeId,
    serverTime: data.serverTime,
    expiresAt: data.expiresAt,
    purpose: resend ? previous.purpose : expectedPurpose,
    proof,
    length: data.codeLength,
    wait,
    end:
      previous && !transition && !proof
        ? {
            wall: Math.min(previous.end.wall, end.wall),
            mono: Math.min(previous.end.mono, end.mono),
          }
        : end,
    outcome: data.resendOutcome,
    affected: data.affectedScheduledPaymentCount,
  };
}
export function stageRequest(kind, stage, proposal, headers, code) {
  if (!stage || stage.proof || !live(stage.end)) return null;
  const resend = code === undefined;
  if (
    resend
      ? live(stage.wait)
      : !codeSchema(stage.length).safeParse({ code }).success
  )
    return null;
  const method = "POST";
  if (kind === "mobile")
    return resend
      ? { method, path: mobile + "/challenges", body: proposal, headers }
      : {
          method,
          path: idPath(mobile + "/challenges", stage.id) + "/verify",
          body: { ...proposal, code },
          headers,
        };
  return {
    method,
    path:
      idPath("/auth/challenges", stage.id) + (resend ? "/resend" : "/verify"),
    ...(resend ? {} : { body: { code } }),
  };
}
export function completionRequest(kind, stage, proposal, headers) {
  if (!stage?.proof) return null;
  const proof = { verificationChallengeId: stage.id };
  if (kind === "email")
    return {
      method: "PUT",
      path: email,
      body: { email: proposal.newEmail, ...proof },
    };
  if (kind === "mobile")
    return {
      method: "POST",
      path: mobile,
      body: { ...proposal, ...proof },
      headers,
    };
  return {
    method: "POST",
    path: telegram + (kind === "unlink" ? "/unlink" : ""),
    body: proof,
  };
}
