import { apiError } from "@/shared/http/errors";
import { clockSample, waitingUntil } from "./upi-operation";

const pinWaits = new WeakMap();
const pinListeners = new WeakMap();
export function observePinWait(signal, notify) {
  pinListeners.set(signal, notify);
  if (pinWait(signal) > Date.now()) notify(pinWait(signal));
}
export const pinWait = (signal) => pinWaits.get(signal) ?? 0;
export function blockPin(signal, retryAt) {
  if (signal && !signal.aborted && retryAt > pinWait(signal)) {
    pinWaits.set(signal, retryAt);
    pinListeners.get(signal)?.(retryAt);
  }
}
const errors = {
  PAYMENT_QUOTE_REVIEW_REQUIRED:
    "The bank requires a new quote. Verify the recipient and review the updated payment.",
  INVALID_UPI_PIN: "Incorrect UPI PIN. Enter your current PIN.",
  UPI_PIN_NOT_SET: "Set up a UPI PIN before paying.",
  UPI_PIN_TEMPORARILY_BLOCKED: "The bank temporarily blocked UPI PIN attempts.",
  STRONG_AUTHENTICATION_REQUIRED:
    "The bank requires fresh authentication. Start again.",
  TRANSFER_AUTHENTICATION_REQUIRED:
    "The verification is no longer valid. Review a new payment.",
  INVALID_OTP: "Incorrect email code. Check your email and try again.",
  INVALID_CHALLENGE: "The bank could not verify this challenge. Start again.",
  CHALLENGE_EXPIRED: "The email code expired. Start again.",
  OTP_ATTEMPTS_EXCEEDED: "The bank refused further attempts. Start again.",
  OTP_DELIVERY_UNAVAILABLE:
    "The bank could not deliver an email code. Try again later.",
  OTP_POLICY_UNAVAILABLE: "Email verification is unavailable. Try again later.",
  BENEFICIARY_ALREADY_EXISTS:
    "This account is already saved. Check your beneficiaries.",
  BENEFICIARY_LIMIT_EXCEEDED: "You’ve reached the bank’s beneficiary limit.",
  BENEFICIARY_COOLING:
    "The bank still reports a cooling period for this beneficiary.",
  BENEFICIARY_NOT_FOUND:
    "This beneficiary is no longer available. Refresh the list.",
  BENEFICIARY_NICKNAME_NOT_ALLOWED:
    "The bank declined the nickname. Check the beneficiary and try again.",
  BENEFICIARY_VERIFICATION_EXPIRED:
    "The recipient details changed or verification expired. Verify again.",
  BENEFICIARY_OTP_REQUIRED: "The bank requires a new email verification.",
  RECIPIENT_ACCOUNT_NOT_FOUND: "Check the account number and IFSC.",
  RECIPIENT_ACCOUNT_NOT_ELIGIBLE:
    "This account is currently ineligible to receive payments.",
  DESTINATION_ACCOUNT_NOT_FOUND:
    "The destination is unavailable. Check the recipient details.",
  DESTINATION_UPI_NOT_FOUND: "The UPI ID is unavailable. Check the address.",
  DESTINATION_PHONE_NOT_FOUND: "The bank could not resolve this mobile number.",
  SOURCE_ACCOUNT_NOT_FOUND:
    "The source account is unavailable. Refresh accounts.",
  SOURCE_ACCOUNT_NOT_ELIGIBLE: "Choose an active source account.",
  SAME_ACCOUNT_TRANSFER: "Choose a different destination account.",
  TRANSFER_LIMIT_EXCEEDED:
    "The payment exceeds a bank limit. Check the amount.",
  INVALID_TRANSFER_AMOUNT:
    "The bank declined this amount. Check the amount and review again.",
  IDEMPOTENCY_CONFLICT:
    "The bank reported a conflict with the original payment. Check your transaction records or contact support.",
  CONCURRENT_TRANSFER_CONFLICT:
    "A concurrent change interrupted the payment. Verify the recipient and review again.",
};
export const message = (error) =>
  Object.hasOwn(errors, error?.code)
    ? errors[error.code]
    : apiError(error?.status ?? "INVALID_RESPONSE").message;
export const refused = (error) =>
  [400, 403, 404, 409, 422, 429].includes(error?.status);
export function createPaymentSession() {
  let scope;
  const waits = new Map();
  function connect(store, identity, signal, clear) {
    if (!signal || signal.aborted || scope?.signal === signal) return;
    if (scope) {
      waits.clear();
      clear();
    }
    const active = { store, identity, signal, userId: identity.userId };
    scope = active;
    signal.addEventListener(
      "abort",
      () => {
        if (scope !== active) return;
        scope = null;
        waits.clear();
        clear();
      },
      { once: true },
    );
  }
  const wait = (path) =>
    path === "pin" ? pinWait(scope?.signal) : (waits.get(path) ?? 0);
  async function send(
    active,
    request,
    signal,
    returnPath,
    guard,
    onDispatch,
    prepareDispatch,
  ) {
    const { path } = request;
    const needsPin = Boolean(request.body?.upiPin);
    let started;
    const blocked = () =>
      wait(path) > Date.now() || (needsPin && wait("pin") > Date.now());
    const allowed = () =>
      scope === active && !signal.aborted && !blocked() && guard();
    if (!allowed()) return { notDispatched: true };
    let result;
    try {
      result = await active.store.dispatch(
        (_dispatch, _getState, { session }) =>
          session.protectedWriteRequest(
            {
              identity: active.identity,
              audience: "customer",
              returnPath,
              reauthenticate: "check-payments",
              prepareDispatch,
              beforeDispatch: () => {
                if (!allowed()) return false;
                started = clockSample();
                onDispatch?.(started);
                queueMicrotask(() => {
                  request.body = undefined;
                });
                return true;
              },
            },
            request,
            signal,
          ),
      );
    } catch {
      result = { error: apiError("NETWORK") };
    }
    if (scope !== active) return { notDispatched: true };
    const retryAt = waitingUntil(result);
    if (retryAt) {
      const key =
        needsPin &&
        result.error.status === 429 &&
        result.error.code === "UPI_PIN_TEMPORARILY_BLOCKED"
          ? "pin"
          : path;
      if (key === "pin") blockPin(active.signal, retryAt);
      else waits.set(key, Math.max(wait(key), retryAt));
    }
    return { ...result, started, notDispatched: !started };
  }
  return { connect, wait, send, active: () => scope };
}

export function createView(initial) {
  let view = initial;
  const listeners = new Set();
  return {
    get: () => view,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    publish(fields) {
      view = { ...view, ...fields };
      listeners.forEach((listener) => listener());
    },
  };
}
