import { freshCustomerSnapshot, customerApi } from "./queries";
import { apiPrefix } from "@/shared/http/paths";
import {
  loanApplicationApi,
  loanProductApi,
  loanCommandPath,
} from "@/shared/http/loan-paths";
import { instantKey } from "@/shared/http/history-paths";
import { parseApplication, parsePreview } from "./loan-contract";
import {
  freshLoan,
  readLoanAccount,
  refreshLoanReads,
  validUntil,
  previewCurrent,
} from "./loan-queries";
import { parseCardChallenge } from "./card-contract";
import { clockSample, beforeEnd } from "./upi-operation";

const sessions = new WeakMap();
const bindings = new WeakMap();
const dispatchedLoans = new WeakMap();
const checks = new WeakMap();
const day = 86400000;
export function loanSession(session, identity) {
  const signal = session.verifiedWorkSignal(identity);
  if (!signal || signal.aborted || identity.role !== "CUSTOMER") return null;
  if (!sessions.has(signal)) {
    const state = {
      signal,
      records: new Map(),
      receipts: new Map(),
      waits: new Map(),
      listeners: new Set(),
    };
    signal.addEventListener(
      "abort",
      () => {
        state.records.clear();
        state.receipts.clear();
        state.waits.clear();
        for (const notify of state.listeners) notify();
      },
      { once: true },
    );
    sessions.set(signal, state);
  }
  return sessions.get(signal);
}
export function publish(service, scope, record) {
  if (record) service.records.set(scope, record);
  else service.records.delete(scope);
  for (const notify of service.listeners) notify();
}
export function retentionEnd({ started, intent }) {
  const window = (intent.operation === "cancel" ? 1 : 91) * day;
  return { mono: started.mono + window, wall: started.wall + window };
}
export function withinRetention(record, now = clockSample()) {
  const { started } = record;
  return (
    now.wall >= started.wall &&
    now.mono >= started.mono &&
    beforeEnd(retentionEnd(record), now)
  );
}
export function loanIntent({
  operation,
  product,
  preview,
  application,
  account,
  consent,
  userId,
}) {
  const apply = operation === "apply";
  const id = application?.applicationId;
  const scope =
    (apply ? "product/" : "application/") + (id ?? product?.productId);
  const accountId = account?.accountId;
  const verify = !!accountId && consent === true;
  if (
    !["apply", "cancel", "change", "accept", "decline"].includes(operation) ||
    (apply &&
      (!accountId ||
        typeof consent !== "boolean" ||
        !account?.branch?.branchId ||
        !preview ||
        !product ||
        preview.productId !== product.productId ||
        preview.productVersion !== product.version ||
        application)) ||
    (operation === "cancel" &&
      (application?.status !== "PENDING_REVIEW" ||
        !application.cancellationAllowed)) ||
    (["accept", "decline"].includes(operation) &&
      application?.status !== "OFFER_PENDING") ||
    (operation === "accept" &&
      accountId !== application.disbursementAccountId) ||
    (operation === "change" &&
      (!["PENDING_REVIEW", "OFFER_PENDING", "ACCEPTED_AWAITING_FUNDS"].includes(
        application?.status,
      ) ||
        application.disbursementAccountId === accountId)) ||
    (!apply &&
      ["cancel", "decline"].includes(operation) &&
      (account || consent)) ||
    (!apply &&
      ["accept", "change"].includes(operation) &&
      (!verify || account?.branch?.branchId !== application.branchId))
  )
    return null;
  const mandate = { accountId, automaticEmiConsent: true };
  const body = apply
    ? {
        loanProductId: product.productId,
        branchId: account.branch.branchId,
        requestedAmount: preview.grossAmount,
        requestedTenureMonths: preview.tenureMonths,
        previewedProductVersion: preview.productVersion,
        ...(verify && {
          disbursementAccountId: accountId,
          automaticEmiConsent: true,
        }),
      }
    : operation === "cancel"
      ? undefined
      : operation === "change"
        ? mandate
        : {
            offerId: application.review.offerId,
            ...(operation === "accept" ? mandate : { decision: "DECLINE" }),
          };
  const key = crypto.randomUUID();
  return Object.freeze({
    scope,
    operation,
    userId,
    id,
    product,
    preview: preview && Object.freeze({ ...preview }),
    application,
    account,
    verify,
    body: Object.freeze(body),
    key,
  });
}

function command(intent, stage, proof, code) {
  const { operation, id, key, body } = intent;
  const path = loanCommandPath(operation, id, stage, proof?.id);
  const final = stage === "final";
  return {
    path,
    method: operation === "change" && final ? "PUT" : "POST",
    headers: Object.freeze({ "Idempotency-Key": key }),
    body:
      stage === "verify"
        ? { ...body, code }
        : final && intent.verify
          ? {
              ...body,
              ...(operation === "accept" && { decision: "ACCEPT" }),
              verificationChallengeId: proof.id,
            }
          : body,
  };
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const staleReview = {
  message: "Review the current details before continuing.",
  stale: true,
};
const waitingFor = (time, now = clockSample()) =>
  !!time && (now.wall < time.wall || now.mono < time.mono);
const evidence = ({ clock: _, ...data }) => data;
const routing = (account) => [
  account.accountId,
  account.accountType,
  account.maskedAccountNumber,
  account.branch,
  account.status,
  account.suspendedUntil,
  account.updatedAt,
];
export function loanReceipt(response, intent) {
  const { operation, application, product, preview, body, id } = intent;
  const apply = operation === "apply";
  if (response.status !== (apply ? 201 : 200)) return null;
  const item = parseApplication(response.data, id);
  if (!item) return null;
  if (apply)
    return response.location ===
      apiPrefix + loanApplicationApi(item.applicationId) &&
      item.status === "PENDING_REVIEW" &&
      item.cancellationAllowed &&
      item.loanProductId === product.productId &&
      item.productVersion === preview.productVersion &&
      item.branchId === body.branchId &&
      item.requestedAmount === preview.grossAmount &&
      item.requestedTenureMonths === preview.tenureMonths &&
      same(item.terms, product.terms) &&
      (item.disbursementAccountId ?? null) ===
        (body.disbursementAccountId ?? null)
      ? item
      : null;
  for (const key of [
    "branchId",
    "loanProductId",
    "productVersion",
    "requestedAmount",
    "requestedTenureMonths",
    "terms",
    "createdAt",
    "validTill",
  ])
    if (!same(item[key], application[key])) return null;
  if (instantKey(item.updatedAt) < instantKey(application.updatedAt))
    return null;
  if (operation === "change")
    return item.status === application.status &&
      item.cancellationAllowed === application.cancellationAllowed &&
      item.disbursementAccountId === body.accountId &&
      instantKey(item.mandateVerifiedAt) >= instantKey(application.updatedAt) &&
      !item.replacementRequired &&
      same(item.review, application.review) &&
      (!application.mandateVerifiedAt ||
        instantKey(item.mandateVerifiedAt) >
          instantKey(application.mandateVerifiedAt))
      ? item
      : null;
  if (
    item.disbursementAccountId !== application.disbursementAccountId ||
    item.mandateVerifiedAt !== application.mandateVerifiedAt
  )
    return null;
  if (operation === "cancel")
    return item.status === "CANCELLED" &&
      instantKey(item.updatedAt) < instantKey(item.validTill)
      ? item
      : null;
  const { offerRespondedAt, ...review } = item.review ?? {};
  const { offerRespondedAt: PreviousResponse, ...original } =
    application.review;
  if (
    !offerRespondedAt ||
    instantKey(offerRespondedAt) < instantKey(application.updatedAt) ||
    !same(review, original)
  )
    return null;
  return (
    operation === "decline"
      ? item.status === "DECLINED"
      : ["DISBURSED", "ACCEPTED_AWAITING_FUNDS"].includes(item.status)
  )
    ? item
    : null;
}

const messages = {
  "400 VALIDATION_FAILED": "Check the requested values and review again.",
  "400 INVALID_CHALLENGE":
    "The verification is unavailable. Start a new review.",
  "400 INVALID_OTP": "Check the email code and try again.",
  "403 STRONG_AUTHENTICATION_REQUIRED":
    "Verify your email again before continuing.",
  "404 LOAN_PRODUCT_NOT_FOUND": "This product is unavailable.",
  "404 LOAN_PRODUCT_NOT_AVAILABLE": "This product is unavailable.",
  "404 LOAN_APPLICATION_NOT_FOUND": "This application is unavailable.",
  "409 CONFIGURATION_VERSION_CONFLICT":
    "The terms changed. Preview the EMI again.",
  "409 ACTIVE_LOAN_APPLICATION_EXISTS":
    "You already have an active application for this product.",
  "409 LOAN_APPLICATION_NOT_CANCELLABLE":
    "Cancellation is unavailable. Check the current application.",
  "409 LOAN_APPLICATION_ALREADY_RESOLVED":
    "The application has changed. Check its current status.",
  "409 LOAN_OFFER_NOT_AVAILABLE": "Check the current offer.",
  "409 LOAN_OFFER_ALREADY_DECIDED": "This offer has already been answered.",
  "409 LOAN_OFFER_EXPIRED": "The offer deadline has passed.",
  "409 CONCURRENT_LOAN_OPERATION":
    "The application changed. Check the current details.",
  "409 IDEMPOTENCY_CONFLICT": "The bank reported a conflicting request.",
  "409 CHALLENGE_EXPIRED": "The verification expired. Start a new review.",
  "409 OTP_ATTEMPTS_EXCEEDED":
    "The code has reached its attempt limit. Start a new review.",
  "422 LOAN_AMOUNT_OUT_OF_RANGE":
    "Check the amount against the current product limits.",
  "422 LOAN_TENURE_OUT_OF_RANGE":
    "Check the tenure against the current product limits.",
  "422 LOAN_INSTALLMENTS_INFEASIBLE":
    "Choose a different amount or tenure for a feasible EMI.",
  "422 LOAN_NOT_ELIGIBLE":
    "The bank could not confirm eligibility for this product or branch.",
  "422 INVALID_PAYMENT_ACCOUNT":
    "Choose an eligible account in the review branch.",
  "503 OTP_POLICY_UNAVAILABLE":
    "Email verification is temporarily unavailable.",
  "503 OTP_RATE_LIMIT_UNAVAILABLE":
    "Email verification is temporarily unavailable.",
  "503 OTP_DELIVERY_UNAVAILABLE": "The bank could not deliver the email code.",
};
const pair = (error) => error?.status + " " + error?.code;
export function loanMessage(error) {
  return (
    messages[pair(error)] ??
    (error?.status === 429
      ? "Wait before trying again."
      : error?.status === 403
        ? "Access unavailable."
        : "The bank could not confirm these details. Refresh and try again.")
  );
}
const definitive = (error) =>
  Object.hasOwn(messages, pair(error)) &&
  error.status < 500 &&
  !["CONCURRENT_LOAN_OPERATION", "IDEMPOTENCY_CONFLICT"].includes(error.code);
function wait(service, scope, result) {
  if (!result.retryAt || ![429, 503].includes(result.error?.status)) return;
  const now = clockSample();
  service.waits.set(scope, {
    wall: result.retryAt,
    mono: now.mono + Math.max(0, result.retryAt - now.wall),
  });
}

export async function requestPreview({
  service,
  session,
  identity,
  product,
  body,
  guard,
  signal,
}) {
  const scope = "product/" + product.productId;
  if (
    !service ||
    service.records.has(scope) ||
    waitingFor(service.waits.get(scope))
  )
    return { message: "Wait before trying again." };
  const result = await session.protectedWriteRequest(
    {
      audience: "customer",
      identity,
      prepareDispatch: guard,
      beforeDispatch: guard,
    },
    {
      path: loanProductApi(product.productId) + "/emi-preview",
      method: "POST",
      body,
    },
    signal,
  );
  if (!guard()) return {};
  wait(service, scope, result);
  if (result.status === 200) {
    const preview = parsePreview(result.data, product, body);
    if (preview && previewCurrent(product.clock, preview)) return { preview };
    return {
      message: "Refresh the product and request a new preview.",
      refresh: true,
    };
  }
  return {
    message: loanMessage(result.error),
    refresh: [404, 409].includes(result.error?.status),
  };
}

async function preflight(store, intent, signal) {
  const { userId, application, product, account, verify } = intent;
  const current = await freshLoan(
    store,
    userId,
    application?.applicationId ?? product.productId,
    !!product,
    signal,
  );
  const data = current.data;
  if (!data || !same(evidence(data), evidence(application ?? product)))
    return null;
  let latest;
  if (account) {
    latest = await readLoanAccount(
      store,
      userId,
      account.accountId,
      signal,
      verify,
    );
    if (!latest || !same(routing(account), routing(latest))) return null;
  }
  // A concurrent refresh must not replace evidence between the last await and dispatch.
  const selections = [
    [
      "loanDetail",
      {
        userId,
        id: application?.applicationId ?? product.productId,
        products: !!product,
      },
      data,
    ],
  ];
  if (account) {
    const arg = { userId, accountId: account.accountId };
    selections.push(["customerAccountDetails", arg, latest]);
    if (verify) selections.push(["closurePending", arg]);
  }
  return () => {
    const state = store.getState();
    return (
      selections.every(([name, arg, expected]) => {
        const read = customerApi.endpoints[name].select(arg)(state);
        return (
          read.isSuccess &&
          (expected ? read.data === expected : read.data?.totalElements === 0)
        );
      }) &&
      (intent.preview
        ? previewCurrent(product.clock, intent.preview) &&
          previewCurrent(data.clock, intent.preview)
        : validUntil(application, application.validTill) &&
          validUntil(data, application.validTill))
    );
  };
}

async function readStatus(store, record, signal) {
  const { intent } = record;
  if (intent.id) {
    const result = await freshLoan(
      store,
      intent.userId,
      intent.id,
      false,
      signal,
    );
    return result.data
      ? { status: result.data.status }
      : { error: result.error };
  }
  const arg = {
    userId: intent.userId,
    products: false,
    filters: { loanProductId: intent.product.productId },
  };
  const result = await freshCustomerSnapshot(store, "loanPages", arg, signal);
  return result.data ? { checked: true } : { error: result.error };
}

// The status check belongs to this dialog and this outstanding dispatch.
// A list entry or current status is never used as the original receipt.
export async function checkLoan(store, record, signal) {
  const service = dispatchedLoans.get(record)?.service;
  const current = () =>
    service?.records.get(record.intent.scope) === record &&
    !service.signal.aborted &&
    !signal.aborted;
  if (!current()) return { error: true };
  checks.delete(signal);
  const result = await readStatus(store, record, signal);
  if (!current() || (!result.status && !result.checked))
    return { error: result.error ?? true };
  checks.set(signal, { record, store });
  return result;
}

export async function executeLoan({
  store,
  session,
  identity,
  service,
  intent,
  stage,
  proof,
  code,
  guard,
  signal,
  recovery = false,
}) {
  if (!intent) return staleReview;
  const { scope, operation, id, userId, verify } = intent;
  const previous = service?.records.get(scope);
  const origin = dispatchedLoans.get(previous);
  const final = stage === "final";
  const lookup = stage === "lookup";
  const review = stage === "review";
  const check = checks.get(signal);
  const binding = bindings.get(proof);
  const reverify =
    recovery && (review || (!final && !lookup) || binding?.reverify);
  const replay = recovery && !reverify;
  const commandFinal = final || lookup;
  const revision = store.getState().auth.revision;
  const live = () =>
    guard() &&
    !signal.aborted &&
    service === loanSession(session, identity) &&
    identity.userId === userId;
  const denied = staleReview;
  if (
    !service ||
    !live() ||
    !["start", "verify", "final", "lookup", "review"].includes(stage) ||
    (recovery
      ? origin?.service !== service ||
        check?.record !== previous ||
        check.store !== store ||
        previous?.stage !== "unknown" ||
        previous.intent !== intent ||
        !withinRetention(previous)
      : !!previous) ||
    (!verify && !final) ||
    ((lookup || review) && (!recovery || proof || code)) ||
    (reverify && (!check.refused || (!review && !check.reviewed))) ||
    (lookup && check.refused) ||
    (verify && (final || stage === "verify") && !proof) ||
    (proof &&
      (binding?.intent !== intent ||
        binding.signal !== signal ||
        binding.revision !== revision ||
        proof.verified !== final ||
        !beforeEnd(proof.end))) ||
    (stage === "verify" &&
      (typeof code !== "string" ||
        !/^\d+$/.test(code) ||
        code.length !== proof.codeLength)) ||
    (stage === "start" && proof && waitingFor(proof.resend))
  )
    return denied;
  if (waitingFor(service.waits.get(scope)))
    return { message: "Wait before trying again.", keep: true };
  const lock = { stage: "sending", intent };
  publish(service, scope, lock);
  let dispatched = false,
    dispatchTime,
    latest,
    factory;
  const valid = () =>
    live() &&
    (!recovery ||
      (check === checks.get(signal) && withinRetention(previous))) &&
    service.records.get(scope) === lock &&
    (!proof ||
      (beforeEnd(proof.end) && revision === store.getState().auth.revision));
  const unknown = () => {
    const record =
      previous ??
      Object.freeze({
        stage: "unknown",
        intent,
        started: Object.freeze(dispatchTime),
      });
    if (!previous) dispatchedLoans.set(record, { service, factory });
    checks.delete(signal);
    publish(service, scope, record);
    refreshLoanReads(
      store,
      userId,
      id,
      operation === "accept" ? intent.account.accountId : null,
    );
    return { unknown: record };
  };
  try {
    if (review) {
      const evidence = await preflight(store, intent, signal);
      if (!valid() || !evidence?.()) return denied;
      check.reviewed = true;
      return { reviewed: true };
    }
    const args = lookup
      ? origin.factory?.(valid)
      : command(intent, stage, proof, code);
    if (!args) return denied;
    const response = await session.protectedWriteRequest(
      {
        audience: "customer",
        identity,
        returnPath: location.pathname,
        onLoanDispatch:
          !recovery && final && verify
            ? (create) => {
                factory = create;
              }
            : undefined,
        prepareDispatch: async () => {
          if (!valid()) return false;
          if (replay) return true;
          latest = await preflight(store, intent, signal);
          return !!latest;
        },
        beforeDispatch: () => {
          if (!valid() || (!replay && !latest?.())) return false;
          dispatched = true;
          dispatchTime = clockSample();
          return true;
        },
      },
      args,
      commandFinal ? service.signal : signal,
    );
    if (service.signal.aborted) return {};
    if (!dispatched || response.notDispatched) return denied;
    wait(service, scope, response);
    if (!commandFinal) {
      if (!valid() || !latest?.()) return denied;
      if (response.error)
        return {
          code: response.error.code,
          message: loanMessage(response.error),
          keep:
            stage === "verify" &&
            (pair(response.error) === "400 INVALID_OTP" ||
              response.error.status === 429),
          stale:
            [404, 409, 422].includes(response.error.status) &&
            !["CHALLENGE_EXPIRED", "OTP_ATTEMPTS_EXCEEDED"].includes(
              response.error.code,
            ),
        };
      const next = parseCardChallenge(
        response,
        stage,
        dispatchTime,
        proof,
        false,
      );
      if (!next || store.getState().auth.revision !== revision) return denied;
      if (proof) bindings.delete(proof);
      bindings.set(next, { intent, signal, revision, reverify });
      return { proof: next };
    }
    if (response.error) {
      if (recovery) {
        const result = unknown();
        const refused =
          lookup &&
          pair(response.error) === "403 STRONG_AUTHENTICATION_REQUIRED";
        if (refused && live())
          checks.set(signal, { record: previous, store, refused: true });
        return { ...result, refused, message: loanMessage(response.error) };
      }
      if (!definitive(response.error)) return unknown();
      refreshLoanReads(store, userId, id);
      return {
        message: loanMessage(response.error),
        code: response.error.code,
        stale: true,
      };
    }
    const receipt = loanReceipt(response, intent);
    if (!receipt) return unknown();
    checks.delete(signal);
    if (previous) dispatchedLoans.delete(previous);
    const result = { receipt, operation, replay: recovery };
    if (recovery && id) {
      // An earlier detail can still be cached while RTK defers invalidation.
      // Never enable controls from the detail that preceded this receipt.
      const detail = customerApi.endpoints.loanDetail.select({
        userId,
        id,
        products: false,
      })(store.getState());
      result.previousRead = detail.requestId;
    }
    service.receipts.set(scope, result);
    refreshLoanReads(
      store,
      userId,
      receipt.applicationId,
      operation === "accept" ? intent.account.accountId : null,
    );
    return result;
  } catch {
    return dispatched && commandFinal && !service.signal.aborted
      ? unknown()
      : denied;
  } finally {
    if (service.records.get(scope) === lock)
      publish(service, scope, dispatched && commandFinal ? null : previous);
  }
}
