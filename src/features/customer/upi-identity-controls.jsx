import { zodResolver } from "@hookform/resolvers/zod";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { validUpiPrefix } from "@/shared/http/upi-paths";
import { Button } from "@/shared/ui/button";
import { Field } from "@/shared/ui/form";
import { Overlay } from "@/shared/ui/overlay";
import { Mask } from "./account-presentation";
import { accountLabel, upiAccountLabel } from "./labels";
import { isTransient } from "./queries";
import { customPrimary, prefixSchema } from "./upi-contract";

const reviewContent = {
  create: {
    title: "Review custom UPI",
    confirm: "Create custom UPI",
    description: "Review the lowercase prefix and its destination account.",
  },
  primary: {
    title: "Review custom primary UPI",
    confirm: "Set as custom primary",
    description: "This selects the primary custom address for this account.",
  },
  map: {
    title: "Review default phone UPI",
    confirm: "Change default destination",
    description: "Phone payments will route to the selected active account.",
  },
  delete: {
    title: "Remove custom UPI",
    confirm: "Remove custom UPI",
    description:
      "Removal is permanent and the address may be reused. Finalized transaction history stays available.",
  },
  schedule: {
    title: "Confirm scheduled payment removal",
    confirm: "Remove UPI and affected schedules",
    description:
      "The bank will recheck and remove affected outgoing schedules. Incoming schedules from other senders stay with their owners and may fail later.",
  },
};
export function AccountName({ account }) {
  return (
    <span>
      {accountLabel(account.accountType)}{" "}
      <Mask value={account.maskedAccountNumber} /> · {account.branch.name}
    </span>
  );
}

export function CopyAddress({ address, lastKnown, focusFallback }) {
  const [notice, setNotice] = useState("");
  const control = useRef(null);
  useLayoutEffect(() => {
    const element = control.current;
    return () => {
      if (document.activeElement !== element) return;
      queueMicrotask(() => {
        if (
          (!element.isConnected || element.disabled) &&
          (document.activeElement === document.body ||
            document.activeElement === element)
        )
          focusFallback?.();
      });
    };
  }, [focusFallback, lastKnown]);
  return (
    <div className="upi-address">
      {lastKnown && <span className="muted">Last known UPI address</span>}
      <span>{address}</span>
      <Button
        ref={control}
        variant="secondary"
        aria-label={"Copy UPI address " + address}
        disabled={lastKnown}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(address);
            setNotice("UPI address copied.");
          } catch {
            setNotice(
              "Could not copy the UPI address. Select the address to copy it.",
            );
          }
        }}
      >
        Copy address
      </Button>
      {!lastKnown && (
        <span className="muted" role="status">
          {notice}
        </span>
      )}
    </div>
  );
}

function CreatePrefix({ prefix: initial, suffix, onReview, cancel }) {
  const form = useForm({
    resolver: zodResolver(prefixSchema),
    defaultValues: { prefix: initial ?? "" },
  });
  const prefix = useWatch({ control: form.control, name: "prefix" });
  const { setFocus } = form;
  useLayoutEffect(() => setFocus("prefix"), [setFocus]);
  return (
    <form
      className="upi-form"
      noValidate
      onSubmit={form.handleSubmit(({ prefix }) => onReview(prefix))}
    >
      <Field
        label="Custom UPI prefix"
        help={
          suffix
            ? "Example bank suffix @" + suffix
            : "The bank appends its suffix."
        }
        error={form.formState.errors.prefix?.message}
      >
        <textarea
          className="input upi-prefix-input"
          rows={1}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
          {...form.register("prefix")}
        />
      </Field>
      {validUpiPrefix(prefix) && (
        <p className="upi-wrap">
          Lowercase prefix <strong>{prefix.toLowerCase()}</strong>
        </p>
      )}
      <div className="dialog-actions">
        <Button variant="secondary" onClick={cancel}>
          Cancel
        </Button>
        <Button type="submit">Review custom UPI</Button>
      </div>
    </form>
  );
}

function ReviewDetails({ review, count }) {
  return (
    <dl className="customer-facts upi-review-facts">
      {review.kind === "map" ? (
        <>
          <dt>Default address</dt>
          <dd>{review.target.upiAddress}</dd>
          <dt>Current destination</dt>
          <dd>
            {review.oldAccount ? (
              <AccountName account={review.oldAccount} />
            ) : (
              "Reserved without a destination"
            )}
          </dd>
          <dt>New destination</dt>
          <dd>
            <AccountName account={review.account} />
          </dd>
        </>
      ) : (
        <>
          <dt>Account</dt>
          <dd>
            <AccountName account={review.account} />
          </dd>
          {review.kind === "primary" && (
            <>
              <dt>Current custom primary</dt>
              <dd>{review.previous?.upiAddress ?? "None selected"}</dd>
            </>
          )}
          <dt>
            {review.kind === "create" ? "Lowercase prefix" : "Selected address"}
          </dt>
          <dd>{review.prefix ?? review.target.upiAddress}</dd>
        </>
      )}
      {count && (
        <>
          <dt>Outgoing schedules observed by the bank</dt>
          <dd>{count}</dd>
        </>
      )}
    </dl>
  );
}

export function UpiReviewDialog({ actions, suffix, canSubmit }) {
  const { dialog, setDialog, close, submit, busy, restoreFocus } = actions;
  const cancel = useRef(null);
  const content =
    dialog &&
    reviewContent[dialog.mode === "schedule" ? "schedule" : dialog.review.kind];
  const prefix = dialog?.mode === "prefix";
  useLayoutEffect(() => {
    if (dialog?.mode === "schedule" || dialog?.mode === "review")
      cancel.current?.focus();
  }, [dialog?.mode]);
  return (
    <Overlay
      open={Boolean(dialog)}
      title={
        prefix ? "Choose a custom UPI prefix" : (content?.title ?? "Review UPI")
      }
      description={
        prefix ? upiAccountLabel(dialog.review.account) : content?.description
      }
      onOpenChange={(open) => {
        if (!open) close();
      }}
      onOpenAutoFocus={(event) => {
        if (cancel.current) {
          event.preventDefault();
          cancel.current.focus();
        }
      }}
      onCloseAutoFocus={restoreFocus}
    >
      {dialog &&
        (prefix ? (
          <CreatePrefix
            prefix={dialog.review.prefix}
            suffix={suffix}
            cancel={close}
            onReview={(prefix) =>
              setDialog({
                review: { ...dialog.review, prefix },
                mode: "review",
              })
            }
          />
        ) : (
          <>
            <ReviewDetails review={dialog.review} count={dialog.count} />
            {dialog.mode === "retry" && (
              <p>
                This retries the original request with the same prefix and
                request key.
              </p>
            )}
            {!canSubmit && !busy && (
              <p role="status">
                Check the latest bank records and review again if details
                changed.
              </p>
            )}
            {busy && (
              <p role="status">
                Checking bank records and waiting for the bank…
              </p>
            )}
            <div className="dialog-actions">
              <Button ref={cancel} variant="secondary" onClick={close}>
                Cancel
              </Button>
              {dialog.review.kind === "create" && dialog.mode === "review" && (
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() => setDialog({ ...dialog, mode: "prefix" })}
                >
                  Edit prefix
                </Button>
              )}
              <Button
                variant={
                  dialog.review.kind === "delete" ? "destructive" : "primary"
                }
                disabled={busy || !canSubmit}
                onClick={submit}
              >
                {content.confirm}
              </Button>
            </div>
          </>
        ))}
    </Overlay>
  );
}

export function AccountUpiGroup({
  account,
  accountIsFresh,
  id,
  items,
  actions,
  showAccount = true,
  identitiesFresh,
  deadlinePending,
}) {
  const name = useId();
  const rows =
    items?.filter((item) => item.type === "CUSTOM" && item.accountId === id) ??
    [];
  const status = actions.view.accountFailures.get(id);
  const current =
    accountIsFresh &&
    identitiesFresh &&
    !status &&
    account?.status !== "CLOSED";
  const canChange =
    current &&
    account?.status === "ACTIVE" &&
    !actions.blocked &&
    Boolean(items);
  const canRemove = current && Boolean(items && account) && !actions.blocked;
  const retry = account && actions.upi.retryFor(account);
  if (status && !isTransient(status))
    return (
      <p role="status">
        Account details unavailable. Eligibility could not be verified.
      </p>
    );
  return (
    <section className="upi-group" aria-labelledby={name}>
      {showAccount && (
        <h3 id={name}>
          {account ? (
            <AccountName account={account} />
          ) : (
            "Account details unavailable"
          )}
        </h3>
      )}
      {!showAccount && <h3 id={name}>Custom UPI IDs for this account</h3>}
      {deadlinePending ? (
        <p role="status">
          Account deadline reached. Waiting for current bank records.
        </p>
      ) : (
        (!accountIsFresh ||
          status ||
          (account?.status === "CLOSED" && rows.length > 0)) && (
          <p className="muted">
            Eligibility could not be verified. Check the latest account details.
          </p>
        )
      )}
      {items && (
        <p className="muted">
          {rows.length} custom UPI {rows.length === 1 ? "ID" : "IDs"}
        </p>
      )}
      {rows.length > 0 && (
        <ul className="upi-rows">
          {rows.map((item) => (
            <li key={item.upiId}>
              <CopyAddress
                address={item.upiAddress}
                lastKnown={!current}
                focusFallback={actions.focusFallback}
              />
              <div className="upi-row-status">
                {item.isPrimary && (
                  <span className="upi-primary">
                    {current ? "Custom primary" : "Last known custom primary"}
                  </span>
                )}
                <span>
                  {!current
                    ? "Eligibility could not be verified"
                    : account.status === "ACTIVE"
                      ? "Available for payments"
                      : "Unavailable for payments"}
                </span>
              </div>
              <div className="customer-actions">
                {!item.isPrimary && (
                  <Button
                    variant="secondary"
                    disabled={!canChange}
                    onClick={(event) =>
                      actions.open(event, {
                        kind: "primary",
                        account,
                        target: item,
                        previous: customPrimary(items, id),
                      })
                    }
                  >
                    Set custom primary
                  </Button>
                )}
                <Button
                  variant="secondary"
                  disabled={!canRemove}
                  onClick={(event) =>
                    actions.open(event, {
                      kind: "delete",
                      account,
                      target: item,
                    })
                  }
                >
                  Remove UPI
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {items && !rows.length && (
        <p>No custom UPI IDs are listed for this account.</p>
      )}
      {account?.status === "ACTIVE" && (
        <div className="customer-actions">
          {retry ? (
            <Button
              variant="secondary"
              disabled={!canChange}
              onClick={(event) => actions.open(event, retry, "retry")}
            >
              Review original creation retry
            </Button>
          ) : (
            <Button
              variant="secondary"
              disabled={!canChange || actions.view.recoverable}
              onClick={(event) =>
                actions.open(event, { kind: "create", account }, "prefix")
              }
            >
              Add custom UPI
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
