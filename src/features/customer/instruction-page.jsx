import {
  historyPath,
  transactionPath,
} from "@/shared/navigation/customer-paths";
import {
  useState,
  useMemo,
  useLayoutEffect,
  useEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import { Link } from "react-router";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Button } from "@/shared/ui/button";
import { Field, Input } from "@/shared/ui/form";
import { formatBankDate, formatInr } from "@/shared/format";
import { useClock } from "@/shared/verification/clock";
import { useRetryReady } from "@/shared/http/use-retry-ready";
import {
  moneyRequests,
  schedules,
  scheduleFilters,
  scheduleStates,
} from "@/shared/http/payment-paths";
import { validUpiPin } from "@/shared/http/upi-paths";
import {
  payPath,
  upiPagePath,
  accountsPath,
  moneyRequestsPath,
  scheduledPaymentsPath,
} from "@/shared/navigation/customer-paths";
import { useCustomer } from "./workspace-context";
import { useCustomerAccountsInfiniteQuery } from "./queries";
import { useCustomerUpisQuery } from "./upi-queries";
import { useCustomerInstructionsQuery } from "./instruction-queries";
import { ReadButton, ReadFailure, Refresh } from "./read-state";
import { upiAccountLabel, readable } from "./labels";
import { paymentInput } from "./payment-contract";
import {
  Step,
  Recipient,
  RecipientFields,
  Notice,
  EmailCode,
} from "./payment-fields";
import { awaitingResend } from "./upi-pin-operation";
import { eligible } from "./payment-reads";
import { mappedTo } from "./instruction-operation";
import {
  currentRecord,
  actionable,
  istTime,
  recordId,
} from "./instruction-contract";

const time = (value) => formatBankDate(value, { seconds: true }) + " IST";
const labels = {
  request: "Send request",
  schedule: "Confirm schedule",
  accept: "Confirm payment",
  decline: "Decline request",
  cancel: "Cancel request",
  delete: "Cancel schedule",
};
const title = (base) =>
  base === moneyRequests ? "Money requests" : "Scheduled payments";
const path = (base) =>
  base === moneyRequests ? moneyRequestsPath : scheduledPaymentsPath;
const init = (base) => ({
  page: 0,
  pageSize: 20,
  ...(base === moneyRequests && { direction: "INCOMING" }),
});

function AccountOptions({ query, accounts }) {
  const refresh = () => query.refetch({ refetchCachedPages: true });
  return (
    <>
      {query.isFetching && <p role="status">Checking accounts…</p>}
      {query.error && (
        <ReadFailure
          error={query.error}
          busy={query.isFetching}
          retry={refresh}
        />
      )}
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
        <Link className="text-link" to={accountsPath}>
          Accounts
        </Link>
      </div>
      {!accounts.length && !query.isFetching && !query.error && (
        <p>
          {query.hasNextPage
            ? "Load more accounts to check availability."
            : "No eligible account is available."}
        </p>
      )}
    </>
  );
}
function useAccounts(active, skip = false) {
  const { userId } = useCustomer();
  const query = useCustomerAccountsInfiniteQuery(
    { userId, ...(active ? { status: "ACTIVE", payment: true } : {}) },
    { refetchOnMountOrArgChange: true, skip },
  );
  const accounts = query.error
    ? []
    : (query.currentData?.pages.flatMap((page) => page.items) ?? []);
  if (
    new Set(accounts.map((account) => account.accountId)).size !==
    accounts.length
  )
    return {
      accounts: [],
      query: {
        ...query,
        error: {
          status: "INVALID_RESPONSE",
          message: "Refresh accounts to check the current records.",
        },
      },
    };
  return { query, accounts };
}
function Filters({ base, params, apply, accounts, query }) {
  const [error, setError] = useState("");
  if (base === moneyRequests)
    return (
      <div
        className="customer-actions"
        role="group"
        aria-label="Request direction"
      >
        {["INCOMING", "OUTGOING", ""].map((direction) => (
          <Button
            key={direction}
            aria-pressed={(params.direction ?? "") === direction}
            variant={
              (params.direction ?? "") === direction ? "primary" : "secondary"
            }
            onClick={() =>
              apply({ page: 0, pageSize: 20, ...(direction && { direction }) })
            }
          >
            {direction ? readable(direction) : "All"}
          </Button>
        ))}
      </div>
    );
  return (
    <form
      className="payment-form"
      onSubmit={(event) => {
        event.preventDefault();
        const fields = Object.fromEntries(
          [...new FormData(event.currentTarget)].filter(([, value]) => value),
        );
        const next = { page: 0, pageSize: 20, ...fields };
        if (!scheduleFilters.safeParse(next).success)
          return setError(
            "Choose valid dates with the start on or before the end.",
          );
        if (
          fields.sourceAccountId &&
          (!accounts.some(
            (item) => item.accountId === fields.sourceAccountId,
          ) ||
            query.isFetching)
        )
          return setError("Check your source account.");
        setError("");
        apply(next);
      }}
    >
      <div className="instruction-fields">
        <Field label="Status">
          <select
            className="input"
            name="status"
            defaultValue={params.status ?? ""}
          >
            <option value="">All statuses</option>
            {scheduleStates.map((status) => (
              <option key={status} value={status}>
                {readable(status)}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Source account">
          <select
            className="input"
            name="sourceAccountId"
            defaultValue={params.sourceAccountId ?? ""}
            disabled={query.isFetching || !!query.error}
          >
            <option value="">All accounts</option>
            {accounts.map((account) => (
              <option key={account.accountId} value={account.accountId}>
                {upiAccountLabel(account)}
              </option>
            ))}
          </select>
        </Field>
        <Field label="From date (IST)">
          <Input name="fromDate" type="date" defaultValue={params.fromDate} />
        </Field>
        <Field label="To date (IST)" error={error}>
          <Input name="toDate" type="date" defaultValue={params.toDate} />
        </Field>
      </div>
      <div className="customer-actions">
        <Button type="submit" variant="secondary">
          Apply filters
        </Button>
        <Button
          variant="ghost"
          type="reset"
          onClick={() => {
            setError("");
            apply(init(base));
          }}
        >
          Reset filters
        </Button>
        {query.hasNextPage && (
          <ReadButton
            busy={query.isFetching}
            retryAt={query.error?.retryAt}
            onClick={query.fetchNextPage}
          >
            Load more accounts
          </ReadButton>
        )}
        {query.error && <Refresh query={query} label="Refresh accounts" />}
      </div>
      {query.error && (
        <p role="alert">
          Account filters are unavailable. Refresh accounts to try again.
        </p>
      )}
    </form>
  );
}
function Facts({ item, accounts, live = true }) {
  const end = item.end;
  const now = useClock(
    live && actionable(item) ? end?.mono : 0,
    live && actionable(item) ? end?.wall : 0,
    1000,
  );
  const { payments } = useCustomer();
  const active = actionable(item) && now.wall < end.wall && now.mono < end.mono;
  useLayoutEffect(() => {
    if (live && actionable(item) && !active) payments.instructions.expire(item);
  }, [payments, item, active, live]);
  const incoming = item.direction === "INCOMING";
  const other = incoming ? item.receiver : item.payer;
  const account = accounts?.find(
    (row) => row.accountId === item.sourceAccountId,
  );
  return (
    <>
      <div className="customer-line">
        <strong>{formatInr(item.amount)}</strong>
        <span>
          {item.direction ? readable(item.direction) + " · " : ""}
          {readable(item.status)}
          {live && actionable(item) && !active
            ? " · Awaiting bank confirmation"
            : live && item.direction
              ? active
                ? " · Active"
                : " · Expired, awaiting removal"
              : ""}
        </span>
      </div>
      <dl className="customer-facts">
        {item.direction ? (
          <>
            <dt>{incoming ? "Requested by" : "Payer"}</dt>
            <dd>{other.displayName}</dd>
            <dt>{incoming ? "Receiving UPI" : "Payer UPI"}</dt>
            <dd>{other.upiAddress}</dd>
            {!incoming && (
              <>
                <dt>My receiving UPI</dt>
                <dd>{item.receiver.upiAddress}</dd>
                <dt>Receiving account</dt>
                <dd>•••• {item.receiver.accountNumber.slice(-4)}</dd>
              </>
            )}
            <dt>Valid till</dt>
            <dd>{time(item.validTill)}</dd>
          </>
        ) : (
          <>
            {account && (
              <>
                <dt>Source account</dt>
                <dd>{upiAccountLabel(account)}</dd>
              </>
            )}
            <dt>Source UPI</dt>
            <dd>{item.sourceUpiId}</dd>
            <dt>Receiver UPI</dt>
            <dd>{item.receiverUpiId}</dd>
            <dt>Scheduled for</dt>
            <dd>{time(item.scheduledAt)}</dd>
            <dt>Execution deadline</dt>
            <dd>{time(item.executionDeadline)}</dd>
          </>
        )}
        {item.remark && (
          <>
            <dt>Remark</dt>
            <dd>{item.remark}</dd>
          </>
        )}
        <dt>Created</dt>
        <dd>{time(item.createdAt)}</dd>
      </dl>
    </>
  );
}
function List({ base, params, apply, query, service, blocked }) {
  const { accounts, query: owned } = useAccounts(false, base === moneyRequests);
  const page = query.error || query.isFetching ? null : query.currentData;
  return (
    <section className="customer-panel payment-flow">
      <h2>
        {base === moneyRequests ? "Pending requests" : "Retained instructions"}
      </h2>
      <Filters {...{ base, params, apply, accounts, query: owned }} />
      <div className="customer-line">
        {page && (
          <span>
            {page.totalElements}{" "}
            {base === moneyRequests ? "pending" : "retained"}
          </span>
        )}
        <Refresh
          query={query}
          label={
            base === moneyRequests
              ? "Refresh money requests"
              : "Refresh scheduled payments"
          }
        />
      </div>
      {query.isFetching && <p role="status">Checking bank records…</p>}
      {query.error && (
        <ReadFailure
          error={query.error}
          busy={query.isFetching}
          retry={query.refetch}
        />
      )}
      {page && !page.items.length && (
        <p>
          {base === moneyRequests
            ? "No pending requests for this filter."
            : "No retained instructions for these filters."}
        </p>
      )}
      {page?.items.map((item) => (
        <article className="instruction-row" key={recordId(item)}>
          <Facts item={item} accounts={owned.isFetching ? [] : accounts} />
          <Button
            variant="secondary"
            disabled={blocked}
            onClick={() => service.open(item)}
          >
            View details
          </Button>
        </article>
      ))}
      {page && (page.totalPages > 1 || params.page > 0) && (
        <div className="customer-line">
          <Button
            variant="secondary"
            disabled={!params.page}
            onClick={() => apply({ ...params, page: params.page - 1 })}
          >
            Previous
          </Button>
          <span>
            Page {params.page + 1} of{" "}
            {Math.max(page.totalPages, params.page + 1)}
          </span>
          <Button
            variant="secondary"
            disabled={params.page + 1 >= page.totalPages}
            onClick={() => apply({ ...params, page: params.page + 1 })}
          >
            Next
          </Button>
        </div>
      )}
    </section>
  );
}
function Draft({ view, service }) {
  const [method, setMethod] = useState("UPI");
  const busy = view.stage === "verifying";
  const ready = useRetryReady(view.retryAt);
  const payer = view.kind === "request";
  return (
    <Step title={payer ? "Choose a payer" : "Choose a recipient"}>
      <Notice view={view} />
      <div className="customer-actions">
        {["UPI", "PHONE"].map((value) => (
          <Button
            key={value}
            variant={value === method ? "primary" : "secondary"}
            aria-pressed={value === method}
            disabled={busy}
            onClick={() => setMethod(value)}
          >
            {value === "UPI" ? "UPI ID" : "Mobile number"}
          </Button>
        ))}
      </div>
      <RecipientFields
        key={method}
        {...{ method, payer, busy }}
        disabled={!ready}
        submit={(values) => service.verify(method, values)}
        cancel={service.close}
      />
    </Step>
  );
}
function Detail({ view, service }) {
  const { record } = view;
  const now = useClock(record.end.mono, record.end.wall, 1000);
  const active =
    currentRecord(record) &&
    now.wall < record.end.wall &&
    now.mono < record.end.mono;
  const actions =
    record.direction === "INCOMING"
      ? ["accept", "decline"]
      : record.direction
        ? ["cancel"]
        : ["delete"];
  return (
    <Step
      title={record.direction ? "Request details" : "Scheduled payment details"}
    >
      <Notice view={view} />
      <Facts item={record} />
      {active ? (
        <div className="customer-actions">
          {actions.map((action) => (
            <Button
              key={action}
              variant={action === "accept" ? "primary" : "secondary"}
              onClick={() => service.resolve(action)}
            >
              {action === "accept" ? "Accept and pay" : labels[action]}
            </Button>
          ))}
        </div>
      ) : (
        <p>Check the latest bank records for any changes.</p>
      )}
      <Button variant="secondary" onClick={service.close}>
        Back to list
      </Button>
    </Step>
  );
}
const scheduleInput = paymentInput
  .extend({ date: z.string(), time: z.string() })
  .refine(({ date, time }) => istTime(date, time), {
    path: ["time"],
    message: "Enter a valid date and time in IST.",
  });
function Amount({ view, service }) {
  const { userId } = useCustomer();
  const { accounts, query } = useAccounts(true);
  const { kind, record } = view;
  const accept = kind === "accept";
  const schedule = kind === "schedule";
  const upis = useCustomerUpisQuery(
    { userId },
    { skip: accept, refetchOnMountOrArgChange: true },
  );
  const ready = useRetryReady(view.retryAt);
  const form = useForm({
    resolver: zodResolver(schedule ? scheduleInput : paymentInput),
    defaultValues: {
      sourceAccountId: "",
      amount: accept ? String(record.amount) : "",
      remark: record?.remark ?? "",
      date: "",
      time: "",
      upiId: "",
    },
  });
  const [sourceId, upiId] = useWatch({
    control: form.control,
    name: ["sourceAccountId", "upiId"],
  });
  const active = accounts.filter(eligible);
  const mappings = (upis.error ? [] : (upis.currentData?.items ?? [])).filter(
    (item) => active.some((account) => mappedTo(item, account)),
  );
  const upi = mappings.find(
    (item) =>
      item.upiId === upiId && (!schedule || item.accountId === sourceId),
  );
  const source = active.find(
    (item) =>
      item.accountId === (kind === "request" ? upi?.accountId : sourceId),
  );
  const busy = view.stage === "quoting";
  const disabled =
    busy ||
    query.isFetching ||
    !!query.error ||
    (!accept && (upis.isFetching || !!upis.error));
  const errors = form.formState.errors;
  return (
    <Step
      title={
        accept
          ? "Choose a payment account"
          : schedule
            ? "Schedule a payment"
            : "Request money"
      }
    >
      <Notice view={view} />
      {accept ? (
        <Facts item={record} />
      ) : (
        <Recipient recipient={view.recipient} photo={view.photo} />
      )}
      <AccountOptions {...{ query, accounts: active }} />
      {!accept && (
        <>
          {upis.error && (
            <ReadFailure
              error={upis.error}
              busy={upis.isFetching}
              retry={upis.refetch}
            />
          )}
          {upis.isFetching && <p role="status">Checking UPI mappings…</p>}
          <div className="customer-actions">
            <Refresh query={upis} label="Refresh UPI mappings" />
            <Link className="text-link" to={upiPagePath}>
              Manage UPI
            </Link>
          </div>
          {!disabled && !mappings.length && (
            <p>
              Choose a mapped UPI on an active account. Check your accounts or
              manage UPI.
            </p>
          )}
        </>
      )}
      <form
        className="payment-form"
        noValidate
        onSubmit={form.handleSubmit((values) => {
          if (!disabled && ready && source && (accept || upi))
            void service.review(source, upi, {
              ...values,
              sourceAccountId: source.accountId,
            });
        })}
      >
        {kind === "request" && (
          <input type="hidden" {...form.register("sourceAccountId")} />
        )}
        {kind !== "request" && (
          <Field label="Source account" error={errors.sourceAccountId?.message}>
            <select
              className="input"
              disabled={disabled}
              {...form.register("sourceAccountId", {
                onChange: () => form.setValue("upiId", ""),
              })}
            >
              <option value="">Select an account</option>
              {active.map((account) => (
                <option
                  key={account.accountId}
                  value={account.accountId}
                  disabled={
                    schedule &&
                    !mappings.some((item) => mappedTo(item, account))
                  }
                >
                  {upiAccountLabel(account)}
                </option>
              ))}
            </select>
          </Field>
        )}
        {!accept && (
          <Field label={schedule ? "Source UPI" : "Receiving UPI"}>
            <select
              className="input"
              disabled={disabled || (schedule && !source)}
              {...form.register("upiId", {
                onChange: (event) => {
                  if (kind === "request")
                    form.setValue(
                      "sourceAccountId",
                      mappings.find((item) => item.upiId === event.target.value)
                        ?.accountId ?? "",
                    );
                },
              })}
            >
              <option value="">Select a UPI ID</option>
              {mappings
                .filter((item) => !schedule || item.accountId === sourceId)
                .map((item) => (
                  <option key={item.upiId} value={item.upiId}>
                    {item.upiAddress}
                    {!schedule &&
                      " · " +
                        upiAccountLabel(
                          active.find(
                            (account) => account.accountId === item.accountId,
                          ),
                        )}
                  </option>
                ))}
            </select>
          </Field>
        )}
        {!accept && (
          <>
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
                autoComplete="off"
                readOnly={busy}
                {...form.register("remark")}
              />
            </Field>
          </>
        )}
        {schedule && (
          <div className="instruction-fields">
            <Field label="Date (IST)">
              <Input type="date" readOnly={busy} {...form.register("date")} />
            </Field>
            <Field label="Time (IST)" error={errors.time?.message}>
              <Input
                type="time"
                step="60"
                readOnly={busy}
                {...form.register("time")}
              />
            </Field>
          </div>
        )}
        <Button
          type="submit"
          disabled={disabled || !ready || !source || (!accept && !upi)}
        >
          {busy
            ? "Checking bank details…"
            : accept
              ? "Review payment"
              : schedule
                ? "Review schedule"
                : "Review request"}
        </Button>
        <Button variant="secondary" onClick={service.close}>
          Start again
        </Button>
      </form>
    </Step>
  );
}
function Summary({ view }) {
  const {
    kind,
    record,
    source,
    recipient,
    quote,
    upi,
    amount,
    remark,
    scheduledAt,
  } = view;
  const schedule = kind === "schedule";
  return (
    <>
      {record && (
        <Facts item={record} accounts={source ? [source] : []} live={false} />
      )}
      {recipient && !record && (
        <Recipient recipient={recipient} photo={view.photo} />
      )}
      {source && (
        <dl className="customer-facts">
          <dt>{kind === "request" ? "Receiving account" : "Source account"}</dt>
          <dd>{upiAccountLabel(source)}</dd>
          {upi && (
            <>
              <dt>{schedule ? "Source UPI" : "Receiving UPI"}</dt>
              <dd>{upi.upiAddress}</dd>
            </>
          )}
          {!record && (
            <>
              <dt>Amount</dt>
              <dd>{formatInr(amount)}</dd>
              {remark && (
                <>
                  <dt>Remark</dt>
                  <dd>{remark}</dd>
                </>
              )}
            </>
          )}
          {scheduledAt && (
            <>
              <dt>Scheduled for</dt>
              <dd>{time(scheduledAt)}</dd>
            </>
          )}
          {quote && (
            <>
              <dt>{schedule ? "Maximum authorized fee" : "Quoted fee"}</dt>
              <dd>{formatInr(quote.fee)}</dd>
              <dt>{schedule ? "Authorized total" : "Total debit"}</dt>
              <dd>{formatInr(quote.totalDebit)}</dd>
              <dt>Quote valid until</dt>
              <dd>{time(quote.expiresAt)}</dd>
            </>
          )}
        </dl>
      )}
      {schedule && (
        <p>
          This schedules a future payment. No money or daily limit is reserved
          now. Execution depends on the original identities and accounts
          remaining eligible, current authorization and limits, and sufficient
          funds. The bank applies the current fee up to the authorized fee. The
          bank allows a ten-minute execution window after the scheduled time.
          Execution time and payment are uncertain.
        </p>
      )}
      {kind === "delete" && (
        <p>
          Cancellation competes with execution. A completed payment cannot be
          undone.
        </p>
      )}
      {kind === "request" && (
        <p>
          The bank sets the validity period. Sending this request moves no
          money.
        </p>
      )}
      {["cancel", "decline"].includes(kind) && (
        <p>Confirm removal of this request. No money will move.</p>
      )}
    </>
  );
}
function Confirm({ view, service, disabled }) {
  const form = useForm({
    resolver: zodResolver(
      z.object({
        pin: z.string().refine(validUpiPin, "Enter your six-digit UPI PIN."),
      }),
    ),
    defaultValues: { pin: "" },
  });
  const label =
    view.stage === "unknown"
      ? "Check/retry same instruction"
      : view.stage === "otp"
        ? "Request email code again"
        : labels[view.kind];
  if (!view.quote)
    return (
      <Button disabled={disabled} onClick={() => service.submit()}>
        {label}
      </Button>
    );
  return (
    <form
      className="payment-form"
      noValidate
      onSubmit={form.handleSubmit(({ pin }) => {
        form.reset();
        if (!disabled) void service.submit(pin);
      })}
    >
      <Field label="Current UPI PIN" error={form.formState.errors.pin?.message}>
        <Input
          type="password"
          inputMode="numeric"
          autoComplete="off"
          {...form.register("pin")}
        />
      </Field>
      <Link className="text-link" to={upiPagePath}>
        Manage UPI / set PIN
      </Link>
      <Button type="submit" disabled={disabled}>
        {label}
      </Button>
    </form>
  );
}
function Review({ view, service }) {
  const { stage, challenge, kind } = view;
  const pending = stage === "otp" || stage === "verifyingOtp";
  const ready = useRetryReady(view.retryAt);
  const resendReady = useRetryReady(view.resendAt);
  const resend = challenge?.resend;
  const clock = useClock(resend?.mono, resend?.wall, 1000);
  const cooldown = awaitingResend(resend, clock);
  const unknown = stage === "unknown";
  const submitting = stage === "submitting";
  const label = unknown
    ? "Outcome unconfirmed"
    : pending
      ? "Verify email code"
      : stage === "confirmed"
        ? "Email verified"
        : submitting
          ? "Waiting for the bank"
          : kind === "accept"
            ? "Review payment"
            : kind === "request"
              ? "Review request"
              : kind === "schedule"
                ? "Review schedule"
                : "Confirm " + labels[kind].toLowerCase();
  return (
    <Step title={label}>
      <Notice view={view} />
      {unknown && (
        <Link className="customer-link" to={historyPath}>
          Check transaction history
        </Link>
      )}
      {unknown && (
        <p>
          Reloading or signing out clears this session’s retry. Check the
          original outcome before making another attempt.
        </p>
      )}
      <Summary view={view} />
      {pending && (
        <EmailCode
          view={view}
          submit={service.verifyCode}
          disabled={!ready || stage === "verifyingOtp"}
        />
      )}
      {pending && cooldown && (
        <p>
          Request another code after{" "}
          {time(new Date(resend.expiry).toISOString())}.
        </p>
      )}
      {stage === "confirmed" && (
        <p>
          Enter your PIN again and confirm by{" "}
          {time(new Date(challenge.end.expiry).toISOString())}.
        </p>
      )}
      {pending && !resendReady && <Notice view={{ retryAt: view.resendAt }} />}
      {!submitting &&
        stage !== "verifyingOtp" &&
        (!unknown || view.recoverable) &&
        (!pending || !cooldown) && (
          <Confirm
            key={stage}
            {...{ view, service }}
            disabled={pending ? !resendReady : !ready}
          />
        )}
      {!unknown && !submitting && (
        <Button variant="secondary" onClick={service.close}>
          Start again
        </Button>
      )}
    </Step>
  );
}
function Receipt({ view, service }) {
  const [copied, setCopied] = useState("");
  const { receipt, kind, source, recipient } = view;
  const failed = receipt.status === "FAILED";
  const heading = {
    request: "Request accepted by the bank",
    schedule: "Schedule created",
    accept: failed ? "Payment failed" : "Payment successful",
    cancel: "Request cancelled",
    decline: "Request declined",
    delete: "Schedule cancelled",
  }[kind];
  return (
    <Step title={heading}>
      {kind === "accept" ? (
        <>
          <p>
            {failed
              ? "Insufficient funds. The request remained pending. No money moved and no fee was charged."
              : "The bank confirmed payment."}
          </p>
          <dl className="customer-facts">
            <dt>Amount</dt>
            <dd>{formatInr(receipt.amount)}</dd>
            <dt>Source account</dt>
            <dd>{upiAccountLabel(source)}</dd>
            <dt>Receiver</dt>
            <dd>{recipient.accountHolderName}</dd>
            <dt>Receiving UPI</dt>
            <dd>{recipient.upiAddress}</dd>
            <dt>Quoted fee</dt>
            <dd>{formatInr(view.quote.fee)}</dd>
            <dt>Processed</dt>
            <dd>{time(receipt.processedAt)}</dd>
          </dl>
          <strong>{receipt.transactionId}</strong>
          <Button
            variant="secondary"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(receipt.transactionId);
                setCopied("Reference copied.");
              } catch {
                setCopied("Copy unavailable. Select the reference to copy it.");
              }
            }}
          >
            Copy reference
          </Button>
          <p role="status">{copied}</p>
          <Link
            className="customer-link"
            to={transactionPath(receipt.transactionId) ?? historyPath}
          >
            {transactionPath(receipt.transactionId)
              ? "View transaction details"
              : "View transaction history"}
          </Link>
        </>
      ) : kind === "schedule" || kind === "request" ? (
        <>
          <p>
            {kind === "schedule"
              ? "The bank accepted this instruction at creation. No money was debited. Execution depends on checks at payment time."
              : "The bank accepted this request at creation. No money moved."}{" "}
            Check the current list for its latest state.
          </p>
          {kind === "schedule" && <Recipient recipient={recipient} />}
          <Facts item={receipt} accounts={[source]} live={false} />
        </>
      ) : (
        <p>The bank confirmed removal. No money moved through this action.</p>
      )}
      {view.warning && (
        <p role="alert">
          Some bank records could not be refreshed. Check the list and dashboard
          again.
        </p>
      )}
      <Button onClick={service.close}>Back to list</Button>
    </Step>
  );
}
function Flow({ view, service }) {
  const { stage } = view;
  if (stage === "receipt") return <Receipt {...{ view, service }} />;
  if (["draft", "verifying"].includes(stage))
    return <Draft {...{ view, service }} />;
  if (["verified", "quoting"].includes(stage))
    return <Amount {...{ view, service }} />;
  if (stage === "detail") return <Detail {...{ view, service }} />;
  if (
    [
      "review",
      "confirmed",
      "otp",
      "verifyingOtp",
      "submitting",
      "unknown",
    ].includes(stage)
  )
    return <Review {...{ view, service }} />;
  return (
    <Step
      title={
        stage === "checking"
          ? "Checking bank details"
          : stage === "deleteUnknown"
            ? "Cancellation unconfirmed"
            : "Review unavailable"
      }
    >
      <Notice view={view} />
      <Button variant="secondary" onClick={service.close}>
        Back to list
      </Button>
    </Step>
  );
}
export function Instructions({ base, requestId }) {
  const { payments, userId } = useCustomer();
  const service = payments.instructions;
  const view = useSyncExternalStore(service.subscribe, service.get);
  const immediate = useSyncExternalStore(payments.subscribe, payments.get);
  const [token] = useState(() => Symbol());
  const [filters, setFilters] = useState(() => ({
    params: init(base),
    version: view.version,
  }));
  const params = useMemo(
    () =>
      filters.version === view.version
        ? filters.params
        : { ...filters.params, page: 0 },
    [filters, view.version],
  );
  const apply = (next) => setFilters({ params: next, version: view.version });
  const query = useCustomerInstructionsQuery(
    { userId, base, params, version: view.version },
    { refetchOnMountOrArgChange: true, skip: !!requestId },
  );
  const heading = useRef(null);
  const showing = view.base === base && view.stage !== "list";
  const cancellationPending = view.stage === "deleteUnknown";
  const returnToInstruction = service.locked() || cancellationPending;
  const blocked =
    returnToInstruction || ["unknown", "submitting"].includes(immediate.stage);
  useLayoutEffect(() => {
    service.enter(token, base);
    return () => service.leave(token);
  }, [service, token, base, requestId]);
  useEffect(() => {
    if (requestId)
      void service.open(
        base === moneyRequests
          ? { moneyRequestId: requestId }
          : { id: requestId },
      );
  }, [service, token, base, requestId]);
  useLayoutEffect(() => {
    service.setPage(base, params);
  }, [service, base, params]);
  useLayoutEffect(() => {
    if (!showing && document.activeElement === document.body)
      heading.current?.focus();
  }, [showing]);
  return (
    <div className="customer-page opening-page instruction-page">
      <header className="customer-page-header">
        <h1 ref={heading} tabIndex={-1}>
          {title(base)}
        </h1>
        <Link className="text-link" to={payPath}>
          Back to Pay &amp; transfer
        </Link>
      </header>
      {showing ? (
        <Flow {...{ view, service }} />
      ) : requestId ? (
        <p>Request unavailable. Check the latest bank records.</p>
      ) : (
        <>
          {blocked && (
            <p role="status">
              {cancellationPending
                ? "Check the unconfirmed schedule cancellation before continuing."
                : "Check your previous instruction before continuing."}{" "}
              <Link
                className="text-link"
                to={returnToInstruction ? path(view.base) : payPath}
              >
                Return to{" "}
                {returnToInstruction ? title(view.base) : "Pay & transfer"}
              </Link>
            </p>
          )}
          <div className="customer-actions">
            <Button onClick={service.create} disabled={blocked}>
              {base === moneyRequests ? "Request money" : "Create schedule"}
            </Button>
          </div>
          <p className="muted">
            If an action was interrupted, check bank records before trying
            again. Reloading or signing out clears session recovery.
          </p>
          <List {...{ base, params, apply, query, service, blocked }} />
        </>
      )}
    </div>
  );
}
export function MoneyRequests() {
  return <Instructions base={moneyRequests} />;
}
export function ScheduledPayments() {
  return <Instructions base={schedules} />;
}
