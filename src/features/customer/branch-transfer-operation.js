import { bankApi, bankBaseQuery } from "@/shared/http/api";
import {
  isClosureId,
  transferDetailPath,
  transferPath,
} from "@/shared/http/paths";
import { accountPath } from "@/shared/navigation/customer-paths";
import { monotonic } from "@/shared/verification/clock";
import {
  branchVersion,
  canCancelTransfer,
  openStages,
  pendingStages,
  parseTransfer,
  transferAccountVersion,
  transferReason,
  transferVersion,
} from "./branch-transfer-contract";
import {
  fenceTransferReads,
  freshTransferEvidence,
  rememberTransferWait,
  transferWait,
} from "./branch-transfer-queries";
import { refreshClosureReads } from "./closure-queries";
import { refreshCustomerReads } from "./queries";

const retention = 86_400_000;
const changed =
  "The account, destination or request changed or couldn’t be verified. Check the current information before reviewing again.";
const messages = {
  REQUEST_VALIDATION_FAILED: "Check the reason and start a new review.",
  BRANCH_TRANSFER_SAME_BRANCH:
    "Choose a destination different from the account’s current branch.",
  BRANCH_TRANSFER_BRANCH_UNAVAILABLE:
    "One of the branches is unavailable for transfers. Check the available branches again.",
  BRANCH_TRANSFER_SHARED_MANAGER:
    "The bank requires different Managers at the two branches. Choose another destination.",
  BRANCH_DECOMMISSION_CONFLICT:
    "One of the branches cannot accept new transfer work. Check the available branches again.",
  ACCOUNT_NOT_ELIGIBLE_FOR_BRANCH_TRANSFER:
    "The bank declined the transfer request. Check the account’s current status.",
  ACTIVE_CLOSURE_REQUEST_EXISTS:
    "A pending closure request prevents a new transfer.",
  ACTIVE_BRANCH_TRANSFER_EXISTS:
    "An open branch transfer already exists for this account.",
  BRANCH_TRANSFER_NOT_FOUND: "The transfer request is unavailable.",
  BRANCH_TRANSFER_NOT_CANCELLABLE:
    "The bank declined cancellation. Check the current transfer stage.",
  BRANCH_TRANSFER_STATE_CONFLICT:
    "The bank detected a change. Check the current transfer and account.",
  IDEMPOTENCY_CONFLICT:
    "The bank could not reuse this submission. Check the current transfer before starting a new review.",
};

const ownedBranch = (account) =>
  account?.status === "ACTIVE" && isClosureId(account.branch.branchId);
const argsFor = (active, accountId) => ({
  userId: active.identity.userId,
  accountId,
});
const absent = (result) =>
  result?.error?.status === 404 &&
  result.error.code === "BRANCH_TRANSFER_NOT_FOUND";
const denied = (error) =>
  [401, 403].includes(error?.status) || error?.code === "ACCOUNT_NOT_FOUND";

function latestVersion(evidence) {
  return [
    evidence.latest?.totalElements,
    transferVersion(evidence.latest?.items[0]),
  ].join("/");
}

export function createCustomerTransfer({
  acquireWrite,
  wall = Date.now,
  mono = monotonic,
  createKey = () => crypto.randomUUID(),
}) {
  const views = new Map();
  const jobs = new Map();
  const replays = new Map();
  const timed = new Map();
  const listeners = new Set();
  let scope;
  let snapshot = new Map();
  function publish() {
    snapshot = new Map(views);
    listeners.forEach((listener) => listener());
  }
  function update(id, patch) {
    views.set(id, { ...views.get(id), ...patch });
    publish();
  }
  function forget(id) {
    clearTimeout(replays.get(id)?.timer);
    replays.delete(id);
  }
  function expireReplays() {
    for (const [id, replay] of replays) {
      if (replayTime(replay)) continue;
      forget(id);
      update(id, { allowReplay: false });
    }
  }
  function connect(store, identity, signal) {
    if (
      !signal ||
      signal.aborted ||
      identity.role !== "CUSTOMER" ||
      scope?.signal === signal
    )
      return;
    scope?.clear();
    const active = {
      store,
      identity,
      signal,
      clear() {
        if (scope !== active) return;
        scope = undefined;
        signal.removeEventListener("abort", active.clear);
        document.removeEventListener("visibilitychange", expireReplays);
        window.removeEventListener("pageshow", expireReplays);
        window.removeEventListener("focus", expireReplays);
        for (const job of jobs.values()) {
          job.controller.abort();
          job.release?.();
        }
        jobs.clear();
        for (const id of replays.keys()) forget(id);
        views.clear();
        timed.clear();
        publish();
      },
    };
    scope = active;
    signal.addEventListener("abort", active.clear, { once: true });
    document.addEventListener("visibilitychange", expireReplays);
    window.addEventListener("pageshow", expireReplays);
    window.addEventListener("focus", expireReplays);
  }
  function leave(id, accessLost = false) {
    const job = jobs.get(id);
    if (job && (!job.dispatched || accessLost)) {
      jobs.delete(id);
      job.controller.abort();
      job.release?.();
    }
    if (accessLost) {
      forget(id);
      views.delete(id);
      if (scope)
        void fenceTransferReads(scope.store, argsFor(scope, id), scope.signal, {
          clear: true,
        });
    } else if (!job?.dispatched && views.has(id)) {
      update(id, { busy: null, cancellation: null });
    }
    publish();
  }
  function run(id, busy, task, writing = false) {
    if (!scope || scope.signal.aborted || !isClosureId(id) || jobs.has(id))
      return;
    const arg = argsFor(scope, id);
    const wait = transferWait(scope.signal, arg);
    if (wait?.retryAt > wall()) {
      if (views.get(id)?.retryAt !== wait.retryAt)
        update(id, { retryAt: wait.retryAt });
      return;
    }
    const release = writing ? acquireWrite(id) : undefined;
    if (writing && !release) {
      update(id, {
        notice:
          "Another account change is underway. Try again when it finishes.",
      });
      return;
    }
    const controller = new AbortController();
    const active = scope;
    const { store } = active;
    const signal = AbortSignal.any([active.signal, controller.signal]);
    const current = () =>
      scope === active && jobs.get(id) === job && !signal.aborted;
    function result(name, input) {
      const state = bankApi.endpoints[name].select(input)(store.getState());
      return {
        ...state,
        name,
        input,
        data: state.isSuccess && !state.data?.discarded ? state.data : null,
      };
    }
    async function read(name, input = arg) {
      const pending = store.dispatch(
        bankApi.util.getRunningQueryThunk(name, input),
      );
      if (pending) await pending;
      if (!current()) return {};
      const cached = result(name, input);
      if (cached.error?.retryAt > wall()) return cached;
      const refreshed = await store.dispatch(
        bankApi.endpoints[name].initiate(input, {
          forceRefetch: true,
          subscribe: false,
        }),
      );
      const latest = result(name, input);
      return current() && refreshed.requestId === latest.requestId
        ? latest
        : {};
    }
    const evidenceCurrent = (read) => {
      const latest = read?.name && result(read.name, read.input);
      return latest?.data && latest.requestId === read.requestId;
    };
    const job = {
      active,
      arg,
      store,
      signal,
      controller,
      release,
      current,
      read,
      evidenceCurrent,
      dispatched: false,
    };
    jobs.set(id, job);
    update(id, { busy, notice: null, resetSelection: false });
    return task(job)
      .catch(() => {
        if (current())
          update(id, {
            notice:
              "The bank could not confirm the current information. Check again.",
          });
      })
      .finally(() => {
        if (jobs.get(id) !== job) return;
        jobs.delete(id);
        release?.();
        update(id, {
          busy: null,
          retryAt: transferWait(active.signal, arg)?.retryAt ?? 0,
        });
      });
  }
  function readAccess(job, error) {
    if (!denied(error)) return false;
    const { accountId: id } = job.arg;
    forget(id);
    update(id, {
      evidence: null,
      lastKnownOpen: null,
      exact: null,
      receipt: null,
      action: null,
      cancellation: null,
      forbidden: true,
    });
    void fenceTransferReads(job.store, job.arg, job.active.signal, {
      clear: true,
    });
    return true;
  }
  function expired(id, row) {
    return Boolean(
      row &&
      pendingStages.includes(row.status) &&
      timed.get(id)?.has("expiry:" + row.requestId + ":" + row.validTill),
    );
  }
  function replayTime(replay) {
    return Boolean(
      replay && wall() < replay.wallUntil && mono() < replay.monoUntil,
    );
  }
  function canReplay(id) {
    return replayTime(replays.get(id)) && views.get(id)?.allowReplay === true;
  }
  function rememberReplay(id, record, baseline) {
    const value = {
      ...record,
      baseline,
      wallUntil: wall() + retention,
      monoUntil: mono() + retention,
    };
    value.timer = setTimeout(() => {
      if (replays.get(id) !== value) return;
      forget(id);
      update(id, { allowReplay: false });
    }, retention);
    replays.set(id, value);
  }
  function applyEvidence(
    job,
    evidence,
    account,
    exact,
    exactId,
    closure,
    directory,
  ) {
    const { accountId: id } = job.arg;
    if (!job.current()) return false;
    if (
      readAccess(
        job,
        [account.error, evidence.error, exact?.error].find(denied),
      ) ||
      account.error?.status === 404
    ) {
      if (account.error?.status === 404) leave(id, true);
      return false;
    }
    const replay = replays.get(id);
    const destinationMatches = directory?.data?.items.some(
      (branch) =>
        replay?.body.destinationBranchId === branch.branchId &&
        replay.destination === branchVersion(branch),
    );
    if (
      replay &&
      (!replayTime(replay) ||
        closure?.data?.totalElements === 1 ||
        (directory?.data && !destinationMatches) ||
        (evidence.latest && latestVersion(evidence) !== replay.baseline) ||
        (account.data &&
          transferAccountVersion(account.data) !== replay.version))
    )
      forget(id);
    const prior = views.get(id);
    const lastKnownOpen = evidence.latest
      ? evidence.current && { row: evidence.current, clock: evidence.clock }
      : prior?.lastKnownOpen;
    const contradictsCancellation =
      prior?.action?.kind === "confirmed" &&
      prior.action.operation === "cancel" &&
      exact?.data &&
      exact.data.status !== "CANCELLED";
    const confirmed = Boolean(
      !contradictsCancellation &&
      evidence.latest &&
      account.data &&
      (!exactId || exact?.data || absent(exact)),
    );
    update(id, {
      forbidden: false,
      evidence: evidence.latest
        ? {
            latest: evidence.latest,
            current: evidence.current,
            clock: evidence.clock,
          }
        : null,
      lastKnownOpen,
      accountVerified: Boolean(account.data),
      exact:
        contradictsCancellation || expired(id, exact?.data)
          ? null
          : (exact?.data ?? null),
      exactUnavailable: Boolean(
        exactId && (absent(exact) || expired(id, exact?.data)),
      ),
      conflict: Boolean(evidence.conflict || contradictsCancellation),
      warning: !confirmed,
      allowReplay: Boolean(
        confirmed &&
        closure?.data?.totalElements === 0 &&
        destinationMatches &&
        !evidence.current &&
        replays.has(id) &&
        ownedBranch(account.data),
      ),
    });
    if (
      evidence.latest &&
      account.data &&
      ((evidence.latest.items[0]?.status === "COMPLETED" &&
        transferVersion(evidence.latest.items[0]) !==
          transferVersion(prior?.evidence?.latest.items[0])) ||
        (exact?.data?.status === "COMPLETED" &&
          prior?.exact?.status !== "COMPLETED"))
    ) {
      void refreshCustomerReads(job.store, job.arg.userId, {
        accountId: id,
        branches: true,
      });
      void refreshClosureReads(job.store, job.active.signal, job.arg);
    }
    return confirmed;
  }

  async function inspect(job) {
    const { accountId: id } = job.arg;
    const old = views.get(id);
    const exactId = old?.action?.requestId;
    const recoveringSubmission = replays.has(id);
    let [evidence, account, exact, closure, directory] = await Promise.all([
      freshTransferEvidence(job.read, job.arg),
      job.read("customerAccountDetails"),
      exactId && job.read("transferDetail", { ...job.arg, requestId: exactId }),
      job.read("closurePending"),
      recoveringSubmission &&
        job.read("customerOpeningBranches", { userId: job.arg.userId }),
    ]);
    function conflicts() {
      if (!exactId || !evidence.latest || (!exact?.data && !absent(exact)))
        return false;
      const listed = evidence.latest.items.find(
        (row) => row.requestId === exactId,
      );
      return (
        (listed && transferVersion(listed) !== transferVersion(exact.data)) ||
        (exact.data &&
          openStages.includes(exact.data.status) &&
          evidence.current?.requestId !== exactId)
      );
    }
    if (job.current() && conflicts()) {
      [evidence, exact] = await Promise.all([
        freshTransferEvidence(job.read, job.arg),
        job.read("transferDetail", { ...job.arg, requestId: exactId }),
      ]);
      if (conflicts()) evidence = { conflict: true };
    }
    applyEvidence(job, evidence, account, exact, exactId, closure, directory);
  }
  const check = (id) => run(id, "checking", inspect);
  function observeExpiry(id, marker) {
    if (!scope || !marker) return;
    const seen = timed.get(id) ?? new Set();
    if (seen.has(marker)) return;
    seen.add(marker);
    timed.set(id, seen);
    forget(id);
    update(id, { allowReplay: false });
  }

  function reconcile(id, marker) {
    const seen = timed.get(id) ?? new Set();
    if (
      seen.has(marker) ||
      jobs.has(id) ||
      !scope ||
      transferWait(scope.signal, argsFor(scope, id))?.retryAt > wall()
    )
      return;
    seen.add(marker);
    timed.set(id, seen);
    return check(id);
  }
  function cancellation(id, target) {
    return run(id, "checking", async (job) => {
      const [account, exact] = await Promise.all([
        job.read("customerAccountDetails"),
        job.read("transferDetail", { ...job.arg, requestId: target.requestId }),
      ]);
      if (
        !job.current() ||
        readAccess(job, [account.error, exact.error].find(denied))
      )
        return;
      if (
        !account.data ||
        expired(id, exact.data) ||
        !canCancelTransfer(exact.data, exact.data?.clock, {
          wall: wall(),
          mono: mono(),
        }) ||
        transferVersion(target) !== transferVersion(exact.data)
      ) {
        update(id, { notice: changed });
        return inspect(job);
      }
      update(id, { cancellation: exact.data });
    });
  }

  async function preflight(job, record, deleting, replay) {
    const { accountId: id } = job.arg;
    const [account, evidence, dependency, directory] = await Promise.all([
      job.read("customerAccountDetails"),
      freshTransferEvidence(job.read, job.arg),
      deleting
        ? job.read("transferDetail", {
            ...job.arg,
            requestId: record.requestId,
          })
        : job.read("closurePending"),
      !deleting &&
        job.read("customerOpeningBranches", { userId: job.arg.userId }),
    ]);
    if (!job.current()) return;
    if (
      readAccess(
        job,
        [account.error, evidence.error, deleting && dependency.error].find(
          denied,
        ),
      )
    )
      return;
    const stillCurrent = () =>
      job.current() &&
      (transferWait(job.active.signal, job.arg)?.retryAt ?? 0) <= wall();
    const verified = () => {
      if (!stillCurrent() || ![account, dependency].every(job.evidenceCurrent))
        return false;
      if (deleting) {
        return (
          !evidence.conflict &&
          !expired(id, dependency.data) &&
          canCancelTransfer(record, record.clock, {
            wall: wall(),
            mono: mono(),
          }) &&
          (!evidence.latest ||
            transferVersion(evidence.current) ===
              transferVersion(dependency.data)) &&
          transferVersion(dependency.data) === transferVersion(record) &&
          canCancelTransfer(dependency.data, dependency.data.clock, {
            wall: wall(),
            mono: mono(),
          })
        );
      }
      const branch = directory.data?.items.find(
        ({ branchId }) => branchId === record.body.destinationBranchId,
      );
      return (
        ownedBranch(account.data) &&
        transferAccountVersion(account.data) === record.version &&
        job.evidenceCurrent(directory) &&
        Boolean(branch) &&
        branch.branchId !== account.data.branch.branchId &&
        branchVersion(branch) === record.destination &&
        dependency.data.totalElements === 0 &&
        evidence.latest &&
        !evidence.current &&
        evidence.results.every(job.evidenceCurrent) &&
        (!replay ||
          (replays.get(id) === replay &&
            replayTime(replay) &&
            latestVersion(evidence) === replay.baseline))
      );
    };
    return { verified, evidence, account, dependency, directory };
  }

  function write(id, record, deleting, replay) {
    return run(
      id,
      "preflight",
      async (job) => {
        if (deleting) update(id, { cancellation: null });
        let ready;
        let key = replay?.key;
        const reply = await job.store.dispatch((_dispatch, _getState, extra) =>
          bankBaseQuery(
            {
              path: deleting
                ? transferDetailPath(record.requestId)
                : transferPath,
              method: deleting ? "DELETE" : "POST",
              ...(!deleting && {
                body: record.body,
                headers: {
                  "Content-Type": "application/json",
                  "Idempotency-Key": (key ??= createKey()),
                },
              }),
              writeFor: {
                audience: "customer",
                identity: job.active.identity,
                reauthenticate: "check-branch-transfer",
                returnPath: accountPath(id),
                prepareDispatch: async () => {
                  ready = await preflight(job, record, deleting, replay);
                  return Boolean(ready?.verified());
                },
                beforeDispatch() {
                  if (!ready?.verified()) return false;
                  job.dispatched = true;
                  if (!deleting && !replay)
                    rememberReplay(
                      id,
                      { ...record, key },
                      latestVersion(ready.evidence),
                    );
                  if (deleting) forget(id);
                  update(id, { busy: "dispatch", allowReplay: false });
                  return true;
                },
              },
            },
            { extra, signal: job.signal },
          ),
        );
        if (!job.current()) return;
        rememberTransferWait(
          job.active.signal,
          job.arg,
          reply.error?.status,
          reply.meta?.retryAt,
        );
        if (!job.dispatched) {
          if (ready) {
            const changedAccount =
              ready.account.data &&
              transferAccountVersion(ready.account.data) !== record.version;
            const changedBranch =
              ready.directory?.data &&
              !ready.directory.data.items.some(
                (branch) =>
                  branch.branchId === record.body?.destinationBranchId &&
                  branchVersion(branch) === record.destination,
              );
            applyEvidence(
              job,
              ready.evidence,
              ready.account,
              null,
              null,
              deleting ? null : ready.dependency,
              ready.directory,
            );
            update(id, {
              notice: changed,
              resetSelection:
                !deleting && Boolean(changedAccount || changedBranch),
            });
          } else if (!views.get(id)?.forbidden) update(id, { notice: changed });
          return;
        }
        if (readAccess(job, reply.error)) return;
        const receipt =
          !deleting &&
          reply.meta?.status === 201 &&
          parseTransfer(reply.data, job.arg);
        const validReceipt =
          receipt &&
          receipt.status === openStages[0] &&
          receipt.destinationBranch.branchId ===
            record.body.destinationBranchId &&
          receipt.currentBranch.branchId === record.source &&
          receipt.reason === record.body.reason;
        const confirmed = deleting
          ? reply.meta?.status === 204 && reply.data === null
          : Boolean(validReceipt);
        const status = reply.error?.status;
        const unknown =
          !confirmed &&
          (!status ||
            ["NETWORK", "CANCELLED", "INVALID_RESPONSE"].includes(status) ||
            status >= 500);
        if (!unknown && !(replay && status === 429)) forget(id);
        update(id, {
          action: {
            operation: deleting ? "cancel" : "submit",
            kind: confirmed
              ? "confirmed"
              : unknown || (replay && status === 429)
                ? "unknown"
                : "refused",
            requestId: deleting
              ? record.requestId
              : validReceipt
                ? receipt.requestId
                : undefined,
            message:
              messages[reply.error?.code] ??
              (status === 429
                ? "Wait before trying again."
                : "The bank could not accept this action."),
          },
          receipt: validReceipt
            ? { createdAt: receipt.createdAt, validTill: receipt.validTill }
            : null,
          evidence: null,
          exact: null,
          warning: true,
          accountVerified: false,
        });
        await Promise.all([
          fenceTransferReads(job.store, job.arg, job.active.signal),
          refreshCustomerReads(job.store, job.arg.userId, { accountId: id }),
          refreshClosureReads(job.store, job.active.signal, job.arg),
        ]);
        if (job.current()) await inspect(job);
      },
      true,
    );
  }

  return {
    connect,
    leave,
    deny(id) {
      leave(id, true);
      update(id, { forbidden: true });
    },
    check,
    observeExpiry,
    reconcile,
    expired,
    cancellation,
    canReplay,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    get: () => snapshot,
    hasOpen(id) {
      return Boolean(views.get(id)?.lastKnownOpen);
    },
    directory(id) {
      return run(id, "directory", (job) =>
        job.read("customerOpeningBranches", { userId: job.arg.userId }),
      );
    },
    dismiss(id) {
      if (jobs.has(id)) return;
      forget(id);
      update(id, {
        action: null,
        receipt: null,
        allowReplay: false,
        notice: null,
      });
    },
    keep(id) {
      if (views.get(id)?.cancellation) update(id, { cancellation: null });
    },
    confirmCancellation(id, request) {
      if (views.get(id)?.cancellation !== request) return;
      return write(id, request, true);
    },
    replayReview(id) {
      if (!canReplay(id)) return null;
      const { review } = replays.get(id);
      return review;
    },
    submit(review, retry = false) {
      if (!review) return;
      const { account, destination, reason } = review;
      const id = account.accountId;
      const replay = retry && replays.get(id);
      if (retry) {
        if (!canReplay(id) || replay.review !== review) return;
        return write(id, replay, false, replay);
      }
      const note = transferReason.safeParse(reason);
      if (
        !note.success ||
        !ownedBranch(account) ||
        !destination.active ||
        !isClosureId(destination.branchId) ||
        destination.branchId === account.branch.branchId ||
        replays.has(id) ||
        views.get(id)?.action?.kind === "unknown"
      )
        return;
      const body = Object.freeze({
        accountId: id,
        destinationBranchId: destination.branchId,
        ...(note.data && { reason: note.data }),
      });
      return write(
        id,
        {
          body,
          review,
          source: account.branch.branchId,
          version: transferAccountVersion(account),
          destination: branchVersion(destination),
        },
        false,
      );
    },
  };
}
