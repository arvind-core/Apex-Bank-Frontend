import {
  managerNotification,
  noticeRequest,
} from "@/shared/http/notifications";
import { apiError } from "@/shared/http/errors";
import { isCanonicalUuid } from "@/shared/http/paths";
import {
  assignedBranchesPath,
  loan,
  cardApplication,
  funding,
  isProduct,
  reviewPending,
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

import { paise } from "@/shared/http/payment-receipt";
import { productId, productEligible } from "@/shared/http/manager-products";
const cancelled = (notDispatched = true) => ({
  error: apiError("CANCELLED"),
  notDispatched,
});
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
  if (!permit || permit.bearer !== bearer || !permit.valid()) return false;
  permit.onDispatch?.();
  return true;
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
  // Handles share the journal for one verified login. A generation reset replaces it.
  let journal = new Map();
  const shortfalls = new Set();

  function close() {
    active?.close();
  }

  function reset() {
    close();
    shortfalls.clear();
    journal.clear();
    journal = new Map();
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
    const attempts = journal;
    const receipts = new Map();
    let actionVersion = 0;
    let assignmentFetch = 0;
    let noticeScope = 0;
    let marking = false;
    let refreshAfterDenial = false;
    const isCurrent = () => {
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
    const valid = () => {
      synchronize();
      return isCurrent();
    };
    const publish = (result) => {
      const changed = compare(snapshot.branches) !== compare(result.branches);
      if (
        changed ||
        result.status === "pending" ||
        result.status === "unavailable"
      )
        noticeScope++;
      snapshot = { ...result, noticeScope };
      listeners.forEach((listener) => listener());
    };
    const dropBranch = () => {
      branchWork.abort();
      branchWork = new AbortController();
      receipts.clear();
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
    const hasAssignment = () =>
      isCurrent() &&
      snapshot.status === "assigned" &&
      isCanonicalUuid(branch) &&
      snapshot.branches.some((item) => item.branchId === branch);
    const authorized = () => valid() && hasAssignment();
    const combine = (signals) => AbortSignal.any(signals.filter(Boolean));

    async function call(
      args,
      signal,
      {
        assignment = false,
        inbox = false,
        writing = false,
        pageGuard,
        dispatchGuard,
        onDispatch,
      } = {},
    ) {
      const validForDispatch = () =>
        !signal.aborted &&
        (assignment || inbox ? valid() : authorized()) &&
        (!pageGuard || pageGuard());
      if (!validForDispatch()) return cancelled();
      if (Date.parse(credential.expiresAt) <= now()) {
        if (!writing) await renew(credential.audience, credential.identity);
        return cancelled();
      }
      const input = { ...args, signal };
      managerPermits.set(input, {
        bearer: credential.accessToken,
        onDispatch,
        valid: () =>
          validForDispatch() &&
          Date.parse(credential.expiresAt) > now() &&
          (!dispatchGuard || dispatchGuard()),
      });
      let result;
      try {
        result = await request(input, credential.accessToken, "MANAGER");
      } catch {
        result = { error: apiError("NETWORK") };
      } finally {
        managerPermits.delete(input);
      }
      if (!validForDispatch()) return cancelled();
      if (result.error?.status === 401) {
        if (result.invalidBearer)
          await renew(credential.audience, credential.identity);
        else denyIdentity(credential.audience);
        // A new credential revision opens a new scope and re-reads assignments.
        return writing ? result : cancelled();
      }
      if (result.error?.status === 403 && !assignment && !inbox) markDenied();
      return result;
    }

    async function assignments({
      signal,
      preflight = false,
      preserveDenial = false,
    } = {}) {
      const turn = ++assignmentFetch;
      if (preflight && !signal) noticeScope++;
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

    async function notice(args, signal, scope) {
      if (
        !valid() ||
        scope !== noticeScope ||
        !noticeRequest(args) ||
        (args.method === "POST" && marking)
      )
        return denied();
      const writing = args.method === "POST";
      if (writing) marking = true;
      try {
        const observedAt = performance.now();
        const observedWall = now();
        const result = await call(args, combine([root.signal, owner, signal]), {
          inbox: true,
          writing,
          pageGuard: () => noticeScope === scope,
        });
        if (result.error || !valid() || noticeScope !== scope)
          return result.error ? result : cancelled();
        const serverAt = managerServerTime(result.serverDate);
        const data =
          result.status === 200 &&
          managerNotification(args, result.data, snapshot.branches, serverAt);
        return data ? { data, serverAt, observedAt, observedWall } : invalid();
      } finally {
        if (writing) marking = false;
      }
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
      if (action.section === funding) return row.available === true;
      if (action.section === "accounts")
        return action.operation === "suspension"
          ? row.status === "ACTIVE"
          : row.status === "SUSPENDED";
      if (action.section !== workSections.BRANCH_TRANSFER) {
        return (
          row.status === reviewPending(action.section) &&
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
      const target = actionPath(section, id, customerId);
      if (
        pathname() !== target ||
        (section === "accounts" &&
          (!isCanonicalUuid(customerId) || proposal.accountId !== id)) ||
        (section !== "accounts" &&
          section !== funding &&
          productId(proposal) !== id) ||
        (section === funding && (id !== undefined || operation !== "create"))
      )
        return null;
      const resource = resourceKey(section, id);
      if (attempts.has(resource)) return null;
      const original = structuredClone(proposal);
      const frozen = body === undefined ? undefined : structuredClone(body);
      if (frozen?.duration) Object.freeze(frozen.duration);
      const write = Object.freeze({
        path:
          managerApiPath(branch, section, id) +
          (section === funding ? "" : "/" + operation),
        method: "POST",
        headers: Object.freeze({ "Idempotency-Key": crypto.randomUUID() }),
        ...(frozen === undefined ? {} : { body: Object.freeze(frozen) }),
      });
      const spec = managerWrite(write);
      if (
        !spec ||
        !supports(spec, original) ||
        (isProduct(section) && !productEligible(section, original, frozen))
      )
        return null;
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
            retention: section === loan ? 91 * day : day,
          };
          attempts.set(resource, attempt);
          receipts.delete(resource);
          return run(resource, attempt, signal, false);
        },
      };
    }

    function resourceKey(section, id) {
      return `${branch}/${section}/${id}`;
    }

    function actionPath(section, id, customerId) {
      return section === "accounts"
        ? `/manager/branches/${branch}/customers/${customerId}`
        : managerApiPath(branch, section, id);
    }

    const pastRetention = (attempt) => {
      attempt.expired ||=
        attempt.startedAt !== undefined &&
        (performance.now() >= attempt.startedAt + attempt.retention ||
          now() >= attempt.wallStartedAt + attempt.retention);
      return attempt.expired;
    };
    const expired = () => ({
      error: apiError("RECOVERY_EXPIRED"),
      unknown: true,
    });

    async function run(resource, attempt, screen, recovery) {
      const { spec, proposal, write, readPath, target } = attempt;
      const signal = combine([root.signal, owner, branchWork.signal, screen]);
      const flight = { dispatched: false };
      attempt.flight = flight;
      const live = () =>
        attempts.get(resource) === attempt && attempt.flight === flight;
      const currentPage = () =>
        !signal.aborted && authorized() && pathname() === target;
      const changed = () => active?.actionChanged(target);
      let resolved = false;

      function settle() {
        if (!live()) return;
        if (resolved || attempt.startedAt === undefined)
          attempts.delete(resource);
        else attempt.flight = undefined;
        changed();
      }
      function cancelPreflight() {
        if (!flight.dispatched) settle();
      }
      signal.addEventListener("abort", cancelPreflight, { once: true });
      try {
        if (!currentPage()) return cancelled();
        changed();
        const result = await verifyAndSend();
        if (!live() || !currentPage()) return cancelled(!flight.dispatched);
        if (!flight.dispatched) return { ...result, notDispatched: true };

        const receipt =
          !result.error &&
          result.status === (spec.section === funding ? 201 : 200)
            ? normalizeManagerReceipt(
                spec,
                result.data,
                proposal,
                write.body,
                managerServerTime(result.serverDate),
              )
            : null;
        if (receipt) {
          resolved = true;
          shortfalls.delete(resource);
          receipts.set(resource, {
            target,
            section: spec.section,
            id: spec.id,
            receipt: isProduct(spec.section)
              ? receipt
              : {
                  status: receipt.status,
                  suspendedUntil: receipt.suspendedUntil,
                  reviewedAt: receipt.reviewedAt ?? receipt.decidedAt,
                  scheduledAt: receipt.scheduledAt,
                },
          });
          return { data: receipt };
        }
        if (
          spec.section === loan &&
          result.error?.status === 409 &&
          result.error.code === "INSUFFICIENT_BRANCH_FUNDS" &&
          write.body.decision !== "REJECT"
        ) {
          resolved = true;
          shortfalls.add(resource);
          receipts.set(resource, {
            target,
            section: spec.section,
            id: spec.id,
            failure: result.error,
          });
          return result;
        }
        if (
          !recovery &&
          !(
            isProduct(spec.section) &&
            ["IDEMPOTENCY_CONFLICT", "IDEMPOTENCY_KEY_CONFLICT"].includes(
              result.error?.code,
            )
          ) &&
          [400, 401, 403, 404, 409, 422, 429].includes(result.error?.status)
        ) {
          resolved = true;
          return result;
        }
        return { error: result.error ?? invalid().error, unknown: true };
      } catch {
        if (!live() || !currentPage()) return cancelled(!flight.dispatched);
        return flight.dispatched || recovery
          ? { ...invalid(), unknown: true }
          : { ...invalid(), notDispatched: true };
      } finally {
        signal.removeEventListener("abort", cancelPreflight);
        settle();
      }

      async function verifyAndSend() {
        if (recovery && pastRetention(attempt)) return expired();
        const assignment = await assignments({ signal, preflight: true });
        if (assignment.error || !currentPage())
          return assignment.error ? assignment : cancelled();
        const creating = spec.section === funding;
        const fresh = await read(
          {
            path: readPath,
            ...(creating && {
              params: { status: "PENDING", page: 0, pageSize: 1 },
            }),
          },
          signal,
        );
        const serverNow = () =>
          fresh.serverAt &&
          fresh.serverAt + performance.now() - fresh.observedAt + 1000;
        if (!currentPage()) return cancelled();
        const row = creating
          ? { available: fresh.data?.totalElements === 0 }
          : spec.section === "accounts"
            ? fresh.data?.accounts.find((item) => item.accountId === spec.id)
            : fresh.data;
        const needsEligibility = !recovery || (row && supports(spec, row));
        const eligible = () => row && supports(spec, row, serverNow());
        const sameProposal = row && compare(row) === compare(proposal);
        // A source approval can move its request to the destination queue.
        const movedSource =
          spec.section === workSections.BRANCH_TRANSFER &&
          proposal.status === "PENDING_CURRENT_BRANCH_APPROVAL" &&
          write.body.decision === "APPROVE" &&
          fresh.error?.status === 404 &&
          fresh.error.code === "BRANCH_TRANSFER_NOT_FOUND";
        if (fresh.error && !(recovery && movedSource)) return fresh;
        if (creating && !recovery && !row.available)
          return { error: apiError(409, { code: "BRANCH_FUNDING_PENDING" }) };
        if (
          !recovery &&
          shortfalls.has(resource) &&
          write.body.decision !== "REJECT"
        ) {
          const funds = await read(
            { path: managerApiPath(branch, "financial-position") },
            signal,
          );
          if (funds.error || !currentPage())
            return funds.error ? funds : cancelled();
          if (
            paise(funds.data.branchFunds) <
            paise(write.body.approvedAmount ?? proposal.requestedAmount)
          )
            return {
              error: apiError(409, { code: "INSUFFICIENT_BRANCH_FUNDS" }),
            };
        }
        if (
          (needsEligibility && (!eligible() || !sameProposal)) ||
          (spec.section === "accounts" && !row)
        ) {
          return { error: apiError(409, { code: "REQUEST_STATE_CONFLICT" }) };
        }
        if (
          recovery &&
          spec.operation === "reactivation" &&
          row?.status === "ACTIVE"
        ) {
          return {
            error: apiError("ACCOUNT_REACTIVATION_UNCONFIRMED"),
            unknown: true,
          };
        }
        if (recovery && pastRetention(attempt)) return expired();
        return call(write, signal, {
          writing: true,
          pageGuard: () => live() && pathname() === target,
          dispatchGuard: () =>
            (!needsEligibility || eligible()) &&
            (!recovery || !pastRetention(attempt)),
          onDispatch: () => {
            flight.dispatched = true;
            if (attempt.startedAt === undefined) {
              attempt.startedAt = performance.now();
              attempt.wallStartedAt = now();
            }
          },
        });
      }
    }

    const handle = {
      key,
      read,
      notice,
      revalidate: () => assignments({ preflight: true }),
      review,
      actionVersion: () => actionVersion,
      actionChanged(target) {
        if (!hasAssignment() || pathname() !== target) return;
        actionVersion += 1;
        listeners.forEach((listener) => listener());
      },
      actions(target) {
        if (!hasAssignment() || pathname() !== target) return [];
        const records = [];
        for (const {
          target: route,
          section,
          id,
          receipt,
          failure,
        } of receipts.values()) {
          if (route === target) records.push({ section, id, receipt, failure });
        }
        for (const attempt of attempts.values()) {
          const {
            target: route,
            spec,
            flight,
            startedAt,
            wallStartedAt,
          } = attempt;
          if (route === target)
            records.push({
              section: spec.section,
              id: spec.id,
              pending: flight ? "working" : "unknown",
              recoverable: spec.section !== cardApplication,
              retention: attempt.retention,
              expiresAt:
                startedAt === undefined
                  ? undefined
                  : startedAt + attempt.retention,
              wallExpiresAt:
                wallStartedAt === undefined
                  ? undefined
                  : wallStartedAt + attempt.retention,
              expired: attempt.expired,
            });
        }
        return records;
      },
      async recover(section, id, signal, customerId) {
        const resource = resourceKey(section, id);
        const attempt = attempts.get(resource);
        if (
          !authorized() ||
          !signal ||
          signal.aborted ||
          !attempt ||
          section === cardApplication ||
          attempt.flight ||
          attempt.startedAt === undefined ||
          pathname() !== attempt.target ||
          actionPath(section, id, customerId) !== attempt.target
        )
          return cancelled();
        if (pastRetention(attempt)) return expired();
        return run(resource, attempt, signal, true);
      },
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      snapshot: () => snapshot,
      close() {
        if (active?.key === key) active = undefined;
        root.abort();
        dropBranch();
        publish({ status: "pending", branches: [] });
      },
    };
    active = handle;
    return handle;
  }

  return {
    open,
    close,
    reset,
    notice(key, args, signal, scope) {
      return active?.key === key
        ? active.notice(args, signal, scope)
        : denied();
    },
    read(key, args, signal) {
      return active?.key === key ? active.read(args, signal) : denied();
    },
  };
}
