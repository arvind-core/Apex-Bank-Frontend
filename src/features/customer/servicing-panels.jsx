import { useEffect, useReducer, useState } from "react";
import { useStore } from "react-redux";
import { Button } from "@/shared/ui/button";
import { ReadButton } from "./read-state";
import { useCustomer } from "./workspace-context";
import { Mask } from "./account-presentation";
import { servicingScope, servicingSession } from "./servicing-actions";
import { ServicingDialog, ServicingReceipt } from "./servicing-dialog";

export function ServicingActions({ id, data, query, expired }) {
  const { session, identity, userId } = useCustomer();
  const store = useStore();
  const service = servicingSession(session, identity);
  const scope = servicingScope(id);
  const [, redraw] = useReducer((value) => value + 1, 0);
  const [dialog, setDialog] = useState(null);
  useEffect(() => {
    service?.listeners.add(redraw);
    return () => service?.listeners.delete(redraw);
  }, [service]);
  if (!service) return null;

  const record = service.records.get(scope);
  const prior = service.receipts.get(scope);
  const refreshPending = prior?.previousRead === query.requestId;
  const active = data?.loan.status === "ACTIVE";
  const stale =
    !query.isSuccess ||
    query.isFetching ||
    refreshPending ||
    !data?.clock ||
    expired;
  const disabled = stale || !!record;
  const next = data?.loan.nextEmi;
  const due = next && next.dueDate <= data.summary.earlyClosure.asOf;
  function open(event, operation, mode) {
    setDialog({
      trigger: event.currentTarget,
      selection: { userId, id, operation, ...(mode && { mode }) },
    });
  }
  return (
    <>
      <div id="servicing-status" className="loan-notice" tabIndex={-1}>
        {prior && (
          <section className="customer-panel">
            <h3>Latest bank response</h3>
            {prior.failed && (
              <p>
                The bank recorded an unsuccessful attempt for insufficient
                funds. No money was debited or allocated.
              </p>
            )}
            <ServicingReceipt receipt={prior.receipt} intent={prior.intent} />
            {prior.failed && prior.previousSuccess && (
              <>
                <h4>Previous confirmed response</h4>
                <ServicingReceipt {...prior.previousSuccess} />
              </>
            )}
            {(query.isError || refreshPending) && (
              <p>
                Refresh current loan details before starting another operation.
              </p>
            )}
          </section>
        )}
        {record?.stage === "unknown" && (
          <section className="customer-panel">
            <h3>Original result unconfirmed</h3>
            <p>
              Check with the bank and recover the original response before
              starting another operation on this loan.
            </p>
            <Button
              onClick={(event) =>
                setDialog({ trigger: event.currentTarget, record })
              }
            >
              Check or recover operation
            </Button>
          </section>
        )}
        {!dialog && record?.stage === "sending" && (
          <p role="status">Waiting for the bank’s response…</p>
        )}
      </div>
      {data && (
        <div className="customer-columns">
          <section className="customer-panel">
            <h3>Automatic EMI account</h3>
            <p>
              <Mask value={"•••• " + data.loan.emiPaymentAccountLastFour} />
            </p>
            <p>Automatic collection uses one designated account.</p>
            {active && (
              <Button
                variant="secondary"
                disabled={disabled}
                onClick={(event) => open(event, "mandate")}
              >
                Change automatic EMI account
              </Button>
            )}
          </section>
          {active && (
            <>
              <section className="customer-panel">
                <h3>Manual EMI payments</h3>
                <p>
                  {due
                    ? "Pay the oldest unpaid installment first."
                    : next
                      ? "You can review consecutive future installments for advance payment."
                      : "There is no payable installment in the current schedule."}
                </p>
                <div className="customer-actions">
                  <Button
                    disabled={disabled || !due}
                    onClick={(event) => open(event, "payment", "DUE")}
                  >
                    Pay due EMI
                  </Button>
                  <Button
                    variant="secondary"
                    disabled={disabled || !next || !!due}
                    onClick={(event) => open(event, "payment", "ADVANCE")}
                  >
                    Advance EMIs
                  </Button>
                </div>
              </section>
              <section className="customer-panel">
                <h3>Early full closure</h3>
                <p>
                  Review the bank’s current settlement amount, including earned
                  interest, overdue charges and the closure fee.
                </p>
                <Button
                  variant="secondary"
                  disabled={disabled}
                  onClick={(event) => open(event, "closure")}
                >
                  Get closure quote
                </Button>
              </section>
            </>
          )}
        </div>
      )}
      {active && stale && !query.isFetching && (
        <div className="customer-actions">
          <p>Refresh to verify the current loan and bank business date.</p>
          <ReadButton
            busy={query.isFetching}
            retryAt={query.error?.retryAt}
            onClick={query.refetch}
          >
            Refresh servicing details
          </ReadButton>
        </div>
      )}
      {dialog && (
        <ServicingDialog
          {...dialog}
          context={{ store, session, identity, service }}
          contract={data}
          close={() => setDialog(null)}
        />
      )}
    </>
  );
}
