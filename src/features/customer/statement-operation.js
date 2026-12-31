import { apiError } from "@/shared/http/errors";
import {
  businessDay,
  criteria,
  dayMs,
  instantMs,
  nextDay,
  resendPath,
  statementFilePath,
  statements,
} from "@/shared/http/history-paths";
import {
  statementPath,
  statementsPath,
} from "@/shared/navigation/customer-paths";
import { customerApi, freshCustomerSnapshot } from "./queries";
import { parseAcceptance } from "./history-contract";
import { bankNow, bankClock } from "./history-queries";
import { createView } from "./payment-session";
import { beforeEnd, waitingUntil } from "./upi-operation";

export const pendingStatuses = ["REQUESTED", "PROCESSING", "READY"];
export function available(
  item,
  now = { wall: Date.now(), mono: performance.now() },
) {
  return (
    item?.status === "READY" &&
    now.wall >= item.clock.wall &&
    now.mono >= item.clock.mono &&
    bankNow(item.clock, now) < Date.parse(item.expiresAt)
  );
}
export function canResend(item, now) {
  return (
    available(item, now) &&
    Date.parse(item.expiresAt) - bankNow(item.clock, now) > 105_000
  );
}
export function eligibility(pages) {
  if (pages.some((p) => !p)) return null;
  const [requested, processing, ready] = pages;
  const pending = requested.items[0] ?? processing.items[0];
  const expiry = ready.items[0]?.expiresAt;
  const remaining = expiry ? instantMs(expiry) - bankNow(ready.clock) : 0;
  return {
    pending,
    remaining,
    expiry,
    clock: ready.clock,
    allowed: !pending && (!expiry || ready.clock.server >= instantMs(expiry)),
  };
}
const problems = {
  STATEMENT_ALREADY_PENDING:
    "A statement is already pending. Check its status before requesting another.",
  STATEMENT_ACCOUNT_NOT_ALLOWED:
    "An account is unavailable. Check your accounts and review again.",
  STATEMENT_FILE_EXPIRED: "The file is unavailable or has expired.",
  STATEMENT_NOT_READY:
    "The bank reports that this file is unavailable. Refresh the request.",
  STATEMENT_SERVICE_UNAVAILABLE:
    "The statement service is temporarily unavailable.",
  STATEMENT_NOT_FOUND: "This statement request is unavailable.",
  STATEMENT_REQUEST_LIMIT_REACHED:
    "The bank is still limiting new requests. Check availability again.",
  STATEMENT_RESEND_LIMIT_REACHED:
    "The bank is limiting resends for this statement.",
};
export function statementError(error) {
  return Object.hasOwn(problems, error?.code)
    ? problems[error.code]
    : apiError(error?.status ?? "INVALID_RESPONSE").message;
}
const idle = {
  stage: "idle",
  target: null,
  error: null,
  receipt: null,
  retryAt: 0,
  recoverable: false,
};
const fresh = (active, name, args, signal) =>
  freshCustomerSnapshot(
    active.store,
    name,
    { userId: active.identity.userId, ...args },
    signal,
  );
const deadline = (duration) => ({
  wall: Date.now() + duration,
  mono: performance.now() + duration,
});
const remaining = (end) =>
  end ? Math.max(end.wall - Date.now(), end.mono - performance.now(), 0) : 0;

export function createCustomerStatements() {
  const view = createView(idle);
  const { get, publish } = view;
  const waits = new Map();
  const unavailable = new Set();
  let active, intent, job, download;
  function connect(store, identity, signal) {
    if (!signal || signal.aborted || active?.signal === signal) return;
    active = { store, identity, signal };
    waits.clear();
    unavailable.clear();
    intent = job = download = null;
    publish(idle);
    const current = active;
    signal.addEventListener(
      "abort",
      () => {
        if (active !== current) return;
        active = job = intent = download = null;
        waits.clear();
        unavailable.clear();
        publish(idle);
      },
      { once: true },
    );
  }
  function wait(path) {
    const delay = remaining(waits.get(path));
    return delay ? Date.now() + Math.ceil(delay) : 0;
  }
  function remember(path, result) {
    const until = waitingUntil(result);
    if (until > wait(path)) waits.set(path, deadline(until - Date.now()));
  }
  function refresh() {
    if (active)
      active.store.dispatch(
        customerApi.util.invalidateTags([
          { type: "CustomerStatements", id: active.identity.userId },
        ]),
      );
  }
  function check() {
    if (
      get().stage === "unknown" &&
      get().recoverable &&
      !beforeEnd(intent?.end)
    ) {
      intent = null;
      publish({ recoverable: false });
    }
  }
  function unknown(error, blocked = false) {
    const target = intent.target;
    if (blocked) intent = null;
    publish({
      ...idle,
      stage: "unknown",
      target,
      error,
      recoverable: !blocked && beforeEnd(intent.end),
      retryAt: wait(job.path),
    });
  }
  async function submit(input, routeSignal) {
    const replay = !input;
    if (
      !active ||
      job ||
      routeSignal.aborted ||
      (replay
        ? get().stage !== "unknown" ||
          !get().recoverable ||
          !beforeEnd(intent?.end)
        : get().stage === "unknown")
    )
      return;
    const { id, body } = replay ? intent : input;
    const path = body ? statements : resendPath(id);
    const target = body ? statementsPath : statementPath(id);
    if (
      !path ||
      !navigator.onLine ||
      (body && !criteria.safeParse(body).success) ||
      (unavailable.has(id) && !replay)
    )
      return;
    const retryAt = wait(path);
    if (retryAt) {
      publish({ error: apiError(429).message, retryAt, target });
      return;
    }
    const scope = active;
    const { store, identity } = scope;
    const signal = AbortSignal.any([scope.signal, routeSignal]);
    const current = { path };
    job = current;
    const previous = get();
    const requestBody =
      body &&
      Object.freeze({
        ...body,
        accountIds: Object.freeze([...body.accountIds].sort()),
      });
    const key = replay ? intent.key : crypto.randomUUID();
    const args = {
      path,
      method: "POST",
      headers: { "Idempotency-Key": key },
      ...(body && { body: requestBody }),
    };
    publish({
      ...idle,
      target,
      stage: "submitting",
      receipt: previous.receipt,
    });
    let guard,
      denied = false,
      preflightError;
    const ready = () =>
      active === scope &&
      job === current &&
      !signal.aborted &&
      navigator.onLine &&
      !wait(path) &&
      (!replay || beforeEnd(intent?.end));
    const checks = [];
    const subscriptions = [];
    async function read(name, arg) {
      const result = await fresh(scope, name, arg, signal);
      if (result.data)
        subscriptions.push(
          store.dispatch(
            customerApi.endpoints[name].initiate({
              ...arg,
              userId: identity.userId,
            }),
          ),
        );
      if (result.error) {
        denied ||= [401, 403, 404].includes(result.error.status);
        preflightError = statementError(result.error);
      }
      checks.push({
        name,
        arg: { ...arg, userId: identity.userId },
        requestId: result.requestId,
      });
      return result.data;
    }
    async function prepareDispatch() {
      if (!ready()) return false;
      const revision = store.getState().auth.revision;
      if (body) {
        const accounts = await Promise.all(
          body.accountIds.map((accountId) =>
            read("customerAccountDetails", { accountId }),
          ),
        );
        if (
          !accounts.every(
            (account, i) => account?.accountId === body.accountIds[i],
          )
        )
          return false;
        if (!replay) {
          const pages = await Promise.all(
            pendingStatuses.map((status) =>
              read("customerStatementStatus", { status }),
            ),
          );
          const policy = eligibility(pages);
          if (!policy?.allowed) return false;
          guard = () =>
            body.until <= nextDay(businessDay(bankNow(policy.clock))) &&
            eligibility(pages).allowed;
        }
      } else if (!replay) {
        const item = await read("customerStatement", { id });
        guard = () =>
          canResend(item) &&
          item.format === input.format &&
          item.expiresAt === input.expiresAt &&
          !unavailable.has(id);
      }
      const condition = guard;
      guard = () =>
        store.getState().auth.revision === revision &&
        (!condition || condition()) &&
        checks.every(({ name, arg, requestId }) => {
          const query = customerApi.endpoints[name].select(arg)(
            store.getState(),
          );
          return query.isSuccess && query.requestId === requestId;
        });
      return ready() && guard();
    }
    let result;
    try {
      result = await store.dispatch((_dispatch, _getState, { session }) =>
        session.protectedWriteRequest(
          {
            audience: "customer",
            identity,
            reauthenticate: "check-statements",
            returnPath: target,
            prepareDispatch,
            beforeDispatch() {
              if (!ready() || !guard?.()) return false;
              if (!replay)
                intent = {
                  id,
                  body: requestBody,
                  key,
                  target,
                  end: deadline(dayMs),
                };
              current.dispatched = true;
              return true;
            },
          },
          args,
          scope.signal,
        ),
      );
    } catch {
      result = { error: apiError("NETWORK") };
    }
    for (const subscription of subscriptions) subscription.unsubscribe();
    if (active !== scope || job !== current) return;
    remember(path, result);
    const receipt =
      result.status === 202 && parseAcceptance(result.data, { body, id });
    const error = result.error;
    const conflict = error?.code === "IDEMPOTENCY_CONFLICT";
    const rejected = [400, 403, 404, 409, 410, 422, 429].includes(
      error?.status,
    );
    if (receipt) {
      intent = null;
      publish({ ...idle, stage: "confirmed", target, receipt });
    } else if (!current.dispatched) {
      if (replay) unknown(preflightError, denied);
      else
        publish({
          ...previous,
          target,
          error:
            preflightError ??
            "The bank could not confirm this review. Check the current details and review again.",
        });
    } else if (conflict || replay || !rejected) {
      unknown(
        conflict
          ? "The bank reported a conflict with this request."
          : statementError(error),
        conflict || [403, 404].includes(error?.status),
      );
    } else {
      intent = null;
      if (id && [403, 404, 409, 410].includes(error.status))
        unavailable.add(id);
      publish({
        ...previous,
        stage: "rejected",
        target,
        error: statementError(error),
        retryAt: wait(path),
      });
    }
    job = null;
    refresh();
  }
  async function downloadFile(item, routeSignal) {
    const id = item.statementRequestId;
    const path = statementFilePath(id);
    if (
      !active ||
      download ||
      !path ||
      routeSignal.aborted ||
      !navigator.onLine ||
      !available(item) ||
      unavailable.has(id) ||
      wait(path)
    )
      return;
    const scope = active;
    const signal = AbortSignal.any([scope.signal, routeSignal]);
    const current = {};
    download = current;
    let result;
    try {
      let detail = await fresh(scope, "customerStatement", { id }, signal);
      const guard = () =>
        !signal.aborted &&
        active === scope &&
        available(item) &&
        available(detail.data) &&
        detail.data.format === item.format &&
        detail.data.expiresAt === item.expiresAt &&
        !unavailable.has(id);
      if (!guard())
        return {
          error: statementError(
            detail.error ?? { code: "STATEMENT_FILE_EXPIRED" },
          ),
        };
      result = await scope.store.dispatch((_dispatch, _getState, { session }) =>
        session.statementFile(
          { path, method: "GET", responseMedia: item.format },
          signal,
          (renewed) => {
            if (!renewed) return guard();
            return fresh(scope, "customerStatement", { id }, signal).then(
              (result) => {
                detail = result;
                return guard();
              },
            );
          },
        ),
      );
      if (active !== scope || signal.aborted) return;
      remember(path, result);
      if (result.error) {
        if ([403, 404, 409, 410].includes(result.error.status))
          unavailable.add(id);
        refresh();
        return {
          error: statementError(detail.error ?? result.error),
          retryAt: wait(path),
        };
      }
      if (
        !guard() ||
        (result.serverDate &&
          bankNow(bankClock(result)) >= Date.parse(item.expiresAt))
      )
        return { error: "The file has expired." };
      const url = URL.createObjectURL(result.data);
      const link = document.createElement("a");
      link.href = url;
      link.download =
        "apex-bank-statement-" + id + "." + item.format.toLowerCase();
      let revoked = false;
      const revoke = () => {
        if (!revoked) URL.revokeObjectURL(url);
        revoked = true;
      };
      signal.addEventListener("abort", revoke, { once: true });
      try {
        link.click();
      } finally {
        setTimeout(() => {
          signal.removeEventListener("abort", revoke);
          revoke();
        }, 1000);
      }
      return { saved: true };
    } catch {
      return { error: "The download could not be started." };
    } finally {
      if (download === current) download = null;
    }
  }
  return {
    ...view,
    connect,
    submit,
    check,
    wait,
    refresh,
    downloadFile,
    unavailable: (id) => unavailable.has(id),
  };
}
