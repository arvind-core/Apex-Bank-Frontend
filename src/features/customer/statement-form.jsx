import { accountDescription, useReadableAccounts } from "./history-view";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Button } from "@/shared/ui/button";
import { formatBankDate } from "@/shared/format";
import {
  businessDay,
  criteria,
  directions,
  formats,
  nextDay,
} from "@/shared/http/history-paths";
import { uuid, calendarDay } from "@/shared/http/payment-paths";
import { useCustomer } from "./workspace-context";
import { bankNow } from "./history-queries";
import { useCustomerAccountDetailsQuery } from "./queries";
import { ReadFailure } from "./read-state";
import { readable } from "./labels";
import { AccountPages, Choice, DateFields } from "./history-controls";

const schema = z
  .strictObject({
    accountIds: z.array(uuid).min(1, "Select at least one account."),
    from: calendarDay,
    to: calendarDay,
    format: z.enum(formats),
    direction: z.enum(["ALL", ...directions]),
  })
  .refine((v) => v.from <= v.to, {
    path: ["to"],
    message: "End date must be on or after start date.",
  });
export function StatementForm({ policy, submit, preselect }) {
  const { userId } = useCustomer();
  const detail = useCustomerAccountDetailsQuery(
    { userId, accountId: preselect },
    { skip: !preselect, refetchOnMountOrArgChange: true },
  );
  const [old] = useState(() => (detail.isFetching ? null : detail.requestId));
  const { query, items } = useReadableAccounts();
  const [review, setReview] = useState(null);
  const form = useForm({
    resolver: zodResolver(schema),
    defaultValues: {
      accountIds: [],
      from: "",
      to: "",
      direction: "ALL",
      format: "PDF",
    },
  });
  const {
    setValue,
    setError,
    formState: { errors },
  } = form;
  const ids = useWatch({ control: form.control, name: "accountIds" });
  const initialized = useRef(false);
  const heading = useRef(null);
  useLayoutEffect(() => {
    if (review) heading.current?.focus();
  }, [review]);
  useEffect(() => {
    if (
      !preselect ||
      initialized.current ||
      detail.isFetching ||
      detail.requestId === old ||
      !detail.isSuccess
    )
      return;
    setValue("accountIds", [preselect]);
    initialized.current = true;
  }, [
    preselect,
    initialized,
    detail.isFetching,
    detail.requestId,
    detail.isSuccess,
    old,
    setValue,
  ]);
  const accounts = new Map(items.map((a) => [a.accountId, a]));
  if (preselect && detail.isSuccess && detail.requestId !== old)
    accounts.set(preselect, detail.currentData);
  const ready =
    query.isSuccess &&
    !query.isFetching &&
    (!preselect ||
      (detail.requestId !== old && detail.isSuccess && !detail.isFetching));
  const today = businessDay(bankNow(policy.clock));
  function prepare({ accountIds, format, from, to, direction }) {
    if (!ready || accountIds.some((id) => !accounts.has(id)))
      return setError("accountIds", {
        message: "Select current accounts and review again.",
      });
    if (to > businessDay(bankNow(policy.clock)) || to === "9999-12-31")
      return setError(
        "to",
        { message: "Choose an end date no later than today in India." },
        { shouldFocus: true },
      );
    const body = {
      accountIds: [...accountIds].sort(),
      format,
      from,
      until: nextDay(to),
      direction,
    };
    if (!criteria.safeParse(body).success)
      return setError("accountIds", {
        message: "Check the selection and date range.",
      });
    setReview({
      body,
      to,
      accounts: body.accountIds.map((id) =>
        accountDescription(accounts.get(id)),
      ),
    });
  }
  if (review)
    return (
      <section
        className="customer-panel history-review"
        ref={heading}
        tabIndex={-1}
      >
        <h2>Review statement request</h2>
        <ul>
          {review.accounts.map((label, index) => (
            <li key={review.body.accountIds[index]}>{label}</li>
          ))}
        </ul>
        <dl className="customer-facts">
          <dt>Format</dt>
          <dd>{review.body.format}</dd>
          <dt>Start date (IST)</dt>
          <dd>{formatBankDate(review.body.from)}</dd>
          <dt>End date (IST), inclusive</dt>
          <dd>{formatBankDate(review.to)}</dd>
          <dt>Direction</dt>
          <dd>{readable(review.body.direction)}</dd>
        </dl>
        <p>The bank normally generates statements overnight.</p>
        <div className="customer-actions">
          <Button
            disabled={
              !ready || review.body.accountIds.some((id) => !accounts.has(id))
            }
            onClick={() => submit({ body: review.body })}
          >
            Submit request
          </Button>
          <Button variant="secondary" onClick={() => setReview(null)}>
            Edit request
          </Button>
        </div>
      </section>
    );
  return (
    <form
      className="customer-panel"
      onSubmit={form.handleSubmit(prepare)}
      noValidate
    >
      <h2 ref={heading} tabIndex={-1}>
        Request a statement
      </h2>
      {detail.error && (
        <ReadFailure
          error={detail.error}
          retry={detail.refetch}
          busy={detail.isFetching}
        />
      )}
      <fieldset className="opening-options" disabled={!ready}>
        <legend>Choose accounts</legend>
        {accounts.size === 0 && ready && <p>No readable accounts available.</p>}
        {[...accounts.values()].map((account) => (
          <label className="opening-option" key={account.accountId}>
            <input
              type="checkbox"
              value={account.accountId}
              checked={ids.includes(account.accountId)}
              onChange={(event) => {
                setValue(
                  "accountIds",
                  event.target.checked
                    ? [...ids, account.accountId]
                    : ids.filter((id) => id !== account.accountId),
                  { shouldValidate: true },
                );
              }}
            />
            <span>{accountDescription(account)}</span>
          </label>
        ))}
        {errors.accountIds && (
          <p role="alert" className="feedback-error">
            {errors.accountIds.message}
          </p>
        )}
      </fieldset>
      <AccountPages query={query} />
      <div className="history-fields">
        <DateFields required form={form} max={today} />
        <Choice name="format" label="Format" options={formats} form={form} />
        <Choice
          name="direction"
          label="Direction"
          options={["ALL", ...directions]}
          form={form}
        />
      </div>
      <Button type="submit" disabled={!ready || !accounts.size}>
        Review request
      </Button>
    </form>
  );
}
