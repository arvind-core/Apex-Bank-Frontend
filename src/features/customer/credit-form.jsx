import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import {
  cardPin,
  merchantCategory,
  merchantName,
} from "@/shared/http/card-fields";
import { positive, remark, strip } from "@/shared/http/payment-paths";
import { Button } from "@/shared/ui/button";
import { Field, Input } from "@/shared/ui/form";
import { StatusBadge, Skeleton } from "@/shared/ui/feedback";
import { accountsPath } from "@/shared/navigation/customer-paths";
import { Link } from "react-router";
import { useCustomerAccountsInfiniteQuery } from "./queries";
import { useCustomer } from "./workspace-context";
import { ReadButton, ReadFailure } from "./read-state";
import { upiAccountLabel } from "./labels";

export function AccountChoices({
  application,
  onSelect,
  busy,
  history = false,
}) {
  const { userId } = useCustomer();
  const query = useCustomerAccountsInfiniteQuery(
    { userId },
    { refetchOnMountOrArgChange: true },
  );
  if (query.error)
    return (
      <ReadFailure
        error={query.error}
        busy={query.isFetching}
        retry={query.refetch}
      />
    );
  if (!query.currentData?.pages.length)
    return <Skeleton label="Loading accounts…" />;
  const items = query.currentData.pages.flatMap((page) => page.items);
  const choices = items.filter(
    (a) => history || ["ACTIVE", "SUSPENDED"].includes(a.status),
  );
  const groups = new Map();
  for (const account of choices) {
    const key = application
      ? (account.branch.branchId ?? account.branch.branchCode)
      : account.accountId;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(account);
  }
  return (
    <>
      {application && (
        <p>
          Choose a branch where you have an active account. The bank checks
          eligibility and sets the credit terms.
        </p>
      )}
      {groups.size === 0 && (
        <p>
          {history
            ? "No accounts available."
            : "No eligible accounts on these pages."}{" "}
          <Link to={accountsPath}>View accounts</Link>
        </p>
      )}
      {Array.from(groups, ([id, accounts]) => (
        <div key={id} className="credit-choice">
          {application && (
            <strong>
              {accounts[0].branch.name} · {accounts[0].branch.branchCode}
            </strong>
          )}
          {accounts.map((a) => (
            <div key={a.accountId} className="customer-line">
              <span>
                {upiAccountLabel(a)} <StatusBadge status={a.status} />
              </span>
              <Button
                variant="secondary"
                disabled={busy || query.isFetching}
                onClick={() => onSelect(a)}
              >
                {history
                  ? "Select account"
                  : a.status === "SUSPENDED"
                    ? "Check eligibility"
                    : "Select"}
              </Button>
            </div>
          ))}
        </div>
      ))}
      {query.hasNextPage && (
        <ReadButton onClick={query.fetchNextPage} busy={query.isFetching}>
          Load more accounts
        </ReadButton>
      )}
    </>
  );
}
const optional = z
  .string()
  .transform(strip)
  .pipe(z.union([z.literal(""), remark]));
const purchase = z.object({
  amount: positive,
  merchantName: z.string().transform(strip).pipe(merchantName),
  merchantCategory,
  isInternational: z.boolean(),
  onlinePurchase: z.boolean(),
});
const fields = {
  purchases: purchase,
  controls: z.object({
    onlineEnabled: z.boolean(),
    internationalEnabled: z.boolean(),
  }),
  "limit-requests": z.object({ requestedLimit: positive, reason: optional }),
  payments: z.object({ amount: positive, remark: optional }),
  redeem: z.object({
    points: z
      .string()
      .regex(/^[1-9]\d*$/)
      .transform(Number)
      .pipe(z.int().positive()),
  }),
};
export function CreditForm({ operation, card, account, review, busy }) {
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm({
    resolver: zodResolver(fields[operation]),
    defaultValues: {
      onlineEnabled: card.onlineEnabled,
      internationalEnabled: card.internationalEnabled,
    },
  });
  const input = (name, label, help, mode = "text") => (
    <Field
      label={label}
      help={help}
      error={errors[name] && "Check the value and try again."}
    >
      <Input {...register(name)} inputMode={mode} />
    </Field>
  );
  const checkbox = (name, label) => (
    <label className="card-check">
      <input type="checkbox" {...register(name)} />
      {label}
    </label>
  );
  return (
    <form
      className="customer-form"
      onSubmit={handleSubmit((values) => {
        const body = { ...values };
        if (operation === "controls")
          for (const key of Object.keys(body))
            if (body[key] === card[key]) delete body[key];
        if (operation === "payments") body.sourceAccountId = account.accountId;
        if (body.reason === "") delete body.reason;
        if (body.remark === "") delete body.remark;
        review(body);
      })}
      noValidate
    >
      {account && <p>{upiAccountLabel(account)}</p>}
      {["payments", "purchases"].includes(operation) &&
        input(
          "amount",
          "Amount (INR)",
          "Enter a positive amount with up to two decimal places.",
          "decimal",
        )}
      {operation === "purchases" && (
        <>
          {input("merchantName", "Merchant name", "Up to 160 characters.")}
          {input(
            "merchantCategory",
            "Merchant category",
            "Use 1–40 uppercase letters, digits or underscores, starting with a letter.",
          )}
          {checkbox("isInternational", "International purchase")}
          {checkbox("onlinePurchase", "Online purchase")}
        </>
      )}
      {operation === "controls" && (
        <>
          {checkbox("onlineEnabled", "Online purchases")}
          {checkbox("internationalEnabled", "International purchases")}
        </>
      )}
      {operation === "limit-requests" && (
        <>
          {input(
            "requestedLimit",
            "Proposed limit (INR)",
            "Enter a positive amount with up to two decimal places.",
            "decimal",
          )}
          {input("reason", "Reason (optional)", "Up to 500 characters.")}
        </>
      )}
      {operation === "payments" &&
        input("remark", "Remark (optional)", "Up to 500 characters.")}
      {operation === "redeem" &&
        input("points", "Points", "Enter a positive whole number.", "numeric")}
      <Button type="submit" disabled={busy}>
        Review
      </Button>
    </form>
  );
}
export function CreditPinForm({ operation, submit, busy, label }) {
  const purchase = operation === "purchases";
  const schema = purchase
    ? z.object({ pin: cardPin })
    : z
        .object({
          ...(operation === "changePin" && { currentPin: cardPin }),
          newPin: cardPin,
          confirmation: cardPin,
        })
        .refine((v) => v.newPin === v.confirmation, { path: ["confirmation"] });
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm({ resolver: zodResolver(schema) });
  const pin = (name, title) => (
    <Field
      label={title}
      error={
        errors[name] && "Use 4–12 digits and check that the new PINs match."
      }
    >
      <Input
        type="password"
        autoComplete="off"
        inputMode="numeric"
        {...register(name)}
      />
    </Field>
  );
  return (
    <form
      className="customer-form"
      onSubmit={handleSubmit((values) => {
        reset();
        delete values.confirmation;
        submit(values);
      })}
      noValidate
    >
      {purchase ? (
        pin("pin", "Credit card PIN")
      ) : (
        <>
          {operation === "changePin" &&
            pin("currentPin", "Current credit card PIN")}
          {pin("newPin", "New credit card PIN")}
          {pin("confirmation", "Confirm new PIN")}
        </>
      )}
      <Button disabled={busy} type="submit">
        {label}
      </Button>
    </form>
  );
}
