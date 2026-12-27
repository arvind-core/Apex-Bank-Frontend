import {
  historyPath,
  transactionPath,
} from "@/shared/navigation/customer-paths";
import { useState, useSyncExternalStore } from "react";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Link } from "react-router";
import {
  ArrowLeftRight,
  Landmark,
  Smartphone,
  AtSign,
  Copy,
} from "lucide-react";
import { z } from "zod";
import {
  accountsPath,
  beneficiariesPath,
  moneyRequestsPath,
  scheduledPaymentsPath,
  upiPagePath,
} from "@/shared/navigation/customer-paths";
import { needsPin, moneyRequests } from "@/shared/http/payment-paths";
import { validUpiPin } from "@/shared/http/upi-paths";
import { useRetryReady } from "@/shared/http/use-retry-ready";
import { useClock } from "@/shared/verification/clock";
import { formatBankDate, formatInr } from "@/shared/format";
import { Button } from "@/shared/ui/button";
import { Field, Input } from "@/shared/ui/form";
import { StatusBadge } from "@/shared/ui/feedback";
import { useCustomer } from "./workspace-context";
import { useCustomerAccountsInfiniteQuery } from "./queries";
import { ReadButton, ReadFailure, Refresh } from "./read-state";
import { upiAccountLabel } from "./labels";
import { Money, Visibility } from "./account-presentation";
import { recipientSchemas, paymentInput } from "./payment-contract";
import { awaitingResend } from "./upi-pin-operation";
import { BeneficiaryList } from "./beneficiary-list";
import {
  EmailCode,
  Notice,
  Recipient,
  RecipientFields,
  Step,
} from "./payment-fields";
import { usePaymentView } from "./use-payment-view";

const methods = {
  ACCOUNT_IFSC: ["Account + IFSC", Landmark],
  UPI: ["UPI ID", AtSign],
  PHONE: ["Mobile number", Smartphone],
  OWN_ACCOUNT: ["Own accounts", ArrowLeftRight],
};
const time = (value) => formatBankDate(value, { seconds: true }) + " IST";
function AccountSelect({ form, accounts, destination, disabled, exclude }) {
  const field = destination ? "destinationAccountId" : "sourceAccountId";
  const selected = useWatch({ control: form.control, name: field });
  const eligible = accounts.filter((account) => account.accountId !== exclude);
  const missing =
    selected &&
    !disabled &&
    !eligible.some((account) => account.accountId === selected);
  return (
    <Field
      label={destination ? "Destination account" : "Source account"}
      error={
        missing
          ? "This account is no longer available. Choose another account."
          : form.formState.errors[field]?.message
      }
    >
      <select
        className="input"
        {...form.register(field)}
        disabled={disabled}
        value={missing ? "" : (selected ?? "")}
      >
        <option value="">Select an account</option>
        {eligible.map((account) => (
          <option key={account.accountId} value={account.accountId}>
            {upiAccountLabel(account)}
          </option>
        ))}
      </select>
    </Field>
  );
}

function AccountOptions({ query, accounts, own }) {
  const refresh = () => query.refetch({ refetchCachedPages: true });
  return (
    <>
      <div className="customer-actions">
        <Refresh
          query={{ ...query, refetch: refresh }}
          label="Refresh accounts"
        />
        {query.hasNextPage && (
          <ReadButton
            busy={query.isFetching}
            retryAt={query.error?.retryAt}
            onClick={query.fetchNextPage}
          >
            Load more accounts
          </ReadButton>
        )}
      </div>
      {query.isFetching && <p role="status">Checking accounts…</p>}
      {query.error && (
        <ReadFailure
          error={query.error}
          busy={query.isFetching}
          retry={refresh}
        />
      )}
      {!query.error && !query.isFetching && accounts.length < (own ? 2 : 1) && (
        <p>
          {query.hasNextPage
            ? "Load more accounts to check for eligible accounts."
            : own
              ? "You need two active accounts to transfer between your accounts."
              : "No active source account is available."}{" "}
          <Link className="text-link" to={accountsPath}>
            Accounts
          </Link>
        </p>
      )}
    </>
  );
}

function OwnRecipient({ payments, query, accounts, busy, back }) {
  const form = useForm({ resolver: zodResolver(recipientSchemas.OWN_ACCOUNT) });
  return (
    <form
      className="payment-form"
      onSubmit={form.handleSubmit((values) => {
        if (
          !busy &&
          !query.isFetching &&
          !query.error &&
          accounts.some(
            (account) => account.accountId === values.destinationAccountId,
          )
        )
          void payments.verify(values);
      })}
    >
      <AccountOptions {...{ query, accounts }} own />
      <AccountSelect
        {...{ form, accounts }}
        destination
        disabled={busy || query.isFetching || !!query.error}
      />
      <div className="customer-actions">
        <Button
          type="submit"
          disabled={
            busy || accounts.length < 2 || query.isFetching || !!query.error
          }
        >
          Verify recipient
        </Button>
        <Button variant="secondary" onClick={back}>
          Back
        </Button>
      </div>
    </form>
  );
}

function Draft({ view, payments, query, accounts, back, ready }) {
  const { method, stage } = view;
  const busy = stage === "verifying";
  const [saved, setSaved] = useState(false);
  return (
    <Step title={methods[method][0]}>
      <Notice view={view} />
      {busy && <p role="status">Verifying recipient…</p>}
      {method === "ACCOUNT_IFSC" && (
        <div className="customer-actions">
          <Button
            variant={saved ? "secondary" : "primary"}
            aria-pressed={!saved}
            onClick={() => setSaved(false)}
            disabled={busy}
          >
            Enter account details
          </Button>
          <Button
            variant={saved ? "primary" : "secondary"}
            aria-pressed={saved}
            onClick={() => setSaved(true)}
            disabled={busy}
          >
            Saved beneficiaries
          </Button>
        </div>
      )}
      {saved ? (
        <>
          <BeneficiaryList
            disabled={busy}
            choose={(item) =>
              payments.verify({ beneficiaryId: item.beneficiaryId }, item)
            }
          />
          <Button variant="secondary" onClick={back}>
            Back
          </Button>
        </>
      ) : method === "OWN_ACCOUNT" ? (
        <OwnRecipient {...{ payments, query, accounts, busy, back }} />
      ) : (
        <RecipientFields
          {...{ method, busy }}
          submit={(values) => payments.verify(values)}
          disabled={!ready}
          cancel={back}
        />
      )}
      {needsPin(method) && (
        <Link className="text-link" to={upiPagePath}>
          Manage UPI / set PIN
        </Link>
      )}
    </Step>
  );
}

function Amount({ view, payments, query, accounts, back, ready }) {
  const form = useForm({
    resolver: zodResolver(paymentInput),
    defaultValues: { amount: "", remark: "", sourceAccountId: "" },
  });
  const source = useWatch({ control: form.control, name: "sourceAccountId" });
  const account = accounts.find((item) => item.accountId === source);
  const busy = view.stage === "quoting";
  const disabled = busy || query.isFetching || !!query.error;
  const errors = form.formState.errors;
  return (
    <Step title="Amount and source account">
      <Notice view={view} />
      <Recipient recipient={view.recipient} photo={view.photo} />
      <form
        aria-busy={busy}
        className="payment-form"
        noValidate
        onSubmit={form.handleSubmit((values) => {
          if (!disabled && account) void payments.quote(values);
        })}
      >
        <AccountOptions {...{ query, accounts }} />
        <AccountSelect
          {...{ form, accounts, disabled }}
          exclude={view.recipient.destinationAccountId}
        />
        {account && (
          <div className="customer-line">
            <span>
              Balance <Money value={account.balance} />
            </span>
            <Visibility />
          </div>
        )}
        <Field label="Amount (₹)" error={errors.amount?.message}>
          <Input
            inputMode="decimal"
            autoComplete="off"
            readOnly={busy}
            {...form.register("amount")}
          />
        </Field>
        <Field label="Remark (optional)" error={errors.remark?.message}>
          <Input
            readOnly={busy}
            autoComplete="off"
            {...form.register("remark")}
          />
        </Field>
        <div className="customer-actions">
          <Button
            type="submit"
            disabled={
              disabled ||
              !ready ||
              !accounts.length ||
              Boolean(source && !account)
            }
          >
            {busy ? "Checking fee…" : "Review payment"}
          </Button>
          <Button variant="secondary" onClick={back}>
            Change recipient
          </Button>
        </div>
      </form>
    </Step>
  );
}

function Summary({ view }) {
  const { method, quote, receipt, source, recipient } = view;
  return (
    <>
      <Recipient recipient={recipient} photo={view.photo} />
      <dl className="customer-facts">
        <dt>From</dt>
        <dd>{upiAccountLabel(source)}</dd>
        <dt>Method</dt>
        <dd>{receipt ? receipt.transferMethod : methods[method][0]}</dd>
        <dt>Amount</dt>
        <dd>{formatInr(receipt?.amount ?? quote.principal)}</dd>
        <dt>Fee</dt>
        <dd>{formatInr(receipt?.fees ?? quote.fee)}</dd>
        {quote && (
          <>
            <dt>Total debit</dt>
            <dd>{formatInr(quote.totalDebit)}</dd>
          </>
        )}
        {view.remark || receipt?.remark ? (
          <>
            <dt>Remark</dt>
            <dd>{view.remark ?? receipt.remark}</dd>
          </>
        ) : null}
        {quote && (
          <>
            <dt>Quote valid until</dt>
            <dd>{time(quote.expiresAt)}</dd>
          </>
        )}
        {receipt && (
          <>
            <dt>Transaction time</dt>
            <dd>{time(receipt.transactionAt)}</dd>
          </>
        )}
      </dl>
    </>
  );
}

function Submit({ view, payments, disabled }) {
  const pin = needsPin(view.method);
  const form = useForm({
    resolver: zodResolver(
      z.object({
        upiPin: z.string().refine(validUpiPin, "Enter your six-digit UPI PIN."),
      }),
    ),
    defaultValues: { upiPin: "" },
  });
  const label =
    view.stage === "unknown"
      ? "Check/retry same payment"
      : view.stage === "otp"
        ? "Request email code again"
        : "Confirm payment";
  return (
    <form
      className="payment-form"
      noValidate
      onSubmit={
        pin
          ? form.handleSubmit(({ upiPin }) => {
              form.reset();
              void payments.submit(upiPin);
            })
          : (event) => {
              event.preventDefault();
              void payments.submit();
            }
      }
    >
      {pin && (
        <>
          <Field
            label="Current UPI PIN"
            error={form.formState.errors.upiPin?.message}
          >
            <Input
              type="password"
              inputMode="numeric"
              autoComplete="off"
              {...form.register("upiPin")}
            />
          </Field>
          <Link className="text-link" to={upiPagePath}>
            Manage UPI / set PIN
          </Link>
        </>
      )}
      <Button type="submit" disabled={disabled}>
        {label}
      </Button>
    </form>
  );
}

function Review({ view, payments, back, ready }) {
  const { stage, challenge } = view;
  const resend = challenge?.resend;
  const now = useClock(resend?.mono, resend?.wall, 1000);
  const pending = stage === "otp" || stage === "verifyingOtp";
  const unknown = stage === "unknown";
  const sending = stage === "submitting";
  const title = unknown
    ? "Payment unconfirmed"
    : pending
      ? "Verify email code"
      : stage === "confirmed"
        ? "Email verified"
        : sending
          ? "Submitting payment"
          : "Review payment";
  return (
    <Step title={title}>
      <Notice view={view} />
      {unknown && (
        <Link className="customer-link" to={historyPath}>
          Check transaction history
        </Link>
      )}
      {unknown && (
        <p role="status">
          Check your bank transaction records and balance or contact support
          before attempting another payment. Signing out or reloading clears
          this session’s retry.
        </p>
      )}
      {view.quote && <Summary view={view} />}
      {sending && (
        <p role="status" aria-busy="true">
          Waiting for the bank’s response…
        </p>
      )}
      {pending && (
        <EmailCode
          view={view}
          submit={payments.verifyCode}
          disabled={!ready || stage === "verifyingOtp"}
        />
      )}
      {stage === "otp" && awaitingResend(resend, now) && (
        <p className="muted">
          You can request another code after{" "}
          {time(new Date(resend.expiry).toISOString())}.
        </p>
      )}
      {stage === "confirmed" && (
        <p>
          Confirm the reviewed payment by{" "}
          {time(new Date(challenge.end.expiry).toISOString())}.
        </p>
      )}
      {!sending &&
        stage !== "verifyingOtp" &&
        (!unknown || view.recoverable) &&
        (!pending || !awaitingResend(resend, now)) && (
          <Submit key={stage} {...{ view, payments }} disabled={!ready} />
        )}
      {!sending && !unknown && (
        <Button variant="secondary" onClick={back}>
          Start again
        </Button>
      )}
    </Step>
  );
}

function Receipt({ view, back }) {
  const { receipt } = view;
  const [copied, setCopied] = useState("");
  return (
    <Step
      title={
        receipt.status === "SUCCESS" ? "Payment successful" : "Payment failed"
      }
    >
      <StatusBadge status={receipt.status} />
      {receipt.failureReason && (
        <p>Insufficient funds. The bank recorded a failed payment.</p>
      )}
      <Summary view={view} />
      <div className="customer-line">
        <strong>{receipt.transactionReference}</strong>
        <Button
          variant="secondary"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(receipt.transactionReference);
              setCopied("Reference copied.");
            } catch {
              setCopied("Copy unavailable. Select the reference to copy it.");
            }
          }}
        >
          <Copy size={16} aria-hidden="true" />
          Copy reference
        </Button>
      </div>
      <p role="status">{copied}</p>
      <Link
        className="customer-link"
        to={transactionPath(receipt.transactionReference) ?? historyPath}
      >
        {transactionPath(receipt.transactionReference)
          ? "View transaction details"
          : "View transaction history"}
      </Link>
      {view.warning && (
        <p role="alert">
          Some account information could not be refreshed. Check your accounts
          for current balances.
        </p>
      )}
      <Button onClick={back}>Make another payment</Button>
    </Step>
  );
}

export function PayPage() {
  const { payments, userId } = useCustomer();
  const { view, token } = usePaymentView(payments);
  const instructions = payments.instructions;
  const other = useSyncExternalStore(instructions.subscribe, instructions.get);
  const { stage, method } = view;
  const ready = useRetryReady(view.retryAt);
  const choose = (next) => payments.choose(next, token);
  const back = () => choose(null);
  const needsAccounts =
    (method === "OWN_ACCOUNT" && ["draft", "verifying"].includes(stage)) ||
    ["verified", "quoting"].includes(stage);
  const query = useCustomerAccountsInfiniteQuery(
    { userId, status: "ACTIVE", payment: true },
    { skip: !needsAccounts, refetchOnMountOrArgChange: true },
  );
  const accounts = query.error
    ? []
    : (query.currentData?.pages.flatMap((page) => page.items) ?? []);
  const unique =
    new Set(accounts.map((account) => account.accountId)).size ===
    accounts.length;
  const selectionQuery = unique
    ? query
    : {
        ...query,
        error: {
          status: "INVALID_RESPONSE",
          message:
            "Account records changed. Refresh accounts before continuing.",
        },
      };
  const props = {
    view,
    payments,
    back,
    ready,
    query: selectionQuery,
    accounts: unique ? accounts : [],
  };
  return (
    <div className="customer-page opening-page">
      <header className="customer-page-header">
        <h1>Pay &amp; transfer</h1>
        <div className="customer-actions">
          <Button asChild variant="secondary">
            <Link to={moneyRequestsPath}>Money requests</Link>
          </Button>
          <Button asChild variant="secondary">
            <Link to={scheduledPaymentsPath}>Scheduled payments</Link>
          </Button>
          <Button asChild variant="secondary">
            <Link to={beneficiariesPath}>Manage beneficiaries</Link>
          </Button>
        </div>
      </header>
      {instructions.locked() ? (
        <Step title="Check your previous instruction">
          <p>Open the original instruction before starting a new payment.</p>
          <Link
            className="text-link"
            to={
              other.base === moneyRequests
                ? moneyRequestsPath
                : scheduledPaymentsPath
            }
          >
            Return to{" "}
            {other.base === moneyRequests
              ? "money requests"
              : "scheduled payments"}
          </Link>
        </Step>
      ) : stage === "receipt" ? (
        <Receipt {...props} />
      ) : ["draft", "verifying", "expired", "rejected"].includes(stage) ? (
        method ? (
          <Draft {...props} />
        ) : (
          <Step title="Choose a payment method">
            <Notice view={view} />
            <div className="payment-methods">
              {Object.entries(methods).map(([key, [label, Icon]]) => (
                <Button
                  key={key}
                  variant="secondary"
                  onClick={() => choose(key)}
                >
                  <Icon size={20} aria-hidden="true" />
                  {label}
                </Button>
              ))}
            </div>
            <p className="muted">
              If a previous payment was interrupted, check your bank records
              before paying again.
            </p>
            <div className="customer-actions">
              <Link className="text-link" to={accountsPath}>
                Accounts
              </Link>
              <Link className="text-link" to={upiPagePath}>
                Manage UPI / set PIN
              </Link>
            </div>
          </Step>
        )
      ) : ["verified", "quoting"].includes(stage) ? (
        <Amount {...props} />
      ) : (
        <Review {...props} />
      )}
    </div>
  );
}
