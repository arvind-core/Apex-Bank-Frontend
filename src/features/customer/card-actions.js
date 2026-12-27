import {
  cardWrites,
  cardWritePath,
  debitCardsApi,
  limitFields,
} from "@/shared/http/card-paths";
import { instantMs, utc } from "@/shared/http/history-paths";
import { isAccountId } from "@/shared/navigation/customer-paths";
import { paise } from "@/shared/http/payment-receipt";
import { bankNow } from "./history-queries";
import {
  currentCard,
  parseCardAcknowledgment,
  parseCardChallenge,
  parseRevelation,
} from "./card-contract";
import { refreshCardReads } from "./card-queries";
import { customerApi, freshCustomerRead } from "./queries";
import { beforeEnd, clockSample } from "./upi-operation";

const day = 86400000;
const sessions = new WeakMap();
// The dialog owns the proof. Its binding disappears with that proof and is
// never included in a recoverable operation or in the query cache.
const proofBindings = new WeakMap();
export function cardSession(session, identity) {
  const signal = session.verifiedWorkSignal(identity);
  if (!signal || signal.aborted) return null;
  if (!sessions.has(signal))
    sessions.set(signal, {
      operations: new Map(),
      receipts: new Map(),
      waits: new Map(),
      starts: new WeakMap(),
      listeners: new Set(),
    });
  return sessions.get(signal);
}

export function cardWait(service, intent) {
  if (!service) return null;
  if (intent.reveal) return service.waits.get("revelation");
  const own = service.waits.get(intent.scope + "/" + intent.operation);
  if (!["pin", "purchases"].includes(intent.operation)) return own;
  const pin = service.waits.get(intent.cardId + "/pin");
  if (!pin || !own) return pin ?? own;
  return {
    wall: Math.max(pin.wall, own.wall),
    mono: Math.max(pin.mono, own.mono),
  };
}

export function setCardRecord(service, scope, record) {
  if (record) service.operations.set(scope, record);
  else service.operations.delete(scope);
  for (const notify of service.listeners) notify();
}

export const withinRetention = (record, now = clockSample()) =>
  now.wall >= record.started.wall &&
  now.wall - record.started.wall < day &&
  now.mono - record.started.mono < day;
export const isExpiredCard = (card) =>
  instantMs(card.expiresAt) <= bankNow(card.clock);
export const supportedCardAccount = (account) =>
  isAccountId(account?.accountId) &&
  !account.discarded &&
  ["SAVINGS", "CURRENT"].includes(account.accountType);

export function activeAccount(account) {
  if (!supportedCardAccount(account)) return false;
  if (account.status === "ACTIVE") return true;
  const clock = account.lifecycleClock;
  // HTTP Date is a lower bound at whole-second precision. A later deadline
  // needs another bank read, even if the browser clock has advanced.
  return (
    account.status === "SUSPENDED" &&
    clock?.serverConfirmed === true &&
    Number.isSafeInteger(clock.server) &&
    utc.safeParse(account.suspendedUntil).success &&
    instantMs(account.suspendedUntil) <= clock.server
  );
}

export function cardAllows(operation, card, account, list, body = {}) {
  if (operation === "issue")
    return (
      activeAccount(account) &&
      Array.isArray(list) &&
      !list.some(
        (item) =>
          item.accountId === account.accountId && currentCard(item.status),
      )
    );
  if (!card?.clock || card.discarded) return false;
  const linked =
    account?.accountId === card.accountId && activeAccount(account);
  if (operation === "replacement")
    return (
      linked &&
      ["ACTIVE", "BLOCKED", "EXPIRED", "PERMANENTLY_UNUSABLE"].includes(
        card.status,
      ) &&
      (!isExpiredCard(card) ||
        ["EXPIRED", "PERMANENTLY_UNUSABLE"].includes(card.status)) &&
      Array.isArray(list) &&
      list.find((item) => item.accountId === card.accountId)?.cardId ===
        card.cardId
    );
  if (isExpiredCard(card)) return false;
  if (operation === "block")
    return (
      card.status === "ACTIVE" ||
      (card.status === "BLOCKED" && ["LOST", "STOLEN"].includes(body.reason))
    );
  if (!linked) return false;
  if (operation === "activate") return card.status === "ISSUED";
  if (operation === "unblock") return card.status === "BLOCKED";
  if (card.status !== "ACTIVE") return false;
  if (operation === "number-reveal")
    return card.activated && card.numberRevealAvailable === true;
  if (operation === "cvv-reveal")
    return card.activated && card.cvvRevealAvailable === true;
  if (operation === "purchases")
    return (
      (!body.onlinePurchase || card.onlineEnabled) &&
      (!body.isInternational || card.internationalEnabled)
    );
  return true;
}

export function cardReviewSnapshot(operation, card, account, body) {
  const eligibility = [
    account?.accountId,
    account?.accountType,
    activeAccount(account),
  ];
  if (operation === "issue") return JSON.stringify(eligibility);
  if (!card) return undefined;
  const relevant = [];
  if (operation === "controls" || operation === "purchases")
    relevant.push(card.onlineEnabled, card.internationalEnabled);
  if (operation === "purchases") {
    const region = body.isInternational ? "international" : "domestic";
    relevant.push(
      String(paise(card[region + "TransactionLimit"])),
      String(paise(card[region + "MonthlyLimit"])),
    );
  }
  if (operation === "limit-requests")
    relevant.push(String(paise(card[limitFields[body.limitType]])));
  return JSON.stringify([
    card.cardId,
    card.accountId,
    card.lastFour,
    card.status,
    card.activated,
    card.expiresAt,
    ...(operation === "block" ? [] : eligibility),
    ...relevant,
  ]);
}

async function snapshot(store, name, arg, signal) {
  const running = store.dispatch(
    customerApi.util.getRunningQueryThunk(name, arg),
  );
  if (running) await running;
  if (signal.aborted) return null;
  const result = await freshCustomerRead(store, name, arg);
  return !signal.aborted && result.isSuccess && !result.data?.discarded
    ? result.data
    : null;
}

export async function readCardEvidence(
  store,
  intent,
  signal,
  recovery = false,
) {
  const { userId, cardId, accountId, operation } = intent;
  const checkCardOnly = recovery && !intent.key;
  const account =
    operation === "block" || checkCardOnly
      ? null
      : await snapshot(
          store,
          "customerAccountDetails",
          { userId, accountId },
          signal,
        );
  const card = cardId
    ? await snapshot(store, "customerCard", { userId, cardId }, signal)
    : null;
  const list =
    !checkCardOnly && (recovery || ["issue", "replacement"].includes(operation))
      ? await snapshot(store, "customerCards", { userId }, signal)
      : null;
  if (signal.aborted || (cardId && card?.accountId !== accountId)) return null;
  if (recovery && !checkCardOnly && (!account || !list)) return null;
  if (recovery && ["purchases", "limit-requests"].includes(operation)) {
    const purchase = operation === "purchases";
    const name = purchase ? "customerCardTransactions" : "customerCardLimits";
    const arg = purchase ? { userId, cardId, filters: {} } : { userId };
    const running = store.dispatch(
      customerApi.util.getRunningQueryThunk(name, arg),
    );
    if (running) await running;
    if (signal.aborted) return null;
    const read = store.dispatch(
      customerApi.endpoints[name].initiate(arg, {
        forceRefetch: true,
        subscribe: false,
        refetchCachedPages: false,
      }),
    );
    const result = await read;
    if (
      signal.aborted ||
      !result.isSuccess ||
      result.data?.pages[0]?.page !== 0
    )
      return null;
  }
  return { account, card, list };
}

export function createCardIntent({ operation, card, account, body, userId }) {
  const accountId = card?.accountId ?? account.accountId;
  const safe = { ...body };
  delete safe.pin;
  delete safe.currentPin;
  delete safe.newPin;
  return Object.freeze({
    operation,
    userId,
    scope: card?.cardId ?? accountId,
    cardId: card?.cardId,
    accountId,
    body: Object.freeze(safe),
    key:
      operation === "issue" || cardWrites[operation].keyed
        ? crypto.randomUUID()
        : null,
    requestId: cardWrites[operation]?.reveal ? crypto.randomUUID() : null,
    reveal: Boolean(cardWrites[operation]?.reveal),
    review: cardReviewSnapshot(operation, card, account, safe),
    lastFour: card?.lastFour,
    accountTail: account?.maskedAccountNumber?.slice(-4),
  });
}
export const cardUnknown = (status) =>
  ["CANCELLED", "NETWORK", "INVALID_RESPONSE", 401].includes(status) ||
  status >= 500;

// These business checks run under the owner's lock after the retained
// snapshot lookup. Challenge verification and resend cannot settle a write.
function refusedReplay(intent, stage, error) {
  if (!error || !["start", "final"].includes(stage)) return false;
  const { status, code } = error;
  if (intent.operation === "limit-requests")
    return (
      (status === 422 && code === "INVALID_CARD_LIMIT") ||
      (stage === "final" &&
        status === 409 &&
        code === "ACTIVE_LIMIT_REQUEST_EXISTS")
    );
  if (status !== 409) return false;
  if (intent.operation === "issue")
    return stage === "start" && code === "CARD_ALREADY_ISSUED";
  if (intent.operation === "replacement")
    return stage === "final" && code === "CARD_REPLACEMENT_NOT_ELIGIBLE";
  if (intent.operation !== "purchases") return false;
  return (
    code === "CARD_TRANSACTION_LIMIT_EXCEEDED" ||
    code === "CARD_MONTHLY_LIMIT_EXCEEDED" ||
    (intent.body.onlinePurchase && code === "CARD_ONLINE_DISABLED") ||
    (intent.body.isInternational && code === "CARD_INTERNATIONAL_DISABLED")
  );
}

const messages = {
  CARD_ALREADY_ISSUED:
    "The account already has a current debit card. Refresh Cards to view it.",
  CARD_NOT_ELIGIBLE:
    "The bank does not currently allow this action for the linked account.",
  CARD_NOT_ACTIVE: "The card must be active.",
  CARD_ALREADY_ACTIVE:
    "The bank already reports this card as active. Refresh card details.",
  CARD_STATE_CHANGED:
    "The card changed. Review the latest bank details and start again.",
  CARD_BLOCKED: "The bank reports that this card is blocked.",
  CARD_PERMANENTLY_UNUSABLE: "The card is permanently unusable.",
  CARD_NOT_BLOCKED: "The bank no longer reports this card as blocked.",
  CARD_EXPIRED: "The card expired. Refresh Card details.",
  CARD_REPLACEMENT_NOT_ELIGIBLE:
    "The bank does not currently allow replacement for this card.",
  CARD_ONLINE_DISABLED: "Online purchases are off. Review Usage controls.",
  CARD_INTERNATIONAL_DISABLED:
    "International purchases are off. Review Usage controls.",
  CARD_TRANSACTION_LIMIT_EXCEEDED:
    "The purchase exceeds the bank’s per-transaction limit.",
  CARD_MONTHLY_LIMIT_EXCEEDED: "The purchase exceeds the bank’s monthly limit.",
  INSUFFICIENT_FUNDS:
    "The linked account has insufficient funds for the debit.",
  DEBIT_CARD_PIN_NOT_SET:
    "The bank requires you to set a debit-card PIN first.",
  INVALID_DEBIT_CARD_PIN: "The debit-card PIN was incorrect.",
  PIN_OPERATION_BLOCKED:
    "The bank temporarily blocked debit-card PIN operations.",
  DEBIT_CARD_PIN_UNAVAILABLE:
    "Debit-card PIN verification is temporarily unavailable.",
  INVALID_CARD_LIMIT:
    "The requested amount is outside the bank’s current limit policy.",
  ACTIVE_LIMIT_REQUEST_EXISTS:
    "The bank already has a pending request for this limit.",
  DEBIT_CARD_PIN_ALREADY_SET:
    "A debit-card PIN already exists. Choose Change PIN if you know it.",
  STRONG_AUTHENTICATION_REQUIRED:
    "The bank requires fresh verification. Review the latest card details and start again.",
  CHALLENGE_EXPIRED: "The email verification expired. Start again.",
  INVALID_CHALLENGE: "The bank could not verify this attempt. Start again.",
  OTP_ATTEMPTS_EXCEEDED:
    "The bank refused further attempts with this code. Start again.",
  OTP_DELIVERY_UNAVAILABLE:
    "The bank could not send an email code. Start again when delivery is available.",
  OTP_RATE_LIMIT_UNAVAILABLE:
    "The bank cannot check verification limits right now.",
  OTP_CLIENT_IP_UNAVAILABLE:
    "The bank cannot verify this connection. Try again later.",
  SESSION_UNAVAILABLE: "The bank cannot verify this session right now.",
  OTP_UNAVAILABLE: "Email verification is temporarily unavailable.",
  CARD_REVEAL_AUTHENTICATION_REQUIRED:
    "Start with a current verified session and a new email code.",
  CARD_REVEAL_NOT_ALLOWED:
    "The bank no longer allows this disclosure. Refresh card details.",
  CARD_REVEAL_UNAVAILABLE: "Protected disclosure is temporarily unavailable.",
  VALIDATION_FAILED:
    "The bank declined the submitted details. Check the values and review the request again.",
  IDEMPOTENCY_CONFLICT:
    "The bank could not match this operation to the retained request. Check your bank records.",
};

export async function executeCardStep({
  store,
  session,
  service,
  identity,
  revision,
  guard,
  signal,
  returnPath,
  intent,
  stage,
  proof,
  secrets = {},
  recovery = false,
}) {
  const verify = stage === "verify";
  const final = stage === "final";
  const binding = proofBindings.get(proof);
  if (
    !["start", "verify", "resend", "final"].includes(stage) ||
    (stage === "start" ? proof : !proof || proof.verified !== final) ||
    (proof &&
      (binding?.intent !== intent ||
        binding.revision !== revision ||
        binding.signal !== signal)) ||
    (verify && secrets.code?.length !== proof.codeLength)
  )
    return { message: "Start again with a valid email verification." };
  const newMutation = !intent.reveal && (final || stage === "start");
  const previous = service.operations.get(intent.scope);
  if (
    !guard() ||
    identity.userId !== intent.userId ||
    service !== cardSession(session, identity) ||
    previous?.stage === "sending" ||
    (recovery
      ? previous?.stage !== "unknown" || previous.intent !== intent
      : previous?.stage === "unknown")
  )
    return {
      message: "An unresolved card action needs attention before continuing.",
    };
  const wait = cardWait(service, intent);
  const now = clockSample();
  if (wait && (now.wall < wait.wall || now.mono < wait.mono))
    return { message: "The bank asked you to wait before trying again." };
  if (
    stage === "resend" &&
    (now.wall < proof.resend.wall || now.mono < proof.resend.mono)
  )
    return {
      keepChallenge: true,
      message: "Wait until another code is available.",
    };
  if (proof && !beforeEnd(proof.end))
    return { message: "The email verification expired. Start again." };

  const lock = {
    stage: "sending",
    intent: intent.reveal ? null : intent,
    started: previous?.started ?? service.starts.get(intent) ?? now,
  };
  if (!intent.reveal) service.starts.set(intent, lock.started);
  setCardRecord(service, intent.scope, lock);
  try {
    const evidence = await readCardEvidence(store, intent, signal, recovery);
    if (!guard()) return {};
    const { card, account, list } = evidence ?? {};
    const allowed = cardAllows(
      intent.operation,
      card,
      account,
      list,
      intent.body,
    );
    const review = cardReviewSnapshot(
      intent.operation,
      card,
      account,
      intent.body,
    );
    if (
      !evidence ||
      (!recovery && (!allowed || review !== intent.review)) ||
      (recovery && proof && (!allowed || review !== binding.review)) ||
      (recovery && (!intent.key || !withinRetention(lock)))
    ) {
      return {
        message:
          "The latest bank details differ from this review or are unavailable. Refresh and review again.",
      };
    }
    if (proof && !beforeEnd(proof.end))
      return { message: "The email verification expired. Start again." };
    const body = verify
      ? { code: secrets.code }
      : {
          ...secrets,
          ...intent.body,
          ...(intent.reveal && { requestId: intent.requestId }),
          ...(final && { verificationChallengeId: proof.id }),
        };
    const args = {
      path:
        intent.operation === "issue"
          ? debitCardsApi
          : cardWritePath(
              intent.cardId,
              intent.operation,
              verify ? proof.id : undefined,
            ),
      method:
        intent.operation === "issue"
          ? "POST"
          : verify
            ? "POST"
            : cardWrites[intent.operation].method,
      body,
      ...(!verify &&
        intent.key && { headers: { "Idempotency-Key": intent.key } }),
    };
    const started = clockSample();
    if (final) proofBindings.delete(proof);
    const response = await session.customerCardWrite(
      {
        identity,
        revision,
        returnPath,
        guard: () => guard() && (!proof || beforeEnd(proof.end)),
      },
      args,
      signal,
    );
    if (service.operations.get(intent.scope) !== lock) return {};
    const dispatched = !response.notDispatched;
    if (response.retryAt && [429, 503].includes(response.error?.status)) {
      const waitScope = intent.reveal
        ? "revelation"
        : ["PIN_OPERATION_BLOCKED", "DEBIT_CARD_PIN_UNAVAILABLE"].includes(
              response.error.code,
            )
          ? intent.cardId + "/pin"
          : intent.scope + "/" + intent.operation;
      const observed = clockSample();
      const known = service.waits.get(waitScope);
      service.waits.set(waitScope, {
        wall: Math.max(known?.wall ?? 0, response.retryAt),
        mono: Math.max(
          known?.mono ?? 0,
          observed.mono + Math.max(0, response.retryAt - observed.wall),
        ),
      });
    }
    if (!response.error && guard()) {
      if (
        verify ||
        response.status === 202 ||
        (stage === "resend" && intent.reveal)
      ) {
        const challenge =
          !final &&
          parseCardChallenge(response, stage, started, proof, intent.reveal);
        if (challenge) {
          if (proof) proofBindings.delete(proof);
          proofBindings.set(challenge, { intent, revision, signal, review });
          if (recovery && previous?.stage === "unknown")
            setCardRecord(service, intent.scope, previous);
          return { proof: challenge };
        }
      } else if (intent.reveal && final) {
        const value = parseRevelation(
          response,
          intent.operation,
          intent.lastFour,
        );
        const end = { wall: started.wall + 30000, mono: started.mono + 30000 };
        if (value && beforeEnd(end)) return { value, end };
      } else if (
        !intent.reveal &&
        (final ||
          (recovery && intent.key) ||
          !["pin", "limit-requests", "replacement"].includes(intent.operation))
      ) {
        const result = parseCardAcknowledgment(response, intent);
        if (result) {
          const accepted = { stage: "confirmed", intent, result };
          if (intent.operation === "purchases")
            service.receipts.set(intent.scope, accepted);
          setCardRecord(service, intent.scope, accepted);
          refreshCardReads(store, intent, result);
          return { result };
        }
      }
    }
    const status = response.error?.status ?? "INVALID_RESPONSE";
    const code = response.error?.code;
    if (
      recovery &&
      dispatched &&
      guard() &&
      withinRetention(lock) &&
      refusedReplay(intent, stage, response.error)
    ) {
      setCardRecord(service, intent.scope, null);
      refreshCardReads(store, intent);
      return {
        message:
          messages[code] +
          " The bank returned no successful result for this retry.",
      };
    }
    const pinServiceRefusal =
      status === 503 &&
      code === "DEBIT_CARD_PIN_UNAVAILABLE" &&
      ["pin", "purchases"].includes(intent.operation);
    if (
      newMutation &&
      dispatched &&
      cardUnknown(status) &&
      !pinServiceRefusal
    ) {
      setCardRecord(service, intent.scope, {
        stage: "unknown",
        intent,
        started: lock.started,
      });
      refreshCardReads(store, intent);
      return { unknown: true };
    }
    if (
      dispatched &&
      [403, 404, 409].includes(status) &&
      (newMutation ||
        ["ACCESS_DENIED", "CARD_NOT_FOUND", "CARD_REVEAL_NOT_ALLOWED"].includes(
          code,
        ))
    )
      refreshCardReads(store, intent);
    if (intent.reveal && final)
      return {
        message:
          "The credential was not displayed. Start a new attempt with a fresh email code.",
      };
    return {
      keepChallenge:
        ["verify", "resend"].includes(stage) &&
        !!proof &&
        (code === "INVALID_OTP" || status === 429),
      message:
        (intent.operation === "pin" &&
        !verify &&
        ["VALIDATION_FAILED", "STRONG_AUTHENTICATION_REQUIRED"].includes(code)
          ? secrets.currentPin
            ? "Check the bank’s configured PIN length and start with fresh verification."
            : "Check the bank’s configured PIN length. If a PIN is already set, choose Change PIN."
          : messages[code]) ??
        (verify && code === "INVALID_OTP"
          ? "That email code was incorrect."
          : response.error?.message) ??
        "The bank returned an unexpected card response.",
    };
  } finally {
    if (service.operations.get(intent.scope) === lock)
      setCardRecord(service, intent.scope, previous ?? null);
  }
}
