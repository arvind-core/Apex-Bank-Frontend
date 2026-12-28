import {
  selfWrite,
  mobile,
  email,
  telegram,
  idPath,
  count,
} from "./self-service";
import {
  passwordSpec,
  passwordPath,
  passwordVerifyPath,
} from "./password-change";
import { apiError } from "./errors";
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
    !permit.owner.aborted &&
    (!owner || owner === permit.owner) &&
    permit.guard() &&
    permit.payload === JSON.stringify({ ...args, signal: undefined })
  );
}
export function takePermit(args) {
  if (!permitted(args)) return null;
  const permit = permits.get(args);
  permits.delete(args);
  return {
    source: permit.source,
    previous: permit.previous,
    step: permit.step,
    kind: permit.kind,
  };
}
function sendPrivate(args, owner, guard, send, evidence) {
  const copy = { ...args };
  if (!guard()) return null;
  permits.set(copy, {
    owner,
    ...evidence,
    guard,
    payload: JSON.stringify({ ...copy, signal: undefined }),
  });
  return Promise.resolve(send(copy)).finally(() => permits.delete(copy));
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
  password: "SECOND_FACTOR_REQUIRED",
  employee: "SECOND_FACTOR_REQUIRED",
};
const purpose = {
  email: "CUSTOMER_EMAIL_CHANGE_CURRENT",
  link: "TELEGRAM_LINK",
  unlink: "TELEGRAM_UNLINK",
  password: "CHANGE_PASSWORD",
  employee: "EMPLOYEE_CHANGE_PASSWORD",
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
    (start && proof && kind !== "email" && kind !== "employee") ||
    (resend && proof)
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
      kind !== "mobile" &&
      kind !== "employee" && { purpose: z.literal(expectedPurpose) }),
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
      (previous.proof &&
        (!proof ||
          instantKey(data.expiresAt) !== instantKey(previous.expiresAt))) ||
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
  if (
    previous &&
    proof &&
    instantKey(data.serverTime) >= instantKey(previous.expiresAt)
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
      previous && !transition && (!proof || previous.proof)
        ? {
            wall: Math.min(previous.end.wall, end.wall),
            mono: Math.min(previous.end.mono, end.mono),
          }
        : end,
    outcome: data.resendOutcome,
    affected: data.affectedScheduledPaymentCount,
  };
}
function stageRequest(kind, stage, proposal, headers, code) {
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
function completionRequest(kind, stage, proposal, headers) {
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

// A channel derives every challenge URL from an accepted response. Callers
// cannot supply a stage, purpose, or proof to the permit issuer.
export function createChallengeChannel({
  kind,
  owner,
  proposal,
  headers,
  send,
}) {
  const password = kind === "password" || kind === "employee";
  const audience = kind === "employee" ? "employee" : "customer";
  const path = password
    ? passwordPath(audience)
    : kind === "email"
      ? email + "/change"
      : kind === "mobile"
        ? mobile + "/challenges"
        : telegram + (kind === "unlink" ? "/unlink" : "");
  const start = {
    path,
    method: "POST",
    body: proposal,
    ...(headers && { headers }),
  };
  const source = {};
  let stage,
    previousResponse,
    closed = false;
  function close() {
    closed = true;
    stage = undefined;
    previousResponse = undefined;
    owner.removeEventListener("abort", close);
  }
  owner.addEventListener("abort", close, { once: true });
  function matches(spec) {
    if (closed || owner.aborted || !stage || !live(stage.end)) return false;
    if (spec.step === "verify")
      return (
        !stage.proof &&
        spec.id === stage.id &&
        codeSchema(stage.length).safeParse(spec.body).success
      );
    return (
      spec.step === "complete" &&
      stage.proof &&
      spec.body.verificationChallengeId === stage.id &&
      spec.body.currentPassword === proposal.currentPassword &&
      spec.body.newPassword === proposal.newPassword
    );
  }
  async function run(step, code, guard) {
    const previous = stage;
    const final = step === "complete";
    const valid = () =>
      !closed &&
      !owner.aborted &&
      stage === previous &&
      (!password || !previous || live(previous.end)) &&
      guard();
    if (
      !valid() ||
      (step === "verify" && code === undefined) ||
      (step !== "verify" && code !== undefined)
    )
      return null;
    let args;
    if (step === "start") args = start;
    else if (password) {
      if (!stage || !live(stage.end)) return null;
      if (final && stage.proof)
        args = {
          method: "POST",
          path,
          body: { ...proposal, verificationChallengeId: stage.id },
        };
      if (
        step === "verify" &&
        !stage.proof &&
        codeSchema(stage.length).safeParse({ code }).success
      )
        args = {
          method: "POST",
          path: passwordVerifyPath(audience, stage.id),
          body: { code },
        };
    } else
      args = final
        ? completionRequest(kind, stage, proposal, headers)
        : stageRequest(kind, stage, proposal, headers, code);
    if (!args || !(password ? passwordSpec(audience, args) : selfWrite(args)))
      return null;
    const started = sample();
    const result = await sendPrivate(args, owner, valid, send, {
      source,
      previous: previousResponse,
      kind,
      step,
    });
    if (!result || final || result.error) return result;
    if (!valid()) return { error: apiError("CANCELLED"), restart: true };
    const next = readStage(
      result,
      kind,
      step === "resend" && kind === "mobile" ? "mobileResend" : step,
      previous,
      started,
    );
    if (!next) return { error: apiError("INVALID_RESPONSE") };
    stage = next;
    previousResponse = result;
    return password ? result : { stage: structuredClone(stage) };
  }
  return {
    run,
    close,
    matches,
    get end() {
      return stage?.end;
    },
  };
}
