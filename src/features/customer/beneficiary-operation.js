import {
  beneficiaries,
  beneficiaryPath,
  challengePath,
} from "@/shared/http/payment-paths";
import { beneficiariesPath } from "@/shared/navigation/customer-paths";
import { codeSchema } from "@/shared/verification/email-code";
import { beforeEnd, clockSample } from "./upi-operation";
import { readBeneficiary, refreshBeneficiaries } from "./beneficiary-queries";
import { createView, message, refused } from "./payment-session";
import {
  recipientSchemas,
  parseBeneficiaryVerification,
  parsePaymentChallenge,
  parseBeneficiary,
  sameRecipient,
  sameBeneficiary,
  nicknameInput,
} from "./payment-contract";

const empty = {
  stage: "list",
  item: null,
  recipient: null,
  error: null,
  notice: null,
  challenge: null,
  retryAt: 0,
  refreshFailed: false,
  uncertain: false,
};
const verifyPath = beneficiaries + "/verify-recipient";
export function createBeneficiaryActions(session) {
  const view = createView(empty);
  const { get, publish } = view;
  let intent, job, timer, route;
  function clear(fields = {}) {
    clearTimeout(timer);
    intent?.controller.abort();
    intent = null;
    if (!job?.dispatched) job = null;
    publish({ ...empty, ...fields });
  }
  function reset() {
    route = job = null;
    clear();
  }
  function enter(token) {
    route = token;
  }
  function leave(token) {
    if (route !== token) return;
    route = null;
    if (!job?.dispatched && !get().uncertain) clear();
    else
      clear({
        stage: job?.dispatched ? "saving" : "list",
        uncertain: get().uncertain,
        error: get().error,
      });
  }
  function start(stage) {
    if (!route || !session.active() || job || get().uncertain) return;
    clear({ stage, retryAt: stage === "add" ? session.wait(verifyPath) : 0 });
    intent = { controller: new AbortController() };
  }
  function begin(stage) {
    if (!intent || job || !route) return null;
    job = { active: session.active(), intent };
    publish({ stage, error: null, retryAt: 0 });
    return job;
  }
  const valid = (work) => job === work && work.active === session.active();
  function check() {
    clearTimeout(timer);
    const end = intent?.proof?.end;
    if (!end || job?.dispatched) return;
    const now = clockSample();
    if (!beforeEnd(end, now))
      return clear({
        error: "Verification expired. Verify the recipient again.",
      });
    timer = setTimeout(
      check,
      Math.min(end.wall - now.wall, end.mono - now.mono, 2147483647),
    );
  }
  function send(work, path, body, method = "POST", saving = false) {
    return session.send(
      work.active,
      { path, method, body },
      saving ? work.active.signal : work.intent.controller.signal,
      beneficiariesPath,
      () => {
        check();
        return valid(work) && intent === work.intent;
      },
      () => {
        if (saving) {
          work.dispatched = true;
          work.intent.proof = null;
        }
      },
    );
  }
  async function verify(values) {
    if (get().stage !== "add" || job) return;
    const parsed = recipientSchemas.ACCOUNT_IFSC.safeParse(values);
    if (!parsed.success) return;
    const work = begin("verifying");
    if (!work) return;
    const response = await send(work, verifyPath, parsed.data);
    if (!valid(work)) return;
    job = null;
    const verified = parseBeneficiaryVerification(
      response,
      parsed.data,
      response.started,
    );
    if (!verified && response.error?.status === 403)
      return clear({ error: message(response.error) });
    if (!verified)
      return publish({
        stage: "add",
        error: response.error
          ? message(response.error)
          : "Recipient verification is unconfirmed. Check the details and try again.",
        retryAt: session.wait(verifyPath),
      });
    intent.proof = verified.challenge;
    intent.recipient = verified.recipient;
    publish({
      stage: "otp",
      recipient: verified.recipient,
      challenge: { end: intent.proof.end, codeLength: intent.proof.codeLength },
      retryAt: session.wait(challengePath(beneficiaries, intent.proof.id)),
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
    const path = challengePath(beneficiaries, proof.id);
    const response = await send(work, path, { code });
    if (!valid(work)) return;
    job = null;
    if (!beforeEnd(proof.end)) return check();
    const verified = parsePaymentChallenge(
      response,
      response.started,
      proof,
      true,
    );
    if (verified) {
      intent.proof = verified;
      publish({
        stage: "confirmed",
        challenge: { end: verified.end },
        retryAt: session.wait(beneficiaries),
      });
      return check();
    }
    if (
      response.error?.code === "INVALID_OTP" ||
      response.error?.status === 429 ||
      response.notDispatched
    )
      return publish({
        stage: "otp",
        error: message(response.error),
        retryAt: session.wait(path),
      });
    clear({
      error: refused(response.error)
        ? message(response.error)
        : "Email verification is unconfirmed. Start again.",
    });
  }
  async function open(item, action) {
    if (job || !["details", "rename", "delete"].includes(action)) return;
    start("reading");
    const work = begin("reading");
    if (!work) return;
    const { active } = work;
    const { data, error } = await readBeneficiary(
      active.store,
      active.userId,
      item.beneficiaryId,
      intent.controller.signal,
    );
    if (!valid(work)) return;
    job = null;
    if (
      !data ||
      !sameBeneficiary(item, data) ||
      (action === "rename" && data.status !== "USABLE")
    ) {
      clear({
        error: error
          ? message(error)
          : "Beneficiary details changed. Check the refreshed list before continuing.",
      });
      if (!error || [403, 404].includes(error.status))
        void refreshBeneficiaries(
          active.store,
          active.userId,
          active.signal,
          item.beneficiaryId,
        );
      return;
    }
    intent.item = data;
    publish({
      stage: action,
      item: data,
      retryAt: session.wait(beneficiaryPath(data.beneficiaryId)),
    });
  }
  async function save(values) {
    const { stage } = get();
    if (job || !intent || !["confirmed", "delete", "rename"].includes(stage))
      return;
    const { item, proof, recipient } = intent;
    const adding = stage === "confirmed";
    const deleting = stage === "delete";
    if (adding && !proof?.verified) return;
    const path = adding ? beneficiaries : beneficiaryPath(item.beneficiaryId);
    const parsed =
      stage === "rename" &&
      values !== undefined &&
      nicknameInput.safeParse(values);
    if (parsed && !parsed.success) return;
    const body = adding
      ? { verificationId: proof.id, verificationChallengeId: proof.id }
      : deleting
        ? undefined
        : parsed
          ? parsed.data
          : { nickname: null };
    const work = begin("saving");
    if (!work) return;
    publish({ action: stage });
    const { active } = work;
    if (!adding) {
      const { data, error } = await readBeneficiary(
        active.store,
        active.userId,
        item.beneficiaryId,
        intent.controller.signal,
      );
      if (!valid(work)) return;
      if (!data || !sameBeneficiary(data, item)) {
        job = null;
        if (!error || [403, 404].includes(error.status))
          void refreshBeneficiaries(
            active.store,
            active.userId,
            active.signal,
            item.beneficiaryId,
          );
        return clear({
          error: error
            ? message(error)
            : "Beneficiary changed. Review the current list again.",
        });
      }
    }
    const response = await send(
      work,
      path,
      body,
      adding ? "POST" : deleting ? "DELETE" : "PATCH",
      true,
    );
    if (!valid(work)) return;
    job = null;
    if (response.notDispatched) {
      if (!route) return clear();
      publish({
        stage,
        error: message(response.error),
        retryAt: session.wait(path),
      });
      return check();
    }
    if (refused(response.error)) {
      if (item && [403, 404, 409].includes(response.error.status))
        void refreshBeneficiaries(
          active.store,
          active.userId,
          active.signal,
          item.beneficiaryId,
        );
      return clear({ error: message(response.error) });
    }
    const result = parseBeneficiary(response.data, item?.beneficiaryId);
    const success = deleting
      ? response.status === 204 && response.data === null
      : adding
        ? response.status === 201 &&
          result?.status === "COOLING" &&
          sameRecipient(result.recipient, recipient)
        : response.status === 200 &&
          result?.status === "USABLE" &&
          result.nickname === body.nickname &&
          sameRecipient(result.recipient, item.recipient);
    const notice = success
      ? adding
        ? "Beneficiary added."
        : deleting
          ? "Beneficiary removed."
          : "Nickname updated."
      : null;
    clear({
      notice,
      item: success && route ? result : null,
      uncertain: !success,
      error: success
        ? null
        : "The bank’s response is unconfirmed. Check your beneficiaries before another change.",
    });
    const current = get();
    const refreshed = await refreshBeneficiaries(
      active.store,
      active.userId,
      active.signal,
      item?.beneficiaryId,
    );
    if (active === session.active() && get() === current && !refreshed?.data)
      publish({ refreshFailed: true });
  }
  function checked() {
    if (get().uncertain)
      publish({
        uncertain: false,
        notice: "Check the current list before starting a new change.",
      });
  }
  return {
    ...view,
    reset,
    enter,
    leave,
    start,
    verify,
    verifyCode,
    open,
    save,
    checked,
    check,
  };
}
