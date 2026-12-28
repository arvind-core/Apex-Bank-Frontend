import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Link } from "react-router";
import {
  loansPath,
  issuedLoanPath,
  loanProductPath,
  loanApplicationPath,
} from "@/shared/navigation/customer-paths";
import { Button } from "@/shared/ui/button";
import { Skeleton, StatePanel } from "@/shared/ui/feedback";
import { Money } from "./account-presentation";
import { useCustomer } from "./workspace-context";
import { Refresh } from "./read-state";
import { LoanAccounts } from "./loan-accounts";
import { LoanProduct } from "./loan-product";
import { LoanDialog } from "./loan-dialog";
import { useLoanDetailQuery } from "./loan-queries";
import { loanSession, loanIntent, loanMessage } from "./loan-actions";
import { openStatus, dateTime, useLoanDeadline } from "./loan-display";
import { LoanStatus, Terms, Facts, Figures } from "./loan-views";

function useActions(scope, query) {
  const { session, identity, userId } = useCustomer();
  const service = loanSession(session, identity);
  const [intent, setIntent] = useState(null);
  const [epoch, setEpoch] = useState(0);
  const trigger = useRef(null);
  const record = useSyncExternalStore(
    (notify) => {
      service?.listeners.add(notify);
      return () => service?.listeners.delete(notify);
    },
    () => service?.records.get(scope) ?? null,
  );
  const denied = [401, 403, 404].includes(query.error?.status);
  useLayoutEffect(() => {
    if (denied && service) {
      service.receipts.delete(scope);
      queueMicrotask(() => setIntent(null));
    }
  }, [denied, service, scope]);
  const receipt = service?.receipts.get(scope);
  const awaitingRefresh =
    !!receipt?.previousRead && receipt.previousRead === query.requestId;
  const blocked =
    !service ||
    !!record ||
    query.isFetching ||
    !!query.error ||
    awaitingRefresh;
  function open(event, values) {
    if (blocked && !values.recovery) return;
    trigger.current = event.currentTarget;
    setIntent(values.recovery ?? loanIntent({ ...values, userId }));
  }
  function finish(result) {
    if (result.stale || result.receipt) {
      setEpoch((v) => v + 1);
      if (result.stale) query.refetch();
    }
  }
  return {
    blocked,
    open,
    service,
    epoch,
    wait: service?.waits.get(scope),
    notice: (
      <div id="loan-status" tabIndex={-1} className="loan-notice">
        {!denied && record?.stage === "unknown" && (
          <section className="customer-panel">
            <p role="alert">
              Result not confirmed. Check the bank’s records before continuing.
            </p>
            <Button onClick={(e) => open(e, { recovery: record.intent })}>
              Check bank status
            </Button>
          </section>
        )}
        {!denied && receipt && <Receipt result={receipt} />}
      </div>
    ),
    dialog: intent && service && !denied && (
      <LoanDialog
        {...{ intent, trigger, service, record, finish }}
        latest={query.currentData}
        close={() => setIntent(null)}
      />
    ),
  };
}
function Receipt({ result }) {
  const { receipt, operation, replay } = result;
  const message =
    operation === "apply"
      ? "Application submitted"
      : operation === "change"
        ? "Disbursement account updated"
        : operation === "accept"
          ? "Offer accepted"
          : operation === "cancel"
            ? "Application cancelled"
            : "Offer declined";
  return (
    <section className="customer-panel" role="status">
      <h2>{message}</h2>
      <p>
        {replay ? "Original bank response" : "Confirmed response"}{" "}
        <LoanStatus status={receipt.status} />
      </p>
      {receipt.status === "DISBURSED" && receipt.loanId && (
        <>
          <p>Loan reference {receipt.loanId}</p>
          <Link className="customer-link" to={issuedLoanPath(receipt.loanId)}>
            View issued loan
          </Link>
        </>
      )}
      {receipt.status === "ACCEPTED_AWAITING_FUNDS" && (
        <p>
          {replay
            ? "The bank was awaiting funds at the time of this response."
            : "Funds have yet to be disbursed."}
        </p>
      )}
      <Link
        className="customer-link"
        to={loanApplicationPath(receipt.applicationId)}
      >
        View current application
      </Link>
    </section>
  );
}
function BankReview({ application: a }) {
  const r = a.review;
  if (!r) return null;
  const offer = r.decision === "APPROVE_WITH_DIFFERENT_AMOUNT";
  return (
    <section className="customer-panel">
      <h2>
        {offer
          ? "Revised offer"
          : r.decision === "REJECT"
            ? "Application rejected"
            : "Original request approved"}
      </h2>
      {r.reason && <p>{r.reason}</p>}
      <Facts
        rows={[
          ["Reviewed", dateTime(r.reviewedAt)],
          ...(offer
            ? [
                ["Requested", <Money value={a.requestedAmount} />],
                ["Revised amount", <Money value={r.approvedAmount} />],
                ["Annual interest", a.terms.annualInterestRate + "%"],
                ["Tenure", a.requestedTenureMonths + " months"],
              ]
            : []),
          ...(r.offerRespondedAt
            ? [
                [
                  a.status === "DECLINED" ? "Declined" : "Accepted",
                  dateTime(r.offerRespondedAt),
                ],
              ]
            : []),
        ]}
      />
      {offer && <Figures figures={r.offerAmounts} />}
    </section>
  );
}
function Application({ application: a, actions, query }) {
  const open = openStatus(a.status);
  const expired = useLoanDeadline(a, open ? a.validTill : null, query.refetch);
  const permitted = open && !expired && a.clock && !actions.blocked;
  const offer = a.status === "OFFER_PENDING";
  const awaiting = a.status === "ACCEPTED_AWAITING_FUNDS";
  const review = (operation) => (event, account, consent) =>
    actions.open(event, { operation, application: a, account, consent });
  return (
    <>
      <Link className="customer-link" to={loansPath}>
        Back to applications
      </Link>
      <div className="customer-columns">
        <section className="customer-panel">
          <div className="customer-section-heading">
            <h2>Loan application</h2>
            <LoanStatus status={a.status} />
          </div>
          <p className="muted">Application reference {a.applicationId}</p>
          <Facts
            rows={[
              ["Requested", <Money value={a.requestedAmount} />],
              ["Tenure", a.requestedTenureMonths + " months"],
              ["Review branch", a.branchId],
              ["Product reference", a.loanProductId],
              ["Product version", a.productVersion],
              ["Submitted", dateTime(a.createdAt)],
              ["Updated", dateTime(a.updatedAt)],
              ["Deadline", dateTime(a.validTill)],
              ...(a.loanId ? [["Loan reference", a.loanId]] : []),
            ]}
          />
          {a.status === "DISBURSED" && a.loanId && (
            <Link className="customer-link" to={issuedLoanPath(a.loanId)}>
              View issued loan
            </Link>
          )}
          {expired && (
            <p role="alert">
              The deadline has passed. Refresh for the bank’s latest status.
            </p>
          )}
          {open && !a.clock && (
            <p role="alert">
              Refresh to confirm the bank’s time before continuing.
            </p>
          )}
          {awaiting && (
            <p>
              Funds have yet to be disbursed. The bank can process this accepted
              offer before its deadline without another acceptance.
            </p>
          )}
          {a.replacementRequired && (
            <p role="alert">
              Choose another eligible account and verify a new EMI mandate.
            </p>
          )}
          {a.status === "PENDING_REVIEW" &&
            a.cancellationAllowed &&
            permitted && (
              <Button variant="secondary" onClick={review("cancel")}>
                Cancel application
              </Button>
            )}
          {!open && (
            <Link
              className="customer-link"
              to={loanProductPath(a.loanProductId)}
            >
              View product for a new application
            </Link>
          )}
        </section>
        <BankReview application={a} />
        <section className="customer-panel">
          <h2>Disbursement and automatic EMI debits</h2>
          {a.disbursementAccountId ? (
            <Facts
              rows={[
                ["Account reference", a.disbursementAccountId],
                ["Mandate verified", dateTime(a.mandateVerifiedAt)],
              ]}
            />
          ) : (
            <p>
              Choose a disbursement account before the bank can release funds.
            </p>
          )}
          {open && !expired && (
            <LoanAccounts
              key={actions.epoch + a.updatedAt + a.status}
              operation="change"
              application={a}
              blocked={!permitted}
              review={review("change")}
            />
          )}
        </section>
        {offer && !expired && (
          <section className="customer-panel">
            <h2>Respond to the offer</h2>
            <p>
              To accept, verify the current account and agree to automatic EMI
              debits. Change the account first if needed.
            </p>
            <LoanAccounts
              key={actions.epoch + a.updatedAt}
              operation="accept"
              application={a}
              blocked={!permitted}
              review={review("accept")}
            />
            <Button
              variant="secondary"
              disabled={!permitted}
              onClick={review("decline")}
            >
              Decline offer
            </Button>
          </section>
        )}
        <section className="customer-panel">
          <h2>Terms at submission</h2>
          <Terms terms={a.terms} full />
        </section>
      </div>
    </>
  );
}
export function LoanDetail({ id, products }) {
  const { userId } = useCustomer();
  const query = useLoanDetailQuery(
    { userId, id, products },
    { refetchOnMountOrArgChange: true },
  );
  const actions = useActions(
    (products ? "product/" : "application/") + id,
    query,
  );
  const data = query.currentData;
  return (
    <>
      <div className="customer-section-heading">
        <Refresh
          query={query}
          label={products ? "Refresh product" : "Refresh application"}
        />
      </div>
      {actions.notice}
      {query.error ? (
        <StatePanel
          error
          heading={products ? "Product unavailable" : "Application unavailable"}
        >
          {[401, 403, 404].includes(query.error.status)
            ? "This information is unavailable."
            : loanMessage(query.error)}
        </StatePanel>
      ) : !data || data.discarded ? (
        <Skeleton label="Loading details…" />
      ) : products ? (
        <LoanProduct product={data} {...{ actions, query }} />
      ) : (
        <Application application={data} {...{ actions, query }} />
      )}
      {actions.dialog}
    </>
  );
}
