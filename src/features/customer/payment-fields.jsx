import { useLayoutEffect, useRef } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Button } from "@/shared/ui/button";
import { Field, Input } from "@/shared/ui/form";
import { useRetryReady } from "@/shared/http/use-retry-ready";
import { codeSchema } from "@/shared/verification/email-code";
import { formatBankDate } from "@/shared/format";
import { recipientSchemas } from "./payment-contract";
import { UserRound } from "lucide-react";

export function Step({ title, children }) {
  const heading = useRef(null);
  useLayoutEffect(() => {
    if (
      document.activeElement === document.body ||
      document.activeElement?.closest(".payment-flow")
    )
      heading.current?.focus({ preventScroll: true });
  }, [title]);
  return (
    <section className="customer-panel payment-flow">
      <h2 ref={heading} tabIndex={-1}>
        {title}
      </h2>
      {children}
    </section>
  );
}

export function Notice({ view }) {
  const ready = useRetryReady(view.retryAt);
  return (
    <>
      {view.error && (
        <p role="alert" className="feedback-error">
          {view.error}
        </p>
      )}
      {!ready && (
        <p role="status">
          Try again after{" "}
          {formatBankDate(new Date(view.retryAt).toISOString(), {
            seconds: true,
          })}{" "}
          IST.
        </p>
      )}
    </>
  );
}

export function RecipientFields({
  method,
  submit,
  busy,
  disabled,
  cancel,
  adding,
  payer,
}) {
  const form = useForm({ resolver: zodResolver(recipientSchemas[method]) });
  const errors = form.formState.errors;
  const fields = {
    ACCOUNT_IFSC: [
      ["accountNumber", "Account number", "numeric"],
      ["ifsc", "IFSC", "text"],
    ],
    UPI: [["upiAddress", "UPI ID", "email"]],
    PHONE: [["phoneNumber", "Mobile number", "numeric"]],
  }[method];
  return (
    <form
      aria-busy={busy}
      className="payment-form"
      noValidate
      onSubmit={form.handleSubmit((values) => {
        if (!busy && !disabled) void submit(values);
      })}
    >
      {fields.map(([name, label, inputMode]) => (
        <Field key={name} label={label} error={errors[name]?.message}>
          <Input
            {...form.register(name)}
            inputMode={inputMode}
            autoCapitalize="none"
            autoComplete="off"
            spellCheck={false}
            readOnly={busy}
          />
        </Field>
      ))}
      <div className="customer-actions">
        <Button type="submit" disabled={busy || disabled}>
          {payer
            ? "Verify payer"
            : adding
              ? "Verify recipient and send code"
              : "Verify recipient"}
        </Button>
        <Button variant="secondary" onClick={cancel}>
          {busy ? "Cancel verification" : "Back"}
        </Button>
      </div>
    </form>
  );
}

export function Recipient({ recipient, photo }) {
  const {
    accountHolderName,
    phoneNumber,
    upiAddress,
    accountNumber,
    ifsc,
    maskedAccountNumber,
    nickname,
  } = recipient;
  return (
    <div className="payment-recipient">
      {photo ? (
        <img src={photo} width="48" height="48" alt="" />
      ) : (
        phoneNumber && <UserRound aria-hidden="true" size={26} />
      )}
      <div>
        {accountHolderName && <strong>{accountHolderName}</strong>}
        {nickname && <p className="muted">Nickname {nickname}</p>}
        <p>
          {phoneNumber || upiAddress || accountNumber || maskedAccountNumber}
        </p>
        {ifsc && !maskedAccountNumber && <p>IFSC {ifsc}</p>}
      </div>
    </div>
  );
}

export function EmailCode({ view, submit, disabled }) {
  const { codeLength, end } = view.challenge;
  const form = useForm({
    resolver: zodResolver(codeSchema(codeLength)),
    defaultValues: { code: "" },
  });
  return (
    <form
      className="payment-form"
      noValidate
      onSubmit={form.handleSubmit(({ code }) => {
        form.reset();
        void submit(code);
      })}
    >
      <p>
        Enter the {codeLength}-digit code sent to your registered email. It
        expires at{" "}
        {formatBankDate(new Date(end.expiry).toISOString(), { seconds: true })}{" "}
        IST.
      </p>
      <Field
        label="Email verification code"
        error={form.formState.errors.code?.message}
      >
        <Input
          {...form.register("code")}
          type="password"
          inputMode="numeric"
          autoComplete="off"
          readOnly={disabled}
        />
      </Field>
      <Button type="submit" disabled={disabled}>
        Verify email code
      </Button>
    </form>
  );
}
