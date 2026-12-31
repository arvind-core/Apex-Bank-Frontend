import { skipToken } from "@reduxjs/toolkit/query";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useForm } from "react-hook-form";
import { formatBankDate } from "@/shared/format";
import { useRetryReady } from "@/shared/http/use-retry-ready";
import { Button } from "@/shared/ui/button";
import { Skeleton, StatusBadge } from "@/shared/ui/feedback";
import { Field } from "@/shared/ui/form";
import { Overlay } from "@/shared/ui/overlay";
import { useClosureClock } from "./closure-clock";
import {
  closureForm,
  closureStatuses,
  eligibleForClosure,
  isVisible,
  requestVersion,
  visibilityDeadline,
} from "./closure-contract";
import {
  closureApi,
  useClosureDetailQuery,
  useClosureHistoryInfiniteQuery,
  useClosurePendingQuery,
} from "./closure-queries";
import { accountLabel, readable } from "./labels";
import { Mask } from "./account-presentation";
import { isTransient } from "./queries";
import { ReadButton } from "./read-state";
import { useCustomer } from "./workspace-context";

const readOnMount = { refetchOnMountOrArgChange: true };
const empty = [];

function DateValue({ value }) {
  return (
    <time dateTime={value}>{formatBankDate(value, { seconds: true })} IST</time>
  );
}

function RequestStatus({ status }) {
  if (status === "PENDING") return <StatusBadge status={status} />;
  return (
    <span
      className={`status-badge ${status === "APPROVED" ? "positive" : "muted"}`}
    >
      {readable(status)}
    </span>
  );
}

function RequestSummary({ row }) {
  return (
    <>
      <RequestStatus status={row.status} />
      <p>
        Submitted <DateValue value={row.createdAt} />
      </p>
      <p>
        Visible until <DateValue value={row.validTill} />
      </p>
    </>
  );
}

function ClosureReadFailure({ query, retry, resource }) {
  const status = query.error?.status;
  return (
    <div className="closure-content">
      <p role="alert" className="feedback-error">
        {status === 404 && resource === "request"
          ? "This closure request is no longer available."
          : `The bank couldn’t provide ${resource === "request" ? "this closure request" : resource}.`}
        {query.error?.retryAt ? " Wait before checking again." : ""}
      </p>
      <ReadButton
        onClick={retry ?? query.refetch}
        busy={query.isFetching}
        retryAt={query.error?.retryAt}
      >
        Try again
      </ReadButton>
    </div>
  );
}

function History({
  open,
  toggle,
  status,
  selectStatus,
  query,
  rows,
  openDetail,
  waitAt,
}) {
  return (
    <div className="closure-content">
      <Button
        type="button"
        variant="ghost"
        aria-expanded={open}
        aria-controls="closure-history"
        onClick={toggle}
      >
        Request history
      </Button>
      <div id="closure-history" hidden={!open}>
        {open && (
          <div className="closure-content">
            <p>
              Requests and decisions are visible until their original deadline.
            </p>
            <div className="closure-filter">
              <label htmlFor="closure-filter">Filter requests</label>
              <select
                id="closure-filter"
                className="input"
                value={status}
                onChange={(event) => selectStatus(event.target.value)}
              >
                <option value="">All</option>
                {closureStatuses.map((value) => (
                  <option key={value} value={value}>
                    {readable(value)}
                  </option>
                ))}
              </select>
            </div>
            {query.isFetching && !rows.length && (
              <Skeleton label="Loading request history…" />
            )}
            {query.error && (
              <ClosureReadFailure
                query={query}
                resource={
                  query.isFetchNextPageError
                    ? "the next page of request history"
                    : "request history"
                }
                retry={
                  query.isFetchNextPageError
                    ? query.fetchNextPage
                    : query.refetch
                }
              />
            )}
            {query.isSuccess &&
              query.currentData?.pages.length > 0 &&
              !query.isFetching &&
              !rows.length && <p>No visible requests match this filter.</p>}
            {rows.length > 0 && (
              <ul className="closure-history-rows">
                {rows.map((row) => (
                  <li key={row.requestId}>
                    <div className="closure-content">
                      <RequestSummary row={row} />
                    </div>
                    <Button
                      variant="secondary"
                      onClick={(event) =>
                        openDetail(row.requestId, event.currentTarget)
                      }
                      aria-label={`View ${readable(row.status).toLowerCase()} request submitted ${formatBankDate(row.createdAt, { seconds: true })} IST`}
                    >
                      View details
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            {query.hasNextPage && !query.isFetchNextPageError && (
              <ReadButton
                onClick={query.fetchNextPage}
                busy={query.isFetching}
                retryAt={waitAt}
              >
                Load more
              </ReadButton>
            )}
            {query.currentData?.pages.length > 0 && (
              <ReadButton
                onClick={query.refetch}
                busy={query.isFetching}
                retryAt={waitAt}
              >
                Refresh history
              </ReadButton>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function RequestDetails({ query, row, close, heading, canReveal }) {
  return (
    <div className="closure-card closure-content">
      <h3 ref={heading} tabIndex={-1}>
        Closure request details
      </h3>
      {query.isFetching && <Skeleton label="Checking closure request…" />}
      {query.error && <ClosureReadFailure query={query} resource="request" />}
      {!query.error && query.isSuccess && !row && (
        <p>This closure request is no longer visible.</p>
      )}
      {row && canReveal && (
        <>
          <RequestSummary row={row} />
          {row.reason && (
            <div>
              <h4>Your reason</h4>
              <p className="closure-reason">{row.reason}</p>
            </div>
          )}
          {row.reviewedAt && (
            <p>
              Reviewed <DateValue value={row.reviewedAt} />
            </p>
          )}
          {row.reviewReason && (
            <div>
              <h4>Manager’s reason</h4>
              <p className="closure-reason">{row.reviewReason}</p>
            </div>
          )}
        </>
      )}
      <Button variant="secondary" onClick={close}>
        Close details
      </Button>
    </div>
  );
}

function ClosureReview({ view, submit, abandon, enabled, busy, heading }) {
  const retry = view.kind === "retry";
  return (
    <div className="closure-card closure-content">
      <h3 ref={heading} tabIndex={-1}>
        {retry ? "Review the same closure request" : "Review closure request"}
      </h3>
      <p>
        {accountLabel(view.label.type)} <Mask value={view.label.mask} />
      </p>
      {view.reason && (
        <div>
          <h4>Your reason</h4>
          <p className="closure-reason">{view.reason}</p>
        </div>
      )}
      {retry && (
        <p>Submitting this review uses your original request and key.</p>
      )}
      <p>
        Submission asks a Manager to review this request. Account operations and
        incoming payments remain subject to your account’s current status. You
        can withdraw the request while it is pending and valid.
      </p>
      <p>
        If the Manager approves, the bank checks eligibility again, removes
        outgoing scheduled payments and starts closure cooling. The account
        stops operating and cannot receive money during cooling.
      </p>
      <p>
        You can stop closure by verifying reactivation before cooling ends. Once
        the account closes, it cannot be reactivated.
      </p>
      <div className="customer-actions">
        <Button
          variant="secondary"
          onClick={() => abandon(!retry)}
          disabled={busy === "dispatch"}
        >
          {retry ? "Back" : "Edit reason"}
        </Button>
        {!retry && (
          <Button
            variant="ghost"
            onClick={() => abandon(false)}
            disabled={busy === "dispatch"}
          >
            Cancel review
          </Button>
        )}
        <Button
          variant="destructive"
          onClick={submit}
          disabled={!enabled || Boolean(busy)}
        >
          Submit closure request
        </Button>
      </div>
    </div>
  );
}

function Cancellation({ view, busy, close, confirm, enabled, returnFocus }) {
  const keep = useRef(null);
  return (
    <Overlay
      open
      title="Cancel closure request?"
      description="The bank will remove this request. Your account stays unchanged. To request closure again, make a new submission."
      busy={busy === "dispatch"}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        keep.current?.focus();
      }}
      onCloseAutoFocus={returnFocus}
    >
      <div className="closure-content">
        <p>
          {accountLabel(view.label.type)} <Mask value={view.label.mask} />
        </p>
        <p>
          Submitted <DateValue value={view.createdAt} />
        </p>
        <p>
          Visible until <DateValue value={view.validTill} />
        </p>
        {busy && <p role="status">Checking with the bank…</p>}
        {!busy && !enabled && (
          <p>Check the current request before cancelling.</p>
        )}
        <div className="dialog-actions closure-dialog-actions">
          <Button
            variant="secondary"
            ref={keep}
            onClick={close}
            disabled={busy === "dispatch"}
          >
            Keep request
          </Button>
          <Button
            variant="destructive"
            onClick={confirm}
            disabled={!enabled || Boolean(busy)}
          >
            Cancel closure request
          </Button>
        </div>
      </div>
    </Overlay>
  );
}

function Result({
  view,
  check,
  back,
  discard,
  retry,
  busy,
  waitAt,
  canReplay,
  readFailed,
  requestMissing,
}) {
  const confirmed = view.kind === "confirmed";
  const title = confirmed
    ? view.operation === "cancel"
      ? "Closure request cancelled"
      : view.receipt.status === "PENDING"
        ? "Closure request submitted"
        : `Earlier bank response: ${readable(view.receipt.status)}`
    : view.message;
  return (
    <div
      className="closure-card closure-content"
      role="group"
      aria-label={
        confirmed ? "Confirmed closure action" : "Closure action result"
      }
    >
      <div role="status">
        <p className="closure-result">{title}</p>
        {requestMissing ? (
          <p>
            The request is no longer available. Cancellation could not be
            confirmed.
          </p>
        ) : view.kind === "unknown" ? (
          <p>
            Check current requests or request history for the bank’s latest
            information.
          </p>
        ) : null}
        {view.recoveryRetired && (
          <p>A new submission requires a fresh review.</p>
        )}
      </div>
      {!busy && readFailed && (
        <p className="feedback-error">
          Current information could not be verified. Check again to refresh it.
        </p>
      )}
      <div className="customer-actions">
        <ReadButton busy={Boolean(busy)} retryAt={waitAt} onClick={check}>
          Check again
        </ReadButton>
        {view.canReplay && canReplay && (
          <ReadButton busy={Boolean(busy)} retryAt={waitAt} onClick={retry}>
            Retry same request
          </ReadButton>
        )}
        <Button variant="ghost" onClick={back} disabled={Boolean(busy)}>
          Back to closure requests
        </Button>
        {view.kind === "unknown" && (
          <Button variant="ghost" onClick={discard} disabled={Boolean(busy)}>
            Dismiss result
          </Button>
        )}
      </div>
    </div>
  );
}

function historyEvidence(pages, now) {
  const rows = new Map();
  for (const page of pages) {
    for (const row of page.items) {
      if (isVisible(row, page.clock, now) && !rows.has(row.requestId))
        rows.set(row.requestId, row);
    }
  }
  return [...rows.values()];
}

function disagreement(
  pending,
  history,
  filter,
  complete,
  detail,
  detailError,
  requested,
) {
  const row = pending.items[0];
  const conflictingHistory = history.find(
    (item) =>
      (item.status === "PENDING" &&
        requestVersion(item) !== requestVersion(row)) ||
      (row?.requestId === item.requestId &&
        requestVersion(item) !== requestVersion(row)),
  );
  if (conflictingHistory) return conflictingHistory;
  if (
    row &&
    complete &&
    (!filter || filter === "PENDING") &&
    !history.some((item) => item.requestId === row.requestId)
  )
    return row;
  if (
    detail?.status === "PENDING" &&
    requestVersion(detail) !== requestVersion(row)
  )
    return detail;
  if (
    row &&
    ((!detail && detailError === 404 && requested === row.requestId) ||
      (detail?.requestId === row.requestId &&
        requestVersion(detail) !== requestVersion(row)))
  )
    return row;
  return (
    detail &&
    history.find(
      (item) =>
        item.requestId === detail.requestId &&
        requestVersion(item) !== requestVersion(detail),
    )
  );
}

export function AccountClosure({
  account,
  accountReadFailed,
  fresh,
  lifecycleBusy,
  requestId,
}) {
  const { closure, transfer, userId, revealed } = useCustomer();
  const { accountId } = account;
  const snapshot = useSyncExternalStore(closure.subscribe, closure.get);
  const transferViews = useSyncExternalStore(transfer.subscribe, transfer.get);
  const hasOpenTransfer =
    Boolean(transferViews.get(accountId)) && transfer.hasOpen(accountId);
  const view = snapshot.views.get(accountId);
  const busy = snapshot.busy.get(accountId);
  const [editing, setEditing] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [status, setStatus] = useState("");
  const [selected, setSelected] = useState(requestId ?? null);
  const heading = useRef(null);
  const reviewHeading = useRef(null);
  const detailHeading = useRef(null);
  const detailTrigger = useRef(null);
  const cancelTrigger = useRef(null);
  const lastApproval = useRef(new Set());
  const lastPending = useRef(undefined);
  const form = useForm({
    resolver: zodResolver(closureForm),
    defaultValues: { reason: "" },
  });
  const arg = { userId, accountId };
  const pending = useClosurePendingQuery(arg, readOnMount);
  const history = useClosureHistoryInfiniteQuery(
    historyOpen ? { ...arg, status } : skipToken,
    readOnMount,
  );
  const cancelled = view?.operation === "cancel" && view.kind === "confirmed";
  const requested =
    closure.removed(accountId, selected) ||
    (cancelled && selected === view.requestId)
      ? null
      : selected;
  const exact = useClosureDetailQuery(
    requested ? { ...arg, requestId: requested } : skipToken,
    readOnMount,
  );
  // Keep an uncertain cancellation's detail subscribed. A delayed tag
  // invalidation can otherwise evict its 404 after the check finishes.
  const actionArg =
    view?.requestId && !cancelled
      ? { ...arg, requestId: view.requestId }
      : skipToken;
  const detailEndpoint = closureApi.endpoints.closureDetail;
  detailEndpoint.useQuerySubscription(
    view?.kind === "unknown" && view.operation === "cancel"
      ? actionArg
      : skipToken,
  );
  const actionDetail = detailEndpoint.useQueryState(actionArg);
  const recoveryHistory =
    closureApi.endpoints.closureHistory.useInfiniteQueryState(
      view?.kind === "unknown" && view.operation === "create"
        ? { ...arg, status: "" }
        : skipToken,
    );
  const waitAt = Math.max(
    closure.waitUntil(accountId),
    pending.error?.retryAt ?? 0,
    history.error?.retryAt ?? 0,
    exact.error?.retryAt ?? 0,
  );
  const retryReady = useRetryReady(waitAt);

  const pendingPage = pending.currentData?.discarded
    ? null
    : pending.currentData;
  const detail = exact.currentData?.discarded ? null : exact.currentData;
  const pages = history.currentData?.pages ?? empty;
  const tracked = [
    ...(pendingPage?.items.map((row) => [row, pendingPage.clock]) ?? []),
    ...pages.flatMap((page) => page.items.map((row) => [row, page.clock])),
    ...(detail ? [[detail, detail.clock]] : []),
    ...(view?.kind === "cancel" ? [[view, view.clock]] : []),
  ];
  const deadlines = tracked
    .map(([row, time]) => visibilityDeadline(row, time))
    .filter(Boolean);
  const now = useClosureClock([
    ...deadlines,
    ...(view?.replayMono
      ? [{ mono: view.replayMono, wall: view.replayWall }]
      : []),
  ]);
  const rows = historyEvidence(pages, now).filter(
    (row) => !closure.expired(accountId, row),
  );
  const currentDetail =
    detail &&
    exact.isSuccess &&
    !exact.isFetching &&
    !closure.expired(accountId, detail) &&
    isVisible(detail, detail.clock, now) &&
    !exact.error
      ? detail
      : null;
  const pendingVerified =
    pending.isSuccess && !pending.isFetching && pendingPage;
  const pendingRow = pendingPage?.items[0];
  const currentPending =
    pendingRow &&
    !closure.expired(accountId, pendingRow) &&
    isVisible(pendingRow, pendingPage.clock, now)
      ? pendingRow
      : null;
  const unavailable = [
    pending,
    exact,
    history,
    actionDetail,
    recoveryHistory,
  ].some(
    (query) =>
      [401, 403].includes(query.error?.status) ||
      query.error?.code === "ACCOUNT_NOT_FOUND",
  );
  const pendingDetailFailed =
    requested === currentPending?.requestId && Boolean(exact.error);
  const historyVerified = history.isSuccess && !history.isFetching;
  const different =
    pendingVerified &&
    (!pendingRow || currentPending) &&
    (!exact.isFetching || currentDetail) &&
    disagreement(
      { items: currentPending ? [currentPending] : [] },
      historyVerified ? rows : [],
      status,
      historyVerified &&
        !history.hasNextPage &&
        pages.length > 0 &&
        pages[0].totalElements <= rows.length,
      currentDetail,
      exact.error?.status,
      requested,
    );
  const expired = tracked.find(
    ([row, clock]) =>
      row.requestId &&
      (closure.expired(accountId, row) || !isVisible(row, clock, now)),
  )?.[0];
  const conflict = different?.requestId;
  const requestMissing =
    view?.kind === "unknown" &&
    view.operation === "cancel" &&
    fresh &&
    pendingVerified &&
    !actionDetail.isFetching &&
    actionDetail.error?.code === "CLOSURE_REQUEST_NOT_FOUND" &&
    currentPending?.requestId !== view.requestId &&
    !rows.some((row) => row.requestId === view.requestId);
  const readFailed =
    accountReadFailed ||
    [pending, exact, actionDetail, recoveryHistory].some(
      (query) =>
        query.error &&
        !query.isFetching &&
        query.error.code !== "CLOSURE_REQUEST_NOT_FOUND",
    );
  const accessible =
    !unavailable &&
    fresh &&
    pendingVerified &&
    !different &&
    (!pendingRow || Boolean(currentPending)) &&
    !lifecycleBusy;
  const allowCreate =
    accessible &&
    pendingPage.totalElements === 0 &&
    !hasOpenTransfer &&
    eligibleForClosure(account);
  const allowCancel =
    accessible && currentPending && !pendingDetailFailed && retryReady;
  const allowReplay =
    !currentPending &&
    retryReady &&
    allowCreate &&
    recoveryHistory.isSuccess &&
    !recoveryHistory.isFetching &&
    now.mono < view?.replayMono &&
    now.wall < view?.replayWall;
  const expiryMarkers = tracked
    .filter(
      ([row, clock]) =>
        row.requestId &&
        (closure.expired(accountId, row) || !isVisible(row, clock, now)),
    )
    .map(([row]) => row.requestId + ":" + row.validTill)
    .sort()
    .join("|");

  useLayoutEffect(() => () => closure.leave(accountId), [accountId, closure]);
  useLayoutEffect(() => {
    if (requested) detailHeading.current?.focus();
  }, [requested]);
  useLayoutEffect(() => {
    if (view?.kind === "review" || view?.kind === "retry")
      reviewHeading.current?.focus();
  }, [view?.kind]);
  useEffect(() => {
    if (expiryMarkers) closure.expire(accountId, expiryMarkers.split("|"));
    else if (conflict) void closure.refreshVisible(accountId, conflict);
  }, [accountId, closure, conflict, expiryMarkers]);
  useEffect(() => {
    if (fresh && !unavailable && !different)
      closure.observe(
        accountId,
        pendingVerified,
        [currentDetail, ...(historyVerified ? rows : [])].filter(
          (row) => row && row.status !== "PENDING",
        ),
      );
  }, [
    accountId,
    closure,
    currentDetail,
    different,
    fresh,
    historyVerified,
    pendingVerified,
    rows,
    unavailable,
  ]);
  useEffect(() => {
    if (unavailable) {
      form.reset();
      closure.leave(accountId, true);
    }
  }, [accountId, closure, form, unavailable]);
  useEffect(() => {
    if (
      view?.kind === "confirmed" ||
      view?.kind === "unknown" ||
      view?.kind === "rejected"
    )
      form.reset();
  }, [form, view?.kind]);
  useEffect(() => {
    if (!fresh || !pendingVerified) return;
    const previous = lastPending.current;
    const next = pendingVerified.items[0]?.requestId ?? null;
    lastPending.current = next;
    const newApproval = [currentDetail, ...rows].filter(
      (row) =>
        row?.status === "APPROVED" && !lastApproval.current.has(row.requestId),
    );
    for (const row of newApproval) lastApproval.current.add(row.requestId);
    if (
      !busy &&
      ((previous !== undefined && previous !== next) ||
        (newApproval.length && account.status !== "CLOSURE_COOLING"))
    )
      void closure.refreshAccount(accountId);
  }, [
    account.status,
    accountId,
    busy,
    closure,
    currentDetail,
    fresh,
    pendingVerified,
    rows,
  ]);

  useLayoutEffect(() => {
    if (editing && !unavailable) form.setFocus("reason");
  }, [editing, form, unavailable]);

  const focusHeading = () => heading.current?.focus();
  const closeDetail = () => {
    setSelected(null);
    if (detailTrigger.current?.isConnected) detailTrigger.current.focus();
    else focusHeading();
  };
  function openDetail(requestId, trigger) {
    detailTrigger.current = trigger;
    if (requested === requestId) detailHeading.current?.focus();
    else setSelected(requestId);
  }
  function abandon(edit) {
    closure.abandon(accountId);
    if (edit) setEditing(true);
    else {
      form.reset();
      setEditing(false);
      focusHeading();
    }
  }
  const outcome = ["confirmed", "unknown", "rejected"].includes(view?.kind);
  const confirm = () =>
    void closure.confirm(accountId, {
      historyStatus: historyOpen ? status : undefined,
      selectedRequest: requested,
    });
  const displayedPending =
    !cancelled || currentPending?.requestId !== view?.requestId
      ? currentPending
      : null;

  return (
    <section
      className="customer-panel closure-panel"
      aria-labelledby="account-closure-heading"
    >
      <h2 id="account-closure-heading" tabIndex={-1} ref={heading}>
        Account closure
      </h2>
      {unavailable ? (
        <ClosureReadFailure
          query={pending.error ? pending : exact.error ? exact : history}
          resource="closure information"
          retry={() => void closure.refreshVisible(accountId)}
        />
      ) : (
        <>
          {pending.isFetching && !pendingPage && (
            <Skeleton label="Checking for a pending closure request…" />
          )}
          {pending.error && (
            <ClosureReadFailure
              query={pending}
              resource="pending closure requests"
            />
          )}
          {(different || expired) && (
            <div className="closure-content">
              <p role="status">
                {expired
                  ? "A request’s visibility deadline passed. Refresh to check current requests."
                  : "The bank returned different request details. Check again before making a change."}
              </p>
              <ReadButton
                busy={
                  pending.isFetching || exact.isFetching || history.isFetching
                }
                retryAt={waitAt}
                onClick={() => void closure.refreshVisible(accountId)}
              >
                Refresh closure requests
              </ReadButton>
            </div>
          )}
          {displayedPending &&
            !pendingDetailFailed &&
            requested !== displayedPending.requestId &&
            !different &&
            (!pending.error || isTransient(pending.error.status)) && (
              <div className="closure-content">
                <h3>
                  {pending.isFetching || pending.error || !fresh
                    ? "Last known pending closure request"
                    : "Pending closure request"}
                </h3>
                <RequestSummary row={displayedPending} />
                {requested !== displayedPending.requestId && (
                  <Button
                    variant="secondary"
                    onClick={(event) =>
                      openDetail(
                        displayedPending.requestId,
                        event.currentTarget,
                      )
                    }
                  >
                    View details
                  </Button>
                )}
              </div>
            )}
          {requested && (
            <RequestDetails
              query={exact}
              row={currentDetail}
              close={closeDetail}
              heading={detailHeading}
              canReveal={
                fresh &&
                !different &&
                (currentDetail?.status !== "PENDING" ||
                  Boolean(pendingVerified))
              }
            />
          )}
          {allowCancel &&
            (!requestId ||
              (currentDetail?.requestId === requestId &&
                displayedPending?.requestId === requestId)) &&
            displayedPending &&
            !["cancel", "review", "retry"].includes(view?.kind) && (
              <Button
                variant="secondary"
                ref={cancelTrigger}
                disabled={Boolean(busy)}
                onClick={() => {
                  void closure.startCancellation(accountId, displayedPending);
                }}
              >
                Withdraw pending request
              </Button>
            )}
          {!requestId &&
            pendingVerified &&
            pendingPage.totalElements === 0 &&
            fresh &&
            !view &&
            !editing &&
            (allowCreate && retryReady ? (
              <Button
                variant="secondary"
                disabled={Boolean(busy)}
                onClick={() => setEditing(true)}
              >
                Request account closure
              </Button>
            ) : hasOpenTransfer ? (
              <p>
                Check branch transfers on the account before requesting closure.
              </p>
            ) : (
              <p>
                {account.status === "ACTIVE" &&
                revealed &&
                !eligibleForClosure(account)
                  ? "The bank requires a zero balance to request account closure."
                  : "Closure requests require an eligible active account with a zero balance."}
              </p>
            ))}
          {editing && !view && (
            <form
              className="closure-card closure-content"
              onSubmit={(event) => event.preventDefault()}
            >
              <h3>Prepare a closure request</h3>
              <Field
                label="Reason (optional)"
                help="Use one line, up to 500 characters. Some characters, such as emoji, count as two."
                error={form.formState.errors.reason?.message}
              >
                <textarea
                  className="input closure-reason-input"
                  rows={2}
                  {...form.register("reason")}
                />
              </Field>
              <div className="customer-actions">
                <Button
                  variant="secondary"
                  type="button"
                  onClick={form.handleSubmit(({ reason }) => {
                    if (allowCreate && closure.review(account, reason))
                      setEditing(false);
                  })}
                  disabled={!allowCreate || !retryReady}
                >
                  Review request
                </Button>
                <Button
                  variant="ghost"
                  type="button"
                  onClick={() => abandon(false)}
                >
                  Cancel
                </Button>
              </div>
            </form>
          )}
          {["review", "retry"].includes(view?.kind) && (
            <ClosureReview
              view={view}
              submit={() => {
                form.reset();
                confirm();
              }}
              abandon={abandon}
              enabled={allowCreate && retryReady}
              busy={busy}
              heading={reviewHeading}
            />
          )}
          {view?.kind === "cancel" && (
            <Cancellation
              view={view}
              busy={busy}
              close={() => closure.abandon(accountId)}
              confirm={confirm}
              enabled={
                allowCancel &&
                !closure.expired(accountId, view) &&
                isVisible(view, view.clock, now)
              }
              returnFocus={(event) => {
                event.preventDefault();
                if (cancelTrigger.current?.isConnected)
                  cancelTrigger.current.focus();
                else focusHeading();
              }}
            />
          )}
          {busy && view?.kind !== "cancel" && (
            <p role="status">Checking with the bank…</p>
          )}
          {!retryReady && (
            <p>Wait before checking or changing closure requests.</p>
          )}
          {outcome && view.collapsed && (
            <Button
              variant="secondary"
              onClick={() => closure.collapse(accountId, false)}
            >
              View last closure action
            </Button>
          )}
          {outcome && !view.collapsed && (
            <Result
              view={view}
              check={() => void closure.check(accountId)}
              back={() => {
                if (view.kind === "unknown") closure.collapse(accountId, true);
                else closure.dismiss(accountId);
                focusHeading();
              }}
              discard={() => {
                closure.dismiss(accountId);
                focusHeading();
              }}
              retry={() => closure.retryReview(accountId)}
              busy={busy}
              waitAt={waitAt}
              canReplay={allowReplay}
              requestMissing={requestMissing}
              readFailed={readFailed}
            />
          )}
          <History
            open={historyOpen}
            toggle={() => setHistoryOpen(!historyOpen)}
            status={status}
            selectStatus={(next) => {
              setSelected(null);
              setStatus(next);
            }}
            query={history}
            rows={rows.filter(
              (row) =>
                (!different || row.requestId !== different.requestId) &&
                (row.status !== "PENDING" ||
                  (fresh &&
                    pendingVerified &&
                    requestVersion(row) === requestVersion(currentPending))) &&
                !(exact.error?.status === 404 && row.requestId === requested) &&
                !(cancelled && row.requestId === view.requestId),
            )}
            openDetail={openDetail}
            waitAt={waitAt}
          />
        </>
      )}
    </section>
  );
}
