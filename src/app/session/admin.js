import {
  adminIntent,
  adminRequest,
  finalProvisioningBody,
  initialFundingPath,
  stepUp,
} from "@/shared/http/admin-paths";
import {
  financeRead,
  financeWrite,
  reportDates,
} from "@/shared/http/admin-finance-paths";
import {
  financeReadable,
  financePreflight,
  financeDeclined,
} from "./admin-finance";
import { adminResponse } from "@/shared/http/admin-response";
import {
  adminFeatureDeclined,
  adminFeatureReadable,
  adminFeatureWrite,
} from "@/shared/http/admin/requests";
import { auditSearch } from "@/shared/http/admin/audit";
import { proposedProduct } from "@/shared/http/admin/products";
import {
  adminRoute,
  auditHome,
  auditExportStatus,
  invitations,
  newBranch,
  branchDetails,
  managerDetails,
} from "@/shared/navigation/admin-paths";
import { apiError } from "@/shared/http/errors";
import { instantMs } from "@/shared/http/history-paths";

const permits = new WeakMap();
export const hasAdminPermit = (input) => permits.has(input);
export function takeAdminPermit(input, bearer) {
  const permit = permits.get(input);
  permits.delete(input);
  if (!permit || permit.bearer !== bearer || !permit.live()) return false;
  permit.dispatch();
  return true;
}

const failure = (status, code) => ({ error: apiError(status, { code }) });
const cancelled = () => ({ ...failure("CANCELLED"), notDispatched: true });
const unchanged = (left, right) =>
  JSON.stringify(left) === JSON.stringify(right);
function freeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}
const retryWindow = 24 * 60 * 60 * 1000 - 30000;
const confirmedTerminal = (status) =>
  ["COMPLETED", "BLOCKED", "FAILED"].includes(status);
const staleProof = new Set([
  "INVALID_CHALLENGE",
  "CHALLENGE_EXPIRED",
  "OTP_ATTEMPTS_EXCEEDED",
]);
const rejected = new Map([
  [
    400,
    new Set(["VALIDATION_FAILED", "MALFORMED_REQUEST_BODY", ...staleProof]),
  ],
  [403, new Set(["ACCESS_DENIED"])],
  [404, new Set(["BRANCH_NOT_FOUND", "MANAGER_NOT_FOUND"])],
  [
    409,
    new Set([
      "BRANCH_CODE_CONFLICT",
      "INSUFFICIENT_CENTRAL_LEDGER_FUNDS",
      "BRANCH_NOT_ACTIVE",
      "BRANCH_ASSIGNMENT_CHANGED",
      "BRANCH_DECOMMISSION_CONFLICT",
      "BRANCH_POSITIONS_UNAVAILABLE",
      "BRANCH_FUNDING_PENDING",
      "BRANCH_TRANSFER_PENDING",
      "MANAGER_HAS_ACTIVE_BRANCHES",
      "MANAGER_ALREADY_INACTIVE",
      "EMPLOYEE_IDENTITY_CONFLICT",
      "MANAGER_REACTIVATION_INELIGIBLE",
    ]),
  ],
  [422, new Set(["MANAGER_NOT_ELIGIBLE", "BRANCH_DECOMMISSION_SAME_BRANCH"])],
  [
    503,
    new Set([
      "BRANCH_FUNDING_POLICY_UNAVAILABLE",
      "MANAGER_DEACTIVATION_POLICY_UNAVAILABLE",
    ]),
  ],
]);

export function assignmentEligible(manager, now = Date.now()) {
  return (
    manager.accountStatus === "ACTIVE" &&
    (manager.employeeStatus === "ACTIVE" ||
      (manager.employeeStatus === "DEACTIVATION_SCHEDULED" &&
        instantMs(manager.deactivationDeadline) > now))
  );
}
export const deactivationEligible = (manager) =>
  manager.assignmentCount === 0 && manager.employeeStatus !== "INACTIVE";
export const reactivationCandidate = (manager) =>
  manager.assignmentCount === 0 &&
  manager.employeeStatus === "INACTIVE" &&
  manager.accountStatus === "INACTIVE";

function locks(intent, context) {
  const { kind, id, body } = intent;
  const branch = (value) => "branch:" + value;
  const employee = (value) => "employee:" + value;
  switch (kind) {
    case "configUpdate":
      return ["bank-configuration"];
    case "productCreate":
      return ["product-code:" + body.code];
    case "productUpdate":
      return ["product:" + id, "product-code:" + context.current.code];
    case "auditExport":
      return ["audit-export"];
    case "inject":
      return ["central-injection"];
    case "fundingDecision":
      return ["funding:" + id, branch(context.branch.branchId)];
    case "createBranch":
      return ["code:" + body.branchCode, employee(body.managerId)];
    case "assign":
      return [
        branch(id),
        employee(body.managerId),
        ...(context.branch.currentManager
          ? [employee(context.branch.currentManager.managerId)]
          : []),
      ];
    case "patchBranch":
      return [branch(id)];
    case "decommission":
      return [branch(id), branch(body.destinationBranchId)];
    case "deactivate":
      return [employee(id)];
    case "REACTIVATE_MANAGER":
    case "REISSUE_INVITATION":
      return [employee(body.employeeId), "step-up"];
    default:
      return [
        "login:" + body.loginId,
        "number:" + body.employeeNumber,
        "email:" + body.email,
        "step-up",
      ];
  }
}

const profile = (branch) => ({
  branchId: branch.branchId,
  branchCode: branch.branchCode,
  ifsc: branch.ifsc,
  name: branch.name,
  location: branch.location,
  status: branch.status,
  currentManager: branch.currentManager,
});
const managerState = ({ email: _email, ...manager }) => manager;
const conflicts = (entry, kind) =>
  entry.status !== "confirmed" ||
  (entry.reserved && ["decommission", "fundingDecision"].includes(kind));

export function createAdminSession({
  state,
  synchronize,
  renew,
  denyIdentity,
  request,
  currentSignal,
  now,
}) {
  let active;
  let serial = 0;
  let journal = new Map();
  let invitationEmployee;
  let period = Object.freeze({});
  let appliedAudit = Object.freeze({});
  const exportEvidence = new Map();
  const exportWaits = new Map();
  const close = () => active?.close();

  function exportWait(path) {
    const wait = exportWaits.get(path);
    if (!wait) return null;
    const retryAt = Math.max(
      wait.wall,
      now() + Math.ceil(wait.mono - performance.now()),
    );
    return retryAt > now() ? { ...wait.error, retryAt } : null;
  }

  function rememberExportWait(path, { error, retryAt }) {
    const delay = retryAt - now();
    if (delay > 0 && [429, 503].includes(error?.status))
      exportWaits.set(path, {
        wall: retryAt,
        mono: performance.now() + delay,
        error,
      });
  }

  function reset() {
    close();
    journal.clear();
    invitationEmployee = undefined;
    period = Object.freeze({});
    appliedAudit = Object.freeze({});
    exportEvidence.clear();
    exportWaits.clear();
    journal = new Map();
  }

  function open(pathname, onRoute) {
    synchronize();
    const original = state();
    const route = adminRoute(pathname);
    if (
      !route ||
      !onRoute() ||
      original.status !== "verified" ||
      original.audience !== "employee" ||
      original.identity.role !== "ADMIN"
    )
      return null;
    close();
    const key = ++serial;
    const root = new AbortController();
    const login = currentSignal();
    const entries = journal;
    const listeners = new Set();
    let marking = false;
    let downloading = false;
    let exportWindow;
    let checkingExport = false;
    const noticed = new Set();
    let snapshot = [];
    const fresh = () => {
      const current = state();
      return (
        active?.key === key &&
        !root.signal.aborted &&
        !login.aborted &&
        current.status === "verified" &&
        current.audience === "employee" &&
        current.revision === original.revision &&
        current.accessToken === original.accessToken &&
        current.identity.role === "ADMIN" &&
        current.identity.userId === original.identity.userId &&
        onRoute()
      );
    };
    function live() {
      synchronize();
      return fresh();
    }
    function publish() {
      if (journal !== entries) return;
      snapshot = Array.from(entries.values())
        .filter((entry) => entry.path === pathname || entry.reserved)
        .map(
          ({
            ref,
            intent,
            context,
            status,
            challenge,
            receipt,
            retryAt,
            firstAt,
            path,
            reserved,
            recoverUntil,
            busy,
            checked,
            error,
          }) => ({
            ref,
            intent,
            context,
            status,
            challenge,
            receipt,
            retryAt,
            firstAt,
            path,
            reserved,
            recoverUntil,
            busy,
            checked,
            error,
          }),
        );
      listeners.forEach((listener) => listener());
    }

    async function call(args, { signal, context, guard, onDispatch } = {}) {
      const spec = adminRequest(args);
      if (!spec || !live() || signal?.aborted) return cancelled();
      if (Date.parse(original.expiresAt) <= now()) {
        await renew("employee", original.identity);
        return cancelled();
      }
      const combined = AbortSignal.any([
        root.signal,
        login,
        ...(signal ? [signal] : []),
      ]);
      const input = Object.freeze({ ...freeze(args), signal: combined });
      permits.set(input, {
        bearer: original.accessToken,
        live: () =>
          live() &&
          !combined.aborted &&
          Date.parse(original.expiresAt) > now() &&
          (!guard || guard()),
        dispatch: onDispatch ?? (() => {}),
      });
      const sent = { wall: now(), mono: performance.now() };
      let result;
      try {
        result = await request(input, original.accessToken, "ADMIN");
      } catch {
        result = failure("NETWORK");
      } finally {
        permits.delete(input);
      }
      if (!live() || combined.aborted) return cancelled();
      if (result.error?.status === 401) {
        if (result.invalidBearer) await renew("employee", original.identity);
        else denyIdentity("employee");
        return cancelled();
      }
      if (result.error) return result;
      if (spec.kind === "auditDownload")
        return result.status === 200 && result.data instanceof Blob
          ? { data: result.data }
          : failure("INVALID_RESPONSE");
      const data = adminResponse(spec, args, result, context);
      if (!data) return failure("INVALID_RESPONSE");
      if (spec.kind === "notice" && spec.read && (data.items || data.id)) {
        const server = Date.parse(result.serverDate ?? "");
        return {
          data: {
            ...data,
            clock: {
              serverAt: Number.isFinite(server) ? server : sent.wall,
              observedAt: sent.mono,
              observedWall: sent.wall,
            },
          },
        };
      }
      if (spec.kind === "auditExportStatus") {
        const server = Date.parse(result.serverDate ?? "");
        const remaining = data.expiresAt
          ? Date.parse(data.expiresAt) -
            (Number.isFinite(server) ? server + 1000 : sent.wall)
          : 0;
        const safeRemaining = Math.max(0, Math.min(remaining, 15 * 60000));
        return {
          data: {
            ...data,
            deadline: {
              wall: sent.wall + safeRemaining,
              mono: sent.mono + safeRemaining,
              started: sent.wall,
              startedMono: sent.mono,
            },
          },
          retryAt: result.retryAt,
        };
      }
      return { data };
    }

    async function read(args, signal) {
      if (args.policyView !== undefined) return cancelled();
      const scopedArgs =
        route.settingKey && args.path === pathname
          ? { ...args, policyView: true }
          : args;
      const spec = adminRequest(scopedArgs);
      if (
        !spec?.read ||
        !adminFeatureReadable(spec, route) ||
        (financeRead(spec.kind) &&
          !financeReadable(spec.kind, route, spec.id)) ||
        (spec.kind === "initialFunding" && pathname !== newBranch)
      )
        return { ...failure(403), notDispatched: true };
      if (spec.kind === "auditExportStatus") {
        if (checkingExport) return cancelled();
        const waiting = exportWait(scopedArgs.path);
        if (waiting) return { error: waiting };
        if (navigator.onLine === false) return failure("NETWORK");
        exportWaits.delete(scopedArgs.path);
        checkingExport = true;
        try {
          const result = await call(scopedArgs, { signal });
          if (!live()) return cancelled();
          rememberExportWait(scopedArgs.path, result);
          if (result.error) {
            exportWindow = undefined;
            return result;
          }
          const current = result.data;
          const previous = exportEvidence.get(spec.id);
          if (
            previous &&
            ((current.expiresAt && current.expiresAt !== previous.expiresAt) ||
              (previous.status === "EXPIRED" && current.status !== "EXPIRED") ||
              (["FAILED", "READY"].includes(previous.status) &&
                current.status !== previous.status &&
                current.status !== "EXPIRED"))
          ) {
            exportWindow = undefined;
            return failure("INVALID_RESPONSE");
          }
          if (previous && previous.expiresAt === current.expiresAt) {
            current.deadline.wall = Math.min(
              previous.deadline.wall,
              current.deadline.wall,
            );
            current.deadline.mono = Math.min(
              previous.deadline.mono,
              current.deadline.mono,
            );
          }
          exportWindow = freeze(current);
          exportEvidence.set(spec.id, exportWindow);
          return result;
        } finally {
          checkingExport = false;
        }
      }
      const result = await call(scopedArgs, { signal });
      if (result.data && spec.kind === "notice") {
        for (const item of result.data.items ?? [result.data]) {
          if (item.id) noticed.add(item.id);
        }
      }
      if (result.data && spec.kind === "decommissionStatus") {
        const received = result.data;
        const entry = Array.from(entries.values()).find(
          ({ receipt }) =>
            receipt?.operationId === received.operationId &&
            receipt.sourceBranchId === received.sourceBranchId,
        );
        if (
          entry &&
          entry.receipt.destinationBranchId !== received.destinationBranchId
        )
          return failure("INVALID_RESPONSE");
        if (entry?.reserved && confirmedTerminal(received.status)) {
          entry.reserved = false;
          publish();
        }
      }
      return result;
    }

    function ready(status) {
      return (
        status?.status === "READY" &&
        now() >= status.deadline.started &&
        now() < status.deadline.wall &&
        performance.now() >= status.deadline.startedMono &&
        performance.now() < status.deadline.mono
      );
    }

    async function download() {
      if (
        downloading ||
        navigator.onLine === false ||
        pathname !== auditExportStatus(route.id) ||
        !live() ||
        exportWindow?.exportId !== route.id ||
        !ready(exportWindow)
      )
        return cancelled();
      const file = pathname + "/download";
      const waiting = exportWait(file);
      if (waiting) return { error: waiting };
      exportWaits.delete(file);
      downloading = true;
      try {
        const current = await read({ path: pathname });
        if (current.error) return current;
        if (current.data !== exportWindow || !ready(exportWindow))
          return exportWindow?.status === "PENDING" ||
            exportWindow?.status === "FAILED"
            ? failure(409, "AUDIT_EXPORT_NOT_READY")
            : failure(410, "AUDIT_EXPORT_EXPIRED");
        const result = await call(
          {
            path: file,
            responseMedia: "audit-csv",
          },
          { guard: () => current.data === exportWindow && ready(exportWindow) },
        );
        if (result.error) {
          if (live()) {
            rememberExportWait(file, result);
            if ([401, 403, 404, 409, 410, 422].includes(result.error.status))
              exportWindow = undefined;
          }
          return result;
        }
        if (!live() || current.data !== exportWindow || !ready(exportWindow))
          return cancelled();
        const url = URL.createObjectURL(result.data);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = "audit-logs.csv";
        try {
          document.body.append(anchor);
          anchor.click();
        } finally {
          anchor.remove();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        }
        return { data: true };
      } finally {
        downloading = false;
      }
    }

    async function notice(args, signal) {
      const spec = adminRequest(args);
      const target = args.path?.split("/")[2];
      if (
        spec?.kind !== "notice" ||
        spec.read ||
        marking ||
        (route.area !== "notifications" &&
          pathname !== "/admin/notifications") ||
        (target === "read-all"
          ? Boolean(route.id)
          : !noticed.has(target) || (route.id && target !== route.id))
      )
        return failure(403);
      marking = true;
      try {
        return await call(args, { signal });
      } finally {
        marking = false;
      }
    }

    async function preflight(intent, expected) {
      const { kind, id, body } = intent;
      if (adminFeatureWrite(kind)) {
        if (kind === "auditExport" || kind === "productCreate")
          return { data: {} };
        const { data: current, error } = await read({ path: intent.path });
        if (error) return { error };
        if (!live()) return cancelled();
        if (
          !current ||
          current.version !== body.expectedVersion ||
          (expected && !unchanged(expected.current, current))
        )
          return failure(409, "ADMIN_REVIEW_CHANGED");
        if (kind === "configUpdate") {
          if (unchanged(body.value, current.value))
            return failure(422, "ADMIN_NO_CHANGE");
          return { data: { current } };
        }
        const proposed = proposedProduct(current, body);
        return proposed
          ? { data: { current, proposed } }
          : failure(422, "ADMIN_NO_CHANGE");
      }
      if (financeWrite(kind)) {
        const result = await financePreflight(
          intent,
          original.identity.userId,
          read,
        );
        if (!live()) return cancelled();
        if (expected && result.data && !unchanged(expected, result.data))
          return failure(409, "ADMIN_REVIEW_CHANGED");
        return result;
      }
      const contexts = {};
      const requests = new Map();
      if (kind === "createBranch")
        requests.set("allocation", initialFundingPath);
      if (["patchBranch", "assign", "decommission"].includes(kind))
        requests.set("branch", branchDetails(id));
      if (kind === "assign")
        requests.set("assignment", branchDetails(id) + "/manager");
      if (["createBranch", "assign"].includes(kind))
        requests.set("candidate", managerDetails(body.managerId));
      if (kind === "decommission") {
        requests.set("destination", branchDetails(body.destinationBranchId));
        requests.set(
          "destinationAssignment",
          branchDetails(body.destinationBranchId) + "/manager",
        );
      }
      if (
        ["deactivate", "REACTIVATE_MANAGER"].includes(kind) ||
        (kind === "REISSUE_INVITATION" && id)
      )
        requests.set("manager", managerDetails(id));
      const responses = await Promise.all(
        Array.from(requests, async ([key, path]) => [
          key,
          await read({ path }),
        ]),
      );
      if (!live()) return cancelled();
      for (const [key, result] of responses) {
        if (key === "allocation") {
          if (result.data?.state === "CONFIGURED")
            contexts.allocation = result.data;
          continue;
        }
        if (result.error) return result;
        contexts[key] = ["branch", "destination"].includes(key)
          ? profile(result.data)
          : ["candidate", "manager"].includes(key)
            ? managerState(result.data)
            : result.data;
      }
      const {
        branch,
        assignment,
        candidate,
        manager,
        destination,
        destinationAssignment,
      } = contexts;
      if (
        (assignment &&
          !unchanged(assignment.currentManager, branch.currentManager)) ||
        (destinationAssignment &&
          !unchanged(
            destinationAssignment.currentManager,
            destination.currentManager,
          ))
      )
        return failure(409, "BRANCH_ASSIGNMENT_CHANGED");
      if (
        (["assign", "decommission"].includes(kind) &&
          branch.status !== "ACTIVE") ||
        (destination && destination.status !== "ACTIVE")
      )
        return failure(409, "BRANCH_NOT_ACTIVE");
      if (destination) {
        if (!destination.currentManager)
          return failure(422, "MANAGER_NOT_ELIGIBLE");
        const result = await read({
          path: managerDetails(destination.currentManager.managerId),
        });
        if (result.error) return result;
        contexts.destinationManager = managerState(result.data);
      }
      if (
        [candidate, contexts.destinationManager].some(
          (item) => item && !assignmentEligible(item, now()),
        )
      )
        return failure(422, "MANAGER_NOT_ELIGIBLE");
      if (kind === "deactivate" && !deactivationEligible(manager))
        return failure(
          409,
          manager.assignmentCount
            ? "MANAGER_HAS_ACTIVE_BRANCHES"
            : "MANAGER_ALREADY_INACTIVE",
        );
      if (kind === "REACTIVATE_MANAGER" && !reactivationCandidate(manager))
        return failure(409, "MANAGER_REACTIVATION_INELIGIBLE");
      if (
        kind === "REISSUE_INVITATION" &&
        manager &&
        (manager.accountStatus !== "INACTIVE" ||
          manager.employeeStatus !== "INACTIVE")
      )
        return failure(400, "INVALID_CHALLENGE");
      if (expected && !unchanged(expected, contexts))
        return failure(409, "ADMIN_REVIEW_CHANGED");
      return { data: contexts };
    }

    let reviewing = false;
    async function review(kind, body, basis) {
      if (reviewing || !live()) return cancelled();
      const intent = freeze(adminIntent(pathname, kind, structuredClone(body)));
      if (!intent) return failure(400, "VALIDATION_FAILED");
      if (
        financeWrite(kind) &&
        Array.from(entries.values()).some(
          (entry) => entry.path === pathname && entry.status !== "confirmed",
        )
      )
        return failure(409, "ADMIN_ACTION_OPEN");
      if (kind === "patchBranch" && (!basis || basis.branchId !== intent.id))
        return failure(400, "VALIDATION_FAILED");
      reviewing = true;
      try {
        const result = await preflight(intent);
        if (result.error || !live()) return result.error ? result : cancelled();
        const context = freeze(result.data);
        if (
          ["configUpdate", "productUpdate"].includes(kind) &&
          (!basis || !unchanged(basis, context.current))
        )
          return failure(409, "ADMIN_REVIEW_CHANGED");
        if (
          kind === "patchBranch" &&
          (!unchanged(profile(basis), context.branch) ||
            ((body.name === undefined || body.name === basis.name) &&
              (body.location === undefined ||
                unchanged(body.location, basis.location))))
        )
          return failure(409, "ADMIN_REVIEW_CHANGED");
        const scopes = locks(intent, context);
        if (
          Array.from(entries.values()).some(
            (entry) =>
              conflicts(entry, kind) &&
              entry.scopes.some((scope) => scopes.includes(scope)),
          )
        )
          return failure(409, "ADMIN_ACTION_OPEN");
        const ref = crypto.randomUUID();
        const entry = {
          ref,
          intent,
          context,
          scopes,
          path: pathname,
          status: "reviewed",
          owner: key,
          key: intent.keyed ? crypto.randomUUID() : undefined,
        };
        entries.set(ref, entry);
        publish();
        return { data: ref };
      } finally {
        reviewing = false;
      }
    }

    const get = (ref) =>
      live() && entries.get(ref)?.path === pathname ? entries.get(ref) : null;
    const retained = (entry) =>
      entry.firstAt !== undefined &&
      entry.intent.keyed &&
      entry.intent.kind !== "createBranch" &&
      entry.intent.kind !== "inject" &&
      now() >= entry.firstAt &&
      now() < entry.recoverUntil.wall &&
      performance.now() < entry.recoverUntil.mono;
    const proofLive = (entry) =>
      entry.owner === key &&
      entry.challenge?.until > performance.now() &&
      entry.challenge.wallUntil > now();
    const waiting = (entry) => entry.busy || (entry.retryAt ?? 0) > now();
    const headers = (entry) =>
      entry.key ? { "Idempotency-Key": entry.key } : undefined;

    function edit(ref) {
      const entry = get(ref);
      if (!entry || entry.busy || entry.firstAt !== undefined) return false;
      entries.delete(ref);
      publish();
      return true;
    }

    async function authorize(ref, stage, secret) {
      const entry = get(ref);
      if (
        !entry?.intent.provision ||
        waiting(entry) ||
        entry.status === "confirmed" ||
        (entry.firstAt !== undefined &&
          (!retained(entry) || !entry.proofRequired))
      )
        return cancelled();
      const { intent, challenge } = entry;
      let args;
      if (stage === "start") {
        if (proofLive(entry) || typeof secret !== "string" || !secret)
          return cancelled();
        args = {
          path: stepUp,
          method: "POST",
          headers: headers(entry),
          body: {
            operation: intent.kind,
            ...intent.body,
            currentPassword: secret,
          },
        };
      } else {
        if (
          !proofLive(entry) ||
          challenge.status !== "SECOND_FACTOR_REQUIRED" ||
          !["verify", "resend"].includes(stage)
        )
          return cancelled();
        if (
          stage === "verify" &&
          (typeof secret !== "string" ||
            secret.length !== challenge.codeLength ||
            !/^[0-9]+$/.test(secret))
        )
          return failure(400, "INVALID_OTP");
        if (stage === "resend" && challenge.cooldown > performance.now())
          return cancelled();
        args = {
          path: stepUp + "/" + challenge.challengeId + "/" + stage,
          method: "POST",
          ...(stage === "verify" && { body: { code: secret } }),
        };
      }
      entry.busy = true;
      const sent = { mono: performance.now(), wall: now() };
      try {
        // Start can recover a retained matching challenge. The final action performs its own preflight.
        const result = await call(args, {
          context: {
            challenge,
            expectedChallenge:
              entry.expected?.until > performance.now() &&
              entry.expected.wallUntil > now()
                ? entry.expected.challengeId
                : undefined,
          },
          guard: () =>
            entries.get(ref) === entry &&
            entry.busy &&
            (stage === "start" ||
              (proofLive(entry) && entry.challenge === challenge)),
          onDispatch: () => {
            entry.started = true;
          },
        });
        if (!live() || entries.get(ref) !== entry) return cancelled();
        entry.retryAt = result.retryAt;
        if (result.error) {
          if (
            staleProof.has(result.error.code) ||
            (stage !== "start" &&
              result.error.code !== "INVALID_OTP" &&
              ![429, 503].includes(result.error.status)) ||
            (stage === "verify" && result.error.status === 503)
          ) {
            entry.challenge = undefined;
            entry.expected = staleProof.has(result.error.code)
              ? undefined
              : (challenge ?? entry.expected);
          }
          entry.error = result.error;
          return result;
        }
        const data = result.data;
        const duration = instantMs(data.expiresAt) - instantMs(data.serverTime);
        const until = sent.mono + duration;
        const wallUntil = sent.wall + duration;
        if (until <= performance.now() || wallUntil <= now()) {
          entry.challenge = undefined;
          entry.error = apiError(409, { code: "CHALLENGE_EXPIRED" });
          return { error: entry.error };
        }
        entry.owner = key;
        entry.expected = undefined;
        entry.challenge = Object.freeze({
          ...data,
          until,
          wallUntil,
          cooldown: data.resendAvailableAt
            ? performance.now() +
              Math.max(
                0,
                instantMs(data.resendAvailableAt) - instantMs(data.serverTime),
              )
            : 0,
        });
        entry.error = undefined;
        return { data: true };
      } finally {
        entry.busy = false;
        if (journal === entries) active?.update();
      }
    }

    async function submit(ref, replay = false) {
      const entry = get(ref);
      if (!entry || waiting(entry) || entry.status === "confirmed")
        return cancelled();
      const { intent, challenge } = entry;
      const recovering = entry.firstAt !== undefined;
      if (
        recovering &&
        (!retained(entry) ||
          (replay
            ? entry.proofRequired
            : !intent.provision || !entry.proofRequired))
      )
        return cancelled();
      if (!recovering && replay) return cancelled();
      const needsProof = intent.provision && !replay;
      if (needsProof && (!proofLive(entry) || challenge.status !== "VERIFIED"))
        return cancelled();
      entry.busy = true;
      let dispatched = false;
      try {
        if (!replay) {
          const current = await preflight(intent, entry.context);
          if (current.error) {
            if (live() && !recovering) entries.delete(ref);
            return current;
          }
        }
        const args = {
          path: intent.path,
          method: intent.method,
          body: intent.provision
            ? finalProvisioningBody(
                intent,
                needsProof ? challenge.challengeId : undefined,
              )
            : intent.body,
          ...(entry.key && { headers: headers(entry) }),
        };
        const result = await call(args, {
          context: entry.context,
          guard: () =>
            entries.get(ref) === entry &&
            entry.busy &&
            (!recovering || retained(entry)) &&
            (!needsProof ||
              (proofLive(entry) && entry.challenge === challenge)),
          onDispatch: () => {
            dispatched = true;
            if (entry.firstAt === undefined) {
              entry.firstAt = now();
              entry.recoverUntil = Object.freeze({
                wall: entry.firstAt + retryWindow,
                mono: performance.now() + retryWindow,
              });
            }
            entry.status = "unconfirmed";
            entry.error = undefined;
            entry.proofRequired = false;
            publish();
          },
        });
        if (!live() || entries.get(ref) !== entry) return cancelled();
        if (!dispatched) {
          if (!recovering && !entry.started) entries.delete(ref);
          return result;
        }
        entry.challenge = undefined;
        entry.retryAt = result.retryAt;
        if (result.data) {
          entry.receipt = freeze(result.data);
          entry.status = "confirmed";
          entry.reserved = intent.kind === "decommission";
          return { data: result.data, intent, context: entry.context };
        }
        entry.error = result.error;
        if (
          intent.kind === "fundingDecision" &&
          intent.body.decision === "APPROVE" &&
          result.error?.status === 409 &&
          result.error.code === "INSUFFICIENT_CENTRAL_LEDGER_FUNDS"
        ) {
          entry.status = "confirmed";
          entry.receipt = Object.freeze({ shortfall: true });
          return { data: entry.receipt, intent, context: entry.context };
        }
        if (intent.provision && staleProof.has(result.error?.code)) {
          if (recovering) entry.proofRequired = true;
          else {
            // The first final request definitively failed before proof consumption.
            entry.firstAt = undefined;
            entry.recoverUntil = undefined;
            entry.status = "reviewed";
          }
        } else if (
          !recovering &&
          (financeWrite(intent.kind)
            ? financeDeclined(intent.kind, result.error)
            : adminFeatureWrite(intent.kind)
              ? adminFeatureDeclined(intent.kind, result.error)
              : result.invalidBearer ||
                rejected.get(result.error?.status)?.has(result.error?.code))
        ) {
          entries.delete(ref);
        }
        return result;
      } finally {
        entry.busy = false;
        if (journal === entries) active?.update();
      }
    }

    async function reconcile(ref) {
      const entry = get(ref);
      if (
        !entry ||
        entry.status !== "unconfirmed" ||
        entry.intent.keyed ||
        entry.busy
      )
        return cancelled();
      const { id, kind } = entry.intent;
      const result = await read({
        path:
          kind === "configUpdate"
            ? pathname
            : kind === "deactivate"
              ? managerDetails(id)
              : kind === "assign"
                ? branchDetails(id) + "/manager"
                : branchDetails(id),
      });
      if (result.data && live()) {
        entry.checked = true;
        publish();
      }
      return result;
    }

    const handle = {
      key,
      pathname,
      period,
      setPeriod(dates) {
        if (live() && reportDates.safeParse(dates).success)
          period = freeze(structuredClone(dates));
      },
      read,
      download,
      exportRetryAt: () => exportWait(pathname)?.retryAt,
      exportDownloadRetryAt: () => exportWait(pathname + "/download")?.retryAt,
      appliedAudit,
      rememberAudit(filters) {
        const result = auditSearch.safeParse(filters);
        if (live() && pathname === auditHome && result.success) {
          const criteria = { ...result.data };
          delete criteria.page;
          delete criteria.pageSize;
          appliedAudit = freeze(criteria);
        }
      },
      configurationLock() {
        if (!live() || !route.settingKey) return null;
        const entry = Array.from(entries.values()).find(
          ({ status, scopes }) =>
            status !== "confirmed" && scopes.includes("bank-configuration"),
        );
        return entry && entry.path !== pathname ? entry.path : null;
      },
      notice,
      review,
      edit,
      authorize,
      submit,
      reconcile,
      invitationEmployee:
        pathname === invitations ? invitationEmployee : undefined,
      prepareInvitation(ref) {
        const receipt = get(ref)?.receipt;
        if (receipt?.role) invitationEmployee = receipt.employeeId;
      },
      recoverable(ref) {
        const entry = get(ref);
        return Boolean(entry && retained(entry));
      },
      requiresProof(ref) {
        return get(ref)?.proofRequired === true;
      },
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      getSnapshot: () => snapshot,
      update: publish,
      close() {
        root.abort();
        for (const [ref, entry] of entries) {
          if (entry.owner !== key) continue;
          entry.challenge = undefined;
          entry.expected = undefined;
          if (
            entry.firstAt === undefined &&
            !entry.started &&
            entry.status === "reviewed"
          )
            entries.delete(ref);
        }
        listeners.clear();
        if (active?.key === key) active = undefined;
      },
    };
    active = handle;
    publish();
    return handle;
  }

  return {
    open,
    close,
    reset,
    read(key, args, signal) {
      return active?.key === key ? active.read(args, signal) : cancelled();
    },
  };
}
