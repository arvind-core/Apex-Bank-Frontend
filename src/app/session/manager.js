import { apiError } from "@/shared/http/errors";
import { isCanonicalUuid } from "@/shared/http/paths";
import {
  assignedBranchesPath,
  managerApiPath,
  managerRead,
  managerServerTime,
  managerWrite,
  workSections,
} from "@/shared/http/manager-paths";
import {
  normalizeManagerRead,
  normalizeManagerReceipt,
} from "@/shared/http/manager-response";

const cancelled = () => ({ error: apiError("CANCELLED"), notDispatched: true });
const denied = () => ({ error: apiError(403), notDispatched: true });
const invalid = () => ({ error: apiError("INVALID_RESPONSE") });
const day = 24 * 60 * 60 * 1000;
const compare = (value) =>
  JSON.stringify(value, (_, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((key) => [key, item[key]]),
        )
      : item,
  );

const managerPermits = new WeakMap();

export function takeManagerPermit(input, bearer) {
  const permit = managerPermits.get(input);
  managerPermits.delete(input);
  return !!permit && permit.bearer === bearer && permit.valid();
}

export function createManagerSession({
  state,
  synchronize,
  renew,
  denyIdentity,
  request,
  currentSignal,
  now,
}) {
  let next = 0;
  let active;

  function close() {
    active?.close();
  }

  function open(branch, pathname) {
    synchronize();
    const credential = state();
    if (
      credential.status !== "verified" ||
      credential.audience !== "employee" ||
      credential.identity.role !== "MANAGER"
    )
      return null;
    close();
    const root = new AbortController();
    const owner = currentSignal();
    const key = ++next;
    let branchWork = new AbortController();
    let snapshot = { status: "pending", branches: [] };
    const listeners = new Set();
    const attempts = new Map();
    let assignmentFetch = 0;
    let refreshAfterDenial = false;
    const valid = () => {
      synchronize();
      const current = state();
      return (
        active?.key === key &&
        !root.signal.aborted &&
        !owner.aborted &&
        current.status === "verified" &&
        current.revision === credential.revision &&
        current.identity.userId === credential.identity.userId &&
        current.identity.role === "MANAGER" &&
        current.audience === "employee"
      );
    };
    const publish = (result) => {
      snapshot = result;
      listeners.forEach((listener) => listener());
    };
    const dropBranch = () => {
      branchWork.abort();
      branchWork = new AbortController();
      attempts.clear();
    };
    const markDenied = () => {
      dropBranch();
      publish({
        status: "denied",
        branches: snapshot.branches.filter((item) => item.branchId !== branch),
      });
      if (!refreshAfterDenial) {
        refreshAfterDenial = true;
        void assignments({ preserveDenial: true });
      }
    };
    const authorized = () =>
      valid() &&
      snapshot.status === "assigned" &&
      isCanonicalUuid(branch) &&
      snapshot.branches.some((item) => item.branchId === branch);
    const combine = (signals) => AbortSignal.any(signals.filter(Boolean));

    async function call(
      args,
      signal,
      { assignment = false, writing = false, pageGuard, dispatchGuard } = {},
    ) {
      const validForDispatch = () =>
        !signal.aborted &&
        (assignment ? valid() : authorized()) &&
        (!pageGuard || pageGuard());
      if (!validForDispatch()) return cancelled();
      if (Date.parse(credential.expiresAt) <= now()) {
        if (!writing) await renew(credential.audience, credential.identity);
        return cancelled();
      }
      const input = { ...args, signal };
      managerPermits.set(input, {
        bearer: credential.accessToken,
        valid: () =>
          validForDispatch() &&
          Date.parse(credential.expiresAt) > now() &&
          (!dispatchGuard || dispatchGuard()),
      });
      let result;
      try {
        result = await request(input, credential.accessToken, "MANAGER");
      } finally {
        managerPermits.delete(input);
      }
      if (!validForDispatch())
        return writing && !result.notDispatched
          ? { ...cancelled(), notDispatched: false }
          : cancelled();
      if (result.error?.status === 401) {
        if (result.invalidBearer)
          await renew(credential.audience, credential.identity);
        else denyIdentity(credential.audience);
        // A new credential revision opens a new scope and re-reads assignments.
        return writing ? result : cancelled();
      }
      if (result.error?.status === 403 && !assignment) markDenied();
      return result;
    }

    async function assignments({
      signal,
      preflight = false,
      preserveDenial = false,
    } = {}) {
      const turn = ++assignmentFetch;
      if (!preflight && !preserveDenial) {
        dropBranch();
        publish({ ...snapshot, status: "pending", branches: [] });
      }
      const response = await call(
        { path: assignedBranchesPath },
        combine([root.signal, owner, signal]),
        { assignment: true },
      );
      if (!valid() || turn !== assignmentFetch || signal?.aborted)
        return cancelled();
      const value =
        !response.error && response.status === 200
          ? normalizeManagerRead({ section: "assignments" }, response.data)
          : null;
      if (!value) {
        if (response.error?.code !== "CANCELLED") {
          dropBranch();
          publish({
            status: response.error?.status === 403 ? "denied" : "unavailable",
            branches: [],
          });
        }
        return response.error ? response : invalid();
      }
      const assigned =
        !preserveDenial &&
        (branch === undefined ||
          value.branches.some((item) => item.branchId === branch));
      if (!assigned) dropBranch();
      else refreshAfterDenial = false;
      publish({
        status: assigned ? "assigned" : "denied",
        branches: preserveDenial
          ? value.branches.filter((item) => item.branchId !== branch)
          : value.branches,
      });
      return { data: value };
    }

    async function read(args, signal) {
      const spec = managerRead(args);
      if (!spec) return denied();
      if (spec.section === "assignments") return assignments({ signal });
      if (!authorized() || spec.branch !== branch) return denied();
      const result = await call(
        args,
        combine([root.signal, owner, branchWork.signal, signal]),
      );
      if (result.error) return result;
      const value =
        result.status === 200 &&
        normalizeManagerRead(spec, result.data, args.params);
      return value
        ? {
            data: value,
            serverAt: managerServerTime(result.serverDate),
            observedAt: performance.now(),
          }
        : invalid();
    }

    function supports(action, row, value) {
      if (action.section === "accounts")
        return action.operation === "suspension"
          ? row.status === "ACTIVE"
          : row.status === "SUSPENDED";
      if (action.section !== workSections.BRANCH_TRANSFER) {
        return (
          row.status === "PENDING" &&
          !(value && Date.parse(row.validTill) <= value)
        );
      }
      return (
        ((row.status === "PENDING_CURRENT_BRANCH_APPROVAL" &&
          row.currentBranch.branchId === branch) ||
          (row.status === "PENDING_DESTINATION_BRANCH_APPROVAL" &&
            row.destinationBranch.branchId === branch)) &&
        !(value && Date.parse(row.validTill) <= value)
      );
    }

    function review(
      { section, id, customerId, proposal, body, operation },
      signal,
    ) {
      if (!authorized() || !signal || signal.aborted || !proposal) return null;
      const target =
        section === "accounts"
          ? `/manager/branches/${branch}/customers/${customerId}`
          : `/manager/branches/${branch}/${section}/${id}`;
      if (
        pathname() !== target ||
        (section === "accounts" &&
          (!isCanonicalUuid(customerId) || proposal.accountId !== id)) ||
        (section !== "accounts" && proposal.requestId !== id)
      )
        return null;
      const original = structuredClone(proposal);
      const key = crypto.randomUUID();
      const frozen = body === undefined ? undefined : structuredClone(body);
      const write = {
        path: managerApiPath(branch, section, id) + "/" + operation,
        method: "POST",
        headers: { "Idempotency-Key": key },
        ...(frozen === undefined ? {} : { body: frozen }),
      };
      const spec = managerWrite(write);
      if (!spec || !supports(spec, proposal)) return null;
      const resource = section + "/" + id;
      if (attempts.has(resource)) return null;
      const readPath =
        section === "accounts"
          ? managerApiPath(branch, "customers", customerId) + "/accounts"
          : managerApiPath(branch, section, id);
      let consumed = false;
      return {
        async confirm() {
          if (
            consumed ||
            attempts.has(resource) ||
            signal.aborted ||
            !authorized() ||
            pathname() !== target
          )
            return cancelled();
          consumed = true;
          const attempt = {
            spec,
            proposal: original,
            write,
            readPath,
            target,
            started: performance.now(),
            phase: "preflight",
          };
          attempts.set(resource, attempt);
          return run(resource, attempt, signal, false);
        },
      };
    }

    async function run(resource, attempt, screen, recovery) {
      const { spec, proposal, write, readPath, target } = attempt;
      const signal = combine([root.signal, owner, branchWork.signal, screen]);
      const pageGuard = () => pathname() === target;
      if (signal.aborted || !authorized() || !pageGuard()) {
        if (recovery) attempt.phase = "unknown";
        else attempts.delete(resource);
        return cancelled();
      }
      const assignment = await assignments({ signal, preflight: true });
      if (assignment.error || signal.aborted || !authorized() || !pageGuard()) {
        if (!recovery) attempts.delete(resource);
        else attempt.phase = "unknown";
        return assignment.error
          ? { ...assignment, notDispatched: true }
          : cancelled();
      }
      const fresh = await read({ path: readPath }, signal);
      const serverNow = () =>
        fresh.serverAt &&
        fresh.serverAt + performance.now() - fresh.observedAt + 1000;
      const row =
        spec.section === "accounts"
          ? fresh.data?.accounts.find((item) => item.accountId === spec.id)
          : fresh.data;
      const changed =
        !row ||
        compare(row) !== compare(proposal) ||
        !supports(spec, row, serverNow());
      // A transfer's prior stage is scoped out after approval. The bank checks
      // the original fingerprint and assignment before returning that receipt.
      const scopedTransfer =
        spec.section === workSections.BRANCH_TRANSFER &&
        fresh.error?.status === 404;
      if (
        signal.aborted ||
        !authorized() ||
        !pageGuard() ||
        (!recovery && changed) ||
        (recovery && fresh.error && !scopedTransfer) ||
        (recovery && row && supports(spec, row) && changed)
      ) {
        if (!recovery) attempts.delete(resource);
        else attempt.phase = "unknown";
        return fresh.error
          ? { ...fresh, notDispatched: true }
          : {
              error: apiError(409, { code: "REQUEST_STATE_CONFLICT" }),
              notDispatched: true,
            };
      }
      if (
        recovery &&
        spec.operation === "reactivation" &&
        row?.status === "ACTIVE"
      ) {
        // A fresh reactivation key can also return ACTIVE for an already-active
        // account. This response cannot attribute the change to this attempt.
        attempt.phase = "unknown";
        return {
          error: apiError("ACCOUNT_REACTIVATION_UNCONFIRMED"),
          unknown: true,
        };
      }
      if (recovery && performance.now() - attempt.started >= day) {
        attempt.phase = "unknown";
        return { error: apiError("RECOVERY_EXPIRED"), unknown: true };
      }
      attempt.phase = "dispatched";
      const result = await call(write, signal, {
        writing: true,
        pageGuard,
        dispatchGuard: () => recovery || supports(spec, proposal, serverNow()),
      });
      if (!authorized()) return cancelled();
      if (result.notDispatched) {
        if (!recovery) attempts.delete(resource);
        else attempt.phase = "unknown";
        return result;
      }
      const receipt =
        !result.error && result.status === 200
          ? normalizeManagerReceipt(
              spec,
              result.data,
              proposal,
              write.body,
              managerServerTime(result.serverDate),
            )
          : null;
      if (receipt) {
        attempts.delete(resource);
        return { data: receipt };
      }
      const status = result.error?.status;
      if (!recovery && [400, 401, 403, 404, 409, 422, 429].includes(status)) {
        attempts.delete(resource);
        return result;
      }
      attempt.phase = "unknown";
      return { error: result.error ?? invalid().error, unknown: true };
    }

    const handle = {
      key,
      read,
      revalidate: () => assignments({ preflight: true }),
      review,
      receiptPending(section, id) {
        return attempts.get(section + "/" + id)?.phase === "unknown";
      },
      async recover(section, id, signal) {
        const resource = section + "/" + id;
        const attempt = attempts.get(resource);
        if (
          attempt?.phase !== "unknown" ||
          !authorized() ||
          signal.aborted ||
          pathname() !== attempt.target
        )
          return cancelled();
        attempt.phase = "preflight";
        return run(resource, attempt, signal, true);
      },
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      snapshot: () => snapshot,
      close() {
        root.abort();
        dropBranch();
        if (active?.key === key) active = undefined;
      },
    };
    active = handle;
    return handle;
  }

  return {
    open,
    close,
    read(key, args, signal) {
      return active?.key === key ? active.read(args, signal) : denied();
    },
  };
}
