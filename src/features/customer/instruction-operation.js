import {
  moneyRequests,
  schedules,
  transfers,
  challengePath,
  instructionPath,
} from "@/shared/http/payment-paths";
import { validUpiPin } from "@/shared/http/upi-paths";
import {
  moneyRequestsPath,
  scheduledPaymentsPath,
} from "@/shared/navigation/customer-paths";
import { codeSchema } from "@/shared/verification/email-code";
import { createView, message } from "./payment-session";
import { beforeEnd, clockSample } from "./upi-operation";
import { awaitingResend } from "./upi-pin-operation";
import {
  deadline,
  parseQuote,
  parseVerification,
  parsePaymentChallenge,
  recipientSchemas,
  paymentInput,
} from "./payment-contract";
import { eligible, loadPhoto, refreshPayment } from "./payment-reads";
import { sameUpi } from "./upi-contract";
import { customerApi, freshCustomerSnapshot } from "./queries";
import { parseAccountDetails } from "./contracts";
import {
  currentRecord,
  istTime,
  matchResult,
  recordId,
  sameRecord,
} from "./instruction-contract";
import {
  instructionApi,
  openRecord,
  readRecord,
  refreshRecords,
} from "./instruction-queries";

const retention = 86400000;
const verifyPath = transfers + "/verify-recipient";
const changed =
  "The bank details changed or are unavailable. Refresh and review again.";
const expired =
  "This review expired. Check the current details and start again.";
const uncertainty =
  "The bank’s response is unconfirmed. Check bank records or contact support before starting another instruction.";
const empty = {
  stage: "list",
  base: null,
  error: null,
  record: null,
  recipient: null,
  source: null,
  upi: null,
  quote: null,
  amount: null,
  remark: null,
  scheduledAt: null,
  kind: null,
  receipt: null,
  challenge: null,
  photo: null,
  retryAt: 0,
  resendAt: 0,
  recoverable: false,
  warning: false,
};
const errors = {
  MONEY_REQUEST_NOT_FOUND: [
    404,
    "This money request is unavailable. Check current records.",
  ],
  MONEY_REQUEST_EXPIRED: [409, "The request expired. Check current records."],
  MONEY_REQUEST_SELF_REQUEST: [400, "Choose another customer as the payer."],
  MONEY_REQUEST_INVALID_AMOUNT: [400, "Check the requested amount."],
  MONEY_REQUEST_PAYER_NOT_FOUND: [
    404,
    "The payer is unavailable. Verify the payer again.",
  ],
  REQUESTER_UPI_CHANGED: [
    409,
    "The receiving UPI changed. The bank removed the request.",
  ],
  REQUESTER_ACCOUNT_UNAVAILABLE: [
    409,
    "The receiving account is temporarily unavailable. Check the pending request later.",
  ],
  MONEY_REQUEST_CONCURRENT_CONFLICT: [
    409,
    "Another change interrupted this action. Check the current request.",
  ],
  UPI_NOT_FOUND: [404, "The selected UPI is unavailable. Check your mappings."],
  MONEY_REQUEST_POLICY_UNAVAILABLE: [
    503,
    "The bank’s request validity policy is unavailable.",
  ],
  SCHEDULE_TIME_INVALID: [
    400,
    "Choose a time within the bank’s scheduling range.",
  ],
  SELF_TRANSFER_NOT_ALLOWED: [400, "Choose a different receiving account."],
  SCHEDULE_NOT_FOUND: [
    404,
    "This instruction is unavailable. Check current records.",
  ],
  SCHEDULE_NOT_CANCELLABLE: [
    409,
    "The bank can no longer cancel this instruction. Check its current state.",
  ],
  RECIPIENT_NOT_FOUND: [404, "Verify the recipient again."],
  SCHEDULE_LIMIT_EXCEEDED: [
    409,
    "The bank’s scheduling limit was reached. Check the amount or existing instructions.",
  ],
  SOURCE_UPI_INVALID: [409, "Check the UPI mapped to this source account."],
  SCHEDULED_PAYMENT_POLICY_UNAVAILABLE: [
    503,
    "The bank’s scheduling policy is unavailable.",
  ],
  SCHEDULED_PAYMENT_AUTHORIZATION_UNAVAILABLE: [
    503,
    "The bank’s schedule authorization service is unavailable.",
  ],
  TRANSFER_POLICY_UNAVAILABLE: [
    503,
    "The bank’s transfer policy is unavailable.",
  ],
  OTP_POLICY_UNAVAILABLE: [
    503,
    "Email verification is unavailable. Try again later.",
  ],
  OTP_DELIVERY_UNAVAILABLE: [503, "The bank could not deliver the email code."],
  OTP_RATE_LIMIT_UNAVAILABLE: [
    503,
    "Email verification is temporarily unavailable.",
  ],
  UPI_PIN_UNAVAILABLE: [503, "The bank’s UPI PIN service is unavailable."],
  UPI_POLICY_UNAVAILABLE: [503, "UPI addressing is temporarily unavailable."],
  STRONG_AUTHENTICATION_REQUIRED: [
    403,
    "The bank requires fresh authentication. Review again.",
  ],
  TRANSFER_AUTHENTICATION_REQUIRED: [
    403,
    "Verify the payment again with a new review.",
  ],
  DESTINATION_UPI_NOT_FOUND: [
    404,
    "The UPI ID is unavailable. Check the address.",
  ],
  DESTINATION_PHONE_NOT_FOUND: [
    404,
    "The bank could not resolve this mobile number.",
  ],
  INVALID_TRANSFER_AUTHENTICATION: [
    403,
    "The bank could not verify this authorization. Review again.",
  ],
  INVALID_UPI_PIN: [403, "Incorrect UPI PIN. Enter your current PIN."],
  UPI_PIN_NOT_SET: [409, "Set up your UPI PIN before continuing."],
  UPI_PIN_TEMPORARILY_BLOCKED: [
    429,
    "The bank temporarily blocked UPI PIN attempts.",
  ],
  PAYMENT_QUOTE_REVIEW_REQUIRED: [
    409,
    "Review a new bank quote before continuing.",
  ],
  IDEMPOTENCY_CONFLICT: [
    409,
    "The bank reported a conflict with this instruction. Check your records or contact support.",
  ],
  SOURCE_ACCOUNT_NOT_FOUND: [404, "The source account is unavailable."],
  SOURCE_ACCOUNT_NOT_ELIGIBLE: [409, "Choose an active source account."],
  TRANSFER_LIMIT_EXCEEDED: [409, "The payment exceeds a bank limit."],
  INVALID_TRANSFER_AMOUNT: [400, "The bank declined this amount."],
  INVALID_OTP: [400, "Check the email code and try again."],
  INVALID_CHALLENGE: [
    400,
    "The bank could not verify this challenge. Review again.",
  ],
  CHALLENGE_EXPIRED: [409, "The email code expired. Review again."],
  OTP_ATTEMPTS_EXCEEDED: [
    409,
    "The bank refused further attempts. Review again.",
  ],
  VALIDATION_FAILED: [400, "Check the details and review again."],
  RATE_LIMIT_EXCEEDED: [429, "Wait before trying again."],
};
function explain(error) {
  const entry = errors[error?.code];
  return entry && entry[0] === error.status
    ? entry[1]
    : message({ status: error?.status });
}
const pathFor = (base) =>
  base === moneyRequests ? moneyRequestsPath : scheduledPaymentsPath;
const sameAccount = (a, b) =>
  eligible(a) &&
  a.accountId === b.accountId &&
  a.maskedAccountNumber === b.maskedAccountNumber &&
  a.accountType === b.accountType &&
  a.branch.ifsc === b.branch.ifsc &&
  a.primary === b.primary;
export const mappedTo = (upi, account) =>
  upi?.status === "ACTIVE" &&
  upi.accountId === account.accountId &&
  (upi.type !== "DEFAULT_PHONE" || account.primary);

export function createInstructions(session, immediateLocked) {
  const view = createView({ ...empty, version: 0 });
  const { get, publish } = view;
  let route, intent, job, timer;
  const pages = new Map();
  const reconciled = new Set();
  const locked = () =>
    Boolean(job?.dispatched || get().stage === "unknown" || job?.replay);
  const valid = (work) =>
    job === work && intent === work.intent && work.active === session.active();
  const wait = () =>
    Math.max(session.wait(intent.path), intent.quote ? session.wait("pin") : 0);
  const canReplay = () =>
    Boolean(
      intent?.first &&
      !intent.conflict &&
      !intent.proofLost &&
      beforeEnd(intent.first) &&
      (!intent.proof?.verified || beforeEnd(intent.proof.end)),
    );
  function clear(fields = {}) {
    clearTimeout(timer);
    if (get().photo) URL.revokeObjectURL(get().photo);
    intent?.controller.abort();
    intent = job = null;
    publish({ ...empty, ...fields });
  }
  function reset() {
    pages.clear();
    reconciled.clear();
    route = null;
    clear({ version: 0 });
  }
  function connect(signal) {
    const events = [
      [window, "focus"],
      [window, "pageshow"],
      [document, "visibilitychange"],
    ];
    for (const [target, event] of events) target.addEventListener(event, check);
    signal.addEventListener(
      "abort",
      () => {
        for (const [target, event] of events)
          target.removeEventListener(event, check);
      },
      { once: true },
    );
  }
  function enter(token, base) {
    route = { token, base };
    check();
  }
  function leave(token) {
    if (route?.token !== token) return;
    route = null;
    if (locked()) {
      if (get().photo) URL.revokeObjectURL(get().photo);
      intent.controller.abort();
      if (intent.proof?.verified) intent.proofLost = true;
      intent.proof = null;
      if (!job?.dispatched) job = null;
      publish({ photo: null, challenge: null, recoverable: false });
      if (!job) unknown();
    } else if (get().stage !== "receipt" && get().stage !== "deleteUnknown")
      clear();
  }
  function close() {
    if (!locked()) clear();
  }
  function begin(stage) {
    if (job || !route || !intent || !session.active() || immediateLocked())
      return null;
    job = {
      active: session.active(),
      intent,
      replay: get().stage === "unknown",
    };
    publish({ stage, error: null, retryAt: 0 });
    return job;
  }
  function start(kind) {
    const previous = get();
    const replaceReceipt =
      previous.stage === "receipt" && previous.base !== route?.base;
    if (
      !route ||
      !session.active() ||
      immediateLocked() ||
      locked() ||
      job ||
      (previous.stage !== "list" && !replaceReceipt) ||
      intent
    )
      return false;
    intent = { kind, base: route.base, controller: new AbortController() };
    // Replace the completed result only on an explicit start, preserving
    // the list version and preventing a late refresh from updating this flow.
    publish({ ...empty, kind, base: route.base });
    return true;
  }
  function create() {
    const kind = route?.base === moneyRequests ? "request" : "schedule";
    if (start(kind))
      publish({ stage: "draft", retryAt: session.wait(verifyPath) });
  }
  function reject(error, stage = "rejected", refresh = false) {
    const base = intent.base;
    clear({ error, stage, base });
    if (refresh) void reconcile(base);
  }
  function unknown(error, conflict = false) {
    if (!intent.proof?.verified) intent.proof = null;
    intent.conflict = conflict;
    publish({
      stage: "unknown",
      error: uncertainty + (error ? " " + error : ""),
      challenge: null,
      recoverable: canReplay(),
      retryAt: wait(),
    });
    check();
  }
  function check() {
    clearTimeout(timer);
    if (!intent) return;
    const now = clockSample();
    if (intent.photoEnd && !beforeEnd(intent.photoEnd, now)) {
      URL.revokeObjectURL(get().photo);
      intent.photoEnd = null;
      publish({ photo: null });
    }
    if (job?.dispatched) return;
    const recovering = get().stage === "unknown" || job?.replay;
    const ends = recovering
      ? [intent.first, intent.proof?.end]
      : [
          intent.record?.end,
          intent.quote?.end,
          intent.scheduledEnd,
          intent.proof?.end,
          intent.first,
        ];
    if (recovering && !canReplay()) {
      job = null;
      intent.proof = null;
      intent.proofLost = true;
      publish({
        stage: "unknown",
        recoverable: false,
        error: uncertainty + " The original retry is no longer available.",
      });
      return;
    }
    if (!recovering && ends.some((end) => end && !beforeEnd(end, now))) {
      if (intent.record && !beforeEnd(intent.record.end, now))
        expire(intent.record);
      return reject(expired, "expired");
    }
    const remaining = [...ends, intent.photoEnd]
      .filter(Boolean)
      .flatMap((end) => [end.wall - now.wall, end.mono - now.mono]);
    if (remaining.length)
      timer = setTimeout(check, Math.min(...remaining, 2147483647));
  }
  async function reconcile(base, body) {
    const active = session.active();
    if (!active) return;
    const version = get().version + 1;
    const params = pages.get(base) ?? {
      page: 0,
      pageSize: 20,
      ...(base === moneyRequests && { direction: "INCOMING" }),
    };
    publish({ version });
    active.store.dispatch(
      instructionApi.util.invalidateTags(
        [
          "CustomerPendingRequests",
          "NotificationCount",
          "NotificationList",
        ].map((type) => ({ type, id: active.userId })),
      ),
    );
    const [list, details] = await Promise.all([
      refreshRecords(active, base, params, version),
      body
        ? refreshPayment(active, body)
        : freshCustomerSnapshot(
            active.store,
            "customerDashboard",
            { userId: active.userId },
            active.signal,
            true,
          ),
    ]);
    return Boolean(list?.data && (body ? details : details?.data));
  }
  function expire(item) {
    const key =
      recordId(item) + "/" + (item.validTill ?? item.executionDeadline);
    if (reconciled.has(key) || !session.active()) return;
    reconciled.add(key);
    const base = item.moneyRequestId ? moneyRequests : schedules;
    void reconcile(base);
    void readRecord(
      session.active(),
      base,
      recordId(item),
      session.active().signal,
    );
  }
  function send(work, path, body, final = false, prepare) {
    const current = work.intent;
    const remove = current.kind === "delete";
    return session.send(
      work.active,
      {
        method: remove ? "DELETE" : "POST",
        path,
        body,
        ...(final &&
          !remove && { headers: { "Idempotency-Key": current.key } }),
      },
      final ? work.active.signal : current.controller.signal,
      pathFor(current.base),
      () => {
        if (!valid(work) || immediateLocked()) return false;
        check();
        return (
          valid(work) &&
          (!work.replay || canReplay()) &&
          (!work.reads || fresh(work))
        );
      },
      (started) => {
        if (final) {
          work.dispatched = true;
          current.first ??= {
            wall: started.wall + retention,
            mono: started.mono + retention,
          };
        }
      },
      prepare,
    );
  }
  async function verify(method, values) {
    if (get().stage !== "draft" || !["UPI", "PHONE"].includes(method)) return;
    const parsed = recipientSchemas[method].safeParse(values);
    if (!parsed.success) return;
    const work = begin("verifying");
    if (!work) return;
    const response = await send(work, verifyPath, {
      transferMethod: method,
      ...parsed.data,
    });
    if (!valid(work)) return;
    job = null;
    const result = parseVerification(response, method, parsed.data);
    if (!result)
      return publish({
        stage: "draft",
        error: explain(response.error),
        retryAt: session.wait(verifyPath),
      });
    intent.recipient = result.recipient;
    publish({ stage: "verified", recipient: result.recipient });
    if (result.photo)
      void loadPhoto(
        intent,
        work.active,
        result.photo,
        response.started,
        response.serverDate,
        publish,
        check,
      );
  }
  async function open(item) {
    if (
      !item ||
      (item.moneyRequestId ? moneyRequests : schedules) !== route?.base
    )
      return;
    const kind = item.moneyRequestId ? "resolve" : "delete";
    if (!start(kind)) return;
    const work = begin("checking");
    if (!work) return;
    const result = await openRecord(
      work.active,
      intent.base,
      recordId(item),
      intent.controller.signal,
    );
    if (!valid(work)) return;
    job = null;
    if (!result.data)
      return reject(
        result.error ? explain(result.error) : changed,
        "rejected",
        result.error?.status === 404,
      );
    const record = result.data;
    intent.record = record;
    intent.path = instructionPath(intent.base, recordId(record));
    publish({
      stage: "detail",
      record,
      error:
        !item.end || sameRecord(record, item)
          ? null
          : "The bank updated these details. Review the current record.",
    });
    if (
      !currentRecord(record) &&
      (record.active || record.status === "SCHEDULED")
    )
      expire(record);
  }
  function resolve(kind) {
    const record = intent?.record;
    if (get().stage !== "detail" || !record || !currentRecord(record) || job)
      return;
    const allowed =
      record.direction === "INCOMING"
        ? ["accept", "decline"]
        : record.direction === "OUTGOING"
          ? ["cancel"]
          : ["delete"];
    if (!allowed.includes(kind)) return;
    intent.kind = kind;
    if (kind !== "delete") intent.path += "/" + kind;
    if (kind === "accept") {
      intent.recipient = {
        accountHolderName: record.receiver.displayName,
        upiAddress: record.receiver.upiAddress,
      };
      publish({
        kind,
        stage: "verified",
        error: null,
        recipient: intent.recipient,
      });
    } else publish({ kind, stage: "review", error: null, retryAt: wait() });
    check();
  }
  async function recheck(work) {
    if (!valid(work)) return false;
    const { active, intent: current } = work;
    const { record, source, upi, kind, base } = current;
    const signal = current.controller.signal;
    const reads = [];
    if (record)
      reads.push(["customerInstruction", { base, id: recordId(record) }]);
    if (source)
      reads.push(["customerAccountDetails", { accountId: source.accountId }]);
    if (upi) reads.push(["customerUpis", {}]);
    const results = await Promise.all(
      reads.map(async ([name, params]) => {
        const arg = { ...params, userId: active.userId };
        const result = await freshCustomerSnapshot(
          active.store,
          name,
          arg,
          signal,
        );
        return { name, arg, ...result };
      }),
    );
    if (!valid(work)) return false;
    work.reads = results;
    const failure = results.find((result) => !result.data);
    if (failure) {
      work.error = explain(failure.error);
      return false;
    }
    for (const { name, data } of results) {
      if (
        name === "customerInstruction" &&
        (!sameRecord(record, data) || !currentRecord(data))
      )
        return false;
      if (name === "customerAccountDetails") {
        if (!sameAccount(data, source)) return false;
        if (kind === "schedule" && data.lifecycleClock) {
          const { server, wall, mono } = data.lifecycleClock;
          const now = clockSample();
          const offset = Date.parse(current.body.scheduledAt) - server;
          if (now.wall >= wall + offset || now.mono >= mono + offset) {
            work.error = "Choose a future date and time in IST.";
            return false;
          }
        }
      }
      if (
        name === "customerUpis" &&
        !sameUpi(
          upi,
          data.items.find((item) => item.upiId === upi.upiId),
        )
      )
        return false;
    }
    if (kind === "request" && work.final) {
      // The ordinary account cache intentionally holds only the masked number.
      // Correlate the creation snapshot privately with the complete owned number.
      const result = await active.store.dispatch(
        (_dispatch, _getState, { session }) =>
          session.authorizedRequest(
            { path: "/accounts/" + source.accountId, replay: "safe-read" },
            signal,
          ),
      );
      if (!valid(work)) return false;
      if (
        result.status !== 200 ||
        !sameAccount(parseAccountDetails(result.data, source.accountId), source)
      ) {
        work.error = explain(result.error);
        return false;
      }
      current.accountNumber = result.data.accountNumber;
    }
    return fresh(work);
  }
  function fresh(work) {
    return work.reads?.every(({ name, arg, requestId }) => {
      const result = customerApi.endpoints[name].select(arg)(
        work.active.store.getState(),
      );
      return result.isSuccess && result.requestId === requestId;
    });
  }
  async function review(source, upi, values) {
    if (get().stage !== "verified" || !eligible(source)) return;
    const { kind, recipient, record } = intent;
    if (kind !== "accept" && !mappedTo(upi, source)) return;
    if (kind === "accept")
      values = { amount: String(record.amount), remark: record.remark ?? "" };
    const parsed = paymentInput.safeParse({
      ...values,
      sourceAccountId: source.accountId,
    });
    if (!parsed.success) return;
    const { amount, remark } = parsed.data;
    const fields = { amount, ...(remark && { remark }) };
    const scheduledAt =
      kind === "schedule" ? istTime(values.date, values.time) : null;
    if (kind === "schedule" && !scheduledAt) return;
    const body =
      kind === "accept"
        ? { sourceAccountId: source.accountId }
        : kind === "request"
          ? {
              ...fields,
              requesterUpiId: upi.upiId,
              ...(recipient.upiAddress
                ? { payerUpiId: recipient.upiAddress }
                : { payerPhoneNumber: recipient.phoneNumber }),
            }
          : {
              ...fields,
              sourceAccountId: source.accountId,
              sourceUpiId: upi.upiAddress,
              scheduledAt,
              recipient: Object.freeze(
                recipient.upiAddress
                  ? { type: "UPI_ID", value: recipient.upiAddress }
                  : { type: "PHONE_NUMBER", value: recipient.phoneNumber },
              ),
            };
    const work = begin("quoting");
    if (!work) return;
    Object.assign(intent, {
      source,
      upi,
      body: Object.freeze(body),
      path: kind === "accept" ? intent.path : intent.base,
    });
    if (kind === "request" && !(await recheck(work))) {
      if (valid(work)) reject(work.error ?? changed);
      return;
    }
    if (kind !== "request") {
      const path = intent.path + "/quote";
      const response = await send(work, path, intent.body, false, () =>
        recheck(work),
      );
      if (!valid(work)) return;
      const quote = parseQuote(
        response,
        { amount },
        recipient,
        response.started,
      );
      if (!quote || (record && quote.end.expiry > record.end.expiry)) {
        if (response.error && [429, 503].includes(response.error.status)) {
          job = null;
          return publish({
            stage: "verified",
            error: explain(response.error),
            retryAt: session.wait(path),
          });
        }
        return reject(
          work.error ??
            (response.error
              ? response.error.status === 409 &&
                response.error.code === "REQUESTER_UPI_CHANGED"
                ? "The receiving UPI changed. This request can no longer be paid."
                : explain(response.error)
              : "Check the verified recipient and request a new quote."),
          "rejected",
          Boolean(record),
        );
      }
      if (scheduledAt) {
        intent.scheduledEnd = deadline(
          scheduledAt,
          response.started,
          response.serverDate,
        );
        if (!beforeEnd(intent.scheduledEnd))
          return reject("Choose a future date and time in IST.");
      }
      intent.quote = quote;
    }
    job = null;
    const quote = intent.quote;
    publish({
      stage: "review",
      source,
      upi,
      amount,
      remark,
      scheduledAt,
      quote: quote
        ? {
            principal: quote.principal,
            totalDebit: quote.totalDebit,
            fee: quote.fee,
            expiresAt: quote.expiresAt,
          }
        : null,
      retryAt: wait(),
    });
    check();
  }
  function showChallenge(proof) {
    intent.proof = proof;
    publish({
      stage: proof.verified ? "confirmed" : "otp",
      challenge: {
        end: proof.end,
        resend: proof.resend,
        codeLength: proof.codeLength,
      },
      retryAt: proof.verified
        ? wait()
        : session.wait(challengePath(intent.base, proof.id)),
      resendAt: wait(),
    });
    check();
  }
  async function verifyCode(code) {
    const proof = intent?.proof;
    if (
      get().stage !== "otp" ||
      !proof ||
      !codeSchema(proof.codeLength).safeParse({ code }).success
    )
      return;
    const work = begin("verifyingOtp");
    if (!work) return;
    const path = challengePath(intent.base, proof.id);
    const response = await send(work, path, { code });
    if (!valid(work)) return;
    job = null;
    const verified = parsePaymentChallenge(
      response,
      response.started,
      proof,
      true,
    );
    if (verified) return showChallenge(verified);
    if (
      response.notDispatched ||
      [429, 503].includes(response.error?.status) ||
      (response.error?.status === 400 && response.error.code === "INVALID_OTP")
    ) {
      publish({
        stage: "otp",
        error: explain(response.error),
        retryAt: session.wait(path),
      });
      return check();
    }
    reject(explain(response.error));
  }
  async function finish(work, receipt) {
    const { active, intent: current } = work;
    const { base, kind, body } = current;
    const summary = get();
    clear({
      base,
      kind,
      stage: "receipt",
      receipt,
      source: summary.source,
      recipient: summary.recipient,
      record: summary.record,
      amount: summary.amount,
      remark: summary.remark,
      scheduledAt: summary.scheduledAt,
      upi: summary.upi,
      quote: summary.quote,
    });
    const refreshed = await reconcile(base, kind === "accept" ? body : null);
    if (active === session.active() && get().receipt === receipt && !refreshed)
      publish({ warning: true });
  }
  async function submit(pin) {
    const stage = get().stage;
    if (
      !["review", "confirmed", "otp", "unknown"].includes(stage) ||
      !intent ||
      job ||
      !route
    )
      return;
    const current = intent;
    const { kind, quote, proof, path } = current;
    if (quote ? !validUpiPin(pin) : pin !== undefined) return;
    if (stage === "otp" && awaitingResend(proof.resend)) return;
    check();
    if (
      intent !== current ||
      stage !== get().stage ||
      wait() > Date.now() ||
      (stage === "unknown" && !canReplay())
    )
      return;
    const work = begin("submitting");
    if (!work) return;
    work.final = true;
    if (kind !== "delete") current.key ??= crypto.randomUUID();
    const body = quote
      ? {
          ...current.body,
          quoteId: quote.quoteId,
          upiPin: pin,
          ...(proof?.verified && { verificationChallengeId: proof.id }),
        }
      : current.body;
    const response = await send(
      work,
      path,
      body,
      true,
      work.replay ? undefined : () => recheck(work),
    );
    if (!valid(work)) return;
    job = null;
    const receipt = matchResult(response, current);
    if (receipt) return finish(work, receipt);
    const error = response.error;
    const note = explain(error);
    if (response.notDispatched) {
      if (work.replay) return unknown();
      if (work.reads)
        return reject(
          work.error ?? changed,
          "rejected",
          Boolean(current.record),
        );
      publish({ stage, error: note, retryAt: wait() });
      return check();
    }
    if (error?.status === 409 && error.code === "IDEMPOTENCY_CONFLICT")
      return unknown(note, true);
    if (
      error?.status === 429 ||
      (error?.status === 403 && error.code === "INVALID_UPI_PIN")
    ) {
      if (work.replay) return unknown(note);
      if (!route) return clear();
      publish({
        stage,
        error: note,
        retryAt:
          stage === "otp"
            ? session.wait(challengePath(current.base, proof.id))
            : wait(),
        resendAt: wait(),
      });
      return check();
    }
    if (
      work.replay &&
      response.status === 202 &&
      (proof?.verified || current.proofLost)
    )
      return unknown(expired, true);
    if (
      quote &&
      response.status === 202 &&
      !proof?.verified &&
      !current.proofLost
    ) {
      const challenge = parsePaymentChallenge(
        response,
        response.started,
        proof,
      );
      if (
        challenge &&
        beforeEnd(quote.end) &&
        (!current.record || currentRecord(current.record)) &&
        (!current.scheduledEnd || beforeEnd(current.scheduledEnd)) &&
        beforeEnd(current.first)
      ) {
        if (!route) return clear();
        return showChallenge(challenge);
      }
      if (work.replay) return unknown(expired, true);
      if (challenge) return reject(expired, "expired");
    }
    if ([400, 403, 404, 409, 422].includes(error?.status)) {
      if (work.replay)
        return unknown(
          note,
          !(error.status === 409 && error.code === "UPI_PIN_NOT_SET"),
        );
      return reject(
        note,
        error.code === "PAYMENT_QUOTE_REVIEW_REQUIRED" ? "expired" : "rejected",
        Boolean(current.record),
      );
    }
    if (kind === "delete") {
      const { base, record } = current;
      clear({
        stage: "deleteUnknown",
        base,
        record,
        error:
          "Cancellation is unconfirmed. Check current records. A missing instruction cannot establish the outcome.",
      });
      void reconcile(base);
      void readRecord(work.active, base, recordId(record), work.active.signal);
      return;
    }
    unknown(error ? note : null);
    if (!work.replay) void reconcile(current.base);
  }
  return {
    ...view,
    connect,
    reset,
    enter,
    leave,
    close,
    create,
    open,
    mappingChanged() {
      if (
        !locked() &&
        intent &&
        ["schedule", "request", "accept"].includes(intent.kind)
      )
        clear({ error: changed, version: get().version + 1 });
    },
    resolve,
    verify,
    review,
    submit,
    verifyCode,
    locked,
    expire,
    check,
    setPage(base, params) {
      pages.set(base, params);
    },
  };
}
