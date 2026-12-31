import { useHistoryRoute, useList } from "./history-view";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Link, useLocation } from "react-router";
import { Download, Mail } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Skeleton, StatusBadge } from "@/shared/ui/feedback";
import { useClock } from "@/shared/verification/clock";
import { useRetryReady } from "@/shared/http/use-retry-ready";
import {
  resendPath,
  statementFilePath,
  statements,
  dayMs,
  instantMs,
} from "@/shared/http/history-paths";
import {
  historyPath,
  statementsPath,
  statementPath,
} from "@/shared/navigation/customer-paths";
import { useCustomer } from "./workspace-context";
import {
  bankNow,
  useCustomerStatementQuery,
  useCustomerStatementStatusQuery,
  useCustomerStatementsInfiniteQuery,
} from "./history-queries";
import {
  available,
  canResend,
  eligibility,
  statementError,
} from "./statement-operation";
import { StatementForm } from "./statement-form";
import {
  BackLink,
  BankTime,
  Filters,
  InvalidPage,
  RecordLink,
  Results,
} from "./history-controls";
import { ReadButton, ReadFailure, Refresh } from "./read-state";

function useStatementActions() {
  const { statementService: service } = useCustomer();
  const view = useSyncExternalStore(service.subscribe, service.get);
  const controller = useRef(null);
  useLayoutEffect(() => {
    controller.current = new AbortController();
    const current = controller.current;
    return () => current.abort();
  }, []);
  useEffect(() => {
    if (view.stage !== "unknown" || !view.recoverable) return;
    const timer = setInterval(service.check, 1000);
    service.check();
    window.addEventListener("focus", service.check);
    document.addEventListener("visibilitychange", service.check);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", service.check);
      document.removeEventListener("visibilitychange", service.check);
    };
  }, [service, view]);
  return {
    service,
    view,
    controller,
    submit: (input) => service.submit(input, controller.current.signal),
  };
}

function Operation({ actions }) {
  const { view, submit } = actions;
  const { pathname } = useLocation();
  const { target, stage, error, receipt, recoverable, retryAt } = view;
  const heading = useRef(null);
  useLayoutEffect(() => {
    if (stage === "unknown" || stage === "confirmed" || stage === "rejected")
      heading.current?.focus();
  }, [stage]);
  if (stage === "idle" && !error) return null;
  if (target !== pathname) {
    return ["unknown", "submitting"].includes(stage) ? (
      <section className="customer-panel">
        <p role="status">A statement action needs your attention.</p>
        <Link className="customer-link" to={target}>
          Return to previous request
        </Link>
      </section>
    ) : null;
  }
  return (
    <section
      className="customer-panel history-review"
      ref={heading}
      tabIndex={-1}
    >
      {stage === "submitting" && (
        <p role="status">Waiting for the bank’s response…</p>
      )}
      {stage === "unknown" && (
        <>
          <h2>Outcome unknown</h2>
          <p role="alert">
            The bank may have received your request. Check its status or contact
            support before trying again. Signing out or reloading clears this
            session’s retry.
          </p>
          {recoverable ? (
            <ReadButton onClick={() => submit(null)} retryAt={retryAt}>
              Retry original {target === statementsPath ? "request" : "resend"}
            </ReadButton>
          ) : (
            <p>Safe retry is unavailable. Check with the bank.</p>
          )}
        </>
      )}
      {error && (
        <p className="feedback-error" role="alert">
          {error}
        </p>
      )}
      {receipt && (
        <div role="status">
          <h2>
            {receipt.resendRequestId
              ? "Resend queued"
              : "Statement request accepted"}
          </h2>
          {receipt.resendRequestId ? (
            <p>
              The bank queued an email for this statement. Delivery is pending
              confirmation.
            </p>
          ) : (
            <>
              <p>
                {receipt.format} · <BankTime value={receipt.requestedAt} />
              </p>
              <p>
                Generation normally runs overnight. Check the request for its
                current status.
              </p>
              <Link
                className="customer-link"
                to={statementPath(receipt.statementRequestId)}
              >
                View statement request
              </Link>
            </>
          )}
        </div>
      )}
    </section>
  );
}

const pending = (item) => ["REQUESTED", "PROCESSING"].includes(item?.status);
function useFileClock(item) {
  const delay = item?.expiresAt
    ? Math.max(0, Date.parse(item.expiresAt) - item.clock.server)
    : 0;
  return useClock(
    delay ? item.clock.mono + delay : 0,
    delay ? item.clock.wall + delay : 0,
    1000,
  );
}
function Metadata({ item, expired }) {
  return (
    <>
      <div className="customer-section-heading">
        <strong>{item.format} statement</strong>
        <StatusBadge status={item.status} />
      </div>
      <dl className="customer-facts">
        <dt>Requested</dt>
        <dd>
          <BankTime value={item.requestedAt} />
        </dd>
        {item.readyAt && (
          <>
            <dt>Ready</dt>
            <dd>
              <BankTime value={item.readyAt} />
            </dd>
            <dt>Expires</dt>
            <dd>
              <BankTime value={item.expiresAt} />
            </dd>
          </>
        )}
      </dl>
      {expired && <p>File expired</p>}
      {item.failureCode && (
        <p>
          {item.failureCode === "STATEMENT_LIMIT_EXCEEDED"
            ? "Statement limit exceeded. Request a shorter date range."
            : "Statement generation failed. You can request another statement."}
        </p>
      )}
    </>
  );
}
function StatementRows({ items, clock }) {
  const now = useClock(clock.mono + dayMs, clock.wall + dayMs, 1000);
  return (
    <ul className="customer-panel customer-rows">
      {items.map((item) => (
        <li key={item.statementRequestId}>
          <RecordLink to={statementPath(item.statementRequestId)}>
            <Metadata
              item={item}
              expired={
                item.expiresAt &&
                Date.parse(item.expiresAt) <= bankNow(clock, now)
              }
            />
            <span className="customer-link">View request</span>
          </RecordLink>
        </li>
      ))}
    </ul>
  );
}
function Cooldown({ policy }) {
  const { clock, expiry } = policy;
  const delay = instantMs(expiry) - clock.server;
  const now = useClock(clock.mono + delay, clock.wall + delay, 1000);
  const seconds = Math.max(
    0,
    Math.ceil((instantMs(expiry) - bankNow(clock, now)) / 1000),
  );
  return (
    <section className="customer-panel">
      <h2>New request on hold</h2>
      <p>
        Check availability after <BankTime value={expiry} />
      </p>
      <p>
        Time remaining {Math.floor(seconds / 3600)}h{" "}
        {Math.floor(seconds / 60) % 60}m {seconds % 60}s
      </p>
      {seconds === 0 && <p>Select Refresh statements to check availability.</p>}
    </section>
  );
}
function Request({ actions, preselect, queries, checkAvailability }) {
  const { view, service, submit } = actions;
  const policy = eligibility(
    queries.map((q) => (q.isSuccess && !q.isFetching ? q.currentData : null)),
  );
  const error = queries.find((q) => q.error)?.error;
  const retryAt = Math.max(...queries.map((q) => q.error?.retryAt ?? 0));
  const writeWait = service.wait(statements);
  const canWrite = useRetryReady(writeWait);
  if (["unknown", "submitting"].includes(view.stage)) return null;
  if (error)
    return (
      <section className="customer-panel">
        <p role="alert">
          Unable to check request availability. {statementError(error)}
        </p>
        <ReadButton
          busy={queries.some((q) => q.isFetching)}
          retryAt={retryAt}
          onClick={checkAvailability}
        >
          Check availability
        </ReadButton>
      </section>
    );
  if (!policy) return <Skeleton label="Checking statement availability…" />;
  if (policy.pending)
    return (
      <section className="customer-panel">
        <h2>Statement pending</h2>
        <p>
          Generation normally runs overnight. Select Refresh statements to check
          progress.
        </p>
        <RecordLink
          to={statementPath(policy.pending.statementRequestId)}
          className="customer-link"
        >
          View pending request
        </RecordLink>
      </section>
    );
  if (!policy.allowed) return <Cooldown policy={policy} />;
  if (!canWrite)
    return (
      <section className="customer-panel">
        <p>Wait before submitting another statement request.</p>
        <ReadButton retryAt={writeWait} onClick={checkAvailability}>
          Check availability
        </ReadButton>
      </section>
    );
  return (
    <StatementForm policy={policy} submit={submit} preselect={preselect} />
  );
}

export function Statements() {
  const route = useHistoryRoute();
  return route === statementsPath ? <StatementList /> : <InvalidPage />;
}
function StatementList() {
  const { userId, historyMemory } = useCustomer();
  const list = useList();
  const actions = useStatementActions();
  const query = useCustomerStatementsInfiniteQuery(
    { userId, filters: list.filters, version: list.version },
    { refetchOnMountOrArgChange: true },
  );
  const requested = useCustomerStatementStatusQuery(
    { userId, status: "REQUESTED" },
    { refetchOnMountOrArgChange: true },
  );
  const processing = useCustomerStatementStatusQuery(
    { userId, status: "PROCESSING" },
    { refetchOnMountOrArgChange: true },
  );
  const ready = useCustomerStatementStatusQuery(
    { userId, status: "READY" },
    { refetchOnMountOrArgChange: true },
  );
  const queries = [requested, processing, ready];
  const retryAt = Math.max(
    ...[query, ...queries].map((q) => q.error?.retryAt ?? 0),
  );
  const checking = queries.some((q) => q.isFetching);
  const checkAvailability = () => {
    if (!checking && retryAt <= Date.now())
      queries.forEach((status) => status.refetch());
  };
  const refresh = () => {
    query.refetch();
    checkAvailability();
  };
  const [preselect] = useState(() => historyMemory.selection.get("account"));
  useLayoutEffect(() => {
    historyMemory.selection.delete("account");
  }, [historyMemory]);
  return (
    <div className="customer-page">
      <header>
        <Link to={historyPath} className="customer-link">
          ← Back to History
        </Link>
        <div className="customer-page-header">
          <h1>Statements</h1>
          <Refresh
            label="Refresh statements"
            showLabel
            query={{
              ...query,
              isFetching: query.isFetching || checking,
              refetch: refresh,
            }}
            retryAt={retryAt}
          />
        </div>
      </header>
      <Operation actions={actions} />
      <Request
        actions={actions}
        preselect={preselect}
        queries={queries}
        checkAvailability={checkAvailability}
      />
      <h2>Statement requests</h2>
      <Filters statement list={list} />
      <Results statement query={query} refresh={query.refetch}>
        {(items) => (
          <StatementRows
            items={items}
            clock={query.currentData.pages.at(-1).clock}
          />
        )}
      </Results>
    </div>
  );
}

export function Statement() {
  const route = useHistoryRoute();
  const id = useLocation().pathname.split("/").at(-1);
  return route && route === statementPath(id) ? (
    <StatementDetail key={id} id={id} />
  ) : (
    <InvalidPage />
  );
}
function StatementDetail({ id }) {
  const { userId } = useCustomer();
  const actions = useStatementActions();
  const query = useCustomerStatementQuery(
    { userId, id },
    { refetchOnMountOrArgChange: true },
  );
  const item = query.isSuccess && !query.isFetching ? query.currentData : null;
  const clock = useFileClock(item);
  const ready = available(item, clock);
  const resendAllowed = canResend(item, clock);
  const [review, setReview] = useState(false);
  const [file, setFile] = useState(null);
  const { service, view, controller, submit } = actions;
  const heading = useRef(null);
  const inFlight = useRef(false);
  useLayoutEffect(() => {
    if (review) heading.current?.focus();
  }, [review]);
  if (!resendAllowed && review) setReview(false);
  async function download() {
    if (inFlight.current || !available(item)) return;
    inFlight.current = true;
    setFile({ busy: true });
    const signal = controller.current.signal;
    const result = await service.downloadFile(item, signal);
    if (!signal.aborted)
      setFile(result ?? { error: "The download is unavailable." });
    inFlight.current = false;
  }
  return (
    <div className="customer-page">
      <header>
        <BackLink statement />
        <div className="customer-page-header">
          <h1>Statement details</h1>
          <Refresh label="Refresh statement" query={query} showLabel />
        </div>
      </header>
      <Operation actions={actions} />
      {query.error ? (
        <ReadFailure
          error={{ ...query.error, message: statementError(query.error) }}
          retry={query.refetch}
          busy={query.isFetching}
        />
      ) : !item ? (
        <Skeleton label="Loading statement details…" />
      ) : (
        <section className="customer-panel">
          <Metadata item={item} expired={item.status === "READY" && !ready} />
          {pending(item) && (
            <p>
              Generation normally runs overnight. Select Refresh statement to
              check progress.
            </p>
          )}
          {ready && service.unavailable(id) && (
            <p role="alert">File unavailable. Check with the bank.</p>
          )}
          {ready && !service.unavailable(id) && (
            <>
              <p>
                Downloaded files may remain on this device. Keep them private.
              </p>
              <div className="customer-actions">
                <ReadButton
                  busy={file?.busy}
                  retryAt={service.wait(statementFilePath(id))}
                  onClick={download}
                >
                  <Download size={16} aria-hidden="true" />
                  Download {item.format}
                </ReadButton>
                {resendAllowed &&
                  !["unknown", "submitting"].includes(view.stage) &&
                  !review && (
                    <ReadButton
                      retryAt={service.wait(resendPath(id))}
                      onClick={() => {
                        if (canResend(item)) setReview(true);
                      }}
                    >
                      <Mail size={16} aria-hidden="true" />
                      Resend by email
                    </ReadButton>
                  )}
              </div>
              {!resendAllowed && (
                <p>Resending requires more than 105 seconds of file access.</p>
              )}
            </>
          )}
        </section>
      )}
      {file?.busy && <p role="status">Checking the file…</p>}
      {file?.error && <p role="alert">{file.error} No file saved.</p>}
      {file?.saved && <p role="status">Download started.</p>}
      {resendAllowed && review && (
        <section
          ref={heading}
          tabIndex={-1}
          className="customer-panel history-review"
        >
          <h2>Confirm resend</h2>
          <p>
            Queue this {item.format} statement for delivery to your registered
            email. The expiry time stays the same.
          </p>
          <div className="customer-actions">
            <Button
              onClick={() => {
                setReview(false);
                if (!canResend(item) || !navigator.onLine) return;
                submit({ id, format: item.format, expiresAt: item.expiresAt });
              }}
            >
              Confirm resend
            </Button>
            <Button onClick={() => setReview(false)} variant="secondary">
              Cancel
            </Button>
          </div>
        </section>
      )}
    </div>
  );
}
