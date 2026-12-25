import { z } from "zod";
import { isAccountId } from "@/shared/navigation/customer-paths";
import { maxCodeLength } from "@/shared/verification/email-code";
import { accountStatuses } from "./contracts";

export const maximumHours = 2160;
export const presets = [
  ["24", "24 hours"],
  ["72", "72 hours"],
  ["168", "7 days"],
  ["custom", "Custom"],
];

const validHours = (hours) =>
  Number.isInteger(hours) && hours >= 1 && hours <= maximumHours;

export function durationHours(choice, unit, quantity) {
  if (choice !== "custom")
    return presets.slice(0, -1).some(([value]) => value === choice)
      ? Number(choice)
      : null;
  if (
    !["hours", "days"].includes(unit) ||
    typeof quantity !== "string" ||
    !/^[0-9]+(?![\s\S])/.test(quantity)
  )
    return null;
  const hours = Number(quantity) * (unit === "days" ? 24 : 1);
  return validHours(hours) ? hours : null;
}

const instant = z.iso
  .datetime({ offset: true })
  .refine((value) => Number.isFinite(Date.parse(value)));
const uuid = z
  .string()
  .refine(isAccountId)
  .transform((value) => value.toLowerCase());

const stageResponse = z.object({
  status: z.enum(["SECOND_FACTOR_REQUIRED", "VERIFIED"]),
  challengeId: uuid,
  expiresAt: instant,
  serverTime: instant.optional(),
  resendAvailableAt: instant.optional(),
  consumptionExpiresAt: instant.optional(),
  resendOutcome: z.enum(["REUSED", "REQUESTED"]).optional(),
  codeLength: z.int().min(1).max(maxCodeLength).optional(),
});

export function parseLifecycleStage(
  result,
  { verification, previous, sent, received, sentWall, receivedWall },
) {
  if (result.meta?.status !== 200) return null;
  const parsed = stageResponse.safeParse(result.data);
  if (!parsed.success) return null;
  const {
    status,
    challengeId: id,
    serverTime,
    consumptionExpiresAt,
    codeLength,
    expiresAt,
    resendAvailableAt,
    resendOutcome: outcome,
  } = parsed.data;
  const verified = status === "VERIFIED";
  const same = id === previous?.id;
  if (
    (verification && !verified) ||
    (verified && previous && !same) ||
    (outcome === "REUSED" && previous && !same) ||
    (!verified && consumptionExpiresAt !== undefined) ||
    (verified &&
      consumptionExpiresAt !== undefined &&
      Date.parse(consumptionExpiresAt) !== Date.parse(expiresAt))
  )
    return null;

  // Current lifecycle responses supply serverTime. A legacy response cannot
  // establish a safe deadline until timing is available on a deliberate retry.
  const anchor = serverTime === undefined ? null : Date.parse(serverTime);
  const relative = (value) =>
    anchor === null || value === undefined
      ? null
      : sent + Date.parse(value) - anchor;
  const deadline = relative(
    verified ? (consumptionExpiresAt ?? expiresAt) : expiresAt,
  );
  const expires =
    !verified && same && deadline !== null && previous.expires !== null
      ? Math.min(previous.expires, deadline)
      : deadline;
  const wallDeadline =
    deadline === null || sentWall === undefined
      ? null
      : sentWall + deadline - sent;
  const expiresWall =
    !verified && same && wallDeadline !== null && previous.expiresWall != null
      ? Math.min(previous.expiresWall, wallDeadline)
      : wallDeadline;
  if (
    (expires !== null && expires <= received) ||
    (expiresWall !== null && expiresWall <= receivedWall)
  )
    return { expired: true };
  if (verified && expires === null) return null;

  const rotated =
    !same ||
    outcome === "REQUESTED" ||
    (codeLength !== undefined &&
      previous?.length !== undefined &&
      codeLength !== previous.length) ||
    (outcome !== "REUSED" && resendAvailableAt !== previous?.resendAvailableAt);
  return {
    id,
    verified,
    expires,
    expiresWall,
    outcome,
    rotated,
    length: codeLength ?? (same && !rotated ? previous.length : undefined),
    resend: relative(resendAvailableAt),
    resendAvailableAt,
  };
}

const lifecycleState = z.object({
  accountId: uuid,
  status: z.enum(accountStatuses),
  suspendedUntil: instant.nullish(),
});

export function parseLifecycleState(result, accountId) {
  if (result.meta?.status !== 200) return null;
  const parsed = lifecycleState.safeParse(result.data);
  if (!parsed.success) return null;
  const { data } = parsed;
  return data.accountId === accountId &&
    (data.status === "SUSPENDED"
      ? Boolean(data.suspendedUntil)
      : data.suspendedUntil == null)
    ? data
    : null;
}

export function challengeExpired(challenge, { mono, wall }) {
  return (
    (challenge.expires != null && mono >= challenge.expires) ||
    (challenge.expiresWall != null && wall >= challenge.expiresWall)
  );
}

export function lifecycleDeadline(account) {
  if (account?.status === "SUSPENDED") return account.suspendedUntil;
  if (account?.status === "CLOSURE_COOLING")
    return account.closureCoolingEndsAt;
}

export function millisecondsLeft(account, { wall, mono }) {
  const deadline = lifecycleDeadline(account);
  if (!deadline) return null;
  const clock = account.lifecycleClock;
  const now = clock
    ? clock.server + Math.max(0, wall - clock.wall, mono - clock.mono)
    : wall;
  return Date.parse(deadline) - now;
}

export function availableOperation(account, time) {
  if (!account || !isAccountId(account.accountId)) return null;
  if (account.status === "ACTIVE") return "SUSPEND";
  return millisecondsLeft(account, time) > 0 ? "REACTIVATE" : null;
}

export function lifecycleVersion(account) {
  return [
    account.accountId,
    account.status,
    account.updatedAt,
    lifecycleDeadline(account),
  ].join("/");
}

export function startBody(operation, hours) {
  if (operation === "SUSPEND" && validHours(hours))
    return Object.freeze({ operation, durationHours: hours });
  if (operation === "REACTIVATE" && hours === undefined)
    return Object.freeze({ operation });
  return null;
}
