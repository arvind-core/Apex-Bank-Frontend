import { useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { formatBankDate } from "@/shared/format";
import { paise } from "@/shared/http/payment-receipt";
import { useClock } from "@/shared/verification/clock";
import {
  issuedPaymentsPath,
  issuedEmiPath,
  transactionPath,
} from "@/shared/navigation/customer-paths";
import { Overlay } from "@/shared/ui/overlay";
import { Button } from "@/shared/ui/button";
import { Field, Input } from "@/shared/ui/form";
import { Skeleton } from "@/shared/ui/feedback";
import { Mask, Money } from "./account-presentation";
import { VerificationForm } from "./card-operation";
import { Facts } from "./loan-views";
import { upiAccountLabel } from "./labels";
import { useCustomerAccountsInfiniteQuery } from "./queries";
import { ReadButton } from "./read-state";
import { issuedDetailArg, useIssuedDetailQuery } from "./servicing-queries";
import {
  executeServicing,
  checkServicing,
  reviewNewServicing,
  servicingScope,
  servicingRetained,
  retentionDeadline,
  servicingMessage,
} from "./servicing-actions";
import { beforeEnd } from "./upi-operation";

const labels = {
  mandate: ["Change automatic EMI account", "Confirm account change"],
  DUE: ["Pay oldest due EMI", "Confirm EMI payment"],
  ADVANCE: ["Pay future EMIs in advance", "Confirm advance payment"],
  closure: ["Early full closure", "Confirm full closure"],
};
const failedLabel =
  "The bank recorded an unsuccessful attempt for insufficient funds. No money was debited or allocated.";
const formatTime = (value) => formatBankDate(value) + " IST";

function Quote({ price }) {
  return (
    <Facts
      rows={[
        ["Business date (IST)", formatBankDate(price.asOf)],
        ["Outstanding principal", <Money value={price.principal} />],
        [
          "Earned unpaid interest",
          <Money value={price.earnedUnpaidInterest} />,
        ],
        ["Overdue charges", <Money value={price.overdueCharges} />],
        ["Closure fee", <Money value={price.closureFee} />],
        ["Full settlement", <Money value={price.amount} />],
      ]}
    />
  );
}
function ClosurePreview({ userId, id, children }) {
  const query = useIssuedDetailQuery(
    issuedDetailArg(userId, id, "early-closure-quote"),
    {
      refetchOnMountOrArgChange: true,
    },
  );
  const price =
    query.isSuccess &&
    !query.isFetching &&
    !query.currentData?.discarded &&
    query.currentData;
  return (
    <>
      {query.isFetching && <Skeleton label="Requesting a closure quote…" />}
      {query.error && (
        <div role="alert">
          <p>{servicingMessage(query.error)}</p>
          <ReadButton
            busy={query.isFetching}
            retryAt={query.error.retryAt}
            onClick={query.refetch}
          >
            Refresh closure quote
          </ReadButton>
        </div>
      )}
      {price && (
        <>
          <Quote price={price} />
          <p>
            Full settlement closes the loan and waives unearned future interest.
          </p>
          {children}
        </>
      )}
    </>
  );
}
function SourceForm({ context, selection, contract, busy, submit }) {
  const { identity } = context;
  const [accountId, select] = useState("");
  const [quantity, setQuantity] = useState("1");
  const query = useCustomerAccountsInfiniteQuery(
    { userId: identity.userId },
    { refetchOnMountOrArgChange: true },
  );
  const { operation, mode } = selection;
  const mandate = operation === "mandate";
  const advance = mode === "ADVANCE";
  const rows = [401, 403, 404].includes(query.error?.status)
    ? []
    : (query.currentData?.pages.flatMap((page) => page.items) ?? []);
  const accounts = [
    ...new Map(
      rows
        .filter(
          (item) =>
            ["ACTIVE", "SUSPENDED"].includes(item.status) &&
            (!mandate || item.accountId !== contract.loan.emiPaymentAccountId),
        )
        .map((item) => [item.accountId, item]),
    ).values(),
  ];
  const count = /^[0-9]{1,3}$/.test(quantity) ? Number(quantity) : 0;
  const eligible = accounts.some((item) => item.accountId === accountId);
  return (
    <form
      className="loan-review"
      onSubmit={(event) => {
        event.preventDefault();
        if (eligible && !busy)
          submit({
            ...selection,
            accountId,
            ...(mode && { count: advance ? count : 1 }),
          });
      }}
    >
      {query.isFetching && <Skeleton label="Loading owned accounts…" />}
      {query.error && <p role="alert">Some account choices are unavailable.</p>}
      <Field label={mandate ? "New automatic EMI account" : "Source account"}>
        <select
          className="input"
          value={accountId}
          onChange={(event) => select(event.target.value)}
          required
          disabled={busy}
        >
          <option value="">Choose an account</option>
          {accounts.map((account) => (
            <option key={account.accountId} value={account.accountId}>
              {upiAccountLabel(account)} · {account.branch.name}
              {account.accountId === contract.loan.emiPaymentAccountId
                ? " (automatic EMI account)"
                : ""}
            </option>
          ))}
        </select>
      </Field>
      {advance && (
        <Field label="Number of future installments">
          <Input
            type="number"
            min="1"
            max={contract.summary.installmentsRemaining}
            step="1"
            value={quantity}
            onChange={(event) => setQuantity(event.target.value)}
            disabled={busy}
            required
          />
        </Field>
      )}
      {!query.isFetching && !query.error && !accounts.length && (
        <p>No account choices are available on this page.</p>
      )}
      <div className="dialog-actions">
        {query.hasNextPage && (
          <ReadButton
            busy={query.isFetching || busy}
            retryAt={query.error?.retryAt}
            onClick={query.fetchNextPage}
          >
            Load more accounts
          </ReadButton>
        )}
        {query.error && !query.hasNextPage && (
          <ReadButton
            busy={query.isFetching || busy}
            retryAt={query.error.retryAt}
            onClick={query.refetch}
          >
            Refresh accounts
          </ReadButton>
        )}
        <Button
          type="submit"
          disabled={
            busy ||
            !eligible ||
            (advance &&
              (count < 1 || count > contract.summary.installmentsRemaining))
          }
        >
          {busy ? "Checking bank details…" : "Review request"}
        </Button>
      </div>
    </form>
  );
}
function ReviewedRequest({ intent, account }) {
  const { operation, routing, contract, rows, price, total } = intent;
  const selection = account
    ? upiAccountLabel(account) + " · " + account.branch.name
    : routing.accountType +
      " " +
      routing.maskedAccountNumber +
      " · " +
      routing.ifsc;
  const balance = account && String(account.balance);
  const short =
    total &&
    balance &&
    /^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(balance) &&
    paise(balance) < paise(total);
  return (
    <>
      <Facts
        rows={[
          ...(operation === "mandate"
            ? [
                [
                  "Current automatic EMI account",
                  <Mask value={"•••• " + contract.emiPaymentAccountLastFour} />,
                ],
              ]
            : []),
          [
            operation === "mandate"
              ? "New automatic EMI account"
              : "Source account",
            selection,
          ],
          ...(balance && operation !== "mandate"
            ? [["Last read account balance", <Money value={balance} />]]
            : []),
        ]}
      />
      {short && (
        <p>
          The displayed balance may be short. The bank checks the available
          balance when you confirm.
        </p>
      )}
      {operation === "mandate" && (
        <p>
          The bank replaces the current account in one step. Future automatic
          debits use this account. The loan’s servicing branch and original
          disbursement stay the same.
        </p>
      )}
      {operation === "closure" && (
        <>
          <Quote price={price} />
          <p>
            Confirming settles the full loan and waives unearned future
            interest.
          </p>
        </>
      )}
      {operation === "payment" && (
        <>
          <h3>Reviewed payment selection</h3>
          <Facts
            rows={[
              ["Business date (IST)", formatBankDate(price.asOf)],
              ["Principal", <Money value={intent.principal} />],
              ["Interest", <Money value={intent.interest} />],
              ["Assessed late charges", <Money value={intent.charges} />],
              ["Total to pay", <Money value={total} />],
            ]}
          />
          <ol
            className="loan-allocations loan-review-allocations"
            aria-label="Installments in the reviewed payment"
          >
            {rows.map((row) => (
              <li key={row.emiId}>
                Installment {row.installmentNumber} ·{" "}
                {formatBankDate(row.dueDate)} · <Money value={row.amount} />
              </li>
            ))}
          </ol>
          {intent.mode === "ADVANCE" && intent.remaining === "0" && (
            <p>Paying all remaining installments can close the loan.</p>
          )}
        </>
      )}
    </>
  );
}

export function ServicingReceipt({ receipt, intent }) {
  if (!receipt || !intent) return null;
  if (intent.operation === "mandate")
    return (
      <p>
        Automatic EMI account changed to{" "}
        <Mask value={intent.routing.maskedAccountNumber} />.
      </p>
    );
  return (
    <>
      <p>
        {intent.operation === "closure"
          ? "Early closure confirmed"
          : "EMI payment confirmed"}{" "}
        · <Money value={receipt.totalPaid} />
      </p>
      {receipt.closedAt && <p>Closed at {formatTime(receipt.closedAt)}</p>}
      <Link
        className="customer-link"
        to={transactionPath(receipt.paymentReference)}
      >
        {receipt.paymentReference}
      </Link>
      {receipt.paidEmis?.length === 1 && (
        <Link
          className="customer-link"
          to={issuedEmiPath(intent.id, receipt.paidEmis[0])}
        >
          View paid installment
        </Link>
      )}
    </>
  );
}

export function ServicingDialog({
  context,
  selection,
  contract,
  record,
  close,
  trigger,
}) {
  const controller = useRef(null);
  const focus = useRef(null);
  const acting = useRef(false);
  const [review, setReview] = useState(null);
  const [outstanding, setOutstanding] = useState(record);
  const [proof, setProof] = useState(null);
  const [checked, setChecked] = useState(false);
  const [refused, setRefused] = useState(false);
  const [again, setAgain] = useState(false);
  const [answer, setAnswer] = useState(null);
  const [error, setError] = useState("");
  const [blocked, setBlocked] = useState(false);
  const [busy, setBusy] = useState(false);
  const intent = outstanding?.intent ?? review?.intent;
  const request = intent ?? selection;
  const [title, confirm] = labels[request.mode ?? request.operation];
  const retention = retentionDeadline(outstanding);
  const wait = context.service.waits.get(servicingScope(request.id));
  const deadlines = [retention, wait, proof?.end, proof?.resend].filter(
    Boolean,
  );
  const time = useClock(
    Math.max(0, ...deadlines.map((end) => end.mono)),
    Math.max(0, ...deadlines.map((end) => end.wall)),
    1000,
  );
  const retained = !outstanding || servicingRetained(outstanding, time);
  const liveProof = beforeEnd(proof?.end, time) ? proof : null;
  const cooling = (end) =>
    end && (time.wall < end.wall || time.mono < end.mono);
  const paused = cooling(wait);
  const expired = !!proof && !liveProof;
  const recovering = outstanding && !again;
  useLayoutEffect(() => {
    const task = new AbortController();
    controller.current = task;
    return () => task.abort();
  }, []);
  useLayoutEffect(() => {
    if (!busy) focus.current?.focus();
  }, [busy, error, proof, checked, refused, answer, review]);

  useLayoutEffect(() => {
    if (!expired || busy) return;
    queueMicrotask(() => {
      setProof(null);
      if (outstanding) {
        setAgain(false);
        setChecked(false);
        setError(
          "Verification expired. Check bank status to recover the original response.",
        );
      } else {
        setBlocked(true);
        setError("Verification expired. Close and start a new review.");
      }
    });
  }, [expired, busy, outstanding]);

  async function run(stage, value) {
    const signal = controller.current.signal;
    if (acting.current || signal.aborted || paused || !retained) return;
    acting.current = true;
    setBusy(true);
    setError("");
    const args = { ...context, signal };
    try {
      const result =
        stage === "selection"
          ? await reviewNewServicing(args, value)
          : stage === "check"
            ? await checkServicing(args, outstanding)
            : await executeServicing(args, {
                intent,
                stage,
                proof: ["start", "verify", "final"].includes(stage)
                  ? liveProof
                  : undefined,
                code: value,
                recovery: !!outstanding,
              });
      if (signal.aborted) return;
      if (result.intent) setReview(result);
      if (result.checked) setChecked(result.status);
      if (result.reviewed) {
        setAgain(true);
        setProof(null);
      }
      if (result.proof) setProof(result.proof);
      if (result.unknown) {
        setOutstanding(result.unknown);
        setAgain(false);
        setRefused(Boolean(result.refused));
        setChecked(false);
        if (result.refused) setProof(null);
      }
      if (result.message) setError(result.message);
      if (result.stale && stage !== "selection" && stage !== "check") {
        setProof(null);
        setBlocked(!outstanding);
        if (outstanding) {
          setAgain(false);
          setChecked(false);
        }
      }
      if (result.receipt || result.failed) {
        setAnswer(result);
        setProof(null);
      }
    } catch {
      if (!signal.aborted)
        setError("The bank could not confirm the details. Try again.");
    } finally {
      acting.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }

  const source = contract ? (
    <SourceForm
      context={context}
      selection={selection}
      contract={contract}
      busy={busy}
      submit={(value) => run("selection", value)}
    />
  ) : (
    <p role="alert">Refresh loan details before choosing a payment account.</p>
  );
  return (
    <Overlay
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title={
        answer ? "Bank response" : recovering ? "Recover loan operation" : title
      }
      description={
        answer
          ? "Response to the reviewed request."
          : recovering
            ? "Check the current loan before requesting the original response."
            : "Review the bank details and verify by email before confirming."
      }
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        const button = trigger;
        if (button?.isConnected && !button.disabled) button.focus();
        else
          (
            document.querySelector("#servicing-status:not(:empty)") ??
            document.getElementById("main")
          )?.focus();
      }}
    >
      <div className="loan-review">
        {busy && <p role="status">Checking with the bank…</p>}
        {error && (
          <p role="alert" className="feedback-error" tabIndex={-1} ref={focus}>
            {error}
          </p>
        )}
        {answer ? (
          <>
            <div role="status" tabIndex={-1} ref={focus}>
              {answer.failed ? (
                failedLabel
              ) : (
                <ServicingReceipt receipt={answer.receipt} intent={intent} />
              )}
            </div>
            {intent.operation !== "mandate" && (
              <Link
                className="customer-link"
                to={issuedPaymentsPath(intent.id)}
              >
                View loan payment history
              </Link>
            )}
          </>
        ) : !intent ? (
          selection.operation === "closure" ? (
            <ClosurePreview userId={selection.userId} id={selection.id}>
              {source}
            </ClosurePreview>
          ) : (
            source
          )
        ) : (
          <>
            <ReviewedRequest intent={intent} account={review?.account} />
            {recovering ? (
              <>
                <p role="status" tabIndex={-1} ref={error ? undefined : focus}>
                  The original result is unconfirmed.
                  {checked &&
                    (checked === "CLOSED"
                      ? " The loan is currently closed."
                      : " The loan is currently active.")}
                  {!retained && " The same-key recovery window has ended."}
                  {refused &&
                    " The bank requested verification. You can review the unchanged original request if it is still eligible."}
                </p>
                {retained && (
                  <div className="dialog-actions">
                    <Button
                      variant="secondary"
                      disabled={busy || paused}
                      onClick={() => run("check")}
                    >
                      Check bank status
                    </Button>
                    {checked && !refused && liveProof?.verified && (
                      <Button
                        disabled={busy || paused}
                        onClick={() => run("final")}
                      >
                        Retry original request
                      </Button>
                    )}
                    {checked && !refused && (
                      <Button
                        disabled={busy || paused}
                        onClick={() => run("lookup")}
                      >
                        Recover original response
                      </Button>
                    )}
                    {refused && (
                      <Button
                        disabled={busy || paused}
                        onClick={() => run("review")}
                      >
                        Review original request
                      </Button>
                    )}
                  </div>
                )}
              </>
            ) : (
              <>
                {expired && (
                  <p role="alert">
                    Verification expired.{" "}
                    {outstanding
                      ? "Close and check bank status again."
                      : "Close and start a new review."}
                  </p>
                )}
                {liveProof && (
                  <p
                    role="status"
                    tabIndex={-1}
                    ref={liveProof.verified && !error ? focus : undefined}
                  >
                    {liveProof.verified
                      ? "Email verified. Confirm the reviewed request before "
                      : "Check your email. Code valid until "}
                    {formatTime(liveProof.expiry)}.
                  </p>
                )}
                {!blocked && !expired && (
                  <>
                    {liveProof && !liveProof.verified ? (
                      <>
                        <VerificationForm
                          length={liveProof.codeLength}
                          busy={busy || paused}
                          focus={error ? undefined : focus}
                          onVerify={({ code }) => run("verify", code)}
                        />
                        <Button
                          variant="secondary"
                          disabled={busy || paused || cooling(liveProof.resend)}
                          onClick={() => run("start")}
                        >
                          Resend code
                        </Button>
                      </>
                    ) : (
                      <Button
                        ref={liveProof || error ? undefined : focus}
                        disabled={busy || paused}
                        onClick={() => run(liveProof ? "final" : "start")}
                      >
                        {liveProof ? confirm : "Send email code"}
                      </Button>
                    )}
                  </>
                )}
              </>
            )}
            {paused && <p role="status">Wait before asking the bank again.</p>}
          </>
        )}
        <Button variant="secondary" onClick={close}>
          {answer || outstanding ? "Done" : "Cancel"}
        </Button>
      </div>
    </Overlay>
  );
}
