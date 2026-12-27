import { useRef, useLayoutEffect } from "react";
import { Link, useNavigate } from "react-router";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { payPath } from "@/shared/navigation/customer-paths";
import { Button } from "@/shared/ui/button";
import { Field, Input } from "@/shared/ui/form";
import { Overlay } from "@/shared/ui/overlay";
import { StatusBadge } from "@/shared/ui/feedback";
import { useRetryReady } from "@/shared/http/use-retry-ready";
import { formatBankDate } from "@/shared/format";
import { useCustomer } from "./workspace-context";
import { nicknameInput } from "./payment-contract";
import {
  Recipient,
  RecipientFields,
  Step,
  EmailCode,
  Notice,
} from "./payment-fields";
import { usePaymentView } from "./use-payment-view";
import { BeneficiaryList } from "./beneficiary-list";

function Rename({ item, save, disabled }) {
  const form = useForm({
    resolver: zodResolver(nicknameInput),
    defaultValues: { nickname: item.nickname ?? "" },
  });
  return (
    <form
      className="payment-form"
      onSubmit={form.handleSubmit(save)}
      noValidate
    >
      <Field
        label="Nickname"
        help="A display label for your saved recipient. The account holder’s name stays the same."
        error={form.formState.errors.nickname?.message}
      >
        <Input
          {...form.register("nickname")}
          autoComplete="off"
          readOnly={disabled}
        />
      </Field>
      <div className="customer-actions">
        <Button type="submit" disabled={disabled}>
          Save nickname
        </Button>
        {item.nickname && (
          <Button
            variant="secondary"
            onClick={() => save()}
            disabled={disabled}
          >
            Clear nickname
          </Button>
        )}
      </div>
    </form>
  );
}

function Detail({ view, actions, close, focus, disabled }) {
  const { stage, item } = view;
  const busy = stage === "saving";
  const removing = stage === "delete" || (busy && view.action === "delete");
  return (
    <Overlay
      open
      onOpenChange={(next) => {
        if (!next) close();
      }}
      busy={busy}
      onCloseAutoFocus={focus}
      title={
        removing
          ? "Remove beneficiary?"
          : stage === "rename" || busy
            ? "Edit nickname"
            : "Beneficiary details"
      }
      description={
        removing
          ? "This removes the saved relationship. The recipient’s account and your financial history remain intact."
          : "Check the bank’s current account details."
      }
    >
      <Recipient recipient={{ ...item.recipient, nickname: item.nickname }} />
      <StatusBadge status={item.status} />
      <p>Usable from {formatBankDate(item.usableAt, { seconds: true })} IST</p>
      <Notice view={view} />
      {(stage === "rename" || (busy && !removing)) && (
        <Rename item={item} save={actions.save} disabled={disabled || busy} />
      )}
      {removing && (
        <div className="dialog-actions">
          <Button variant="secondary" disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            disabled={disabled || busy}
            onClick={() => actions.save()}
          >
            Remove beneficiary
          </Button>
        </div>
      )}
    </Overlay>
  );
}

export function BeneficiariesPage() {
  const { payments } = useCustomer();
  const actions = payments.beneficiaries;
  const { view } = usePaymentView(actions);
  const { stage, recipient, item } = view;
  const ready = useRetryReady(view.retryAt);
  const busy = ["verifying", "verifyingOtp", "saving", "reading"].includes(
    stage,
  );
  const navigate = useNavigate();
  const trigger = useRef(null);
  const heading = useRef(null);
  const close = () => actions.start("list");
  const focus = (event) => {
    event.preventDefault();
    const control = trigger.current;
    (control?.isConnected && !control.disabled
      ? control
      : heading.current
    )?.focus();
  };
  useLayoutEffect(() => {
    if (stage === "list" && document.activeElement === document.body)
      heading.current?.focus({ preventScroll: true });
  }, [stage]);
  const open = (row, action) => {
    trigger.current = document.activeElement;
    if (action === "pay") {
      payments.select(row);
      navigate(payPath);
    } else void actions.open(row, action);
  };
  const adding =
    ["add", "verifying", "otp", "verifyingOtp", "confirmed"].includes(stage) ||
    (stage === "saving" && recipient);
  return (
    <div className="customer-page opening-page">
      <header className="customer-page-header">
        <h1 ref={heading} tabIndex={-1}>
          Beneficiaries
        </h1>
        <Button asChild variant="secondary">
          <Link to={payPath}>Pay &amp; transfer</Link>
        </Button>
      </header>
      {adding ? (
        <Step
          title={
            recipient
              ? stage === "confirmed"
                ? "Confirm beneficiary"
                : "Verify email code"
              : "Add beneficiary"
          }
        >
          <Notice view={view} />
          {recipient ? (
            <>
              <Recipient recipient={recipient} />
              {stage === "confirmed" ? (
                <>
                  <p>
                    Email verified. The bank will confirm when you can pay this
                    beneficiary.
                  </p>
                  <Button disabled={!ready} onClick={() => actions.save()}>
                    Confirm and add beneficiary
                  </Button>
                </>
              ) : stage === "saving" ? (
                <p role="status">Adding beneficiary…</p>
              ) : (
                <EmailCode
                  view={view}
                  submit={actions.verifyCode}
                  disabled={busy || !ready}
                />
              )}
              {stage !== "saving" && (
                <Button variant="secondary" onClick={close}>
                  Cancel
                </Button>
              )}
            </>
          ) : (
            <RecipientFields
              adding
              method="ACCOUNT_IFSC"
              submit={actions.verify}
              disabled={!ready}
              busy={busy}
              cancel={close}
            />
          )}
        </Step>
      ) : (
        <section className="customer-panel payment-flow">
          {stage === "list" && <Notice view={view} />}
          {view.notice && (
            <div role="status">
              <strong>{view.notice}</strong>
              {item?.status === "COOLING" && (
                <p>
                  Cooling until{" "}
                  {formatBankDate(item.usableAt, { seconds: true })} IST.
                </p>
              )}
            </div>
          )}
          {view.refreshFailed && (
            <p role="alert">
              The list could not be refreshed. Check again for current details.
            </p>
          )}
          {busy && (
            <p role="status">
              {stage === "saving"
                ? "Saving changes…"
                : "Checking beneficiary details…"}
            </p>
          )}
          <Button
            disabled={busy || view.uncertain}
            onClick={() => actions.start("add")}
          >
            Add beneficiary
          </Button>
          <BeneficiaryList
            key={view.notice ?? (view.uncertain ? "check" : "list")}
            open={open}
            disabled={
              busy ||
              view.uncertain ||
              ["details", "delete", "rename"].includes(stage)
            }
            checked={view.uncertain ? actions.checked : null}
          />
          {item &&
            ["details", "rename", "delete", "saving"].includes(stage) && (
              <Detail {...{ view, actions, close, focus }} disabled={!ready} />
            )}
        </section>
      )}
    </div>
  );
}
