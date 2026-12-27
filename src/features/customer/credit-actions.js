import { creditWrites, creditWritePath } from "@/shared/http/credit-paths";
import { cardCode } from "@/shared/http/card-fields";
import { paise } from "@/shared/http/payment-receipt";
import { isCanonicalUuid } from "@/shared/http/paths";
import {
  activeAccount,
  isExpiredCard,
  withinRetention,
  cardUnknown,
  setCardRecord,
} from "./card-actions";
import { parseCardChallenge, parseRevelation } from "./card-contract";
import { parseCreditReceipt } from "./credit-contract";
import { freshCredit, freshHistory, refreshCredit } from "./credit-queries";
import { freshCustomerSnapshot } from "./queries";
import { clockSample, beforeEnd } from "./upi-operation";

const sessions = new WeakMap();
const bindings = new WeakMap();
const starts = new WeakMap();
export const applicationScope = "applications";
export function creditSession(session, identity) {
  const signal = session.verifiedWorkSignal(identity);
  if (!signal || signal.aborted || identity.role !== "CUSTOMER") return null;
  if (!sessions.has(signal)) {
    const service = {
      operations: new Map(),
      receipts: new Map(),
      listeners: new Set(),
      waits: new Map(),
    };
    sessions.set(signal, service);
    signal.addEventListener(
      "abort",
      () => {
        service.operations.clear();
        service.receipts.clear();
        service.waits.clear();
        service.listeners.clear();
      },
      { once: true },
    );
  }
  return sessions.get(signal);
}
export const needsPin = (operation) =>
  ["setPin", "changePin", "purchases"].includes(operation);
export function creditAllows(operation, card, body = {}) {
  if (operation === "apply") return true;
  if (!card?.clock || card.discarded || card.status === "CLOSED") return false;
  if (
    ["payments", "autopay", "redeem", "settle", "closure"].includes(operation)
  )
    return true;
  if (card.clock.serverConfirmed !== false && isExpiredCard(card)) return false;
  if (operation === "activate") return card.status === "ISSUED";
  if (operation === "unblock") return card.status === "BLOCKED";
  if (card.status !== "ACTIVE") return false;
  if (
    card.clock.serverConfirmed === false &&
    ["number-reveal", "cvv-reveal"].includes(operation)
  )
    return false;
  if (operation === "number-reveal") return card.numberRevealAvailable === true;
  if (operation === "cvv-reveal") return card.cvvRevealAvailable === true;
  if (operation === "purchases")
    return (
      (!body.onlinePurchase || card.onlineEnabled) &&
      (!body.isInternational || card.internationalEnabled) &&
      (!body.amount || paise(body.amount) <= paise(card.availableCredit))
    );
  return [
    "block",
    "setPin",
    "changePin",
    "controls",
    "limit-requests",
  ].includes(operation);
}
const accountFor = (operation, body) =>
  operation === "payments"
    ? body.sourceAccountId
    : operation === "settle"
      ? body.destinationAccountId
      : operation === "autopay"
        ? body.accountId
        : null;
export async function creditEvidence(
  store,
  intent,
  signal,
  { checking = false, replay = false } = {},
) {
  const { operation, userId, cardId, accountId } = intent;
  const arg = { userId, cardId };
  const read = (kind) => freshCredit(store, { ...arg, kind }, signal);
  const snapshot = async (name, params) =>
    (await freshCustomerSnapshot(store, name, params, signal)).data;
  const evidence = {};
  if (cardId) {
    evidence.card = await read("card");
    if (!evidence.card) return null;
  }
  if (accountId) {
    evidence.account = await snapshot("customerAccountDetails", {
      userId,
      accountId,
    });
    if (!evidence.account && !checking && !replay) return null;
  }
  if (["apply", "limit-requests"].includes(operation)) {
    evidence.customerId = await snapshot("creditOwner", { userId });
    if (
      !evidence.customerId ||
      (intent.customerId && evidence.customerId !== intent.customerId)
    )
      return null;
  }
  if (operation === "apply" && !checking && !replay) {
    const branches = await snapshot("customerOpeningBranches", { userId });
    evidence.branch = branches?.items.find(
      (b) => b.branchId === intent.body.branchId && b.active,
    );
    if (!evidence.branch) return null;
  }
  if (operation === "autopay") {
    evidence.selection = await read("automatic-payment-account");
    if (!evidence.selection && !replay) return null;
  }
  if (["redeem", "closure"].includes(operation)) {
    evidence.rewards = await read("rewards");
    if (!evidence.rewards && !replay) return null;
  }
  if (["payments", "settle", "closure"].includes(operation)) {
    const billing = await snapshot("creditBillingEvidence", {
      ...arg,
      kind: "billing-cycles",
    });
    if (!billing && replay) return evidence;
    if (!billing) return null;
    evidence.billed = billing.billed;
    evidence.total = billing.billed.reduce(
      (sum, c) => sum + paise(c.remainingAmount),
      0n,
    );
    if (
      !checking &&
      !replay &&
      billing.cycles.reduce((sum, c) => sum + paise(c.remainingAmount), 0n) !==
        paise(evidence.card.outstandingAmount)
    )
      return null;
  }
  if (checking) {
    const kind = {
      apply: "applications",
      purchases: "transactions",
      payments: "payments",
      redeem: "rewards/history",
      "limit-requests": "limit-requests",
      closure: "limit-requests",
    }[operation];
    if (kind) {
      const history = await freshHistory(
        store,
        {
          ...arg,
          kind,
          filters: {},
          ...(evidence.customerId && { customerId: evidence.customerId }),
        },
        signal,
      );
      if (!history) return null;
    }
    if (accountId && !evidence.account && intent.key) return null;
  }
  return signal.aborted ? null : evidence;
}
export function creditReview(intent, evidence) {
  const { operation, body, accountId } = intent;
  const {
    card,
    account,
    branch,
    customerId,
    billed,
    total,
    rewards,
    selection,
  } = evidence;
  if (
    !creditAllows(operation, card, body) ||
    (accountId && (!activeAccount(account) || account.accountId !== accountId))
  )
    return null;
  const values = [
    customerId,
    card?.cardId,
    card?.status,
    card?.expiresAt,
    card?.lastFour,
    accountId,
    account?.accountType,
    account?.maskedAccountNumber,
    account?.branch.branchId,
    account?.branch.branchCode,
  ];
  if (operation === "apply") {
    if (
      !branch ||
      account.branch.branchId !== body.branchId ||
      branch.branchCode !== account.branch.branchCode
    )
      return null;
    values.push(branch.branchId, branch.name, branch.branchCode);
  }
  if (["purchases", "controls"].includes(operation)) {
    values.push(card.onlineEnabled, card.internationalEnabled);
    if (
      operation === "controls" &&
      Object.keys(body).every((k) => card[k] === body[k])
    )
      return null;
  }
  if (operation === "purchases")
    values.push(
      ...[
        card.availableCredit,
        card.outstandingAmount,
        card.creditBalance,
        card.creditLimit,
      ].map((v) => String(paise(v))),
    );
  if (operation === "limit-requests") {
    if (
      paise(body.requestedLimit) < paise(card.outstandingAmount) ||
      paise(body.requestedLimit) === paise(card.creditLimit)
    )
      return null;
    values.push(
      String(paise(card.creditLimit)),
      String(paise(card.outstandingAmount)),
    );
  }
  if (operation === "autopay") {
    if (
      selection.accountId !== card.automaticPaymentAccountId ||
      selection.accountId === body.accountId
    )
      return null;
    values.push(selection.accountId);
  }
  if (operation === "payments") {
    if (!billed || paise(body.amount) > total) return null;
    values.push(
      String(paise(card.outstandingAmount)),
      ...billed.map((c) => [
        c.cycleId,
        c.status,
        String(paise(c.remainingAmount)),
      ]),
    );
  }
  if (
    operation === "settle" &&
    (paise(card.outstandingAmount) > 0n ||
      total !== 0n ||
      paise(body.amount) !== paise(card.creditBalance))
  )
    return null;
  if (
    operation === "closure" &&
    (paise(card.outstandingAmount) > 0n ||
      paise(card.creditBalance) > 0n ||
      total !== 0n ||
      rewards.availablePoints > 0)
  )
    return null;
  if (
    operation === "redeem" &&
    (!rewards || body.points > rewards.availablePoints)
  )
    return null;
  if (rewards)
    values.push(
      rewards.availablePoints,
      String(paise(rewards.availableValue)),
      String(paise(card.outstandingAmount)),
      String(paise(card.creditBalance)),
    );
  return JSON.stringify(values);
}
export function creditDraft({ operation, userId, cardId, body, accountId }) {
  const spec = creditWrites[operation];
  if (!spec || !Object.hasOwn(creditWrites, operation)) return null;
  const safe = { ...body };
  const secrets = {};
  for (const name of ["pin", "currentPin", "newPin"]) {
    if (Object.hasOwn(safe, name)) {
      secrets[name] = safe[name];
      delete safe[name];
    }
  }
  const requestId = spec.reveal ? crypto.randomUUID() : undefined;
  const wire = { ...safe, ...secrets, ...(requestId && { requestId }) };
  const schema =
    needsPin(operation) && !Object.keys(secrets).length
      ? operation === "purchases"
        ? spec.body.omit({ pin: true })
        : spec.body.pick({ verificationChallengeId: true })
      : spec.body;
  if (
    Object.hasOwn(wire, "verificationChallengeId") ||
    Object.hasOwn(safe, "requestId")
  )
    return null;

  if (
    !creditWritePath(cardId, operation) ||
    (schema ? !schema.safeParse(wire).success : Object.keys(wire).length)
  )
    return null;
  const selected =
    operation === "apply" ? accountId : accountFor(operation, safe);
  if (operation === "apply" && !isCanonicalUuid(selected)) return null;
  return {
    operation,
    userId,
    cardId,
    accountId: selected,
    scope: cardId ?? applicationScope,
    body: Object.freeze(safe),
    requestId,
    key: spec.keyed ? crypto.randomUUID() : null,
  };
}
export function freezeCredit(draft, evidence) {
  const review = creditReview(draft, evidence);
  if (!review) return null;
  return Object.freeze({
    ...draft,
    review,
    customerId: evidence.customerId,
    lastFour: evidence.card?.lastFour,
    tail: evidence.account?.maskedAccountNumber?.slice(-4),
    branchName: evidence.branch?.name,
    billed: evidence.total?.toString(),
    cycles:
      evidence.billed && Object.freeze(evidence.billed.map((c) => c.cycleId)),
    previousLimit: evidence.card?.creditLimit,
    previousSource: evidence.selection?.accountId,
    points: evidence.rewards?.availablePoints,
    branchCode: evidence.branch?.branchCode,
    sourceType: evidence.account?.accountType,
  });
}
const messages = {
  CARD_PIN_ALREADY_SET: "A PIN already exists. Choose Change PIN.",
  CARD_PIN_REQUIRED: "Choose Set PIN before using this card.",
  INVALID_CREDIT_CARD_PIN: "The credit card PIN was incorrect.",
  INVALID_CARD_PIN_FORMAT: "Enter the PIN length configured by the bank.",
  PIN_OPERATION_BLOCKED: "PIN operations are temporarily blocked.",
  CREDIT_CARD_PIN_UNAVAILABLE: "PIN verification is temporarily unavailable.",
  CARD_NOT_ELIGIBLE:
    "The bank’s eligibility requirements were not met. Check your active accounts and branch. Applications also depend on age, Trust Score and card limits.",
  ACTIVE_APPLICATION_EXISTS: "You already have an application awaiting review.",
  ACTIVE_LIMIT_REQUEST_EXISTS:
    "A limit request is already pending. Check Limit requests.",
  INVALID_CARD_LIMIT:
    "Check the requested limit against your debt and the bank’s policy.",
  INSUFFICIENT_AVAILABLE_CREDIT:
    "Purchase declined. The amount and fee exceed your available credit.",
  INSUFFICIENT_FUNDS:
    "Payment failed. The source account had insufficient funds. No debit was made.",
  PAYMENT_EXCEEDS_OUTSTANDING:
    "The remaining billed balance changed. Review the latest statements before paying.",
  INVALID_PAYMENT_ACCOUNT: "Choose an eligible active account.",
  INVALID_SETTLEMENT_ACCOUNT: "Choose an eligible active destination account.",
  CREDIT_CARD_SETTLEMENT_BACKING_UNAVAILABLE:
    "The bank cannot fund this settlement yet. Your credit balance remains available.",
  CREDIT_CARD_SETTLEMENT_BALANCE_CHANGED:
    "The credit balance changed. Review the full current amount.",
  CREDIT_CARD_OBLIGATION_OUTSTANDING:
    "Resolve outstanding debt, credit and eligible rewards before closing. Check billing cycles for outstanding obligations.",
  REWARD_REDEMPTION_NOT_ALLOWED:
    "Check your current eligible points. Some rewards may have expired.",
  CARD_ONLINE_DISABLED: "Online purchases are off. Check usage controls.",
  CARD_INTERNATIONAL_DISABLED:
    "International purchases are off. Check usage controls.",
  CARD_STATE_CHANGED: "The card changed. Review the latest details.",
  CARD_POLICY_CHANGED: "The bank’s policy changed. Review the action again.",
  CARD_EXPIRED: "The card has expired.",
  CARD_BLOCKED: "The card is blocked.",
  CREDIT_CARD_BILLING_UNAVAILABLE:
    "Billing is being reconciled. Check your statements later.",
  INVALID_OTP: "The verification code was incorrect.",
  CHALLENGE_EXPIRED: "The email code expired. Start again.",
  OTP_ATTEMPTS_EXCEEDED: "The bank refused further attempts with this code.",
  OTP_DELIVERY_UNAVAILABLE: "The bank could not send the email code.",
  CARD_REVEAL_NOT_ALLOWED: "Disclosure is unavailable for this card.",
  CARD_REVEAL_UNAVAILABLE: "Protected disclosure is temporarily unavailable.",
  IDEMPOTENCY_CONFLICT:
    "The bank could not match the retained request. Check your records and contact support.",
};
const changed =
  "The latest bank details changed or are unavailable. Refresh and review again.";
const refused = {
  apply: ["409:ACTIVE_APPLICATION_EXISTS", "422:CARD_NOT_ELIGIBLE"],
  purchases: [
    "422:INSUFFICIENT_AVAILABLE_CREDIT",
    "409:CARD_ONLINE_DISABLED",
    "409:CARD_INTERNATIONAL_DISABLED",
    "422:AMOUNT_LIMIT_EXCEEDED",
  ],
  payments: ["409:INSUFFICIENT_FUNDS", "422:PAYMENT_EXCEEDS_OUTSTANDING"],
  "limit-requests": [
    "422:INVALID_CARD_LIMIT",
    "409:ACTIVE_LIMIT_REQUEST_EXISTS",
    "409:CARD_NOT_ELIGIBLE",
  ],
  settle: [
    "409:CREDIT_CARD_SETTLEMENT_BALANCE_CHANGED",
    "409:CREDIT_CARD_OBLIGATION_OUTSTANDING",
    "409:INVALID_SETTLEMENT_ACCOUNT",
    "409:CREDIT_CARD_SETTLEMENT_BACKING_UNAVAILABLE",
  ],
  redeem: ["422:REWARD_REDEMPTION_NOT_ALLOWED"],
};
// Only the locked, post-replay business checks can resolve a previous unknown.
export function creditRefusal(intent, stage, error) {
  const { operation, body } = intent;
  if (!error || !["start", "final"].includes(stage)) return false;
  if (
    stage === "start" &&
    [
      "ACTIVE_LIMIT_REQUEST_EXISTS",
      "CARD_NOT_ELIGIBLE",
      "CREDIT_CARD_SETTLEMENT_BACKING_UNAVAILABLE",
    ].includes(error.code) &&
    operation !== "apply"
  )
    return false;
  if (
    (error.code === "CARD_ONLINE_DISABLED" && !body.onlinePurchase) ||
    (error.code === "CARD_INTERNATIONAL_DISABLED" && !body.isInternational)
  )
    return false;
  return refused[operation]?.includes(error.status + ":" + error.code) ?? false;
}
export function creditWait(service, intent) {
  if (!service) return null;
  const own = service.waits.get(intent.scope + "/" + intent.operation);
  const shared = creditWrites[intent.operation].reveal
    ? service.waits.get("reveal")
    : needsPin(intent.operation)
      ? service.waits.get(intent.scope + "/pin")
      : null;
  if (!own || !shared) return own ?? shared;
  return {
    wall: Math.max(own.wall, shared.wall),
    mono: Math.max(own.mono, shared.mono),
  };
}
function recordWait(service, intent, response) {
  if (![429, 503].includes(response.error?.status) || !response.retryAt) return;
  const key = creditWrites[intent.operation].reveal
    ? "reveal"
    : needsPin(intent.operation) &&
        ["PIN_OPERATION_BLOCKED", "CREDIT_CARD_PIN_UNAVAILABLE"].includes(
          response.error.code,
        )
      ? intent.scope + "/pin"
      : intent.scope + "/" + intent.operation;
  const now = clockSample();
  const old = service.waits.get(key);
  service.waits.set(key, {
    wall: Math.max(old?.wall ?? 0, response.retryAt),
    mono: Math.max(
      old?.mono ?? 0,
      now.mono + Math.max(0, response.retryAt - now.wall),
    ),
  });
}
export async function executeCreditStep({
  session,
  identity,
  revision,
  store,
  service,
  signal,
  guard,
  returnPath,
  intent,
  stage,
  proof,
  secrets = {},
  recovery = false,
}) {
  const { operation, cardId, scope, body } = intent;
  const spec = creditWrites[operation];
  const verify = stage === "verify",
    final = stage === "final",
    resend = stage === "resend";
  const binding = bindings.get(proof);
  const valid = () =>
    guard() &&
    !signal.aborted &&
    identity.userId === intent.userId &&
    service === creditSession(session, identity) &&
    store.getState().auth.revision === revision;
  if (
    !valid() ||
    !["start", "verify", "resend", "final"].includes(stage) ||
    (stage === "start"
      ? proof
      : !proof ||
        binding?.intent !== intent ||
        binding.signal !== signal ||
        binding.revision !== revision ||
        proof.verified !== final ||
        !beforeEnd(proof.end)) ||
    (verify &&
      (!cardCode.safeParse(secrets.code).success ||
        secrets.code.length !== proof.codeLength))
  )
    return { message: "Start again with a current verification." };
  const previous = service.operations.get(scope);
  if (
    previous?.stage === "sending" ||
    (recovery
      ? previous?.stage !== "unknown" ||
        previous.intent !== intent ||
        !intent.key
      : previous?.stage === "unknown")
  )
    return { message: "Check the previous result before continuing." };
  const now = clockSample();
  const waiting = creditWait(service, intent);
  if (
    (waiting && (waiting.wall > now.wall || waiting.mono > now.mono)) ||
    (resend && (proof.resend.wall > now.wall || proof.resend.mono > now.mono))
  )
    return { message: "Wait before trying again.", keepChallenge: !!proof };
  const lock = {
    stage: "sending",
    intent: spec.reveal ? null : intent,
    started: previous?.started ?? starts.get(intent),
  };
  setCardRecord(service, scope, lock);
  let dispatched = false;
  const unknown = () => {
    setCardRecord(service, scope, {
      stage: "unknown",
      intent,
      started: lock.started,
    });
    refreshCredit(store, intent);
    return {
      unknown: true,
      message: "Result not confirmed. Check bank status before continuing.",
    };
  };
  try {
    const evidence = await creditEvidence(store, intent, signal, {
      replay: recovery && stage === "start",
    });
    if (!valid() || !evidence) return { message: changed };
    if (intent.lastFour && evidence.card?.lastFour !== intent.lastFour)
      return { message: changed };
    const review = creditReview(intent, evidence);
    if (
      (!recovery || proof) &&
      (!review || review !== (binding?.review ?? intent.review))
    )
      return { message: changed };
    if (
      (proof && !beforeEnd(proof.end)) ||
      (recovery && !withinRetention(lock))
    )
      return { message: "The verification or retry window expired." };
    const wire = verify
      ? { code: secrets.code }
      : {
          ...body,
          ...secrets,
          ...(spec.reveal && { requestId: intent.requestId }),
          ...(final && { verificationChallengeId: proof.id }),
        };
    const args = {
      method: verify ? "POST" : spec.method,
      path: creditWritePath(cardId, operation, verify ? proof.id : undefined),
      ...(spec.body && { body: wire }),
      ...(!verify &&
        intent.key && { headers: { "Idempotency-Key": intent.key } }),
    };
    const started = clockSample();
    lock.started ??= started;
    starts.set(intent, lock.started);
    if (final || resend || verify) bindings.delete(proof);
    dispatched = true;
    const response = await session.customerCardWrite(
      {
        identity,
        revision,
        returnPath,
        guard: () =>
          valid() &&
          (!proof || beforeEnd(proof.end)) &&
          (!recovery || withinRetention(lock)),
      },
      args,
      signal,
    );
    dispatched = !response.notDispatched;
    if (service.operations.get(scope) !== lock) return {};
    recordWait(service, intent, response);
    if (!response.error && valid()) {
      if (!final && (verify || response.status === 202 || spec.reveal)) {
        const challenge =
          (spec.action || spec.reveal) &&
          parseCardChallenge(response, stage, started, proof, spec.reveal);
        if (
          challenge &&
          (!proof ||
            challenge.verified ||
            challenge.codeLength === proof.codeLength) &&
          review
        ) {
          if (proof) bindings.delete(proof);
          const bound = Object.freeze(challenge);
          bindings.set(bound, { intent, revision, signal, review });
          return { proof: bound };
        }
      } else if (spec.reveal && final) {
        const value = parseRevelation(response, operation, intent.lastFour);
        const end = { wall: started.wall + 30000, mono: started.mono + 30000 };
        if (value && beforeEnd(end)) return { value, end };
      } else if (
        !spec.reveal &&
        !resend &&
        (final || recovery || !spec.required)
      ) {
        const result = parseCreditReceipt(response, intent, recovery);
        if (result) {
          const record = { stage: "confirmed", intent, result };
          service.receipts.set(scope, record);
          setCardRecord(service, scope, record);
          refreshCredit(store, intent, result);
          return { result };
        }
      }
    }
    const error = response.error;
    const code = error?.code;
    const message =
      messages[code] ??
      error?.message ??
      "The bank returned an unexpected response.";
    if (
      dispatched &&
      valid() &&
      creditRefusal(intent, stage, error) &&
      (!recovery || withinRetention(lock))
    ) {
      setCardRecord(service, scope, null);
      refreshCredit(store, intent);
      return { message };
    }
    if (
      !spec.reveal &&
      !verify &&
      !resend &&
      dispatched &&
      (!valid() ||
        !error ||
        (cardUnknown(error.status) && code !== "CREDIT_CARD_PIN_UNAVAILABLE") ||
        code === "IDEMPOTENCY_CONFLICT")
    )
      return unknown();
    if (spec.reveal && final)
      return {
        message: "Disclosure could not be confirmed. Start a new attempt.",
      };
    const keepChallenge =
      verify && code === "INVALID_OTP" && beforeEnd(proof.end);
    if (keepChallenge) bindings.set(proof, binding);
    return {
      message,
      keepChallenge,
    };
  } catch {
    if (
      dispatched &&
      !verify &&
      !resend &&
      !spec.reveal &&
      service.operations.get(scope) === lock
    )
      return unknown();
    return { message: changed };
  } finally {
    if (service.operations.get(scope) === lock)
      setCardRecord(service, scope, previous);
  }
}
