import { decodeJpeg } from "@/features/customer-profile";
import {
  paymentPath,
  transfers,
  challengePath,
  needsPin,
} from "@/shared/http/payment-paths";
import { validUpiPin } from "@/shared/http/upi-paths";
import { payPath } from "@/shared/navigation/customer-paths";
import { codeSchema } from "@/shared/verification/email-code";
import { beforeEnd, clockSample } from "./upi-operation";
import { awaitingResend } from "./upi-pin-operation";
import { readBeneficiary } from "./beneficiary-queries";
import {
  freshCustomerSnapshot,
  refreshCustomerReads,
  customerApi,
} from "./queries";
import {
  createPaymentSession,
  createView,
  message,
  refused,
} from "./payment-session";
import {
  deadline,
  instruction,
  matchReceipt,
  parsePaymentChallenge,
  parseQuote,
  parseVerification,
  recipientSchemas,
  sameBeneficiary,
} from "./payment-contract";
import { createBeneficiaryActions } from "./beneficiary-operation";

const retention = 24 * 60 * 60 * 1000;
const empty = {
  stage: "draft",
  method: null,
  recipient: null,
  quote: null,
  source: null,
  amount: null,
  remark: null,
  receipt: null,
  challenge: null,
  photo: null,
  error: null,
  retryAt: 0,
  warning: false,
  recoverable: false,
};
const expired =
  "This review expired. Verify the recipient and review a new quote.";
const uncertain = "We couldn’t confirm whether this payment completed.";
const unavailable =
  "The bank could not confirm an active account. Refresh accounts and choose again.";
const eligible = (account) =>
  account?.status === "ACTIVE" &&
  !account.suspendedUntil &&
  !account.closureCoolingEndsAt &&
  !account.closedAt;
const accountRead = (active, accountId, signal, join = false) =>
  freshCustomerSnapshot(
    active.store,
    "customerAccountDetails",
    { userId: active.userId, accountId },
    signal,
    join,
  );

async function refreshPayment(active, body) {
  const { store, userId, signal } = active;
  const accountIds = [
    body.sourceAccountId,
    ...(body.destinationAccountId ? [body.destinationAccountId] : []),
  ];
  const lists = await refreshCustomerReads(store, userId, {
    paymentSignal: signal,
    accountIds,
  });
  if (signal.aborted) return false;
  const results = await Promise.all([
    freshCustomerSnapshot(store, "customerDashboard", { userId }, signal, true),
    ...accountIds.map((id) => accountRead(active, id, signal, true)),
    ...lists,
  ]);
  return results.every((result) => result?.data && !result.error);
}

export function createCustomerPayments() {
  const session = createPaymentSession();
  const beneficiaries = createBeneficiaryActions(session);
  const view = createView(empty);
  const { get, publish } = view;
  let intent, job, timer, route;
  let selection;
  function clearPhoto() {
    if (get().photo) URL.revokeObjectURL(get().photo);
    if (intent) intent.photoEnd = null;
  }
  function clear(error = null, stage = "draft") {
    clearTimeout(timer);
    clearPhoto();
    intent?.controller.abort();
    intent = null;
    if (!job?.dispatched) job = null;
    publish({ ...empty, error, stage });
  }
  function reset() {
    selection = null;
    job = null;
    route = null;
    clear();
    beneficiaries.reset();
  }
  function connect(store, identity, signal) {
    if (!signal || signal.aborted || session.active()?.signal === signal)
      return;
    session.connect(store, identity, signal, reset);
    window.addEventListener("focus", check);
    window.addEventListener("pageshow", check);
    document.addEventListener("visibilitychange", check);
    signal.addEventListener(
      "abort",
      () => {
        window.removeEventListener("focus", check);
        window.removeEventListener("pageshow", check);
        document.removeEventListener("visibilitychange", check);
      },
      { once: true },
    );
  }
  function enter(token) {
    route = token;
    if (selection && get().stage === "draft") {
      const item = selection;
      selection = null;
      choose("ACCOUNT_IFSC", token);
      void verify({ beneficiaryId: item.beneficiaryId }, item);
    }
  }
  function select(item) {
    if (get().stage === "draft" && session.active() && item.status === "USABLE")
      selection = item;
  }
  function leave(token) {
    if (route !== token) return;
    route = null;
    if (job?.dispatched || get().stage === "unknown" || job?.replay) {
      if (!intent) return;
      if (job?.replay && !job.dispatched) job = null;
      clearPhoto();
      intent.controller.abort();
      if (intent.proof?.verified) intent.proofLost = true;
      intent.proof = null;
      if (!job?.dispatched) unknown();
      else publish({ photo: null, challenge: null, recoverable: canReplay() });
    } else clear();
  }
  function canReplay() {
    return Boolean(
      intent?.first &&
      beforeEnd(intent.first) &&
      (!intent.proof?.verified || beforeEnd(intent.proof.end)) &&
      !intent.proofLost &&
      !intent.conflict,
    );
  }
  function check() {
    beneficiaries.check();
    clearTimeout(timer);
    if (!intent) return;
    const now = clockSample();
    if (intent.photoEnd && !beforeEnd(intent.photoEnd, now)) {
      clearPhoto();
      publish({ photo: null });
    }
    const recovering = get().stage === "unknown" || job?.replay;
    if (recovering && !canReplay()) {
      if (!job?.dispatched) {
        clearPhoto();
        intent.controller.abort();
        intent = null;
        job = null;
        publish({ ...empty, stage: "unknown", error: uncertain });
      }
      return;
    }
    if (!recovering && intent.body && !job?.dispatched) {
      const { store, userId } = session.active();
      const ids = [
        intent.body.sourceAccountId,
        intent.body.destinationAccountId,
      ].filter(Boolean);
      const changed = ids.some((accountId) => {
        const current = customerApi.endpoints.customerAccountDetails.select({
          userId,
          accountId,
        })(store.getState());
        return (
          current.isError || (current.isSuccess && !eligible(current.data))
        );
      });
      if (changed) return reject(unavailable);
    }
    const ends = [
      recovering ? intent.first : intent.quote?.end,
      intent.proof?.end,
    ];
    if (
      !job?.dispatched &&
      !recovering &&
      ends.some((end) => end && !beforeEnd(end, now))
    ) {
      clear(expired, "expired");
      return;
    }
    const remaining = [...ends, intent.photoEnd]
      .filter((end) => beforeEnd(end, now))
      .flatMap((end) => [end.wall - now.wall, end.mono - now.mono]);
    if (remaining.length)
      timer = setTimeout(check, Math.min(...remaining, 2147483647));
  }
  function choose(method, token) {
    if (
      !session.active() ||
      token !== route ||
      job?.dispatched ||
      get().stage === "unknown"
    )
      return;
    clear();
    if (method && paymentPath(method))
      publish({
        method,
        retryAt:
          method === "OWN_ACCOUNT"
            ? 0
            : session.wait(transfers + "/verify-recipient"),
      });
  }
  const valid = (work) =>
    job === work && intent === work.intent && session.active() === work.active;
  function begin(stage) {
    if (job || !intent || !route || !session.active()) return null;
    job = {
      intent,
      active: session.active(),
      replay: get().stage === "unknown",
    };
    publish({ stage, error: null, retryAt: 0 });
    return job;
  }
  function reject(error, stage = "rejected") {
    clear(error, stage);
  }
  function request(work, path, body, headers) {
    const { active, intent: current } = work;
    const final = Boolean(headers);
    return session.send(
      active,
      { method: "POST", path, body, headers },
      final ? active.signal : current.controller.signal,
      payPath,
      () => {
        if (!valid(work)) return false;
        check();
        return valid(work) && (!work.replay || canReplay());
      },
      (started) => {
        if (!final) return;
        work.dispatched = true;
        current.first ??= {
          wall: started.wall + retention,
          mono: started.mono + retention,
        };
      },
    );
  }
  async function loadPhoto(current, active, photo, started, serverDate) {
    const end = deadline(photo.expiresAt, started, serverDate);
    const signal = current.controller.signal;
    if (!beforeEnd(end)) return;
    try {
      const result = await active.store.dispatch(
        (_dispatch, _getState, { session }) =>
          session.authorizedRequest(
            { path: photo.path, responseMedia: "jpeg" },
            signal,
          ),
      );
      if (
        !signal.aborted &&
        result.status === 200 &&
        (await decodeJpeg(result.data)) &&
        !signal.aborted &&
        beforeEnd(end)
      ) {
        current.photoEnd = end;
        publish({ photo: URL.createObjectURL(result.data) });
        check();
      }
    } catch {
      // Optional presentation data can fail independently of the verified recipient.
    }
  }
  async function verify(values, saved) {
    const method = get().method;
    if (
      !session.active() ||
      !route ||
      job ||
      get().stage !== "draft" ||
      !method
    )
      return;
    const parsed = recipientSchemas[saved ? "SAVED" : method].safeParse(values);
    if (!parsed.success) return;
    const input = parsed.data;
    intent = { method, controller: new AbortController() };
    const work = begin("verifying");
    if (!work) return;
    const { active } = work;
    const signal = intent.controller.signal;
    let recipient, error, photo, response;
    if (saved) {
      const result = await readBeneficiary(
        active.store,
        active.userId,
        input.beneficiaryId,
        signal,
      );
      error = result.error;
      if (
        result.data?.status === "USABLE" &&
        sameBeneficiary(saved, result.data)
      ) {
        intent.saved = result.data;
        recipient = {
          ...result.data.recipient,
          beneficiaryId: input.beneficiaryId,
          nickname: result.data.nickname,
        };
      }
    } else if (method === "OWN_ACCOUNT") {
      const result = await accountRead(
        active,
        input.destinationAccountId,
        signal,
      );
      error = result.error;
      if (eligible(result.data))
        recipient = {
          ...input,
          maskedAccountNumber: result.data.maskedAccountNumber,
          ifsc: result.data.branch.ifsc,
          accountType: result.data.accountType,
        };
    } else {
      response = await request(work, transfers + "/verify-recipient", {
        transferMethod: method,
        ...input,
      });
      error = response.error;
      const verified = parseVerification(response, method, input);
      recipient = verified?.recipient;
      photo = verified?.photo;
    }
    if (!valid(work)) return;
    job = null;
    if (!recipient) {
      if (error?.status === 403 || saved)
        return reject(
          error
            ? message(error)
            : "The saved beneficiary changed. Check the current details before paying.",
        );
      clear(
        error
          ? message(error)
          : "Check the recipient’s current details and verify again.",
      );
      publish({
        method,
        retryAt:
          error?.retryAt ?? session.wait(transfers + "/verify-recipient"),
      });
      return;
    }
    intent.recipient = recipient;
    publish({ stage: "verified", recipient });
    if (photo)
      void loadPhoto(
        intent,
        active,
        photo,
        response.started,
        response.serverDate,
      );
  }
  async function quote(values) {
    if (get().stage !== "verified" || job || !intent) return;
    const { method, recipient, saved } = intent;
    const body = instruction(method, recipient, values);
    if (!body) return;
    const work = begin("quoting");
    const { active } = work;
    const signal = intent.controller.signal;
    const [source, target] = await Promise.all([
      accountRead(active, body.sourceAccountId, signal),
      saved
        ? readBeneficiary(
            active.store,
            active.userId,
            saved.beneficiaryId,
            signal,
          )
        : body.destinationAccountId
          ? accountRead(active, body.destinationAccountId, signal)
          : null,
    ]);
    if (!valid(work)) return;
    if (
      !eligible(source.data) ||
      (body.destinationAccountId &&
        (!eligible(target.data) ||
          target.data.maskedAccountNumber !== recipient.maskedAccountNumber ||
          target.data.branch.ifsc !== recipient.ifsc))
    )
      return reject(
        source.error || target?.error
          ? message(source.error ?? target.error)
          : unavailable,
      );
    if (saved && !sameBeneficiary(saved, target.data))
      return reject(
        "The beneficiary changed or is unavailable. Check the current list and verify again.",
      );
    const path = paymentPath(method) + "/quote";
    const response = await request(work, path, body);
    if (!valid(work)) return;
    job = null;
    const confirmed =
      method === "OWN_ACCOUNT"
        ? { ...recipient, accountHolderName: response.data?.recipientName }
        : recipient;
    const reviewed = parseQuote(response, body, confirmed, response.started);
    if (!reviewed) {
      if (
        response.error?.status === 429 ||
        response.error?.status === 503 ||
        response.notDispatched
      ) {
        publish({
          stage: "verified",
          error: message(response.error),
          retryAt: session.wait(path),
        });
        return;
      }
      return reject(
        response.error
          ? message(response.error)
          : "The bank’s quote could not be verified. Check the recipient and request a new quote.",
      );
    }
    intent.recipient = confirmed;
    intent.quote = reviewed;
    intent.body = body;
    const { principal, fee, totalDebit, expiresAt } = reviewed;
    publish({
      stage: "review",
      source: source.data,
      quote: { principal, fee, totalDebit, expiresAt },
      recipient: confirmed,
      amount: body.amount,
      remark: body.remark,
      retryAt: submitWait(),
    });
    check();
  }
  const submitWait = () =>
    Math.max(
      session.wait(paymentPath(intent.method)),
      needsPin(intent.method) ? session.wait("pin") : 0,
    );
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
        ? submitWait()
        : session.wait(challengePath(transfers, proof.id)),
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
    const path = challengePath(transfers, proof.id);
    const response = await request(work, path, { code });
    if (!valid(work)) return;
    job = null;
    check();
    if (!validIntent(work)) return;
    const verified = parsePaymentChallenge(
      response,
      response.started,
      proof,
      true,
    );
    if (verified) return showChallenge(verified);
    if (
      response.error?.code === "INVALID_OTP" ||
      response.error?.status === 429 ||
      response.notDispatched
    ) {
      publish({
        stage: "otp",
        error: message(response.error),
        retryAt: session.wait(path),
      });
      return;
    }
    reject(
      response.error && refused(response.error)
        ? message(response.error)
        : "Email verification is unconfirmed. Start again with a fresh review.",
    );
  }
  function validIntent(work) {
    return intent === work.intent && session.active() === work.active;
  }
  function unknown(error, conflict = false) {
    // A lost resend response may have replaced the old email challenge.
    // Its deadline cannot release an unresolved financial instruction.
    if (!intent.proof?.verified) intent.proof = null;
    intent.conflict = conflict;
    publish({
      stage: "unknown",
      error: error ? uncertain + " " + error : uncertain,
      recoverable: canReplay(),
      retryAt: submitWait(),
      challenge: null,
    });
    check();
  }
  async function submit(pin) {
    const { stage } = get();
    if (
      !intent ||
      !["review", "confirmed", "otp", "unknown"].includes(stage) ||
      job ||
      !route
    )
      return;
    const current = intent;
    const { method, body, quote: reviewed, proof } = current;
    if (needsPin(method) ? !validUpiPin(pin) : pin !== undefined) return;
    if (stage === "otp" && awaitingResend(proof.resend)) return;
    check();
    if (
      current !== intent ||
      submitWait() > Date.now() ||
      (stage === "unknown" && !canReplay())
    )
      return;
    const work = begin("submitting");
    if (!work) return;
    const path = paymentPath(method);
    current.key ??= crypto.randomUUID();
    const response = await request(
      work,
      path,
      {
        ...body,
        quoteId: reviewed.quoteId,
        ...(proof?.verified && { verificationChallengeId: proof.id }),
        ...(needsPin(method) && { upiPin: pin }),
      },
      { "Idempotency-Key": current.key },
    );
    if (!valid(work)) return;
    job = null;
    const receipt = matchReceipt(response, current);
    if (receipt) {
      clearTimeout(timer);
      clearPhoto();
      intent = null;
      current.controller.abort();
      const { active } = work;
      publish({
        ...empty,
        stage: "receipt",
        receipt,
        source: get().source,
        recipient: get().recipient,
        method,
      });
      const refreshed = await refreshPayment(active, body);
      if (
        session.active() === active &&
        get().receipt === receipt &&
        !refreshed
      )
        publish({ warning: true });
      return;
    }
    const error = response.error;
    if (error?.code === "IDEMPOTENCY_CONFLICT")
      return unknown(message(error), true);
    if (response.notDispatched) {
      if (work.replay) return unknown();
      publish({ stage, error: message(error), retryAt: submitWait() });
      check();
      return;
    }
    if (
      error?.code === "INVALID_UPI_PIN" ||
      error?.code === "UPI_PIN_TEMPORARILY_BLOCKED" ||
      error?.status === 429
    ) {
      if (work.replay) return unknown(message(error));
      if (!route) return clear();
      publish({ stage, error: message(error), retryAt: submitWait() });
      check();
      return;
    }
    if (refused(error)) {
      if (work.replay)
        return unknown(message(error), error.code !== "UPI_PIN_NOT_SET");
      return reject(
        message(error),
        error.code === "PAYMENT_QUOTE_REVIEW_REQUIRED" ? "expired" : "rejected",
      );
    }
    if (response.status === 202) {
      const challenge = parsePaymentChallenge(
        response,
        response.started,
        proof,
      );
      if (challenge && !proof?.verified && !current.proofLost) {
        if (!route) return clear();
        if (!beforeEnd(reviewed.end)) return reject(expired, "expired");
        showChallenge(challenge);
        return;
      }
    }
    unknown();
  }
  return {
    ...view,
    connect,
    enter,
    leave,
    choose,
    verify,
    quote,
    submit,
    verifyCode,
    beneficiaries,
    check,
    select,
  };
}
