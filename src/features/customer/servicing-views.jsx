import { useEffect, useState } from "react";
import { Link } from "react-router";
import { skipToken } from "@reduxjs/toolkit/query";
import { formatBankDate } from "@/shared/format";
import { businessDay } from "@/shared/http/history-paths";
import {
  servicingFilters,
  emiStates,
  loanStates,
} from "@/shared/http/servicing-paths";
import {
  issuedLoanPath,
  issuedSchedulePath,
  issuedEmiPath,
  issuedPaymentsPath,
  loanApplicationPath,
  transactionPath,
} from "@/shared/navigation/customer-paths";
import { Button } from "@/shared/ui/button";
import { Field, Input } from "@/shared/ui/form";
import { Skeleton, StatePanel } from "@/shared/ui/feedback";
import { useCustomer } from "./workspace-context";
import { Mask, Money } from "./account-presentation";
import { Facts } from "./loan-views";
import { ReadButton, Refresh } from "./read-state";
import { isTransient } from "./queries";
import { useLoanPagesInfiniteQuery } from "./loan-queries";
import {
  issuedDetailArg,
  useIssuedDetailQuery,
  useIssuedPagesInfiniteQuery,
} from "./servicing-queries";
import { ServicingActions } from "./servicing-panels";
import { useLoanDeadline } from "./loan-display";
import { nextDay, istStart } from "@/shared/http/history-paths";

const labels = {
  portfolio: "My loans",
  emis: "EMI schedule",
  payments: "Loan payment history",
};
const states = {
  ACTIVE: "Active",
  CLOSED: "Closed",
  PENDING: "Pending",
  OVERDUE: "Overdue",
  PAID: "Paid",
  EARLY_SETTLED: "Early settled",
  WAIVED: "Waived",
  SUCCESS: "Successful",
  FAILED: "Failed",
};
const methods = {
  LOAN_EMI_DUE: "Due EMI payment",
  LOAN_EMI_ADVANCE: "Advance EMI payment",
  LOAN_EMI_AUTOMATIC: "Automatic EMI debit",
  LOAN_EARLY_CLOSURE: "Early loan closure",
};
const refetch = { refetchOnMountOrArgChange: true };
const ist = (value) => formatBankDate(value) + " IST";

function Status({ value }) {
  const tone = ["ACTIVE", "PAID", "SUCCESS"].includes(value)
    ? "positive"
    : ["OVERDUE", "FAILED"].includes(value)
      ? "warning"
      : "muted";
  return <span className={"status-badge " + tone}>{states[value]}</span>;
}
function LoanLinks({ id, section }) {
  return (
    <nav aria-label="Issued loan" className="customer-actions">
      <Link
        className="customer-link"
        to={issuedLoanPath(id)}
        aria-current={section === "detail" ? "page" : undefined}
      >
        Loan details
      </Link>
      <Link
        className="customer-link"
        to={issuedSchedulePath(id)}
        aria-current={section === "emis" ? "page" : undefined}
      >
        EMI schedule
      </Link>
      <Link
        className="customer-link"
        to={issuedPaymentsPath(id)}
        aria-current={section === "payments" ? "page" : undefined}
      >
        Payment history
      </Link>
    </nav>
  );
}
function Filters({ kind, names, apply }) {
  const [error, setError] = useState("");
  const portfolio = kind === "portfolio";
  const schedule = kind === "emis";
  const statuses = portfolio ? loanStates : schedule ? emiStates : [];
  function submit(event) {
    event.preventDefault();
    const values = Object.fromEntries(
      [...new FormData(event.currentTarget)].filter(([, value]) => value),
    );
    const parsed = servicingFilters[kind].safeParse(values);
    if (!parsed.success) {
      setError("Enter valid dates in order from earliest to latest.");
      return;
    }
    setError("");
    apply(parsed.data);
  }
  return (
    <form
      className="customer-panel loan-filters"
      onSubmit={submit}
      onReset={() => {
        setError("");
        apply({});
      }}
    >
      <div className="customer-actions">
        {!!statuses.length && (
          <Field label="Status">
            <select className="input" name="status">
              <option value="">All statuses</option>
              {statuses.map((value) => (
                <option key={value} value={value}>
                  {states[value]}
                </option>
              ))}
            </select>
          </Field>
        )}
        {portfolio && names.size > 0 && (
          <Field label="Loan product">
            <select className="input" name="loanProductId">
              <option value="">All products</option>
              {[...names].map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
        )}
        <Field label={schedule ? "Due from (IST)" : "From date (IST)"}>
          <Input
            type="date"
            name={schedule ? "dueFrom" : "fromDate"}
            min="0001-01-01"
            max="9999-12-31"
          />
        </Field>
        <Field label={schedule ? "Due through (IST)" : "Through date (IST)"}>
          <Input
            type="date"
            name={schedule ? "dueTo" : "toDate"}
            min="0001-01-01"
            max="9999-12-31"
          />
        </Field>
      </div>
      {error && (
        <p role="alert" className="feedback-error">
          {error}
        </p>
      )}
      <div className="customer-actions">
        <Button type="submit">Apply filters</Button>
        <Button variant="secondary" type="reset">
          Reset filters
        </Button>
      </div>
    </form>
  );
}
function Failure({ query, later, children }) {
  return (
    <StatePanel
      error
      heading={
        later ? "Couldn’t load more results" : "Loan information unavailable"
      }
      action={
        ![401, 403].includes(query.error.status) && (
          <ReadButton
            busy={query.isFetching}
            retryAt={query.error.retryAt}
            onClick={later ? query.fetchNextPage : query.refetch}
          >
            {later ? "Retry loading more" : "Try again"}
          </ReadButton>
        )
      }
    >
      {children ?? "Check the link or try again."}
    </StatePanel>
  );
}
function NextEmi({ next, day }) {
  return next ? (
    <span>
      <Money value={next.amount} /> · {formatBankDate(next.dueDate)}
      {day && next.dueDate <= day && (
        <> · {next.dueDate === day ? "Due today" : "Overdue"}</>
      )}
    </span>
  ) : (
    "No upcoming installment"
  );
}
function PortfolioRow({ item, day, name }) {
  return (
    <li className="customer-panel">
      <div className="customer-section-heading">
        <h3>{name ?? "Loan"}</h3>
        <Status value={item.status} />
      </div>
      {!name && <p className="muted">Product reference {item.loanProductId}</p>}
      <Facts
        rows={[
          ["Original principal", <Money value={item.principal} />],
          [
            "Outstanding principal",
            <Money value={item.outstandingPrincipal} />,
          ],
          ["Next scheduled EMI", <NextEmi next={item.nextEmi} day={day} />],
          [
            "Automatic EMI account",
            <Mask value={"•••• " + item.emiPaymentAccountLastFour} />,
          ],
        ]}
      />
      <Link className="customer-link" to={issuedLoanPath(item.loanId)}>
        View loan details
      </Link>
    </li>
  );
}
function EmiFacts({ item }) {
  return (
    <Facts
      rows={[
        ["Due date", formatBankDate(item.dueDate)],
        ["Scheduled EMI", <Money value={item.amount} />],
        ["Scheduled principal", <Money value={item.principal} />],
        ["Scheduled interest", <Money value={item.interest} />],
        [
          "Principal after this installment in the original schedule",
          <Money value={item.remainingPrincipal} />,
        ],
        ["Late charge recorded by the bank", <Money value={item.lateCharge} />],
        ...(item.paidAt
          ? [
              [
                item.status === "PAID" ? "Paid at" : "Settled at",
                ist(item.paidAt),
              ],
            ]
          : []),
      ]}
    />
  );
}
function EmiRow({ id, item }) {
  return (
    <li className="customer-panel">
      <div className="customer-section-heading">
        <h3>Installment {item.installmentNumber}</h3>
        <Status value={item.status} />
      </div>
      <EmiFacts item={item} />
      <Link className="customer-link" to={issuedEmiPath(id, item.emiId)}>
        View installment {item.installmentNumber}
      </Link>
    </li>
  );
}
function PaymentRow({ id, item }) {
  const failed = item.status === "FAILED";
  return (
    <li className="customer-panel">
      <div className="customer-section-heading">
        <h3>{methods[item.method]}</h3>
        <Status value={item.status} />
      </div>
      <Facts
        rows={[
          [failed ? "Attempted at" : "Posted at", ist(item.postedAt)],
          [
            failed ? "Attempted amount" : "Amount debited",
            <Money value={item.amount} />,
          ],
          ["Principal", <Money value={item.principal} />],
          ["Interest", <Money value={item.interest} />],
          ["Charges", <Money value={item.charges} />],
          ...(item.closureFee === null
            ? []
            : [
                [
                  "Closure fee included in charges",
                  <Money value={item.closureFee} />,
                ],
              ]),
          ["Source account reference", item.sourceAccountId],
          ["Installments allocated", item.installments.length],
        ]}
      />
      {failed && (
        <p>
          {item.failureReason === "INSUFFICIENT_FUNDS"
            ? "Insufficient funds. "
            : ""}
          The bank recorded no debit or installment allocation.
        </p>
      )}
      {item.installments.length > 0 && (
        <details>
          <summary>Allocated installments</summary>
          <ol className="loan-allocations">
            {item.installments.map((emi) => (
              <li key={emi}>
                <Link className="text-link" to={issuedEmiPath(id, emi)}>
                  {emi}
                </Link>
              </li>
            ))}
          </ol>
        </details>
      )}
      <Link
        className="customer-link"
        to={transactionPath(item.paymentReference)}
      >
        {item.paymentReference}
      </Link>
    </li>
  );
}
function Slices({ kind, id }) {
  const { userId, historyMemory } = useCustomer();
  const [filters, setFilters] = useState({});
  const [known, setKnown] = useState(
    () => new Map(historyMemory.selection.get("issuedLoanProducts")),
  );
  const portfolio = kind === "portfolio";
  const query = useIssuedPagesInfiniteQuery(
    { userId, id, kind, filters },
    refetch,
  );
  const catalog = useLoanPagesInfiniteQuery(
    portfolio ? { userId, products: true, filters: {} } : skipToken,
  );
  const denied = [401, 403, 404].includes(query.error?.status);
  const pages = denied ? [] : (query.currentData?.pages ?? []);
  const names = new Map(known);
  for (const page of catalog.currentData?.pages ?? [])
    for (const product of page.content)
      names.set(product.productId, product.name);
  if (portfolio)
    for (const page of pages)
      for (const item of page.content)
        if (!names.has(item.loanProductId))
          names.set(item.loanProductId, item.loanProductId);
  const hasRows = pages.some((page) => page.content.length);
  const failedNext = query.isFetchNextPageError && hasRows;
  return (
    <>
      {!portfolio && <LoanLinks id={id} section={kind} />}
      <div className="customer-section-heading">
        <h2>{labels[kind]}</h2>
        <Refresh
          query={query}
          label={"Refresh " + labels[kind].toLowerCase()}
        />
      </div>
      <Filters
        kind={kind}
        names={names}
        apply={(value) => {
          setKnown(names);
          if (portfolio)
            historyMemory.selection.set("issuedLoanProducts", names);
          setFilters(value);
          if (JSON.stringify(value) === JSON.stringify(filters))
            query.refetch();
        }}
      />
      {kind === "payments" && (
        <p className="muted">
          Automatic debit outcomes appear here when the bank records a payment
          attempt.
        </p>
      )}
      {query.isFetching && !hasRows && (
        <Skeleton label={"Loading " + labels[kind].toLowerCase() + "…"} />
      )}
      {query.error && (
        <Failure query={query} later={failedNext}>
          {hasRows && (failedNext || isTransient(query.error.status))
            ? "Previously loaded results are shown."
            : undefined}
        </Failure>
      )}
      {!query.isFetching && !query.error && !hasRows && (
        <StatePanel
          heading={
            Object.keys(filters).length
              ? "No results match these filters"
              : portfolio
                ? "No issued loans"
                : kind === "emis"
                  ? "No installments available"
                  : "No payments recorded"
          }
        >
          {portfolio && "Disbursed loans appear here."}
        </StatePanel>
      )}
      {hasRows && (
        <ul className="loan-grid">
          {pages.flatMap((page) =>
            page.content.map((item) => {
              if (kind === "payments")
                return (
                  <PaymentRow key={item.paymentReference} id={id} item={item} />
                );
              if (kind === "emis")
                return <EmiRow key={item.emiId} id={id} item={item} />;
              const name = names.get(item.loanProductId);
              return (
                <PortfolioRow
                  key={item.loanId}
                  item={item}
                  name={name === item.loanProductId ? null : name}
                  day={
                    page.lowerClock
                      ? businessDay(page.lowerClock.server)
                      : undefined
                  }
                />
              );
            }),
          )}
        </ul>
      )}
      {hasRows && query.hasNextPage && !query.error && (
        <ReadButton busy={query.isFetching} onClick={query.fetchNextPage}>
          Load more
        </ReadButton>
      )}
    </>
  );
}
function EmiDetail({ id, emiId }) {
  const { userId } = useCustomer();
  const query = useIssuedDetailQuery(
    issuedDetailArg(userId, id, "emi", emiId),
    refetch,
  );
  const item = !query.error && !query.isFetching ? query.currentData : null;
  return (
    <>
      <LoanLinks id={id} section="emis" />
      <div className="customer-section-heading">
        <h2>
          {item
            ? "Installment " + item.installmentNumber
            : "Installment details"}
        </h2>
        <Refresh query={query} label="Refresh installment" />
      </div>
      {query.isFetching && <Skeleton label="Loading installment…" />}
      {query.error && <Failure query={query} />}
      {item && !item.discarded && (
        <div className="customer-columns">
          <section className="customer-panel">
            <div className="customer-section-heading">
              <h3>Scheduled installment</h3>
              <Status value={item.status} />
            </div>
            <EmiFacts item={item} />
            {item.status === "WAIVED" && (
              <p>
                The early settlement may include principal and earned interest.
                Unearned future interest was waived.
              </p>
            )}
            {(item.status === "PENDING" || item.status === "OVERDUE") && (
              <Link className="customer-link" to={issuedLoanPath(id)}>
                Review loan payment options
              </Link>
            )}
          </section>
          <section className="customer-panel">
            <h3>Automatic collection schedule</h3>
            <Facts
              rows={[
                ["Scheduled first attempt", ist(item.firstAttemptAt)],
                ["Scheduled first retry", ist(item.firstRetryAt)],
                ["Scheduled final retry", ist(item.finalRetryAt)],
                ["Late charge threshold", ist(item.lateChargeAt)],
              ]}
            />
            <p>
              These are scheduled times. Check payment history for recorded
              debits or failures, and refresh for the latest installment status.
            </p>
            <Link className="customer-link" to={issuedPaymentsPath(id)}>
              View recorded payments
            </Link>
          </section>
        </div>
      )}
    </>
  );
}
function Summary({ data }) {
  const { loan, summary } = data;
  return (
    <>
      <div className="customer-columns">
        <section className="customer-panel">
          <h3>Repayment summary</h3>
          <Facts
            rows={[
              [
                "Outstanding principal",
                <Money value={loan.outstandingPrincipal} />,
              ],
              [
                "Remaining scheduled payments",
                <Money value={summary.remainingScheduledAmount} />,
              ],
              ["Total paid", <Money value={summary.totalPaid} />],
              [
                "Estimated settlement before closure fee",
                <Money value={summary.outstandingAmount} />,
              ],
              [
                "Next scheduled EMI",
                <NextEmi next={loan.nextEmi} day={summary.earlyClosure.asOf} />,
              ],
              ["Installments paid", summary.installmentsPaid],
              ["Remaining", summary.installmentsRemaining],
              ["Overdue", summary.overdueInstallments],
            ]}
          />
          {loan.nextEmi && (
            <p className="muted">
              The scheduled EMI can exclude assessed late charges.
            </p>
          )}
        </section>
        <section className="customer-panel">
          <h3>Original loan terms</h3>
          <Facts
            rows={[
              ["Original principal", <Money value={loan.principal} />],
              ["Origination date", formatBankDate(loan.originationDate)],
              ["Annual interest rate", loan.annualInterestRate + "%"],
              ["Tenure", loan.tenureMonths + " months"],
              ["Processing fee withheld", <Money value={loan.processingFee} />],
              ["Net proceeds", <Money value={loan.netProceeds} />],
              ["Regular EMI", <Money value={loan.regularEmi} />],
              ["Final EMI", <Money value={loan.finalEmi} />],
              ["Scheduled interest", <Money value={loan.totalInterest} />],
              ["Early closure fee rate", loan.earlyClosureFeeRate + "%"],
              ["Contract overdue fee", <Money value={loan.overdueFee} />],
            ]}
          />
          <details>
            <summary>Loan and account references</summary>
            <Facts
              rows={[
                ["Product reference", loan.loanProductId],
                ["Product version", loan.productVersion],
                ["Origination branch", loan.originationBranchId],
                ["Servicing branch", loan.servicingBranchId],
                ["Disbursement account reference", loan.disbursementAccountId],
              ]}
            />
            <Link
              className="customer-link"
              to={loanApplicationPath(loan.applicationId)}
            >
              View original application
            </Link>
          </details>
        </section>
      </div>
    </>
  );
}
function IssuedDetail({ id }) {
  const { userId, historyMemory } = useCustomer();
  const query = useIssuedDetailQuery(issuedDetailArg(userId, id), refetch);
  const denied = [401, 403, 404].includes(query.error?.status);
  const data =
    !denied && !query.currentData?.discarded ? query.currentData : null;
  const productId = data?.loan.loanProductId;
  useEffect(() => {
    if (!productId || !query.isSuccess) return;
    const known = new Map(historyMemory.selection.get("issuedLoanProducts"));
    if (!known.has(productId)) {
      known.set(productId, productId);
      historyMemory.selection.set("issuedLoanProducts", known);
    }
  }, [productId, historyMemory, query.isSuccess]);
  const asOf = data?.summary.earlyClosure.asOf;
  const midnight =
    asOf && asOf !== "9999-12-31" ? istStart(nextDay(asOf)) : null;
  const expired = useLoanDeadline(data, midnight, query.refetch);
  return (
    <>
      <LoanLinks id={id} section="detail" />
      <div className="customer-section-heading">
        <h2>Loan details</h2>
        <Refresh query={query} label="Refresh loan" />
      </div>
      {query.isFetching && !data && <Skeleton label="Loading loan details…" />}
      {query.error && <Failure query={query} />}
      {data && (
        <>
          <div className="customer-section-heading">
            <p>Loan reference {id}</p>
            <Status value={data.loan.status} />
          </div>
          <Summary data={data} />
        </>
      )}
      {!denied && (
        <ServicingActions id={id} data={data} query={query} expired={expired} />
      )}
    </>
  );
}
export function IssuedLoans({ route }) {
  if (route.kind === "detail") return <IssuedDetail id={route.id} />;
  if (route.kind === "emi")
    return <EmiDetail id={route.id} emiId={route.emiId} />;
  return <Slices {...route} />;
}
