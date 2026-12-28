import { useLayoutEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Link } from "react-router";
import { formatBankDate, formatInr } from "@/shared/format";
import { principal } from "@/shared/http/loan-paths";
import { istStart, nextDay } from "@/shared/http/history-paths";
import { loanProductsPath } from "@/shared/navigation/customer-paths";
import { Field, Input } from "@/shared/ui/form";
import { Button } from "@/shared/ui/button";
import { Money } from "./account-presentation";
import { useCustomer } from "./workspace-context";
import { LoanAccounts } from "./loan-accounts";
import { useLoanDeadline } from "./loan-display";
import { Facts, Terms, Figures } from "./loan-views";
import { requestPreview } from "./loan-actions";
import { paise } from "@/shared/http/payment-receipt";
import { useRetryReady } from "@/shared/http/use-retry-ready";

function fields(t) {
  const amount =
    "Enter an amount between " +
    formatInr(t.minimumAmount) +
    " and " +
    formatInr(t.maximumAmount) +
    " with up to two decimal places.";
  const months =
    "Enter whole months from " +
    t.minimumTenureMonths +
    " to " +
    t.maximumTenureMonths +
    ".";
  return z.object({
    amount: z
      .string()
      .refine(
        (value) =>
          principal.safeParse(value).success &&
          paise(value) >= paise(t.minimumAmount) &&
          paise(value) <= paise(t.maximumAmount),
        amount,
      ),
    tenureMonths: z
      .string()
      .refine(
        (value) =>
          /^[1-9]\d{0,2}$/.test(value) &&
          Number(value) >= t.minimumTenureMonths &&
          Number(value) <= t.maximumTenureMonths,
        months,
      )
      .transform(Number),
  });
}
export function LoanProduct({ product, actions, query }) {
  const { session, identity } = useCustomer();
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm({ resolver: zodResolver(fields(product.terms)) });
  const task = useRef(null);
  const canPreview =
    useRetryReady(actions.wait?.wall) && !query.isFetching && !actions.blocked;
  const [busyVersion, setBusyVersion] = useState(null);
  const busy = busyVersion === product.version;
  const [quote, setQuote] = useState(null);
  const [message, setMessage] = useState("");
  const preview =
    quote?.version === product.version && quote?.epoch === actions.epoch
      ? quote.preview
      : null;
  const expired = useLoanDeadline(
    product,
    preview && istStart(nextDay(preview.assumedDisbursementDate)),
    query.refetch,
  );
  function clear() {
    task.current?.abort();
    task.current = null;
    setBusyVersion(null);
    setQuote(null);
    setMessage("");
  }
  useLayoutEffect(() => {
    return () => {
      task.current?.abort();
      task.current = null;
    };
  }, [product.version]);
  const submit = async (body) => {
    if (task.current || !canPreview) return;
    const controller = new AbortController();
    task.current = controller;
    setQuote(null);
    setMessage("");
    setBusyVersion(product.version);
    const guard = () =>
      !controller.signal.aborted && task.current === controller;
    const result = await requestPreview({
      service: actions.service,
      session,
      identity,
      product,
      body,
      guard,
      signal: controller.signal,
    });
    if (!guard()) return;
    task.current = null;
    setBusyVersion(null);
    if (result.preview)
      setQuote({
        preview: result.preview,
        version: product.version,
        epoch: actions.epoch,
      });
    if (result.message) setMessage(result.message);
    if (result.refresh) query.refetch();
  };
  return (
    <>
      <Link className="customer-link" to={loanProductsPath}>
        Back to products
      </Link>
      <div className="customer-columns">
        <section className="customer-panel">
          <h2>{product.name}</h2>
          <p className="muted">
            {product.code} · Version {product.version}
          </p>
          {product.description && <p>{product.description}</p>}
          <Terms terms={product.terms} full />
        </section>
        <section className="customer-panel">
          <h2>Preview EMI</h2>
          <form
            className="customer-form"
            onChange={clear}
            onSubmit={(event) => handleSubmit(submit)(event)}
            noValidate
          >
            <Field label="Amount (₹)" error={errors.amount?.message}>
              <Input {...register("amount")} inputMode="decimal" />
            </Field>
            <Field label="Tenure (months)" error={errors.tenureMonths?.message}>
              <Input {...register("tenureMonths")} inputMode="numeric" />
            </Field>
            <Button type="submit" disabled={!canPreview || busy}>
              {busy ? "Calculating…" : "Preview EMI"}
            </Button>
          </form>
          {message && (
            <p role="alert" className="feedback-error">
              {message}
            </p>
          )}
        </section>
      </div>
      {preview && (
        <div className="customer-columns">
          <section className="customer-panel">
            <h2>Indicative repayment</h2>
            <Facts
              rows={[
                ["Requested amount", <Money value={preview.grossAmount} />],
                ["Tenure", preview.tenureMonths + " months"],
                ["Annual interest", preview.annualInterestRate + "%"],
                [
                  "Assumed disbursement",
                  formatBankDate(preview.assumedDisbursementDate) + " IST",
                ],
                [
                  "First due date",
                  formatBankDate(preview.firstDueDate) + " IST",
                ],
              ]}
            />
            <Figures figures={preview} />
            <p className="muted">Approval and actual dates may differ.</p>
          </section>
          <section className="customer-panel">
            <h2>Apply for this loan</h2>
            {expired ? (
              <p role="alert">
                The assumed date has passed. Preview the EMI again.
              </p>
            ) : (
              <LoanAccounts
                key={product.version + ":" + actions.epoch}
                operation="apply"
                blocked={actions.blocked || query.isFetching || !product.clock}
                review={(event, account, consent) =>
                  actions.open(event, {
                    operation: "apply",
                    product,
                    preview,
                    account,
                    consent,
                  })
                }
              />
            )}
          </section>
        </div>
      )}
    </>
  );
}
