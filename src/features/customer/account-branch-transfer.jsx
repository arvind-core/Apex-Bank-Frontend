import { skipToken } from "@reduxjs/toolkit/query";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useForm } from "react-hook-form";
import * as z from "zod/mini";
import { formatBankDate } from "@/shared/format";
import { useRetryReady } from "@/shared/http/use-retry-ready";
import { Button } from "@/shared/ui/button";
import { Skeleton } from "@/shared/ui/feedback";
import { Overlay } from "@/shared/ui/overlay";
import { Mask } from "./account-presentation";
import { useClosureClock } from "./closure-clock";
import { closureApi } from "./closure-queries";
import { accountLabel } from "./labels";
import { customerApi } from "./queries";
import { ReadButton } from "./read-state";
import { useCustomer } from "./workspace-context";
import {
  beforeDeadline,
  branchVersion,
  canCancelTransfer,
  openStages,
  pendingStages,
  transferAccountVersion,
  transferDeadline,
  transferLabels,
  transferReason,
  transferStatuses,
  transferVersion,
  transferVisible,
} from "./branch-transfer-contract";
import { transferApi } from "./branch-transfer-queries";

const empty = [];
const reasonForm = z.object({ reason: transferReason });

function Time({ value }) {
  return (
    <time dateTime={value}>{formatBankDate(value, { seconds: true })} IST</time>
  );
}

function WorkflowStatus({ status }) {
  return <span className="status-badge muted">{transferLabels[status]}</span>;
}

function Progress({ row }) {
  const {
    status,
    outcome,
    sourceApprovedAt,
    destinationApprovedAt,
    scheduledAt,
    resolvedAt,
  } = row;
  const cancelled = status === "CANCELLED";
  const active = pendingStages.indexOf(status);
  function approval(index, time, rejection) {
    if (time)
      return (
        <>
          Approved on <Time value={time} />
        </>
      );
    if (outcome === rejection)
      return (
        <>
          Rejected on <Time value={resolvedAt} />
        </>
      );
    if (active === index)
      return index === 0 ? "Awaiting review" : "Awaiting a different Manager";
    if (cancelled && (index === 0 || sourceApprovedAt))
      return "Cancelled before approval";
    return active === 0
      ? "Waiting for current branch approval"
      : "Did not start";
  }
  return (
    <ol className="grid gap-2 pl-6 list-decimal">
      <li>
        <strong>Current branch review</strong>
        <p>{approval(0, sourceApprovedAt, "SOURCE_REJECTED")}</p>
      </li>
      <li>
        <strong>Destination review</strong>
        <p>{approval(1, destinationApprovedAt, "DESTINATION_REJECTED")}</p>
      </li>
      <li>
        <strong>Migration</strong>
        {status === "COMPLETED" ? (
          <p>
            Completed on <Time value={resolvedAt} />. Check the account’s
            current IFSC before using it.
          </p>
        ) : status === "FAILED" ? (
          <p>
            The transfer did not complete. A new eligible request requires a new
            review.
          </p>
        ) : status === "PROCESSING" ? (
          <p>
            Migration is in progress. Some account changes may be temporarily
            restricted.
          </p>
        ) : status === "SCHEDULED" ? (
          <p>
            Planned for <Time value={scheduledAt} />. The planned time can
            change.
          </p>
        ) : (
          <p>
            {status === "REJECTED" ? (
              "Did not start"
            ) : cancelled && resolvedAt ? (
              <>
                Cancelled on <Time value={resolvedAt} />
              </>
            ) : (
              "Waiting for both approvals"
            )}
          </p>
        )}
      </li>
    </ol>
  );
}

function RequestFacts({ row, full }) {
  return (
    <div className="grid gap-3 min-w-0">
      <WorkflowStatus status={row.status} />
      <dl className="customer-facts">
        <dt>Original branch</dt>
        <dd>{row.currentBranch.branchCode}</dd>
        <dt>Destination branch</dt>
        <dd>{row.destinationBranch.branchCode}</dd>
        <dt>Submitted</dt>
        <dd>
          <Time value={row.createdAt} />
        </dd>
        <dt>Approval deadline</dt>
        <dd>
          <Time value={row.validTill} />
        </dd>
        {full && row.scheduledAt && (
          <>
            <dt>Planned migration</dt>
            <dd>
              <Time value={row.scheduledAt} />
            </dd>
          </>
        )}
        {row.resolvedAt && (
          <>
            <dt>Resolved</dt>
            <dd>
              <Time value={row.resolvedAt} />
            </dd>
          </>
        )}
      </dl>
      <Progress row={row} />
      {full && row.reason && (
        <div>
          <h4>Your reason</h4>
          <p className="closure-reason">{row.reason}</p>
        </div>
      )}
      {full && row.rejectionReason && (
        <div>
          <h4>Rejection reason</h4>
          <p className="closure-reason">{row.rejectionReason}</p>
        </div>
      )}
    </div>
  );
}

function History({
  arg,
  active,
  now,
  onDetail,
  onConflict,
  onDenied,
  isExpired,
  generation,
}) {
  const [status, setStatus] = useState("");
  const heading = useId();
  const filter = useId();
  const history = transferApi.useTransferHistoryInfiniteQuery(
    { ...arg, status },
    { refetchOnMountOrArgChange: true },
  );
  const refetched = useRef(generation);

  useEffect(() => {
    if (refetched.current === generation || history.isFetching) return;
    refetched.current = generation;
    void history.refetch();
  }, [generation, history]);

  const seen = new Set();
  const rows = [];
  let conflictingRow;
  for (const page of history.currentData?.pages ?? empty) {
    for (const row of page.items) {
      const sameRequest = active?.requestId === row.requestId;
      if (
        page.page === 0 &&
        !isExpired(row) &&
        transferVisible(row, page.clock, now) &&
        (sameRequest || openStages.includes(row.status)) &&
        transferVersion(row) !== transferVersion(active)
      )
        conflictingRow = row;
      const value = sameRequest ? active : row;
      if (
        seen.has(value.requestId) ||
        isExpired(value) ||
        (status && value.status !== status) ||
        !transferVisible(value, page.clock, now)
      )
        continue;
      seen.add(value.requestId);
      rows.push(value);
    }
  }
  useEffect(() => {
    if (history.isSuccess && conflictingRow)
      onConflict("history:" + transferVersion(conflictingRow));
  }, [conflictingRow, history.isSuccess, onConflict]);
  const hardFailure = [401, 403, 404].includes(history.error?.status);
  useEffect(() => {
    if (
      [401, 403].includes(history.error?.status) ||
      history.error?.code === "ACCOUNT_NOT_FOUND"
    )
      onDenied();
  }, [history.error, onDenied]);
  return (
    <section className="closure-content" aria-labelledby={heading}>
      <h3 id={heading}>Transfer history</h3>
      <div className="closure-filter">
        <label htmlFor={filter}>Filter transfers</label>
        <select
          className="input"
          id={filter}
          value={status}
          onChange={(event) => setStatus(event.target.value)}
        >
          <option value="">All</option>
          {transferStatuses.map((item) => (
            <option key={item} value={item}>
              {transferLabels[item]}
            </option>
          ))}
        </select>
      </div>
      {history.isFetching && !rows.length && (
        <Skeleton label="Loading transfer history…" />
      )}
      {history.error && (
        <p role="status">
          {hardFailure
            ? "Transfer history is unavailable."
            : history.isFetchNextPageError
              ? "Couldn’t load the next page. Previously loaded transfers are still shown."
              : "Couldn’t refresh transfer history."}
        </p>
      )}
      {history.isSuccess && !history.isFetching && !rows.length && (
        <p>No transfers match this filter.</p>
      )}
      {!hardFailure && rows.length > 0 && (
        <ul className="closure-history-rows">
          {rows.map((row) => (
            <li key={row.requestId} className="closure-content">
              <p>
                {openStages.includes(row.status)
                  ? "Active transfer"
                  : "Past transfer"}
              </p>
              <WorkflowStatus status={row.status} />
              <p>
                {row.currentBranch.branchCode} →{" "}
                {row.destinationBranch.branchCode}
              </p>
              <Time value={row.createdAt} />
              <Button
                variant="secondary"
                onClick={(event) => onDetail(row, event.currentTarget)}
              >
                View transfer details
              </Button>
            </li>
          ))}
        </ul>
      )}
      {(history.hasNextPage || history.error) && (
        <ReadButton
          busy={history.isFetching}
          retryAt={history.error?.retryAt}
          onClick={() =>
            history.isFetchNextPageError || !history.error
              ? history.fetchNextPage()
              : history.refetch()
          }
        >
          {history.isFetchNextPageError
            ? "Retry loading more transfers"
            : history.error
              ? "Retry transfer history"
              : "Load more transfers"}
        </ReadButton>
      )}
    </section>
  );
}

function ExactDetail({
  arg,
  selection,
  close,
  now,
  active,
  onConflict,
  onDenied,
  isExpired,
  fallback,
}) {
  const exact = transferApi.useTransferDetailQuery(
    { ...arg, requestId: selection.row.requestId },
    { refetchOnMountOrArgChange: true },
  );
  const row =
    exact.isSuccess &&
    !exact.isFetching &&
    !exact.currentData?.discarded &&
    exact.currentData;
  const different =
    row &&
    (openStages.includes(row.status) || row.requestId === active?.requestId) &&
    transferVersion(row) !== transferVersion(active);
  useEffect(() => {
    if (different) onConflict("detail:" + transferVersion(row));
  }, [different, row, onConflict]);
  useEffect(() => {
    if (
      [401, 403].includes(exact.error?.status) ||
      exact.error?.code === "ACCOUNT_NOT_FOUND"
    )
      onDenied();
  }, [exact.error, onDenied]);
  return (
    <Overlay
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title="Transfer details"
      description="Branch codes and dates for this request."
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        (selection.trigger.isConnected
          ? selection.trigger
          : fallback.current
        )?.focus();
      }}
    >
      {exact.isFetching && <Skeleton label="Checking transfer details…" />}
      {row && !isExpired(row) && transferVisible(row, row.clock, now) && (
        <RequestFacts row={row} full />
      )}
      {!exact.isFetching &&
        (!row || isExpired(row) || !transferVisible(row, row.clock, now)) && (
          <p role="status">This request is currently unavailable.</p>
        )}
      {exact.error && ![401, 403, 404].includes(exact.error.status) && (
        <ReadButton retryAt={exact.error.retryAt} onClick={exact.refetch}>
          Check details again
        </ReadButton>
      )}
    </Overlay>
  );
}

function BranchFacts({ branch }) {
  return (
    <>
      <strong className="break-words">{branch.name}</strong>
      <span className="block break-words">
        {branch.branchCode} · {branch.ifsc}
      </span>
    </>
  );
}

function SelectDestination({
  account,
  directory,
  onDirectory,
  choose,
  selection,
  setSelection,
  onExit,
  waiting,
}) {
  const [search, setSearch] = useState("");
  const [feedback, setFeedback] = useState("");
  const searchId = useId();
  const focus = useRef(null);
  const form = useForm({
    resolver: zodResolver(reasonForm),
    defaultValues: { reason: selection?.reason ?? "" },
  });
  const reasonId = useId();
  const candidates = (
    (directory.isSuccess &&
      !directory.isFetching &&
      directory.currentData?.items) ||
    empty
  ).filter(
    (branch) => branch.branchId !== account.branch.branchId && branch.active,
  );
  const matching = (branch, value) =>
    [branch.name, branch.branchCode, branch.ifsc, branch.address].some(
      (field) => field.toLowerCase().includes(value.trim().toLowerCase()),
    );
  const shown = candidates.filter((branch) => matching(branch, search));
  const revoked =
    selection?.branch &&
    directory.isSuccess &&
    !directory.isFetching &&
    !candidates.some(
      (branch) => branchVersion(branch) === branchVersion(selection.branch),
    );
  const selected = shown.find(
    (branch) => branchVersion(branch) === branchVersion(selection?.branch),
  );
  useLayoutEffect(() => {
    focus.current?.focus();
  }, []);
  function searchFor(value) {
    setSearch(value);
    setFeedback("");
    if (selection?.branch && !matching(selection.branch, value)) {
      setSelection(null);
      setFeedback(
        "Selection cleared because the branch is outside these search results.",
      );
    }
  }
  return (
    <form
      className="closure-content closure-card"
      onSubmit={form.handleSubmit(({ reason }) => {
        if (selected && !waiting)
          choose({ account, destination: selected, reason });
      })}
    >
      <h3 tabIndex={-1} ref={focus}>
        Select destination branch
      </h3>
      <div>
        <p>Current branch</p>
        <BranchFacts branch={account.branch} />
      </div>
      <label htmlFor={searchId}>Search branches</label>
      <div className="customer-actions">
        <input
          className="input min-w-0"
          id={searchId}
          type="search"
          value={search}
          onChange={(event) => searchFor(event.target.value)}
        />
        <Button
          type="button"
          variant="secondary"
          onClick={() => searchFor("")}
          disabled={!search}
        >
          Clear search
        </Button>
      </div>
      {feedback && <p role="status">{feedback}</p>}
      {revoked && (
        <p role="status">
          The selected branch changed. Choose a destination again.
        </p>
      )}
      {(directory.isFetching || waiting) && (
        <Skeleton label="Checking available branches…" />
      )}
      {directory.error && (
        <div className="closure-content">
          <p role="status">The branch directory is unavailable.</p>
          <ReadButton onClick={onDirectory} retryAt={directory.error.retryAt}>
            Check branches again
          </ReadButton>
        </div>
      )}
      {directory.isSuccess && !directory.isFetching && !candidates.length && (
        <p>No other active branch is available.</p>
      )}
      {candidates.length > 0 && !shown.length && (
        <p>No branches match this search.</p>
      )}
      {shown.length > 0 && (
        <fieldset className="opening-options">
          <legend className="mb-2">Destination branch</legend>
          {shown.map((branch) => (
            <label key={branch.branchId} className="opening-option">
              <input
                type="radio"
                name="transfer-destination"
                checked={selected?.branchId === branch.branchId}
                onChange={() => {
                  setFeedback("");
                  setSelection({ branch });
                }}
              />
              <span className="min-w-0">
                <BranchFacts branch={branch} />
                <span className="closure-reason">{branch.address}</span>
              </span>
            </label>
          ))}
        </fieldset>
      )}
      <label htmlFor={reasonId}>Reason (optional)</label>
      <textarea
        className="input closure-reason-input"
        id={reasonId}
        {...form.register("reason")}
        aria-invalid={Boolean(form.formState.errors.reason)}
        aria-describedby={reasonId + "-help"}
      />
      <p
        id={reasonId + "-help"}
        className={form.formState.errors.reason ? "feedback-error" : "muted"}
      >
        {form.formState.errors.reason?.message ??
          "Use one line and up to 500 characters. Some characters count as two."}
      </p>
      <div className="customer-actions">
        <Button type="button" variant="secondary" onClick={onExit}>
          Cancel selection
        </Button>
        <Button type="submit" disabled={!selected || waiting}>
          Review transfer
        </Button>
      </div>
    </form>
  );
}

function Review({
  review,
  retry,
  busy,
  canSubmit,
  canExit,
  onEdit,
  onExit,
  onSubmit,
  notice,
}) {
  const heading = useRef(null);
  useLayoutEffect(() => {
    heading.current?.focus();
  }, []);
  return (
    <div className="closure-card closure-content">
      <h3 ref={heading} tabIndex={-1}>
        {retry ? "Review the same transfer request" : "Review branch transfer"}
      </h3>
      <p>
        {accountLabel(review.account.accountType)}{" "}
        <Mask value={review.account.maskedAccountNumber} />
      </p>
      <div>
        <p>Current branch</p>
        <BranchFacts branch={review.account.branch} />
      </div>
      <div>
        <p>Destination branch</p>
        <BranchFacts branch={review.destination} />
      </div>
      {review.reason && (
        <div>
          <h4>Your reason</h4>
          <p className="closure-reason">{review.reason}</p>
        </div>
      )}
      <p>
        You can keep using the account subject to existing restrictions. The
        current branch Manager reviews first, then a different Manager at the
        destination. You can cancel until the transfer is scheduled.
      </p>
      <p>
        Your account number stays the same and linked cards and loans stay
        attached. Some account changes may be temporarily restricted during
        migration. Check the new IFSC after the bank confirms completion.
      </p>
      {notice && <p role="status">{notice}</p>}
      <div className="customer-actions">
        {!retry && (
          <Button variant="secondary" disabled={busy} onClick={onEdit}>
            Edit
          </Button>
        )}
        <Button variant="secondary" disabled={!canExit} onClick={onExit}>
          Cancel review
        </Button>
        <Button disabled={busy || !canSubmit} onClick={onSubmit}>
          {retry ? "Retry same request" : "Submit transfer request"}
        </Button>
      </div>
    </div>
  );
}

function Cancellation({
  row,
  account,
  keep,
  confirm,
  trigger,
  fallback,
  allowed,
}) {
  const safe = useRef(null);
  return (
    <Overlay
      open
      title="Cancel transfer request?"
      description="The bank will retain a cancelled request in transfer history."
      onOpenChange={(open) => {
        if (!open) keep();
      }}
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        safe.current?.focus();
      }}
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        (trigger.current?.isConnected
          ? trigger.current
          : fallback.current
        )?.focus();
      }}
    >
      <div className="closure-content">
        <p>
          {accountLabel(account.accountType)}{" "}
          <Mask value={account.maskedAccountNumber} />
        </p>
        <p>
          Original branch {row.currentBranch.branchCode} → Destination branch{" "}
          {row.destinationBranch.branchCode}
        </p>
        <WorkflowStatus status={row.status} />
        <p>
          Approval deadline <Time value={row.validTill} />
        </p>
        <div className="dialog-actions closure-dialog-actions">
          <Button ref={safe} variant="secondary" onClick={keep}>
            Keep request
          </Button>
          <Button variant="destructive" disabled={!allowed} onClick={confirm}>
            Cancel transfer request
          </Button>
        </div>
      </div>
    </Overlay>
  );
}

function Result({ view, busy, onCheck, onRetry, onDismiss, isExpired }) {
  const { action, receipt, exact, warning, exactUnavailable, evidence } = view;
  if (!action) return null;
  const fromLatest = evidence?.latest.items.find(
    (row) => row.requestId === action.requestId,
  );
  const observed = exact ?? (!view.conflict && fromLatest);
  const state = observed && !isExpired(observed) ? observed : null;
  return (
    <section
      className="closure-card closure-content"
      aria-label="Last transfer action"
    >
      {state && (
        <p>
          The bank shows <strong>{transferLabels[state.status]}</strong> for
          this request.
        </p>
      )}
      {exactUnavailable && !state && (
        <p>The request is no longer available from the bank.</p>
      )}
      <p role="status">
        {action.kind === "confirmed"
          ? action.operation === "submit"
            ? "Submission confirmed."
            : "Cancellation confirmed."
          : action.kind === "unknown"
            ? "The response to this action was unconfirmed."
            : action.message}
      </p>
      {receipt && (
        <p>
          Submission received on <Time value={receipt.createdAt} />. Its
          original approval deadline was <Time value={receipt.validTill} />.
        </p>
      )}
      {warning && (
        <p>
          The current request or account could not be refreshed. Check again for
          the bank’s latest information.
        </p>
      )}
      <div className="customer-actions">
        <ReadButton busy={busy} retryAt={view.retryAt} onClick={onCheck}>
          Check again
        </ReadButton>
        {onRetry && (
          <Button variant="secondary" disabled={busy} onClick={onRetry}>
            Review same request
          </Button>
        )}
        <Button variant="secondary" disabled={busy} onClick={onDismiss}>
          Dismiss action result
        </Button>
      </div>
    </section>
  );
}

export function AccountBranchTransfer({ account, fresh, requestId }) {
  const { transfer, userId } = useCustomer();
  const id = account.accountId;
  const views = useSyncExternalStore(transfer.subscribe, transfer.get);
  const view = views.get(id);
  const [recoverOnEntry] = useState(() => Boolean(view?.action));
  const [open, setOpen] = useState(
    () => !!requestId || recoverOnEntry || view?.busy === "dispatch",
  );
  const [history, setHistory] = useState(false);
  const [historyGeneration, refreshHistory] = useState(0);
  const [selection, setSelection] = useState(null);
  const [mode, setMode] = useState(null);
  const [exact, setExact] = useState(null);
  const heading = useId();
  const contents = useId();
  const headingRef = useRef(null);
  const cancelTrigger = useRef(null);
  const arg = { userId, accountId: id };
  const closure = closureApi.endpoints.closurePending.useQueryState(
    open ? arg : skipToken,
  );
  const directory = customerApi.endpoints.customerOpeningBranches.useQueryState(
    mode ? { userId } : skipToken,
  );
  const retryReady = useRetryReady(view?.retryAt);
  const busy = Boolean(view?.busy);
  const evidence = view?.evidence;
  const row = evidence?.current;
  const clock = evidence?.clock;
  const deadlineField = pendingStages.includes(row?.status)
    ? "validTill"
    : ["SCHEDULED", "PROCESSING"].includes(row?.status)
      ? "scheduledAt"
      : null;
  const deadline = transferDeadline(row?.[deadlineField], clock);
  const now = useClosureClock(deadline ? [deadline] : empty);
  const expiredMarker = row && "expiry:" + row.requestId + ":" + row.validTill;
  const visible =
    row && view.expired !== expiredMarker && transferVisible(row, clock, now);
  const marker = visible
    ? "schedule:" + row?.requestId + ":" + row?.scheduledAt
    : expiredMarker;
  const closureClear =
    closure.isSuccess &&
    !closure.isFetching &&
    closure.currentData?.totalElements === 0;
  const allowStart =
    !requestId &&
    fresh &&
    view?.accountVerified &&
    evidence?.latest &&
    !row &&
    closureClear &&
    account.status === "ACTIVE" &&
    account.branch.branchId &&
    !view?.forbidden &&
    view?.action?.kind !== "unknown";
  const canCancel =
    fresh &&
    view?.accountVerified &&
    visible &&
    (!requestId || row?.requestId === requestId) &&
    canCancelTransfer(row, clock, now) &&
    !view?.conflict;

  useLayoutEffect(() => () => transfer.leave(id), [id, transfer]);
  useEffect(() => {
    if (recoverOnEntry || requestId) void transfer.check(id);
  }, [id, recoverOnEntry, transfer, requestId]);
  useEffect(() => {
    if (
      open &&
      !busy &&
      deadlineField &&
      !beforeDeadline(row[deadlineField], clock, now)
    )
      void transfer.timedCheck(
        id,
        deadlineField === "validTill" ? expiredMarker : marker,
      );
  }, [
    busy,
    clock,
    deadlineField,
    expiredMarker,
    id,
    marker,
    now,
    open,
    row,
    transfer,
  ]);

  function check() {
    void transfer.check(id);
    refreshHistory((value) => value + 1);
  }
  function exit() {
    if (view?.busy !== "dispatch") transfer.leave(id);
    setMode(null);
    setSelection(null);
    headingRef.current?.focus();
  }
  async function submit() {
    const job = transfer.submit(mode.review, mode.retry);
    if (!job) return;
    headingRef.current?.focus();
    await job;
    if (!headingRef.current?.isConnected) return;
    const next = transfer.get().get(id);
    if (next?.resetSelection && !mode.retry) {
      setSelection(null);
      setMode("select");
    } else if (next?.action) {
      setMode(null);
      setSelection(null);
    }
  }
  const newest = evidence?.latest.items[0];
  const matchingSource =
    mode?.review &&
    transferAccountVersion(mode.review.account) ===
      transferAccountVersion(account);
  const matchingDestination =
    !directory.isSuccess ||
    directory.currentData?.items?.some(
      (branch) =>
        branchVersion(branch) === branchVersion(mode?.review?.destination),
    );
  const preservedReview = matchingSource && matchingDestination;
  return (
    <section className="customer-panel closure-panel" aria-labelledby={heading}>
      <h2 id={heading} tabIndex={-1} ref={headingRef}>
        Branch transfer
      </h2>
      <p>
        Request a move to another branch and follow the bank’s reviews and
        migration.
      </p>
      <Button
        variant="secondary"
        aria-expanded={open}
        aria-controls={contents}
        onClick={() => {
          if (open) {
            transfer.leave(id);
            setMode(null);
            setHistory(false);
            setExact(null);
          } else void transfer.check(id);
          setOpen(!open);
        }}
      >
        {open ? "Hide branch transfers" : "Check branch transfers"}
      </Button>
      {!open && view?.busy === "dispatch" && (
        <Skeleton label="Waiting for the bank’s response…" />
      )}
      {!open && view?.action && (
        <Result
          view={view}
          busy={busy}
          isExpired={(request) => transfer.expired(id, request)}
          onCheck={() => void transfer.check(id)}
          onDismiss={() => transfer.dismiss(id)}
        />
      )}
      <div id={contents} hidden={!open}>
        {open && (
          <div className="closure-content">
            {busy && (
              <Skeleton
                label={
                  view.busy === "dispatch"
                    ? "Waiting for the bank’s response…"
                    : "Checking branch transfer information…"
                }
              />
            )}
            {!view?.action && view?.notice && !mode?.review && (
              <p role="status">{view.notice}</p>
            )}
            <ReadButton busy={busy} retryAt={view?.retryAt} onClick={check}>
              Refresh branch transfers
            </ReadButton>
            {view?.forbidden ? (
              <p role="status">Branch transfer information is unavailable.</p>
            ) : (
              <>
                {!busy && view?.warning && !view?.action && (
                  <p role="status">
                    {view.conflict
                      ? "The bank returned conflicting stages. Refresh before trying another action."
                      : "The bank couldn’t provide current branch transfer information."}
                  </p>
                )}
                {visible && (
                  <section className="closure-content closure-card">
                    <h3>
                      {busy ? "Last known active transfer" : "Active transfer"}
                    </h3>
                    <RequestFacts row={row} />
                    <Button
                      variant="secondary"
                      disabled={busy}
                      onClick={(event) =>
                        setExact({ row, trigger: event.currentTarget })
                      }
                    >
                      View current transfer details
                    </Button>
                    {canCancel && (
                      <Button
                        ref={cancelTrigger}
                        variant="secondary"
                        aria-disabled={busy || !retryReady}
                        onClick={() => {
                          if (!busy && retryReady)
                            void transfer.cancellation(id, row);
                        }}
                      >
                        Cancel pending transfer
                      </Button>
                    )}
                  </section>
                )}
                {!visible && evidence?.latest && (
                  <p>No current branch transfer.</p>
                )}
                {!visible && newest && !openStages.includes(newest.status) && (
                  <section className="closure-content closure-card">
                    <h3>Latest transfer decision</h3>
                    <RequestFacts row={newest} />
                    <Button
                      variant="secondary"
                      disabled={busy}
                      onClick={(event) =>
                        setExact({ row: newest, trigger: event.currentTarget })
                      }
                    >
                      View latest transfer details
                    </Button>
                  </section>
                )}
                {closure.currentData?.totalElements === 1 && !visible && (
                  <p>A pending closure request prevents a new transfer.</p>
                )}
                {!visible && account.status === "ACTIVE" && closure.error && (
                  <p role="status">
                    The bank couldn’t verify whether a closure request is
                    pending. Refresh the transfer panel to check again.
                  </p>
                )}
                {account.status === "ACTIVE" && !account.branch.branchId && (
                  <p>
                    Current branch details could not be verified for a transfer.
                  </p>
                )}
                {allowStart && !mode && (
                  <Button
                    variant="secondary"
                    disabled={busy || !retryReady}
                    onClick={() => {
                      setMode("select");
                      void transfer.directory(id);
                    }}
                  >
                    Request branch transfer
                  </Button>
                )}
                {mode === "select" && (
                  <SelectDestination
                    account={account}
                    directory={directory}
                    selection={selection}
                    setSelection={setSelection}
                    waiting={busy}
                    onDirectory={() => void transfer.directory(id)}
                    choose={(review) => setMode({ review, retry: false })}
                    onExit={exit}
                  />
                )}
                {mode?.review && (
                  <Review
                    review={mode.review}
                    retry={mode.retry}
                    busy={busy}
                    canExit={view?.busy !== "dispatch"}
                    canSubmit={
                      retryReady &&
                      preservedReview &&
                      fresh &&
                      (mode.retry ? transfer.canReplay(id) : allowStart)
                    }
                    notice={
                      preservedReview
                        ? view?.notice
                        : "The current account or destination changed. Edit and review the request again."
                    }
                    onEdit={() => {
                      setSelection({
                        branch: mode.review.destination,
                        reason: mode.review.reason,
                      });
                      setMode("select");
                      void transfer.directory(id);
                    }}
                    onExit={exit}
                    onSubmit={() => void submit()}
                  />
                )}
                <Result
                  view={view ?? {}}
                  isExpired={(request) => transfer.expired(id, request)}
                  busy={busy}
                  onCheck={check}
                  onDismiss={() => transfer.dismiss(id)}
                  onRetry={
                    transfer.canReplay(id) && !mode
                      ? () => {
                          const review = transfer.replayReview(id);
                          if (review) setMode({ review, retry: true });
                        }
                      : null
                  }
                />
                <Button
                  variant="secondary"
                  aria-expanded={history}
                  onClick={() => setHistory(!history)}
                >
                  {history ? "Hide transfer history" : "Transfer history"}
                </Button>
                {history && (
                  <History
                    isExpired={(request) => transfer.expired(id, request)}
                    onDenied={() => transfer.deny(id)}
                    arg={arg}
                    active={visible ? row : null}
                    now={now}
                    generation={historyGeneration}
                    onDetail={(detail, trigger) =>
                      setExact({ row: detail, trigger })
                    }
                    onConflict={(key) => void transfer.timedCheck(id, key)}
                  />
                )}
                {exact && (
                  <ExactDetail
                    fallback={headingRef}
                    isExpired={(request) => transfer.expired(id, request)}
                    arg={arg}
                    active={visible ? row : null}
                    selection={exact}
                    close={() => setExact(null)}
                    now={now}
                    onDenied={() => transfer.deny(id)}
                    onConflict={(key) => void transfer.timedCheck(id, key)}
                  />
                )}
                {view?.cancellation && (
                  <Cancellation
                    row={view.cancellation}
                    account={account}
                    trigger={cancelTrigger}
                    fallback={headingRef}
                    allowed={
                      !transfer.expired(id, view.cancellation) &&
                      canCancelTransfer(
                        view.cancellation,
                        view.cancellation.clock,
                        now,
                      ) &&
                      retryReady
                    }
                    keep={() => transfer.keep(id)}
                    confirm={() =>
                      void transfer.confirmCancellation(id, view.cancellation)
                    }
                  />
                )}
              </>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
