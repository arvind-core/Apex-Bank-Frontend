import { statusLabel, openStatus, dateTime } from "./loan-display";
import { Fragment } from "react";
import { formatInr } from "@/shared/format";
import { Link } from "react-router";
import { CheckCircle2, Clock, CircleAlert, ArrowRight } from "lucide-react";
import {
  loanApplicationPath,
  loanProductPath,
} from "@/shared/navigation/customer-paths";
import { Button } from "@/shared/ui/button";
import { Skeleton, StatePanel } from "@/shared/ui/feedback";
import { Money } from "./account-presentation";
import { ReadButton } from "./read-state";
import { validUntil } from "./loan-queries";
import { loanMessage } from "./loan-actions";

export function LoanStatus({ status }) {
  const done = status === "DISBURSED";
  const Icon = done ? CheckCircle2 : openStatus(status) ? Clock : CircleAlert;
  return (
    <span
      className={
        "status-badge " +
        (done ? "positive" : status === "OFFER_PENDING" ? "warning" : "muted")
      }
    >
      <Icon size={16} aria-hidden="true" />
      {statusLabel(status)}
    </span>
  );
}
export function Facts({ rows }) {
  return (
    <dl className="customer-facts loan-facts">
      {rows.map(([label, value]) => (
        <Fragment key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </Fragment>
      ))}
    </dl>
  );
}
export function Terms({ terms: t, full }) {
  return (
    <Facts
      rows={[
        ["Annual interest", t.annualInterestRate + "%"],
        [
          "Amount",
          formatInr(t.minimumAmount) + " – " + formatInr(t.maximumAmount),
        ],
        [
          "Tenure",
          t.minimumTenureMonths + "–" + t.maximumTenureMonths + " months",
        ],
        ...(full
          ? [
              ["Processing fee", t.processingFeeRate + "%"],
              ["Early closure fee", t.earlyClosureFeeRate + "%"],
              ["Overdue fee", formatInr(t.overdueFee)],
              ["Age", t.minimumAge + "–" + t.maximumAge + " years"],
              ["Minimum Trust Score", t.minimumTrustScore],
            ]
          : []),
      ]}
    />
  );
}
export function Figures({ figures: v }) {
  return (
    <Facts
      rows={[
        ["Processing fee withheld", <Money value={v.processingFee} />],
        ["Net proceeds", <Money value={v.netProceeds} />],
        ["Regular EMI", <Money value={v.regularEmi} />],
        ["Final EMI", <Money value={v.finalEmi} />],
        ["Total interest", <Money value={v.totalInterest} />],
        [
          "Total installments payable",
          <Money value={v.totalInstallmentsPayable} />,
        ],
      ]}
    />
  );
}
export function LoanRow({ item, clock }) {
  if (item.productId)
    return (
      <li className="customer-panel">
        <div>
          <h2>{item.name}</h2>
          <p className="muted">{item.code}</p>
        </div>
        {item.description && <p>{item.description}</p>}
        <Terms terms={item.terms} />
        <Link className="customer-link" to={loanProductPath(item.productId)}>
          View product <ArrowRight size={17} aria-hidden="true" />
        </Link>
      </li>
    );
  return (
    <li className="customer-panel">
      <div className="customer-section-heading">
        <LoanStatus status={item.status} />
        <strong>
          <Money value={item.requestedAmount} />
        </strong>
      </div>
      <p className="muted">Product reference {item.loanProductId}</p>
      {openStatus(item.status) && (
        <p>
          {clock && !validUntil({ clock }, item.validTill)
            ? "Deadline passed"
            : "Valid until"}{" "}
          {dateTime(item.validTill)}
        </p>
      )}
      <Link
        className="customer-link"
        to={loanApplicationPath(item.applicationId)}
      >
        View application <ArrowRight size={17} aria-hidden="true" />
      </Link>
    </li>
  );
}
export function LoanList({ query, products, filtered }) {
  const pages = query.currentData?.pages ?? [];
  const count = pages.reduce((n, p) => n + p.content.length, 0);
  const failed = query.error;
  const later = !!count && query.isFetchNextPageError;
  if (failed && !later)
    return (
      <StatePanel
        error
        heading={products ? "Products unavailable" : "Applications unavailable"}
        action={
          <ReadButton
            onClick={query.refetch}
            busy={query.isFetching}
            retryAt={failed.retryAt}
          >
            Try again
          </ReadButton>
        }
      >
        {loanMessage(failed)}
      </StatePanel>
    );
  if (!pages.length)
    return (
      <Skeleton
        label={products ? "Loading products…" : "Loading applications…"}
      />
    );
  if (!count)
    return (
      <StatePanel
        heading={
          products
            ? "No products available"
            : filtered
              ? "No matching applications"
              : "No applications yet"
        }
      >
        {products
          ? "Check again later."
          : filtered
            ? "Change the filters or reset them."
            : "Browse products to preview an EMI and apply."}
      </StatePanel>
    );
  return (
    <>
      <ul className="loan-grid">
        {pages.map((page) =>
          page.content.map((item) => (
            <LoanRow
              key={item.productId ?? item.applicationId}
              item={item}
              clock={page.clock}
            />
          )),
        )}
      </ul>
      {later && (
        <p role="alert" className="feedback-error">
          Couldn’t load the next page. The previous results are still here.
        </p>
      )}
      {query.hasNextPage && (
        <ReadButton
          busy={query.isFetching}
          retryAt={failed?.retryAt}
          onClick={() => query.fetchNextPage()}
        >
          {query.isFetchingNextPage
            ? "Loading more…"
            : later
              ? "Retry loading more"
              : "Load more"}
        </ReadButton>
      )}
    </>
  );
}
