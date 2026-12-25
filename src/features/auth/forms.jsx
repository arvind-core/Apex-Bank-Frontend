import { useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Eye, EyeOff } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Field, Input } from "@/shared/ui/form";
import { monotonic } from "./challenge";
import { details } from "./fields";
import { useClock } from "@/shared/verification/clock";
import { codeSchema } from "./validation";

function PasswordInput({ label, ...props }) {
  const [visible, setVisible] = useState(false);
  const Icon = visible ? EyeOff : Eye;
  return (
    <div className="auth-password">
      <Input {...props} type={visible ? "text" : "password"} />
      <Button
        type="button"
        variant="ghost"
        className="icon-button"
        aria-label={`Show ${label.toLowerCase()}`}
        aria-pressed={visible}
        onClick={() => setVisible(!visible)}
      >
        <Icon aria-hidden="true" />
      </Button>
    </div>
  );
}

export function AuthForm({
  fields,
  schema,
  initial,
  errors = {},
  onSubmit,
  busy,
  disabled,
  label,
  children,
  length,
}) {
  const { register, handleSubmit, formState } = useForm({
    resolver: zodResolver(schema),
    defaultValues: initial,
  });
  return (
    <form
      className="auth-form"
      noValidate
      onSubmit={handleSubmit(onSubmit)}
      aria-busy={busy}
    >
      {fields.map((name) => {
        const [label, autoComplete, type = "text", inputMode] = details[name];
        const Control = type === "password" ? PasswordInput : Input;
        return (
          <Field
            key={name}
            label={label}
            error={formState.errors[name]?.message ?? errors[name]}
          >
            <Control
              {...register(name)}
              autoComplete={autoComplete}
              type={type}
              inputMode={inputMode}
              readOnly={busy}
              {...(type === "password" && { label })}
              {...(name === "code" &&
                length && {
                  className: "auth-digits",
                  style: { "--digits": length },
                })}
            />
          </Field>
        );
      })}
      {children}
      <Button type="submit" disabled={busy || disabled}>
        {busy ? "Please wait…" : label}
      </Button>
    </form>
  );
}

export function CodeForm({
  challenge,
  onVerify,
  onResend,
  busy,
  blocked,
  retryAt,
  rotation,
}) {
  const clock = useClock(
    Math.max(challenge.expires ?? 0, challenge.resend ?? 0),
    retryAt,
  );
  const expired =
    blocked || (challenge.expires != null && clock.mono >= challenge.expires);
  const rateLimited = retryAt > clock.wall;
  const cooldown = Math.max(
    0,
    Math.ceil(((challenge.resend ?? clock.mono) - clock.mono) / 1000),
  );
  return (
    <>
      <p>
        Enter the code from your email. If it hasn’t arrived, check your spam
        folder.
      </p>
      {expired && (
        <p role="status">
          This code is no longer usable. Start again to continue.
        </p>
      )}
      <AuthForm
        key={rotation}
        fields={["code"]}
        schema={codeSchema(challenge.length)}
        onSubmit={({ code }) => {
          if (
            !blocked &&
            !rateLimited &&
            (challenge.expires == null || monotonic() < challenge.expires)
          )
            return onVerify(code);
        }}
        busy={busy}
        disabled={expired || rateLimited}
        label="Verify code"
        length={challenge.length}
      />
      <div className="auth-resend">
        <Button
          type="button"
          variant="secondary"
          disabled={busy || expired || cooldown > 0 || rateLimited}
          onClick={() => {
            if (
              !blocked &&
              !rateLimited &&
              monotonic() >= (challenge.resend ?? 0) &&
              monotonic() < (challenge.expires ?? Infinity)
            )
              void onResend();
          }}
        >
          Request another code
        </Button>
        {!expired && cooldown > 0 && (
          <span aria-hidden="true">Available in {cooldown}s</span>
        )}
      </div>
    </>
  );
}

export function FlowHeading({ children }) {
  const heading = useRef(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [children]);
  return (
    <h2 ref={heading} tabIndex={-1}>
      {children}
    </h2>
  );
}

export function FlowError({ message }) {
  const summary = useRef(null);
  useEffect(() => {
    if (message) summary.current?.focus({ preventScroll: true });
  }, [message]);
  return (
    message && (
      <p ref={summary} role="alert" tabIndex={-1} className="auth-error">
        {message}
      </p>
    )
  );
}
