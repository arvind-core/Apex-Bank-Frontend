import { codeSchema } from "@/shared/verification/email-code";
import { servicingCommandPath } from "@/shared/http/servicing-paths";
import { issuedLoanPath } from "@/shared/navigation/customer-paths";
import { customerApi } from "./queries";
import { loanSession, publish, loanMessage } from "./loan-actions";
import { parseCardChallenge } from "./card-contract";
import { clockSample, beforeEnd } from "./upi-operation";
import {
  issuedDetailArg,
  freshIssuedDetail,
  refreshServicing,
} from "./servicing-queries";
import {
  servicingReview,
  sameServicingReview,
  reviewChanged,
} from "./servicing-plan";
import { parseServicingReceipt } from "./servicing-contract";

export { loanSession as servicingSession };
export const servicingScope = (id) => "issued/" + id;
const reviews = new WeakMap();
const proofs = new WeakMap();
const origins = new WeakMap();
const checks = new WeakMap();
const day = 86400000;
const stale = { message: reviewChanged, stale: true };
const waiting = (wait) => {
  const now = clockSample();
  return wait && (now.wall < wait.wall || now.mono < wait.mono);
};
const pair = (error) => error?.status + " " + error?.code;
const stateRefusals = {
  "403 STRONG_AUTHENTICATION_REQUIRED":
    "The bank could not accept this verification. Refresh and review again.",
  "400 VALIDATION_FAILED": "Check the request and review it again.",
  "409 LOAN_ALREADY_CLOSED": "This loan is closed.",
  "409 LOAN_NOT_PAYABLE": "Check the loan and its oldest unpaid installment.",
  "409 INVALID_ADVANCE_PAYMENT":
    "Advance payments require consecutive future installments and no arrears.",
  "409 INVALID_PAYMENT_ACCOUNT":
    "Choose an eligible account for automatic debits.",
  "409 ACCOUNT_NOT_ACTIVE": "Choose an active account.",
  "409 CONCURRENT_LOAN_OPERATION":
    "The loan, account, or bank business date changed. Refresh the loan details and review again.",
  "409 STALE_LOAN_QUOTE":
    "The bank’s quote has changed. Get a fresh quote and review again.",
};
const retainedFailure = "409 INSUFFICIENT_FUNDS";
export function servicingMessage(error) {
  return (
    stateRefusals[pair(error)] ??
    ([401, 403, 404].includes(error?.status) &&
    error.code !== "STRONG_AUTHENTICATION_REQUIRED"
      ? "These loan details are unavailable."
      : loanMessage(error))
  );
}

export function retentionDeadline(record) {
  const started = origins.get(record)?.started;
  return started && { wall: started.wall + day, mono: started.mono + day };
}
export function servicingRetained(record, now = clockSample()) {
  const origin = origins.get(record);
  return Boolean(
    origin &&
    now.wall >= origin.started.wall &&
    now.mono >= origin.started.mono &&
    beforeEnd(retentionDeadline(record), now),
  );
}

function stillVerified({ store, session, service, identity, signal }) {
  const auth = store.getState().auth;
  return Boolean(
    service &&
    !signal.aborted &&
    !service.signal.aborted &&
    auth.status === "verified" &&
    auth.identity.role === "CUSTOMER" &&
    auth.identity.userId === identity.userId &&
    service === loanSession(session, identity),
  );
}

// Only the dialog that acquired the review can use it. Dismissal releases
// a review but leaves a dispatched operation and its original key intact.
export async function reviewNewServicing(context, selection) {
  const { store, service, signal, identity } = context;
  const scope = servicingScope(selection.id);
  if (
    !stillVerified(context) ||
    selection.userId !== identity.userId ||
    service.records.has(scope) ||
    waiting(service.waits.get(scope))
  )
    return stale;
  const record = { stage: "reviewing" };
  publish(service, scope, record);
  try {
    const result = await servicingReview(store, selection, signal);
    if (!stillVerified(context) || !result?.intent || !result.current())
      return result?.message ? result : stale;
    const intent = result.intent;
    reviews.set(intent, {
      service,
      signal,
      selection: Object.freeze({ ...selection }),
      key: crypto.randomUUID(),
      record,
    });
    record.stage = "reviewed";
    signal.addEventListener(
      "abort",
      () => {
        reviews.delete(intent);
        if (service.records.get(scope) === record && !service.signal.aborted)
          publish(service, scope, null);
      },
      { once: true },
    );
    return result;
  } finally {
    if (record.stage === "reviewing" && service.records.get(scope) === record)
      publish(service, scope, null);
  }
}

function readGeneration(store, intent) {
  const arg = issuedDetailArg(intent.userId, intent.id);
  return customerApi.endpoints.issuedDetail.select(arg)(store.getState());
}
export async function checkServicing(context, record) {
  const { store, service, signal } = context;
  const origin = origins.get(record);
  if (
    !origin ||
    !stillVerified(context) ||
    origin.service !== service ||
    !servicingRetained(record)
  )
    return stale;
  const scope = servicingScope(record.intent.id);
  if (service.records.get(scope) !== record) return stale;
  const old = checks.get(signal);
  checks.delete(signal);
  const lock = { stage: "checking", intent: record.intent };
  publish(service, scope, lock);
  try {
    const { userId, id } = record.intent;
    const result = await freshIssuedDetail(
      store,
      issuedDetailArg(userId, id),
      signal,
    );
    if (!stillVerified(context) || !result.data)
      return { message: servicingMessage(result.error), error: result.error };
    const now = clockSample();
    checks.set(signal, {
      record,
      generation: result.requestId,
      store,
      end: { wall: now.wall + 60_000, mono: now.mono + 60_000 },
      refused: old?.record === record && old.refused === true,
    });
    return { checked: true, status: result.data.loan.status };
  } finally {
    if (service.records.get(scope) === lock) publish(service, scope, record);
  }
}

function bankChecked(store, check, previous) {
  const current = readGeneration(store, previous.intent);
  return (
    beforeEnd(check?.end) &&
    current.isSuccess &&
    !current.data?.discarded &&
    current.requestId === check.generation
  );
}

function refresh(context, intent, receipt, failed = false) {
  const { store, service } = context;
  const scope = servicingScope(intent.id);
  const previous = service.receipts.get(scope);
  service.receipts.set(scope, {
    receipt,
    failed,
    intent,
    previousRead: readGeneration(store, intent).requestId,
    previousSuccess: previous?.receipt
      ? { receipt: previous.receipt, intent: previous.intent }
      : previous?.previousSuccess,
  });
  refreshServicing(store, intent);
}

function command(intent, key, stage, proof, code) {
  const path = servicingCommandPath(
    intent.operation,
    intent.id,
    stage,
    proof?.id,
  );
  const body = Object.freeze({
    ...intent.body,
    ...(stage === "verify" && { code }),
    ...(stage === "final" && { verificationChallengeId: proof.id }),
  });
  return Object.freeze({
    path,
    method:
      stage === "final" && intent.operation === "mandate" ? "PUT" : "POST",
    headers: Object.freeze({ "Idempotency-Key": key }),
    body,
  });
}

export async function executeServicing(
  context,
  { intent, stage, proof, code, recovery = false },
) {
  const { store, session, service, identity, signal } = context;
  if (!intent || !stillVerified(context) || intent.userId !== identity.userId)
    return stale;
  const scope = servicingScope(intent.id);
  const previous = service.records.get(scope);
  const review = reviews.get(intent);
  const origin = origins.get(previous);
  const check = checks.get(signal);
  const binding = proofs.get(proof);
  const lookup = stage === "lookup";
  const originalReview = stage === "review";
  const final = stage === "final";
  const financial = final || lookup;
  const reverify =
    recovery &&
    (originalReview || (check?.reviewed && (!final || binding?.reverify)));
  const replay = recovery && !reverify;
  const revision = store.getState().auth.revision;
  if (
    !["start", "verify", "final", "lookup", "review"].includes(stage) ||
    ((lookup || originalReview) && (!recovery || proof || code)) ||
    (recovery
      ? origin?.service !== service ||
        previous.intent !== intent ||
        check?.record !== previous ||
        check.store !== store ||
        !servicingRetained(previous) ||
        (reverify
          ? !check.refused
          : check.refused || !bankChecked(store, check, previous))
      : review?.service !== service ||
        review.signal !== signal ||
        previous !== review.record) ||
    ((final || stage === "verify") && !proof) ||
    (proof &&
      (binding?.intent !== intent ||
        binding.signal !== signal ||
        binding.revision !== revision ||
        binding.reverify !== Boolean(reverify) ||
        proof.verified !== final ||
        !beforeEnd(proof.end))) ||
    (stage === "verify" &&
      !codeSchema(proof.codeLength).safeParse({ code }).success) ||
    (stage === "start" && waiting(proof?.resend))
  )
    return stale;
  if (waiting(service.waits.get(scope)))
    return { message: "Wait before trying again.", keep: true };
  const lock = { stage: "sending", intent };
  publish(service, scope, lock);
  let dispatched, createLookup, evidence;
  const valid = () =>
    stillVerified(context) &&
    service.records.get(scope) === lock &&
    store.getState().auth.revision === revision &&
    (!recovery ||
      (checks.get(signal) === check && servicingRetained(previous))) &&
    (!proof || beforeEnd(proof.end));
  const selection = origin?.selection ?? review?.selection;
  const newEvidence = async () => {
    evidence = await servicingReview(store, selection, signal);
    return Boolean(
      valid() &&
      evidence?.current?.() &&
      sameServicingReview(intent, evidence.intent),
    );
  };
  const unknown = () => {
    const record = recovery
      ? previous
      : Object.freeze({ stage: "unknown", intent });
    if (!recovery)
      origins.set(record, {
        service,
        key: review.key,
        selection,
        started: dispatched,
        createLookup,
        bankFloor: evidence.bankFloor,
      });
    checks.delete(signal);
    publish(service, scope, record);
    return { unknown: record };
  };
  try {
    if (originalReview) {
      if (!(await newEvidence())) return stale;
      check.reviewed = true;
      return { reviewed: true };
    }
    const args = lookup
      ? origin.createLookup?.(
          () => valid() && bankChecked(store, check, previous),
        )
      : command(intent, origin?.key ?? review.key, stage, proof, code);
    if (!args) return stale;
    const response = await session.protectedWriteRequest(
      {
        audience: "customer",
        identity,
        returnPath: issuedLoanPath(intent.id),
        prepareDispatch: replay
          ? () => valid() && bankChecked(store, check, previous)
          : newEvidence,
        beforeDispatch: () => {
          if (
            !valid() ||
            !(replay
              ? bankChecked(store, check, previous)
              : evidence?.current?.())
          )
            return false;
          dispatched = clockSample();
          return true;
        },
        onLoanDispatch:
          !recovery && final
            ? (factory) => {
                createLookup = factory;
              }
            : undefined,
      },
      args,
      financial ? service.signal : signal,
    );
    if (service.signal.aborted) return {};
    if (!dispatched || response.notDispatched)
      return evidence?.message
        ? { ...stale, message: evidence.message }
        : stale;
    const error = response.error;
    if ([429, 503].includes(error?.status) && response.retryAt) {
      const now = clockSample();
      service.waits.set(scope, {
        wall: response.retryAt,
        mono: now.mono + Math.max(0, response.retryAt - now.wall),
      });
    }
    if (!financial) {
      if (!valid() || !evidence.current()) return stale;
      if (error)
        return {
          message:
            (error.status === 403 &&
              error.code !== "STRONG_AUTHENTICATION_REQUIRED") ||
            (error.status === 404 && error.code === "HTTP_404")
              ? "The bank’s email verification is unavailable for this operation."
              : servicingMessage(error),
          keep:
            (stage === "verify" && pair(error) === "400 INVALID_OTP") ||
            [429, 503].includes(error.status),
          stale: [401, 403, 404, 409].includes(error.status),
        };
      const next = parseCardChallenge(
        response,
        stage,
        dispatched,
        proof,
        false,
      );
      if (
        !next ||
        (next.verified && (!(await newEvidence()) || !beforeEnd(next.end)))
      )
        return stale;
      if (proof) proofs.delete(proof);
      Object.freeze(next.end);
      if (next.resend) Object.freeze(next.resend);
      Object.freeze(next);
      proofs.set(next, {
        intent,
        signal,
        revision,
        reverify: Boolean(reverify),
      });
      return { proof: next };
    }
    if (intent.operation !== "mandate" && pair(error) === retainedFailure) {
      refresh(context, intent, null, true);
      return { failed: true };
    }
    if (error) {
      if (!recovery && Object.hasOwn(stateRefusals, pair(error))) {
        proofs.delete(proof);
        refreshServicing(store, intent);
        return { message: servicingMessage(error), stale: true, settled: true };
      }
      const result = unknown();
      if (
        lookup &&
        pair(error) === "403 STRONG_AUTHENTICATION_REQUIRED" &&
        stillVerified(context)
      ) {
        checks.set(signal, { ...check, refused: true });
        return { ...result, refused: true };
      }
      return { ...result, message: servicingMessage(error) };
    }
    const receipt = parseServicingReceipt(
      response,
      intent,
      origin?.bankFloor ?? evidence.bankFloor,
    );
    if (!receipt) return unknown();
    refresh(context, intent, receipt);
    return { receipt };
  } catch {
    return dispatched && financial && !service.signal.aborted
      ? unknown()
      : stale;
  } finally {
    if (service.records.get(scope) === lock) {
      if (financial && dispatched) {
        reviews.delete(intent);
        if (previous) origins.delete(previous);
        checks.delete(signal);
        publish(service, scope, null);
      } else
        publish(service, scope, signal.aborted && !recovery ? null : previous);
    }
  }
}
