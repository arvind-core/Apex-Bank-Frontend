import { useState, useEffect, useRef, useLayoutEffect } from "react";
import { z } from "zod";
import { Button } from "@/shared/ui/button";
import { Field, Input } from "@/shared/ui/form";
import { Overlay } from "@/shared/ui/overlay";
import { useClock } from "@/shared/verification/clock";
import { live, sample, deadline } from "@/shared/http/private-challenge";
import {
  emailValue,
  normalizeText,
  telegram,
  count,
} from "@/shared/http/self-service";
import { uuid, phoneNumber, schedules } from "@/shared/http/payment-paths";
import { utc } from "@/shared/http/history-paths";
import { codeSchema } from "@/shared/verification/email-code";
import { useCustomer } from "./workspace-context";
import { useOperation, useScope } from "./self-service-hooks";
import { Result, CheckCurrent } from "./self-service-ui";
import { parse, pendingTags } from "./self-service-queries";
import { defaultUpi, upiPrefix } from "./upi-contract";
import { refreshCustomerReads } from "./queries";
import { activeAccount } from "./card-actions";

const titles = {
  email: "Change primary email",
  mobile: "Change mobile number",
  link: "Link Telegram",
  unlink: "Unlink Telegram",
};
const mobileReceipt = z.strictObject({
  defaultUpiId: uuid,
  accountId: uuid.nullable(),
  deletedScheduledPaymentCount: count.max(2147483647),
});
const bot = z.strictObject({
  status: z.literal("PENDING"),
  botLink: z
    .string()
    .regex(
      /^https:\/\/t\.me\/[A-Za-z0-9_]{5,32}\?start=BANK_[A-Za-z0-9_-]{43}_TG$/,
    ),
  expiresAt: utc,
});
const linked = z.strictObject({
  status: z.literal("LINKED"),
  telegram: z.strictObject({ linked: z.literal(true) }),
});
const waiting = z.strictObject({ status: z.literal("PENDING") });
const emailMask = (value) => value[0] + "•••" + value.slice(value.indexOf("@"));
const scheduleArgs = {
  base: schedules,
  params: { page: 0, pageSize: 20 },
  version: 0,
};
const messages = {
  INVALID_OTP: "That code did not match. Check it and try again.",
  OTP_ATTEMPTS_EXCEEDED: "No attempts left. Start again.",
  CHALLENGE_EXPIRED: "Verification expired. Start again.",
  EMAIL_ALREADY_IN_USE: "This email is already in use.",
  MOBILE_NUMBER_ALREADY_IN_USE: "This number is already in use.",
  CONCURRENT_PROFILE_CHANGE:
    "Another change is in progress. Check your profile.",
  TELEGRAM_CHAT_ALREADY_LINKED:
    "This chat is already linked to another account.",
  TELEGRAM_LINK_EXPIRED: "The Telegram link expired. Start again.",
  TELEGRAM_LINK_NOT_FOUND: "No active Telegram link is available.",
};
function targetFor(kind, value) {
  if (kind === "mobile")
    return phoneNumber.safeParse(value).success ? value : null;
  if (kind === "email") {
    const email = normalizeText(value).toLowerCase();
    return emailValue.safeParse(email).success &&
      z.email().safeParse(email).success
      ? email
      : null;
  }
  return "";
}
function IndependentChange({ kind, data, close }) {
  const { self, view } = useOperation(kind);
  const { payments } = useCustomer();
  const scope = useScope();
  const [target, setTarget] = useState(null);
  const [stage, setStage] = useState(null);
  const [affected, setAffected] = useState(null);
  const [link, setLink] = useState(null);
  const [issue, setIssue] = useState("");
  const [busy, setBusy] = useState(false);
  const [wait, setWait] = useState(null);
  const [notice, setNotice] = useState("");
  const action = useRef(null);
  const dispatch = useRef(null);
  const clock = useClock(
    Math.max(
      stage?.end.mono ?? 0,
      stage?.wait?.mono ?? 0,
      wait?.mono ?? 0,
      link?.end?.mono ?? 0,
    ),
    Math.max(
      stage?.end.wall ?? 0,
      stage?.wait?.wall ?? 0,
      wait?.wall ?? 0,
      link?.end?.wall ?? 0,
    ),
  );
  const cooling = live(wait, clock);
  const blocked = busy || view.busy || cooling || view.unknown;
  const telegramAction = kind === "link" || kind === "unlink";
  const expire =
    (stage && !live(stage.end, clock)) || (link?.end && !live(link.end, clock));
  const [original] = useState(data);
  const old = kind === "mobile" ? original.mobileNumber : original.email;
  const reset = () => {
    action.current?.close();
    action.current = null;
    setStage(null);
    setLink(null);
    setNotice("");
    setAffected(null);
  };
  useLayoutEffect(
    () => () => {
      if (!self.busy(kind)) action.current?.close();
    },
    [self, kind],
  );
  useEffect(() => {
    if (expire && !busy && !view.busy) {
      const timer = setTimeout(() => {
        reset();
        setIssue("This verification window expired. Start again.");
      }, 0);
      return () => clearTimeout(timer);
    }
  }, [expire, busy, view.busy]);
  function review(event) {
    event.preventDefault();
    const next = targetFor(kind, event.currentTarget.elements.target?.value);
    if (next === null || next === old)
      return setIssue(
        "Enter a valid, different " +
          (kind === "mobile" ? "mobile number." : "email address."),
      );
    setIssue("");
    setTarget(next);
  }
  const same = (current) =>
    current?.customerId === original.customerId &&
    current.email === original.email &&
    current.mobileNumber === original.mobileNumber &&
    current.telegram.linked === original.telegram.linked;
  async function challenge(step, code) {
    if (busy || blocked || dispatch.current) return;
    dispatch.current = true;
    setBusy(true);
    setIssue("");
    setNotice("");
    try {
      if (step === "start") {
        const proposal =
          kind === "mobile"
            ? {
                mobileNumber: target,
                confirmScheduledPaymentDeletion: affected !== null,
              }
            : kind === "email"
              ? { newEmail: target }
              : undefined;
        const headers =
          kind === "mobile"
            ? { "Idempotency-Key": crypto.randomUUID() }
            : undefined;
        const controller = self.session.profileVerification({
          identity: self.identity,
          kind,
          proposal,
          headers,
          customerId: original.customerId,
          prepareDispatch: async (step, replay) => {
            if (step === "complete") return true;
            if (scope.current.aborted || replay) return false;
            return same(await self.avatar.refresh());
          },
          beforeDispatch: (step) =>
            step === "complete"
              ? true
              : !scope.current.aborted && same(self.avatar.getProfile().data),
        });
        action.current?.close();
        action.current = controller;
      }
      const result = await action.current.run(step, code);
      if (scope.current.aborted) return;
      if (result.retryAt > Date.now())
        setWait(deadline(sample(), result.retryAt - Date.now()));
      if (result.stage) {
        const next = result.stage;
        if (
          kind === "mobile" &&
          next.affected !== undefined &&
          next.affected !== (affected ?? 0)
        ) {
          reset();
          setAffected(next.affected || null);
          setIssue(
            "The number of affected payments changed. Review the new count.",
          );
          return;
        }
        setStage(next);
        if (step === "resend")
          setNotice(
            next.outcome === "REUSED"
              ? "Use the existing code."
              : "A new code was requested.",
          );
        return;
      }
      const error = result.error;
      const required =
        kind === "mobile" &&
        error?.status === 409 &&
        error.code === "SCHEDULED_PAYMENT_CONFIRMATION_REQUIRED" &&
        error.details?.affectedScheduledPaymentCount;
      if (required) {
        reset();
        setAffected(required);
        return;
      }
      if (
        kind === "link" &&
        error?.status === 409 &&
        error.code === "TELEGRAM_LINK_ALREADY_MATCHED"
      ) {
        reset();
        setLink({ matched: true });
        return;
      }
      if (error?.code !== "INVALID_OTP" && ![429, 503].includes(error?.status))
        reset();
      setIssue(
        messages[error?.code] ??
          (result.notDispatched
            ? "Check your current profile and review again."
            : "Verification could not be confirmed. Check your details and try again."),
      );
    } finally {
      setBusy(false);
      dispatch.current = null;
    }
  }
  async function complete() {
    if (blocked || !stage?.proof || !live(stage.end)) return;
    const controller = action.current;
    const started = sample();
    let receipt;
    const originalCount = affected ?? 0;
    const result = await self.run(
      kind,
      {
        retry: kind === "mobile",
        dispose: controller.close,
        tags:
          kind === "mobile"
            ? [
                ...pendingTags,
                "CustomerUpis",
                "CustomerInstructions",
                "CustomerAccounts",
              ]
            : [],
        execute: async (prepare, guard) => {
          if (!(await prepare()) || !guard()) return { notDispatched: true };
          return controller.run("complete");
        },
        prepare: async (replay, read) => {
          const current = await self.avatar.refresh();
          if (!replay)
            return same(current) && controller.valid() && live(stage.end);
          if (
            current?.customerId !== original.customerId ||
            !controller.canRecover()
          )
            return false;
          const [upis, records] = await Promise.all([
            read("customerUpis"),
            read("customerInstructions", scheduleArgs),
          ]);
          return Boolean(upis.data && records.data);
        },
        parse: (r) => {
          if (kind === "mobile") {
            const value = r?.status === 200 && parse(mobileReceipt, r.data);
            return (
              value &&
              value.deletedScheduledPaymentCount === originalCount &&
              value
            );
          }
          if (kind === "unlink")
            return r?.status === 204 && r.data === null && { unlinked: true };
          if (kind === "link") {
            if (r?.status === 201 && parse(bot, r.data)) {
              const date = Date.parse(r.serverDate);
              if (
                !Number.isFinite(date) ||
                new Date(date).toUTCString() !== r.serverDate
              )
                return null;
              const end = deadline(
                started,
                Date.parse(r.data.expiresAt) - date - 999,
              );
              if (!live(end)) return null;
              receipt = { url: r.data.botLink, end };
              return { pending: true };
            }
          }
          return null;
        },
        refresh: async (result) => {
          if (kind === "link" && result) return true;
          if (kind !== "mobile") return Boolean(await self.avatar.refresh());
          payments.mappingChanged?.();
          await refreshCustomerReads(self.store, self.identity.userId, {
            upiWrite: true,
          });
          const [current, upis, records] = await Promise.all([
            self.avatar.refresh(),
            self.fresh("customerUpis"),
            self.fresh("customerInstructions", scheduleArgs),
          ]);
          const mapping = defaultUpi(upis.data?.items ?? []);
          if (
            !result ||
            current?.mobileNumber !== target ||
            mapping?.upiId !== result.defaultUpiId ||
            mapping.accountId !== result.accountId ||
            upiPrefix(mapping) !== target ||
            !records.data
          )
            return false;
          if (
            result.accountId &&
            !activeAccount(
              (
                await self.fresh("customerAccountDetails", {
                  accountId: result.accountId,
                })
              ).data,
            )
          )
            return false;
          return true;
        },
        message:
          kind === "mobile"
            ? "Mobile change confirmed."
            : kind === "unlink"
              ? "Telegram unlinked."
              : undefined,
        reject: (error) => messages[error.code] ?? error.message,
      },
      scope.current,
    );
    if (scope.current.aborted) return;
    if (
      kind === "link" &&
      self.get().link?.error?.code === "TELEGRAM_LINK_ALREADY_MATCHED"
    ) {
      reset();
      setLink({ matched: true });
      return;
    }
    if (result?.pending && receipt) {
      reset();
      setLink(receipt);
      return;
    }
    if (
      kind === "mobile" &&
      self.get().mobile?.error?.code ===
        "SCHEDULED_PAYMENT_CONFIRMATION_REQUIRED" &&
      self.get().mobile.error.details?.affectedScheduledPaymentCount
    ) {
      reset();
      setAffected(
        self.get().mobile.error.details.affectedScheduledPaymentCount,
      );
      setIssue(
        "Review the new number of scheduled payments before continuing.",
      );
      return;
    }
    if (result || self.busy(kind)) {
      setStage(null);
      setAffected(null);
      close();
    } else {
      reset();
      setIssue("Check the latest details before trying again.");
    }
  }
  async function verifyLink() {
    if (blocked || !link || (link.end && !live(link.end)) || dispatch.current)
      return;
    dispatch.current = true;
    setBusy(true);
    setIssue("");
    try {
      const result = await self.session.protectedWriteRequest(
        {
          audience: "customer",
          identity: self.identity,
          prepareDispatch: async () => same(await self.avatar.refresh()),
          beforeDispatch: () =>
            !scope.current.aborted && (!link.end || live(link.end)),
        },
        { path: telegram + "/verify", method: "POST" },
        self.signal,
      );
      if (result.status === 200 && parse(linked, result.data)) {
        await self.invalidate([
          "NotificationList",
          "NotificationDetail",
          "NotificationCount",
        ]);
        await self.avatar.refresh();
        close();
        return;
      }
      if (scope.current.aborted) return;
      setWait(
        deadline(sample(), Math.max(1000, (result.retryAt ?? 0) - Date.now())),
      );
      if (result.status === 202 && parse(waiting, result.data)) {
        setNotice(
          "Still waiting for Telegram. Press Start in the bot, then verify again.",
        );
        return;
      }
      if (
        [404, 410].includes(result.error?.status) ||
        result.error?.code === "TELEGRAM_CHAT_ALREADY_LINKED"
      )
        reset();
      await self.avatar.refresh();
      setIssue(
        messages[result.error?.code] ??
          "Link status unconfirmed. Check your profile before trying again.",
      );
    } finally {
      setBusy(false);
      dispatch.current = null;
    }
  }
  return (
    <div className="opening-form">
      {target === null ? (
        <form className="opening-form" onSubmit={review}>
          {kind === "mobile" ? (
            <>
              <p>Current number {old}</p>
              <Field label="New mobile number">
                <Input
                  name="target"
                  inputMode="numeric"
                  required
                  autoComplete="off"
                />
              </Field>
            </>
          ) : kind === "email" ? (
            <>
              <p>Current email {emailMask(old)}</p>
              <Field label="New primary email">
                <Input name="target" type="email" required autoComplete="off" />
              </Field>
            </>
          ) : (
            <p>
              {kind === "link"
                ? "Use a code from your primary email to link a Telegram chat."
                : "Unlinking Telegram keeps your email alerts and preferences in effect."}
            </p>
          )}
          <Button type="submit" disabled={blocked}>
            Review{" "}
            {telegramAction
              ? "Telegram"
              : kind === "mobile"
                ? "number"
                : "email"}{" "}
            change
          </Button>
        </form>
      ) : (
        <>
          {target && (
            <p>
              New {kind === "email" ? "email" : "number"}{" "}
              <strong>{target}</strong>
            </p>
          )}
          {kind === "mobile" && (
            <p>
              The bank will replace your default UPI address. An eligible
              account keeps its mapping. Otherwise the bank reserves the new
              address. Saved recipient details may need updating.
            </p>
          )}
          {kind === "email" && (
            <p>
              Verify your current and new email. After confirmation, sign in
              again with your User ID.
            </p>
          )}
          {affected !== null && (
            <p role="alert">
              Changing your number will delete {affected} scheduled{" "}
              {affected === 1 ? "payment" : "payments"} using your old default
              UPI address.
            </p>
          )}
          {link ? (
            <>
              {link.url ? (
                <a
                  className="text-link"
                  target="_blank"
                  rel="noopener noreferrer"
                  referrerPolicy="no-referrer"
                  href={link.url}
                >
                  Open Telegram bot
                </a>
              ) : (
                <p>The bank has matched your Telegram chat.</p>
              )}
              <p>
                Press Start in Telegram, then return here to verify the link.
              </p>
              <Button disabled={blocked} onClick={verifyLink}>
                Verify Telegram link
              </Button>
            </>
          ) : stage?.proof ? (
            <Button disabled={blocked || expire} onClick={complete}>
              {kind === "email"
                ? "Confirm email change and sign out"
                : kind === "mobile"
                  ? "Confirm mobile change"
                  : kind === "link"
                    ? "Create Telegram link"
                    : "Confirm unlink"}
            </Button>
          ) : stage ? (
            <form
              key={stage.id + stage.serverTime}
              className="opening-form"
              onSubmit={(event) => {
                event.preventDefault();
                const input = event.currentTarget.elements.code;
                const code = input.value;
                input.value = "";
                if (!codeSchema(stage.length).safeParse({ code }).success)
                  return setIssue("Enter all " + stage.length + " digits.");
                void challenge("verify", code);
              }}
            >
              <Field
                label={
                  stage.purpose === "CUSTOMER_EMAIL_CHANGE_NEW"
                    ? "Code from new email"
                    : "Code from current email"
                }
                help={"Enter the " + stage.length + " digits in your email."}
              >
                <Input
                  inputMode="numeric"
                  name="code"
                  autoComplete="one-time-code"
                  required
                  maxLength={stage.length}
                />
              </Field>
              <Button type="submit" disabled={blocked || expire}>
                Verify code
              </Button>
              <Button
                type="button"
                variant="secondary"
                disabled={blocked || live(stage.wait, clock) || expire}
                onClick={() => challenge("resend")}
              >
                Resend code
              </Button>
            </form>
          ) : (
            <>
              <Button disabled={blocked} onClick={() => challenge("start")}>
                {affected
                  ? "Consent to deletion and send code"
                  : "Send verification code"}
              </Button>
              {!telegramAction && (
                <Button
                  variant="secondary"
                  disabled={blocked}
                  onClick={() => {
                    reset();
                    setTarget(null);
                    setIssue("");
                  }}
                >
                  Edit {kind === "email" ? "email" : "number"}
                </Button>
              )}
            </>
          )}
        </>
      )}
      {busy && <p role="status">Checking with the bank…</p>}
      {cooling && <p role="status">Wait before trying again.</p>}
      {notice && <p role="status">{notice}</p>}
      {issue && <p role="alert">{issue}</p>}
      {view.unknown && (
        <p role="alert">
          The result is unconfirmed. Close this window to check your current
          records.
        </p>
      )}
    </div>
  );
}
export function IdentityChange({ kind, data }) {
  const { self, view } = useOperation(kind);
  const [open, setOpen] = useState(false);
  const [locked, setLocked] = useState(false);
  const title = titles[kind];
  const telegramAction = kind === "link" || kind === "unlink";
  const close = () => {
    setOpen(false);
    self.endChange(kind);
  };
  useLayoutEffect(
    () => () => {
      self.endChange(kind);
    },
    [self, kind],
  );
  return (
    <>
      <Result kind={kind}>
        <CheckCurrent kind={kind} read={self.avatar.refresh} />
      </Result>
      {view.receipt && kind === "mobile" && (
        <p>
          {view.receipt.deletedScheduledPaymentCount} scheduled payments
          deleted.{" "}
          {view.refreshed &&
            (view.receipt.accountId
              ? "Default UPI mapped to your account."
              : "Default UPI reserved.")}
        </p>
      )}
      {telegramAction && (
        <Result kind={kind === "link" ? "unlink" : "link"}>
          <CheckCurrent
            kind={kind === "link" ? "unlink" : "link"}
            read={self.avatar.refresh}
          />
        </Result>
      )}
      {!view.unknown && (
        <Button
          variant="secondary"
          disabled={view.busy}
          onClick={() => {
            if (!self.beginChange(kind)) {
              setLocked(true);
              return;
            }
            self.clear(kind);

            setOpen(true);
            setLocked(false);
          }}
        >
          {title}
        </Button>
      )}
      {locked && (
        <p role="alert">Check your previous change before continuing.</p>
      )}
      <Overlay
        title={title}
        description="Review your details and confirm each step."
        open={open}
        onOpenChange={(next) => {
          if (!next) close();
        }}
        busy={view.busy}
      >
        {open && <IndependentChange kind={kind} data={data} close={close} />}
      </Overlay>
    </>
  );
}
