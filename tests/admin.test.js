import axios from "axios";
import { readAdminJson } from "@/shared/http/admin-response";
import {
  bankSummary,
  branchSummary as reportPath,
  financialActivity,
  ledgerPosition,
  ledgerMovements,
  injections,
  fundingPolicy,
  transactionTypes,
  normalizeAmount,
} from "@/shared/http/admin-finance-paths";
import {
  fundingHome,
  fundingDetail,
  injectCapital,
  ledgerHome,
  financeHome,
} from "@/shared/navigation/admin-paths";
import {
  bank,
  report,
  position,
  policy,
  funding,
  decision,
  ledger,
  injected,
  events,
  event,
  period,
  noticeLink,
} from "./admin-finance-data";
import { describe, expect, it, vi } from "vitest";
import { createBankStore } from "@/app/store";
import { safeReturnPath } from "@/app/paths";
import {
  adminRequest,
  initialFundingPath,
  organizeBody,
  stepUp,
} from "@/shared/http/admin-paths";
import { adminResponse } from "@/shared/http/admin-response";
import { createTransport } from "@/shared/http/client";
import { bankBaseQuery } from "@/shared/http/api";
import {
  access,
  admin,
  customer,
  deferred,
  manager as managerIdentity,
  memoryTabs,
} from "./fixtures";
import {
  accepted,
  account,
  assignment,
  branch,
  branchIntent,
  branchSummary,
  candidate,
  challenge,
  creation,
  deadline,
  employee,
  initialAllocationWire,
  lead,
  manager,
  managerListRow,
  north,
  note,
  notice,
  operation,
  page,
  pending,
  proof,
  provisioned,
  reference,
  south,
  status,
  summary,
  time,
} from "./admin-data";

const base = "/api/v1";
const branches = "/admin/branches";
const managers = "/admin/managers";
const createPath = branches + "/new";
const branchPath = branches + "/" + north;
const managerPath = managers + "/" + lead;
const personnel = "/admin/employees/new";
const invitations = "/admin/employees/invitations";
const decommission = branchPath + "/decommission";
const statusPath = decommission + "/" + operation;
const res = (data, status = 200, headers = {}) => ({
  status,
  headers: {
    "content-type": "application/json",
    "cache-control": "no-store",
    ...headers,
  },
  data: status === 204 ? "" : JSON.stringify(data),
});
const problem = (code, http = 409) =>
  res({ code, message: "private request fields must never surface" }, http);
const reason = { reason: "Operational change" };
const replacement = {
  branchId: north,
  managerId: candidate,
  assignmentId: assignment,
  assignedAt: time,
  changed: true,
};
const scheduleBody = { action: "SCHEDULE", ...reason };
const consolidation = { destinationBranchId: south, ...reason };

function fallback(config) {
  switch (config.url.slice(base.length)) {
    case initialFundingPath:
      return { ...res(null), data: initialAllocationWire() };
    case branches:
      return res(
        page(
          [branch(), branch(south)],
          0,
          Number(config.params?.pageSize ?? 20),
        ),
      );
    case managers:
      return res(page([managerListRow(), managerListRow(candidate)]));
    case branchPath:
      return res(branch());
    case branches + "/" + south:
      return res(branch(south));
    case branchPath + "/manager":
    case branches + "/" + south + "/manager":
      return res({ currentManager: summary() });
    case managerPath:
      return res(manager());
    case managers + "/" + candidate:
      return res(manager(candidate));
    default:
      throw new Error("Unexpected test request " + config.url);
  }
}

async function fixture(handler = fallback, options = {}) {
  let token = 0;
  let actor = options.identity ?? admin;
  const adapter = vi.fn(async (config) => {
    if (config.url.endsWith("/refresh")) {
      token++;
      return options.refresh?.(token) ?? res(access("admin-bearer-" + token));
    }
    if (config.url.endsWith("/auth/me")) return res(actor);
    if (config.url.endsWith("/logout")) return res(null, 204);
    return handler(config);
  });
  const tabs = memoryTabs();
  const transport = createTransport(axios.create({ adapter }));
  const request = options.intercept
    ? (...args) => options.intercept(transport, ...args)
    : transport;
  const { store, session } = createBankStore({
    request,
    tabs,
    now: options.now,
  });
  if (!options.unverified)
    await session.restore(actor.role === "CUSTOMER" ? "customer" : "employee");
  let path = "";
  return {
    store,
    session,
    request,
    tabs,
    adapter,
    route(next) {
      path = next;
      return session.admin.open(next, () => path === next);
    },
    leave() {
      path = "/";
    },
    writes: () =>
      adapter.mock.calls
        .map(([call]) => call)
        .filter(
          (call) =>
            /^\/api\/v1\/(admin|notifications)/.test(call.url) &&
            call.method !== "get",
        ),
    async login(next = admin) {
      actor = next;
      const audience = next.role === "CUSTOMER" ? "customer" : "employee";
      return session.acceptSignIn(audience, async () => ({
        status: 200,
        data: {
          ...access("new-login"),
          expiresAt: new Date(
            (options.now?.() ?? Date.now()) + 300000,
          ).toISOString(),
          status: "AUTHENTICATED",
          user: next,
        },
      }));
    },
  };
}

const calls = (config) => ({
  path: config.url.slice(base.length),
  method: config.method,
  body: config.data === undefined ? undefined : JSON.parse(config.data),
  key: config.headers.get("Idempotency-Key"),
});
const draft = async (handle, kind, body, basis) => {
  const result = await handle.review(kind, body, basis);
  expect(result.error).toBeUndefined();
  expect(result.data).toMatch(/^[0-9a-f-]{36}$/);
  return result.data;
};
const read = (handle, path, params) => handle.read({ path, params });

describe("Admin read contracts and capability", () => {
  it("uses only canonical paths and rejects generic calls, other roles and unverified sessions", async () => {
    for (const options of [
      { unverified: true },
      { identity: customer },
      { identity: managerIdentity },
    ]) {
      const env = await fixture(undefined, options);
      expect(env.route(branches)).toBeNull();
      await expect(
        env.session.authorizedRequest({ path: branches }),
      ).resolves.toHaveProperty("error");
      await expect(
        env.request({ path: branches }, "bearer", options.identity?.role),
      ).rejects.toThrow();
      expect(
        env.adapter.mock.calls.every(([call]) =>
          call.url.startsWith(base + "/auth/"),
        ),
      ).toBe(true);
    }
    const env = await fixture();
    for (const invalid of [
      branchPath.toUpperCase(),
      branchPath + "?page=1",
      branchPath + "#section",
      branchPath + "/",
      branchPath + "/unexpected",
      "/admin/branches/invalid",
      "/%61dmin/branches",
      "/api/v1/admin/branches",
    ]) {
      expect(safeReturnPath(invalid, "ADMIN")).toBeNull();
      expect(env.route(invalid)).toBeNull();
    }
    expect(safeReturnPath(statusPath, "ADMIN")).toBe(statusPath);
    expect(safeReturnPath(statusPath, "MANAGER")).toBeNull();
    const call = { path: branches };
    await expect(
      env.request(call, "admin-bearer-1", "ADMIN"),
    ).rejects.toThrow();
    expect(
      await bankBaseQuery(
        { ...call, protected: true },
        { extra: env, getState: env.store.getState },
      ),
    ).toHaveProperty("error");
    expect(
      await env.session.authorizedRequest({ path: "/accounts" }),
    ).toHaveProperty("error.status", 403);
    expect(
      await env.session.authorizedRequest({ path: "/notifications" }),
    ).toHaveProperty("error.status", 403);
    expect(env.adapter).toHaveBeenCalledTimes(2);
  });

  it("validates filtered counts, historical records, full precision and pagination without client slicing", async () => {
    const filters = {
      status: "CLOSED",
      q: "%_Br",
      sort: "updatedAt,desc",
      page: 2,
      pageSize: 1,
    };
    const history = branchPath + "/manager-assignments";
    const managerHistory = managerPath + "/branches";
    const managerFilters = {
      assignment: "ASSIGNED",
      q: "asha",
      status: "ACTIVE",
      sort: "userId,asc",
    };
    const env = await fixture((config) => {
      if (config.url === base + branches) {
        expect(config.params).toEqual(filters);
        const closed = branch(north, {
          status: "CLOSED",
          currentManager: null,
        });
        const result = res(page([closed], 2, 1, 3));
        result.data = result.data.replace("2500", "9.00719925474099301e15");
        return result;
      }
      if (config.url === base + branchPath + "/manager")
        return res({ currentManager: null });
      if (config.url === base + managers) {
        expect(config.params).toEqual(managerFilters);
        return res(page([managerListRow()]));
      }
      if (config.url === base + history)
        return res(
          page([
            {
              assignmentId: assignment,
              manager: summary(),
              status: "ENDED",
              assignedAt: time,
              endedAt: deadline,
            },
            {
              assignmentId: reference,
              manager: summary(candidate),
              status: "ACTIVE",
              assignedAt: time,
              endedAt: null,
            },
          ]),
        );
      if (config.url === base + managerHistory)
        return res(
          page([
            {
              assignmentId: assignment,
              branch: { ...branchSummary(), status: "CLOSED" },
              status: "ENDED",
              assignedAt: time,
              endedAt: deadline,
            },
          ]),
        );
      return fallback(config);
    });
    const handle = env.route(branches);
    expect(await read(handle, branches, filters)).toHaveProperty(
      "data.items.0.branchFunds",
      "9007199254740993.01",
    );
    expect(await read(handle, branchPath + "/manager")).toEqual({
      data: { currentManager: null },
    });
    expect(await read(handle, managers, managerFilters)).toHaveProperty(
      "data.items.0.assignmentCount",
      2,
    );
    expect(await read(handle, managerPath)).toHaveProperty(
      "data.email",
      "staff@example.com",
    );
    expect(
      await read(handle, history, { sort: "endedAt,desc" }),
    ).toHaveProperty("data.items.1.endedAt", null);
    expect(
      await read(handle, managerHistory, { status: "ENDED" }),
    ).toHaveProperty("data.items.0.branch.status", "CLOSED");
    expect(await read(handle, branches, { pageSize: 101 })).toHaveProperty(
      "notDispatched",
      true,
    );
    expect(await read(handle, managers, { eligible: true })).toHaveProperty(
      "notDispatched",
      true,
    );
  });

  it("scopes the existing allocation read to branch creation and checks exact scalar policy metadata", async () => {
    let response = initialAllocationWire().replace(
      '"value":2500',
      '"value":9.00719925474099301e15',
    );
    const env = await fixture((config) => {
      expect(config.url).toBe(base + initialFundingPath);
      return { ...res(null), data: response };
    });
    let handle = env.route(branches);
    expect(await read(handle, initialFundingPath)).toHaveProperty(
      "error.status",
      403,
    );
    handle = env.route(createPath);
    expect(await read(handle, initialFundingPath)).toEqual({
      data: { state: "CONFIGURED", value: "9007199254740993.01", version: 12 },
    });
    response = initialAllocationWire({ state: "UNCONFIGURED", value: null });
    expect(await read(handle, initialFundingPath)).toHaveProperty(
      "data.value",
      null,
    );
    response = initialAllocationWire({ settingKey: "branchFundingPolicy" });
    expect(await read(handle, initialFundingPath)).toHaveProperty(
      "error.code",
      "INVALID_RESPONSE",
    );
  });

  it("rejects inconsistent page, identity, count, receipt media, and historical sort order", () => {
    const checks = [
      [{ path: branches }, page([branch()], 1), 200],
      [{ path: branchPath }, branch(south), 200],
      [{ path: managerPath }, manager(lead, { assignmentCount: 1 }), 200],
      [{ path: managers }, page([manager()]), 200],
      [
        {
          path: branchPath + "/manager-assignments",
          params: { sort: "endedAt,asc" },
        },
        page([
          {
            assignmentId: reference,
            manager: summary(),
            status: "ACTIVE",
            assignedAt: time,
            endedAt: null,
          },
          {
            assignmentId: assignment,
            manager: summary(),
            status: "ENDED",
            assignedAt: time,
            endedAt: deadline,
          },
        ]),
        200,
      ],
    ];
    for (const [args, data, status] of checks)
      expect(
        adminResponse(adminRequest(args), args, { status, data }),
      ).toBeNull();
  });
});

describe("Admin organization dispatch and recovery", () => {
  it("creates once with exact normalized payload and treats a confirmed receipt separately from current detail", async () => {
    const env = await fixture((config) =>
      config.url === base + branches && config.method === "post"
        ? res(creation, 201)
        : fallback(config),
    );
    const handle = env.route(createPath);
    const body = organizeBody("createBranch", {
      branchCode: " br003 ",
      name: " East Branch ",
      address: " 10 Side Road ",
      managerId: lead,
    });
    const ref = await draft(handle, "createBranch", body);
    expect(env.writes()).toHaveLength(0);
    const [result, repeat] = await Promise.all([
      handle.submit(ref),
      handle.submit(ref),
    ]);
    expect(result.data).toMatchObject({
      ...creation,
      initialBranchFunds: "2500.00",
      customerDepositPosition: "0.00",
    });
    expect(repeat).toHaveProperty("notDispatched", true);
    expect(env.writes().map(calls)).toEqual([
      {
        path: branches,
        method: "post",
        key: expect.stringMatching(/^[0-9a-f-]{36}$/),
        body: branchIntent,
      },
    ]);
    expect(env.route(createPath).getSnapshot()[0]).toHaveProperty(
      "receipt.name",
      "East Branch",
    );
  });

  it.each([
    ["BRANCH_CODE_CONFLICT", 409],
    ["INSUFFICIENT_CENTRAL_LEDGER_FUNDS", 409],
    ["BRANCH_FUNDING_POLICY_UNAVAILABLE", 503],
    ["MANAGER_NOT_ELIGIBLE", 422],
  ])(
    "exposes initial rejection %s without keeping a false success",
    async (code, http) => {
      const env = await fixture((config) =>
        config.method === "post" ? problem(code, http) : fallback(config),
      );
      const handle = env.route(createPath);
      const ref = await draft(handle, "createBranch", branchIntent);
      const result = await handle.submit(ref);
      expect(result.error).toMatchObject({ code, status: http });
      expect(result.error.message).not.toContain("private request");
      expect(handle.getSnapshot()).toEqual([]);
    },
  );

  it("locks malformed branch creation when deployment receipt lifetime is unknown", async () => {
    const env = await fixture((config) =>
      config.method === "post"
        ? res({ ...creation, managerId: candidate }, 201)
        : fallback(config),
    );
    let handle = env.route(createPath);
    const ref = await draft(handle, "createBranch", branchIntent);
    expect(await handle.submit(ref)).toHaveProperty(
      "error.code",
      "INVALID_RESPONSE",
    );
    handle = env.route(createPath);
    expect(handle.getSnapshot()[0]).toMatchObject({
      ref,
      status: "unconfirmed",
    });
    expect(handle.recoverable(ref)).toBe(false);
    expect(await handle.submit(ref, true)).toHaveProperty(
      "notDispatched",
      true,
    );
    expect(
      await handle.review("createBranch", {
        ...branchIntent,
        managerId: candidate,
      }),
    ).toHaveProperty("error.code", "ADMIN_ACTION_OPEN");
    expect(env.writes()).toHaveLength(1);
  });

  it("blocks stale patch review, preserves changed-only payload, and reconciles network loss with a read", async () => {
    let name = branch().name;
    let address = branch().location.address;
    const env = await fixture((config) => {
      if (config.method === "patch") {
        name = "Renamed";
        throw new Error("response lost");
      }
      if (config.url === base + branchPath)
        return res(branch(north, { name, location: { address } }));
      return fallback(config);
    });
    const handle = env.route(branchPath);
    const proposal = { name: "Renamed" };
    const first = await draft(handle, "patchBranch", proposal, branch());
    address = "Changed by another Admin";
    expect(await handle.submit(first)).toHaveProperty(
      "error.code",
      "ADMIN_REVIEW_CHANGED",
    );
    expect(env.writes()).toHaveLength(0);
    const ref = await draft(
      handle,
      "patchBranch",
      proposal,
      branch(north, { location: { address } }),
    );
    expect(await handle.submit(ref)).toHaveProperty("error.code", "NETWORK");
    expect(await handle.reconcile(ref)).toHaveProperty("data.name", "Renamed");
    expect(handle.getSnapshot()[0]).toMatchObject({
      status: "unconfirmed",
      checked: true,
    });
    expect(await handle.submit(ref, true)).toHaveProperty(
      "notDispatched",
      true,
    );
    expect(env.writes().map(calls)).toEqual([
      { path: branchPath, method: "patch", key: undefined, body: proposal },
    ]);
  });

  it("validates actual same-Manager no-change receipts, replacement and a scheduling receipt", async () => {
    const env = await fixture(
      (config) => {
        if (config.url === base + managerPath && config.method === "get")
          return res(
            manager(lead, {
              currentBranches: [],
              assignmentCount: 0,
              deactivationDeadline: deadline,
              employeeStatus: "DEACTIVATION_SCHEDULED",
            }),
          );
        if (config.method === "post" && config.url.endsWith("/manager")) {
          const body = JSON.parse(config.data);
          return res(
            body.managerId === lead
              ? { ...replacement, managerId: lead, changed: false }
              : replacement,
          );
        }
        if (config.method === "post" && config.url.endsWith("/deactivation"))
          return res({
            managerId: lead,
            status: "DEACTIVATION_SCHEDULED",
            deactivationDeadline: deadline,
          });
        return fallback(config);
      },
      { now: () => Date.parse("2026-07-20T12:00:00Z") },
    );
    const handle = env.route(branchPath);
    for (const id of [lead, candidate]) {
      const ref = await draft(handle, "assign", { managerId: id, ...reason });
      expect(await handle.submit(ref)).toHaveProperty(
        "data.changed",
        id !== lead,
      );
    }
    const personnel = env.route(managerPath);
    const ref = await draft(personnel, "deactivate", scheduleBody);
    expect(await personnel.submit(ref)).toHaveProperty(
      "data.deactivationDeadline",
      deadline,
    );
    expect(
      env
        .writes()
        .map(calls)
        .map(({ key, body }) => ({ key, body })),
    ).toEqual([
      { key: undefined, body: { managerId: lead, ...reason } },
      { key: undefined, body: { managerId: candidate, ...reason } },
      { key: undefined, body: scheduleBody },
    ]);
  });

  it("releases review cancelled during preflight but retains a dispatched attempt through remount", async () => {
    let intercept;
    const env = await fixture(
      (config) =>
        config.method === "post"
          ? res(accepted, 202, { location: base + statusPath })
          : fallback(config),
      {
        intercept: (transport, input, ...rest) =>
          intercept?.(transport, input, rest) ?? transport(input, ...rest),
      },
    );
    let handle = env.route(branchPath);
    const ref = await draft(handle, "decommission", consolidation);
    let began = deferred();
    let release = deferred();
    intercept = async (transport, input, rest) => {
      if (input.path === branchPath) {
        began.resolve();
        await release.promise;
      }
      return transport(input, ...rest);
    };
    const first = handle.submit(ref);
    await began.promise;
    handle.close();
    release.resolve();
    expect(await first).toHaveProperty("notDispatched", true);
    expect(env.writes()).toHaveLength(0);

    intercept = undefined;
    handle = env.route(branchPath);
    expect(handle.getSnapshot()).toEqual([]);
    const next = await draft(handle, "decommission", consolidation);
    began = deferred();
    release = deferred();
    intercept = async (transport, input, rest) => {
      const result = await transport(input, ...rest);
      if (input.path === decommission && input.method === "POST") {
        began.resolve();
        await release.promise;
      }
      return result;
    };
    const second = handle.submit(next);
    await began.promise;
    handle.close();
    release.resolve();
    await second;
    intercept = undefined;
    handle = env.route(branchPath);
    expect(handle.getSnapshot()[0]).toMatchObject({
      status: "unconfirmed",
      ref: next,
    });
    expect(await handle.submit(next, true)).toHaveProperty("data", accepted);
    expect(env.writes().map(calls)[1]).toEqual(env.writes().map(calls)[0]);
  });

  it("tracks status after closure, keeps both branches reserved, and releases after verified terminal state", async () => {
    let operationStatus = status();
    const env = await fixture((config) => {
      if (config.url === base + decommission)
        return res(accepted, 202, { location: base + statusPath });
      if (config.url === base + statusPath) return res(operationStatus);
      if (
        config.url === base + branchPath + "/manager" &&
        config.method === "post"
      )
        return res(replacement);
      return fallback(config);
    });
    let handle = env.route(branchPath);
    const ref = await draft(handle, "decommission", consolidation);
    expect(await handle.submit(ref)).toHaveProperty("data.status", "SCHEDULED");
    const replacementRef = await draft(handle, "assign", {
      managerId: candidate,
      ...reason,
    });
    expect(await handle.submit(replacementRef)).toHaveProperty(
      "data.changed",
      true,
    );
    handle = env.route(branches + "/" + south);
    expect(
      await handle.review("decommission", {
        destinationBranchId: north,
        ...reason,
      }),
    ).toHaveProperty("error.code", "ADMIN_ACTION_OPEN");
    handle = env.route(statusPath);
    expect(await read(handle, statusPath)).toHaveProperty(
      "data.status",
      "SCHEDULED",
    );
    operationStatus = status("BLOCKED", {
      attempts: 1,
      outcome: "BRANCH_TRANSFER_PENDING",
    });
    expect(await read(handle, statusPath)).toHaveProperty(
      "data.outcome",
      "BRANCH_TRANSFER_PENDING",
    );
    handle = env.route(branchPath);
    expect(handle.getSnapshot()[0]).toMatchObject({
      reserved: false,
      receipt: accepted,
    });
    await draft(handle, "decommission", consolidation);
  });
});

describe("Admin provisioning and notifications", () => {
  it.each([
    [
      "CREATE_MANAGER",
      personnel,
      employee,
      managers,
      employee,
      201,
      provisioned(),
    ],
    [
      "CREATE_ADMIN",
      personnel,
      employee,
      "/admin/admins",
      employee,
      201,
      provisioned("ADMIN"),
    ],
    [
      "REISSUE_INVITATION",
      invitations,
      { employeeId: lead },
      "/admin/employees/" + lead + "/invitation/reissue",
      {},
      204,
      null,
    ],
    [
      "REACTIVATE_MANAGER",
      managerPath,
      { employeeId: lead, ...reason },
      managerPath + "/activation",
      reason,
      200,
      provisioned("MANAGER", lead),
    ],
  ])(
    "binds %s start, resend, verify and final action to the intended route and key",
    async (kind, path, target, final, body, http, receipt) => {
      const env = await fixture((config) => {
        if (config.method === "get" && config.url === base + managerPath)
          return res(
            manager(lead, {
              employeeStatus: "INACTIVE",
              accountStatus: "INACTIVE",
              assignmentCount: 0,
              currentBranches: [],
            }),
          );
        if (config.url === base + stepUp) return res(pending(), 202);
        if (config.url.endsWith("/resend"))
          return res({ ...pending(), resendOutcome: "REQUESTED" });
        if (config.url.endsWith("/verify")) return res(proof());
        if (config.url === base + final) return res(receipt, http);
        return fallback(config);
      });
      const handle = env.route(path);
      const ref = await draft(handle, kind, target);
      expect(await handle.submit(ref)).toHaveProperty("notDispatched", true);
      expect(
        await handle.authorize(ref, "start", " pAssword ! "),
      ).toHaveProperty("data", true);
      expect(await handle.submit(ref)).toHaveProperty("notDispatched", true);
      expect(await handle.authorize(ref, "resend")).toHaveProperty(
        "data",
        true,
      );
      expect(await handle.authorize(ref, "verify", "123456")).toHaveProperty(
        "data",
        true,
      );
      expect(await handle.submit(ref)).toHaveProperty(
        "data",
        receipt ?? { replaced: true },
      );
      const wire = env.writes().map(calls);
      const key = wire[0].key;
      expect(wire).toEqual([
        {
          path: stepUp,
          method: "post",
          key,
          body: { operation: kind, ...target, currentPassword: " pAssword ! " },
        },
        {
          path: stepUp + "/" + challenge + "/resend",
          method: "post",
          key: undefined,
          body: undefined,
        },
        {
          path: stepUp + "/" + challenge + "/verify",
          method: "post",
          key: undefined,
          body: { code: "123456" },
        },
        {
          path: final,
          method: "post",
          key,
          body: { ...body, verificationChallengeId: challenge },
        },
      ]);
      expect(key).toMatch(/^[0-9a-f-]{36}$/);
      expect(JSON.stringify(env.store.getState())).not.toMatch(
        /pAssword|"123456"/,
      );
      expect(JSON.stringify(handle.getSnapshot())).not.toMatch(
        /pAssword|"123456"/,
      );
    },
  );

  it("recovers an ambiguous provisioning write with omitted proof after verified same-identity renewal quarantine", async () => {
    let loginTime = Date.now();
    let writes = 0;
    const env = await fixture(
      (config) => {
        if (config.url === base + stepUp) return res(proof(), 202);
        if (config.method === "post" && config.url === base + managers) {
          if (++writes === 1) throw new Error("response lost");
          return res(provisioned(), 201);
        }
        return fallback(config);
      },
      {
        now: () => loginTime,
        refresh: (turn) =>
          turn === 2
            ? problem("SERVICE_UNAVAILABLE", 503)
            : res({
                ...access("staff-token-" + turn),
                expiresAt: new Date(loginTime + 300000).toISOString(),
              }),
      },
    );
    let handle = env.route(personnel);
    const ref = await draft(handle, "CREATE_MANAGER", employee);
    await handle.authorize(ref, "start", "test-password");
    expect(await handle.submit(ref)).toHaveProperty("error.code", "NETWORK");
    loginTime += 300001;
    await read(handle, managers);
    expect(env.store.getState().auth).toMatchObject({
      status: "unavailable",
      recoverable: true,
    });
    await env.session.retry();
    handle = env.route(personnel);
    expect(handle.getSnapshot()[0]).toMatchObject({
      status: "unconfirmed",
      challenge: undefined,
      ref,
    });
    expect(await handle.submit(ref, true)).toHaveProperty(
      "data",
      provisioned(),
    );
    const wire = env.writes().map(calls);
    expect(wire[2].key).toBe(wire[0].key);
    expect(wire[2].body).toEqual(employee);
    env.tabs.invalidate(true);
    expect(env.route(personnel)).toBeNull();
    await env.login();
    handle = env.route(personnel);
    expect(handle.getSnapshot()).toEqual([]);
    expect(await handle.submit(ref, true)).toHaveProperty(
      "notDispatched",
      true,
    );
  });

  it("rejects a mismatched challenge and requires deliberate matching start after ambiguity", async () => {
    let starts = 0;
    const env = await fixture((config) => {
      if (config.url === base + stepUp) {
        if (++starts === 1) return problem("CURRENT_PASSWORD_INVALID", 400);
        return starts === 2 ? res(pending(), 202) : res(proof(), 202);
      }
      if (config.url.endsWith("/verify")) return res(proof(reference));
      return fallback(config);
    });
    const handle = env.route(personnel);
    const ref = await draft(handle, "CREATE_ADMIN", employee);
    expect(await handle.authorize(ref, "start", "wrong")).toHaveProperty(
      "error.code",
      "CURRENT_PASSWORD_INVALID",
    );
    await handle.authorize(ref, "start", "correct");
    expect(await handle.authorize(ref, "verify", "123456")).toHaveProperty(
      "error.code",
      "INVALID_RESPONSE",
    );
    expect(await handle.submit(ref)).toHaveProperty("notDispatched", true);
    expect(await handle.authorize(ref, "start", "correct")).toHaveProperty(
      "data",
      true,
    );
    expect(
      new Set(
        env
          .writes()
          .filter((config) => config.url === base + stepUp)
          .map((config) => calls(config).key),
      ).size,
    ).toBe(1);
  });

  it("reads retained funding notices and validates read and count responses without sending another role's requests", async () => {
    const env = await fixture((config) => {
      const route = config.url.slice(base.length);
      if (route === "/notifications/unread-count") return res({ count: 1 });
      if (route === "/notifications") return res(page([notice]));
      if (route === "/notifications/read-all") return res({ updatedCount: 1 });
      if (route.endsWith("/read")) return res({ ...notice, read: true });
      if (route.endsWith(note)) return res(notice);
      return problem("NOTIFICATION_NOT_FOUND", 404);
    });
    const handle = env.route("/admin/notifications");
    expect(await read(handle, "/notifications/unread-count")).toHaveProperty(
      "data.count",
      1,
    );
    expect(
      await read(handle, "/notifications", { read: false }),
    ).toHaveProperty("data.items.0.to", null);
    expect(await read(handle, "/notifications/" + note)).toHaveProperty(
      "data.validUntil",
      notice.validUntil,
    );
    expect(
      await handle.notice({
        path: "/notifications/" + note + "/read",
        method: "POST",
      }),
    ).toHaveProperty("data.read", true);
    expect(
      await handle.notice({ path: "/notifications/read-all", method: "POST" }),
    ).toHaveProperty("data.updatedCount", 1);
    expect(await read(handle, "/notifications/" + reference)).toHaveProperty(
      "error.status",
      404,
    );
    expect(await read(handle, "/customers/me/preferences")).toHaveProperty(
      "error.status",
      403,
    );
  });
});

describe("Admin failure boundaries", () => {
  it.each([
    "BRANCH_FUNDING_PENDING",
    "BRANCH_TRANSFER_PENDING",
    "BRANCH_DECOMMISSION_CONFLICT",
  ])(
    "returns authoritative consolidation conflict %s without posting a replacement",
    async (code) => {
      const env = await fixture((config) =>
        config.method === "post" ? problem(code) : fallback(config),
      );
      const handle = env.route(branchPath);
      const ref = await draft(handle, "decommission", consolidation);
      expect(await handle.submit(ref)).toHaveProperty("error.code", code);
      expect(handle.getSnapshot()).toEqual([]);
      expect(env.writes()).toHaveLength(1);
    },
  );

  it("retains a wrong-Location acceptance as uncertain, rejects a later conflict, and expires recovery without unlocking", async () => {
    const start = Date.now();
    let wall = start;
    let submissions = 0;
    const env = await fixture(
      (config) => {
        if (config.method !== "post") return fallback(config);
        if (++submissions === 1)
          return res(accepted, 202, {
            location: "https://unrelated.example" + base + statusPath,
          });
        return problem("IDEMPOTENCY_CONFLICT");
      },
      { now: () => wall },
    );
    const handle = env.route(branchPath);
    const ref = await draft(handle, "decommission", consolidation);
    expect(await handle.submit(ref)).toHaveProperty(
      "error.code",
      "INVALID_RESPONSE",
    );
    expect(await handle.submit(ref, true)).toHaveProperty(
      "error.code",
      "IDEMPOTENCY_CONFLICT",
    );
    expect(handle.getSnapshot()[0]).toHaveProperty("status", "unconfirmed");
    expect(env.writes().map(calls)[1]).toEqual(env.writes().map(calls)[0]);
    wall = start + 24 * 3600000;
    expect(handle.recoverable(ref)).toBe(false);
    expect(await handle.submit(ref, true)).toHaveProperty(
      "notDispatched",
      true,
    );
    expect(env.writes()).toHaveLength(2);
  });

  it("blocks assigned deactivation and distinguishes bank-reported branch replacement conflicts", async () => {
    const env = await fixture((config) =>
      config.method === "post"
        ? problem("BRANCH_ASSIGNMENT_CHANGED")
        : fallback(config),
    );
    const manager = env.route(managerPath);
    expect(await manager.review("deactivate", scheduleBody)).toHaveProperty(
      "error.code",
      "MANAGER_HAS_ACTIVE_BRANCHES",
    );
    const branch = env.route(branchPath);
    const ref = await draft(branch, "assign", {
      managerId: candidate,
      ...reason,
    });
    expect(await branch.submit(ref)).toHaveProperty(
      "error.code",
      "BRANCH_ASSIGNMENT_CHANGED",
    );
    expect(branch.getSnapshot()).toEqual([]);
    expect(env.writes()).toHaveLength(1);
  });

  it("preserves the original key through proof limits, failed verification and fresh proof recovery", async () => {
    let starts = 0;
    let verifications = 0;
    let finals = 0;
    const env = await fixture((config) => {
      if (config.url === base + stepUp) {
        starts++;
        return starts === 1
          ? problem("PROVISIONING_CHALLENGE_IN_PROGRESS")
          : starts === 4
            ? res(proof(reference), 202)
            : res(pending(), 202);
      }
      if (config.url.endsWith("/verify")) {
        verifications++;
        if (verifications === 1) return problem("INVALID_OTP", 400);
        if (verifications === 2) return problem("OTP_ATTEMPTS_EXCEEDED");
        return res(proof());
      }
      if (config.url === base + managers && config.method === "post") {
        finals++;
        if (finals === 1)
          return res({ code: "EMPLOYEE_PROVISIONING_UNAVAILABLE" }, 503);
        if (finals === 2) return problem("INVALID_CHALLENGE", 400);
        return res(provisioned(), 201);
      }
      return fallback(config);
    });
    const handle = env.route(personnel);
    const ref = await draft(handle, "CREATE_MANAGER", employee);
    expect(await handle.authorize(ref, "start", "password")).toHaveProperty(
      "error.code",
      "PROVISIONING_CHALLENGE_IN_PROGRESS",
    );
    expect(await handle.authorize(ref, "start", "password")).toHaveProperty(
      "data",
      true,
    );
    expect(await handle.authorize(ref, "verify", "543210")).toHaveProperty(
      "error.code",
      "INVALID_OTP",
    );
    expect(await handle.authorize(ref, "verify", "543210")).toHaveProperty(
      "error.code",
      "OTP_ATTEMPTS_EXCEEDED",
    );
    expect(await handle.authorize(ref, "verify", "543210")).toHaveProperty(
      "notDispatched",
      true,
    );
    await handle.authorize(ref, "start", "password");
    await handle.authorize(ref, "verify", "314159");
    expect(await handle.submit(ref)).toHaveProperty("error.status", 503);
    expect(await handle.submit(ref, true)).toHaveProperty(
      "error.code",
      "INVALID_CHALLENGE",
    );
    expect(handle.requiresProof(ref)).toBe(true);
    await handle.authorize(ref, "start", "password");
    expect(await handle.submit(ref)).toHaveProperty("data", provisioned());
    const wires = env.writes().map(calls);
    const final = wires.filter((call) => call.path === managers);
    expect(final.map((call) => call.body)).toEqual([
      { ...employee, verificationChallengeId: challenge },
      employee,
      { ...employee, verificationChallengeId: reference },
    ]);
    expect(new Set(wires.map((call) => call.key).filter(Boolean)).size).toBe(1);
  });

  it("requires a genuinely empty invitation replay response and denies unobserved notification writes", async () => {
    const env = await fixture((config) => {
      if (config.url === base + stepUp) return res(proof(), 202);
      return { ...res(null, 204), data: "{}" };
    });
    const inbox = env.route("/admin/notifications");
    expect(
      await inbox.notice({
        path: "/notifications/" + note + "/read",
        method: "POST",
      }),
    ).toHaveProperty("error.status", 403);
    const handle = env.route(invitations);
    const ref = await draft(handle, "REISSUE_INVITATION", { employeeId: lead });
    await handle.authorize(ref, "start", "staff-password");
    expect(await handle.submit(ref)).toHaveProperty(
      "error.code",
      "INVALID_RESPONSE",
    );
    expect(handle.getSnapshot()[0]).toHaveProperty("status", "unconfirmed");
  });
});
const fundingPath = fundingDetail(reference);
const grant = { decision: "APPROVE", approvedAmount: "200.00" };
const reject = { decision: "REJECT", reason: "Review forecast" };
const capital = { amount: "200.00", reason: "Simulated capital" };
const payload = (path, body) => ({
  path,
  method: "POST",
  body,
  headers: { "Idempotency-Key": operation },
});
const parseFinance = (path, data, params) => {
  const args = { path, params };
  const spec = adminRequest(args);
  return adminResponse(spec, args, {
    status: 200,
    data: readAdminJson(JSON.stringify(data), spec.kind),
  });
};
const financeFallback = (config) => {
  switch (config.url.slice(base.length)) {
    case fundingPath:
      return res(funding);
    case fundingPolicy:
      return res(policy);
    case ledgerPosition:
      return res(position);
    default:
      return fallback(config);
  }
};

describe("Admin financial contracts", () => {
  it("restricts finance paths, paired India dates, independent dates and pagination", () => {
    for (const path of [bankSummary, reportPath(north), financialActivity]) {
      for (const params of [
        undefined,
        period,
        { from: "2024-01-01", until: "2024-12-31" },
      ])
        expect(adminRequest({ path, params })).toHaveProperty("read", true);
      for (const params of [
        { from: period.from },
        { until: period.until },
        { ...period, to: period.until },
        { from: "2024-01-01", until: "2025-01-01" },
        { from: "2023-02-29", until: "2023-03-01" },
        { from: period.until, until: period.from },
        { from: [period.from], until: period.until },
        { from: "0000-01-01", until: period.until },
      ])
        expect(adminRequest({ path, params })).toBeNull();
    }
    for (const path of [financialActivity, fundingHome]) {
      expect(
        adminRequest({
          path,
          params: { page: 1000, pageSize: 100, branchId: north },
        }),
      ).toBeTruthy();
      for (const params of [
        { page: -1 },
        { page: 1001 },
        { pageSize: 0 },
        { pageSize: 101 },
        { page: "1" },
        { branchId: "bad" },
        { page: undefined },
      ])
        expect(adminRequest({ path, params })).toBeNull();
    }
    for (const path of [ledgerMovements, fundingHome]) {
      expect(
        adminRequest({ path, params: { from: period.from } }),
      ).toBeTruthy();
      expect(adminRequest({ path, params: { to: period.until } })).toBeTruthy();
      expect(adminRequest({ path, params: period })).toBeNull();
    }
    for (const path of [ledgerPosition, fundingPolicy, fundingPath])
      expect(adminRequest({ path, params: {} })).toBeNull();
    for (const path of [
      fundingPath + "/",
      fundingPath + "?page=0",
      fundingPath.replace("admin", "%61dmin"),
      reportPath(north).replace(north, "../" + north),
      "/admin/configuration/settings/other",
      injections,
    ])
      expect(adminRequest({ path })).toBeNull();
    expect(
      adminRequest({ path: fundingPolicy, method: "PATCH", body: policy }),
    ).toBeNull();
    expect(safeReturnPath(injectCapital, "ADMIN")).toBe(injectCapital);
    expect(safeReturnPath(fundingPath, "MANAGER")).toBeNull();
    expect(safeReturnPath(fundingPath + "%2f", "ADMIN")).toBeNull();
  });
  it("accepts only exact positive amounts, normalized Unicode and decision-specific payloads", () => {
    expect(normalizeAmount(" 000123.4500 ")).toBe("123.45");
    for (const amount of [
      "0",
      "1e2",
      "1.001",
      "100000000000000000",
      "-1",
      1,
      null,
    ])
      expect(
        adminRequest(payload(injections, { ...capital, amount })),
      ).toBeNull();
    for (const reason of [
      "",
      "\u00a0",
      " bad",
      "x\u0000",
      "x\udfff",
      "🙂".repeat(251),
    ])
      expect(
        adminRequest(payload(injections, { ...capital, reason })),
        JSON.stringify(reason),
      ).toBeNull();
    expect(
      adminRequest(
        payload(injections, {
          amount: "99999999999999999.99",
          reason: "🙂".repeat(250),
        }),
      ),
    ).toHaveProperty("status", 201);
    for (const body of [
      grant,
      reject,
      { ...grant, approvedAmount: "100" },
      { ...grant, approvedAmount: "99.99", reason: "Partial" },
    ])
      expect(
        adminRequest(payload(fundingPath + "/decision", body)),
      ).toHaveProperty("kind", "fundingDecision");
    for (const body of [
      { ...reject, approvedAmount: null },
      { ...reject, reason: " " },
      { ...grant, reason: null },
      { ...grant, amount: 1 },
      { decision: "APPROVE" },
    ])
      expect(adminRequest(payload(fundingPath + "/decision", body))).toBeNull();
    expect(
      adminRequest({ ...payload(injections, capital), params: {} }),
    ).toBeNull();
    expect(
      adminRequest({
        ...payload(injections, capital),
        headers: { "Idempotency-Key": operation, extra: "bad" },
      }),
    ).toBeNull();
  });
  it("decodes exact source tokens and separates stored money from wide sums", () => {
    const source = '{"balance":9.00719925474099301e15,"amount":1.20e-1}';
    expect(readAdminJson(source, "position")).toEqual({
      balance: "9007199254740993.01",
      amount: "0.12",
    });
    for (const token of [
      '"1.00"',
      "1e-3",
      "1e99",
      "100000000000000000",
      "-0",
      "-1",
      "null",
      "1.001",
      "NaN",
    ])
      expect(
        readAdminJson('{"balance":' + token + "}", "position"),
      ).toBeUndefined();
    for (const token of ["1e2", "9007199254740992", "1.0", "-1"])
      expect(
        readAdminJson('{"count":' + token + "}", "activity"),
      ).toBeUndefined();
    const value = JSON.rawJSON("100000000000000000.01");
    expect(
      parseFinance(bankSummary, {
        ...bank,
        branchTotals: { ...bank.branchTotals, branchFunds: value },
      }),
    ).toHaveProperty("branchTotals.branchFunds", "100000000000000000.01");
    expect(
      parseFinance(bankSummary, { ...bank, centralLedgerBalance: value }),
    ).toBeNull();
    expect(
      parseFinance(reportPath(south), {
        ...report,
        positions: { ...report.positions, branchFunds: value },
      }),
    ).toBeNull();
    expect(
      parseFinance(ledgerPosition, { ...position, balance: 0 }),
    ).toHaveProperty("balance", "0.00");
  });
  it("checks snapshots, India day rollover, branch identity, loan subsets and movement groups", () => {
    expect(parseFinance(bankSummary, bank)).toHaveProperty(
      "branchCounts.closed",
      1,
    );
    expect(parseFinance(reportPath(south), report)).toHaveProperty(
      "status",
      "CLOSED",
    );
    expect(parseFinance(reportPath(north), report)).toBeNull();
    expect(
      parseFinance(bankSummary, { ...bank, asOf: "2026-07-03T18:30:00Z" }),
    ).toBeNull();
    expect(
      parseFinance(bankSummary, {
        ...bank,
        asOf: "2026-07-03T18:29:59.999999Z",
      }),
    ).toBeTruthy();
    for (const patch of [
      { branchCounts: { ...bank.branchCounts, total: 2 } },
      { movements: [...bank.movements, bank.movements[0]] },
      { movements: [{ ...bank.movements[0], direction: "DECREASE" }] },
      {
        activity: {
          ...bank.activity,
          loanDisbursements: {
            ...bank.activity.loanDisbursements,
            processingFees: 3,
          },
        },
      },
      {
        activity: {
          ...bank.activity,
          loanRepayments: {
            ...bank.activity.loanRepayments,
            earlyClosures: { count: 1, amount: 151 },
          },
        },
      },
    ])
      expect(parseFinance(bankSummary, { ...bank, ...patch })).toBeNull();
    expect(
      parseFinance(
        financialActivity,
        { ...events([]), ...page([], 100, 20, 21) },
        { page: 100 },
      ),
    ).toHaveProperty("totalPages", 2);
  });
  it("checks all event types, attribution, filters, link fields and timestamp ties", () => {
    const { fundingRequestId, ...baseEvent } = event;
    for (const type of transactionTypes) {
      const administrative = [
        "CENTRAL_FUND_INJECTION",
        "BRANCH_INITIAL_FUNDING",
        "BRANCH_FUNDING_APPROVAL",
        "BRANCH_FUNDS_RETURN",
        "BRANCH_DEPOSIT_CONSOLIDATION",
        "ACCOUNT_BRANCH_RELOCATION",
      ].includes(type);
      const only =
        type === "CENTRAL_FUND_INJECTION" ||
        type === "CREDIT_CARD_PURCHASE" ||
        type === "CREDIT_CARD_ASSESSMENT" ||
        type.startsWith("CREDIT_CARD_REWARD");
      const row = {
        ...baseEvent,
        transactionType: type,
        kind: administrative
          ? "ADMINISTRATIVE_ACCOUNTING"
          : "CUSTOMER_ACTIVITY",
        branchIds: only ? [] : [north],
        branchAttribution: only ? "BANK_ONLY" : "BRANCH",
        ...(type === "BRANCH_FUNDING_APPROVAL" && { fundingRequestId }),
        ...(type === "LOAN_PAYMENT" && {
          branchIds: [north, south],
          servicingBranchId: south,
        }),
        ...(["BRANCH_FUNDS_RETURN", "BRANCH_DEPOSIT_CONSOLIDATION"].includes(
          type,
        ) && {
          decommissionOperationId: operation,
          decommissionSourceBranchId: north,
        }),
      };
      expect(
        parseFinance(financialActivity, events([row]), {
          transactionType: type,
        }),
      ).toBeTruthy();
    }
    const failed = {
      ...baseEvent,
      transactionType: "ACCOUNT_TRANSFER",
      status: "FAILED",
      kind: "CUSTOMER_ACTIVITY",
      branchIds: [],
      branchAttribution: "UNAVAILABLE",
    };
    expect(
      parseFinance(financialActivity, events([failed]), { status: "FAILED" }),
    ).toBeTruthy();
    expect(
      parseFinance(financialActivity, events([failed]), {
        status: "FAILED",
        branchId: north,
      }),
    ).toBeNull();
    for (const patch of [
      { branchIds: [north, north] },
      { fundingRequestId: "../bad" },
      { customerId: lead },
      { transactionAt: "2026-07-03T18:30:00Z" },
      { servicingBranchId: north },
      { status: "FAILED" },
      { amount: "200" },
    ])
      expect(
        parseFinance(financialActivity, events([{ ...event, ...patch }])),
      ).toBeNull();
    const earlier = { ...event, transactionReference: "FT-" + north };
    expect(
      parseFinance(financialActivity, events([event, earlier])),
    ).toBeTruthy();
    expect(
      parseFinance(financialActivity, events([earlier, event])),
    ).toBeNull();
    expect(
      parseFinance(financialActivity, events([earlier, event]), {
        sort: "transactionAt,asc",
      }),
    ).toBeTruthy();
    expect(parseFinance(financialActivity, events([event, event]))).toBeNull();
  });
  it("reads the configured branch funding PolicyView with exact numeric limits", () => {
    expect(parseFinance(fundingPolicy, policy)).toEqual({
      state: "CONFIGURED",
      version: 12,
      value: { minimum: "1.00", maximum: "1000.00" },
    });
    const maximum = "9007199254740993.01";
    expect(
      parseFinance(fundingPolicy, {
        ...policy,
        value: { minimum: 0.01, maximum: JSON.rawJSON(maximum) },
      }),
    ).toHaveProperty("value.maximum", maximum);
  });

  it("rejects incorrect branch funding metadata, state and version", () => {
    for (const patch of [
      { affectsFutureOperationsOnly: false },
      { affectsFutureOperationsOnly: undefined },
      { affectsFutureOperationsOnly: "true" },
      { settingKey: "initialBranchFunding" },
      { configurable: false },
      { category: "funding" },
      { inputType: "DECIMAL" },
      { displayName: "" },
      { displayName: "Initial branch funding" },
      { description: "Initial INR allocation for a newly created branch." },
      { effect: "Existing branch allocations are preserved." },
      { description: null },
      { effect: undefined },
      { fields: [...policy.fields].reverse() },
      { fields: [{ ...policy.fields[0], unit: "USD" }, policy.fields[1]] },
      {
        fields: [
          { ...policy.fields[0], fractionalDigits: 3 },
          policy.fields[1],
        ],
      },
      { rules: [] },
      { version: 0 },
      { version: Number.MAX_SAFE_INTEGER + 1 },
      { state: "PARTIAL" },
      { state: "INVALID" },
      { value: null },
      { value: { minimum: 1.001, maximum: 1000 } },
    ]) {
      expect(
        parseFinance(fundingPolicy, { ...policy, ...patch }),
        JSON.stringify(patch),
      ).toBeNull();
    }
  });

  it("validates ledger snapshots independently and checks policy, actors and final states", () => {
    const settlement = {
      ...ledger,
      movementType: "CREDIT_CARD_CREDIT_SETTLEMENT",
      direction: "DECREASE",
      reason: null,
      resultingBalance: 400,
      transactionReference: "FT-" + north,
    };
    expect(
      parseFinance(ledgerMovements, page([ledger, settlement])),
    ).toBeTruthy();
    for (const patch of [
      { direction: "DECREASE" },
      { amount: 0 },
      { previousBalance: 501 },
      { resultingBalance: 599 },
      { transactionReference: "bad" },
    ])
      expect(
        parseFinance(ledgerMovements, page([{ ...ledger, ...patch }])),
      ).toBeNull();
    expect(parseFinance(fundingPolicy, policy)).toHaveProperty(
      "value.minimum",
      "1.00",
    );
    for (const value of [
      { minimum: 100, maximum: 1 },
      { minimum: 0, maximum: 100 },
      { minimum: 1, maximum: "100" },
    ])
      expect(parseFinance(fundingPolicy, { ...policy, value })).toBeNull();
    expect(parseFinance(fundingPath, funding)).toHaveProperty(
      "requestingManagerId",
      lead,
    );
    for (const patch of [
      { requestingManagerId: null },
      { decidedBy: account },
      { approvedAmount: 100 },
      { status: "APPROVED" },
      { status: "REJECTED" },
      { requestId: south },
      { requestPolicyVersion: 0 },
    ])
      expect(parseFinance(fundingPath, { ...funding, ...patch })).toBeNull();
    expect(
      parseFinance(fundingHome, page([decision(account, reject)]), {
        status: "REJECTED",
      }),
    ).toBeTruthy();
    expect(
      parseFinance(fundingHome, page([decision(account, reject)]), {
        status: "PENDING",
      }),
    ).toBeNull();
    const noticeFor = (deepLink) =>
      parseFinance("/notifications/" + note, { ...notice, deepLink });
    expect(noticeFor(noticeLink).to).toBe(fundingHome);
    expect(noticeFor(noticeLink + "/" + north).to).toBeNull();
  });
});
describe("Admin financial dispatch and recovery", () => {
  it("enforces role, route, bearer, frozen body and single use of each permit", async () => {
    for (const identity of [customer, managerIdentity]) {
      const env = await fixture(financeFallback, { identity });
      expect(env.route(injectCapital)).toBeNull();
      await expect(
        env.request(payload(injections, capital), "bearer", identity.role),
      ).rejects.toThrow();
    }
    const env = await fixture(
      (config) =>
        config.method === "post" ? res(injected, 201) : financeFallback(config),
      {
        intercept: async (transport, input, bearer, role) => {
          if (input.path !== injections) return transport(input, bearer, role);
          expect(Object.isFrozen(input.body)).toBe(true);
          await expect(transport({ ...input }, bearer, role)).rejects.toThrow();
          const result = await transport(input, bearer, role);
          await expect(transport(input, bearer, role)).rejects.toThrow();
          return result;
        },
      },
    );
    const handle = env.route(injectCapital);
    await expect(
      env.request(payload(injections, capital), "admin-bearer-1", "ADMIN"),
    ).rejects.toThrow();
    expect(
      await env.session.authorizedRequest(payload(injections, capital)),
    ).toHaveProperty("error");
    expect(await read(handle, bankSummary)).toHaveProperty(
      "notDispatched",
      true,
    );
    expect(await handle.review("fundingDecision", grant)).toHaveProperty(
      "error",
    );
    const ref = await draft(handle, "inject", capital);
    const results = await Promise.all([handle.submit(ref), handle.submit(ref)]);
    expect(results[0]).toHaveProperty("data.resultingBalance", "1000200.00");
    expect(results[1]).toHaveProperty("notDispatched", true);
    expect(env.writes()).toHaveLength(1);
    expect(env.writes()[0].data).toBe(
      '{"amount":200.00,"reason":"Simulated capital"}',
    );
    expect(env.writes()[0].headers.get("Idempotency-Key")).toMatch(
      /^[a-f0-9-]{36}$/,
    );
    expect(await handle.submit(ref, true)).toHaveProperty(
      "notDispatched",
      true,
    );
  });
  it.each(["wrong bearer", "stale route", "renewed session"])(
    "cancels a permit at dispatch for %s",
    async (mode) => {
      let env;
      env = await fixture(financeFallback, {
        intercept: async (transport, input, bearer, role) => {
          if (input.path === injections) {
            if (mode === "wrong bearer") bearer = "other";
            if (mode === "stale route") env.leave();
            if (mode === "renewed session") await env.login();
          }
          return transport(input, bearer, role);
        },
      });
      const handle = env.route(injectCapital);
      const ref = await draft(handle, "inject", capital);
      expect(await handle.submit(ref)).toHaveProperty("notDispatched", true);
      expect(env.writes()).toHaveLength(0);
    },
  );
  it.each(["malformed", "timeout", "server failure", "conflict"])(
    "locks injection after %s through same-login navigation and renewal",
    async (outcome) => {
      let wall = Date.now();
      const env = await fixture(
        (config) => {
          if (config.method !== "post") return financeFallback(config);
          if (outcome === "timeout") throw new Error("lost");
          if (outcome === "malformed")
            return res({ ...injected, amount: 201 }, 201);
          return outcome === "conflict"
            ? problem("IDEMPOTENCY_CONFLICT")
            : problem("FINANCIAL_OPERATION_FAILED", 503);
        },
        {
          now: () => wall,
          refresh: (turn) =>
            turn === 2
              ? problem("SERVICE_UNAVAILABLE", 503)
              : res({
                  ...access("staff-" + turn),
                  expiresAt: new Date(wall + 300000).toISOString(),
                }),
        },
      );
      let handle = env.route(injectCapital);
      const ref = await draft(handle, "inject", capital);
      expect(await handle.submit(ref)).toHaveProperty("error");
      env.route(ledgerHome);
      wall += 300001;
      await read(env.route(ledgerHome), ledgerPosition);
      expect(env.store.getState().auth).toMatchObject({
        status: "unavailable",
        recoverable: true,
      });
      await env.session.retry();
      handle = env.route(injectCapital);
      expect(handle.getSnapshot()[0]).toMatchObject({
        status: "unconfirmed",
        ref,
        intent: { body: capital },
      });
      expect(await handle.submit(ref, true)).toHaveProperty(
        "notDispatched",
        true,
      );
      expect(await handle.review("inject", capital)).toHaveProperty(
        "error.code",
        "ADMIN_ACTION_OPEN",
      );
      expect(env.writes()).toHaveLength(1);
      await env.login();
      expect(env.route(injectCapital).getSnapshot()).toEqual([]);
    },
  );
  it("invalidates stale injection review and blocks overflow without dispatch", async () => {
    let balance = 0;
    const env = await fixture(() => res({ ...position, balance }));
    const handle = env.route(injectCapital);
    const ref = await draft(handle, "inject", capital);
    balance = 1;
    expect(await handle.submit(ref)).toHaveProperty(
      "error.code",
      "ADMIN_REVIEW_CHANGED",
    );
    balance = JSON.rawJSON("99999999999999999.99");
    expect(await handle.review("inject", capital)).toHaveProperty(
      "error.code",
      "CENTRAL_LEDGER_LIMIT",
    );
    expect(env.writes()).toHaveLength(0);
  });
  it("approves a larger grant through the authorized policy read and preserves both funding policy versions", async () => {
    const env = await fixture((config) =>
      config.method === "post"
        ? res(decision(admin.userId, { ...grant, approvedAmount: 200 }))
        : financeFallback(config),
    );
    const handle = env.route(fundingPath);
    const ref = await draft(handle, "fundingDecision", grant);
    expect(handle.getSnapshot()[0].context).toMatchObject({
      request: {
        status: "PENDING",
        requestedAmount: "100.00",
        requestPolicyVersion: 3,
      },
      branch: { branchId: north, status: "ACTIVE" },
      position: { balance: "1000000.00" },
      policy: {
        state: "CONFIGURED",
        version: 12,
        value: { minimum: "1.00", maximum: "1000.00" },
      },
    });
    const result = await handle.submit(ref);
    expect(result.data).toEqual({
      ...funding,
      status: "APPROVED",
      requestedAmount: "100.00",
      approvedAmount: "200.00",
      decidedBy: admin.userId,
      decidedAt: time,
      transactionReference: "FT-" + operation,
      decisionPolicyVersion: 7,
    });
    expect(handle.getSnapshot()[0].receipt).toEqual(result.data);
    const policyReads = env.adapter.mock.calls
      .map(([config]) => config)
      .filter((config) => config.url === base + fundingPolicy);
    expect(policyReads).toHaveLength(2);
    for (const config of policyReads) {
      expect(config.method).toBe("get");
      expect(config.headers.get("Authorization")).toBe("Bearer admin-bearer-1");
      expect(config.headers.has("Idempotency-Key")).toBe(false);
    }
    expect(env.writes()).toHaveLength(1);
    const [post] = env.writes();
    expect(post.url).toBe(base + fundingPath + "/decision");
    expect(post.method).toBe("post");
    expect(post.data).toBe('{"decision":"APPROVE","approvedAmount":200.00}');
    expect(post.headers.get("Idempotency-Key")).toMatch(/^[0-9a-f-]{36}$/);
    expect(
      Object.keys(post.headers.toJSON()).filter(
        (key) => key.toLowerCase() === "idempotency-key",
      ),
    ).toHaveLength(1);
  });

  it.each(["UNCONFIGURED", "INVALID"])(
    "blocks approval with a %s policy and allows rejection",
    async (state) => {
      const env = await fixture((config) => {
        if (config.url === base + fundingPolicy)
          return res({ ...policy, state, value: null });
        if (config.method === "post")
          return res(decision(admin.userId, reject));
        return financeFallback(config);
      });
      const handle = env.route(fundingPath);
      expect(await read(handle, fundingPolicy)).toEqual({
        data: { state, version: 12, value: null },
      });
      expect(await handle.review("fundingDecision", grant)).toHaveProperty(
        "error.code",
        "BRANCH_FUNDING_POLICY_UNAVAILABLE",
      );
      expect(env.writes()).toHaveLength(0);
      const ref = await draft(handle, "fundingDecision", reject);
      expect(await handle.submit(ref)).toHaveProperty(
        "data.status",
        "REJECTED",
      );
      expect(env.writes()[0].data).toBe(
        '{"decision":"REJECT","reason":"Review forecast"}',
      );
    },
  );

  it("denies approval with an unavailable policy and permits a separate rejection", async () => {
    const env = await fixture((config) => {
      if (config.url === base + fundingPolicy)
        return problem("BRANCH_FUNDING_POLICY_UNAVAILABLE", 503);
      if (config.method === "post") return res(decision(admin.userId, reject));
      return financeFallback(config);
    });
    const handle = env.route(fundingPath);
    expect(await handle.review("fundingDecision", grant)).toHaveProperty(
      "error.code",
      "BRANCH_FUNDING_POLICY_UNAVAILABLE",
    );
    const ref = await draft(handle, "fundingDecision", reject);
    expect(await handle.submit(ref)).toHaveProperty("data.status", "REJECTED");
    expect(env.writes().map(calls)[0].body).toEqual(reject);
    expect(
      env.adapter.mock.calls.filter(([c]) => c.url.endsWith(ledgerPosition)),
    ).toHaveLength(0);
  });
  it.each(["policy", "position", "request", "branch"])(
    "requires a new review after a change to %s",
    async (change) => {
      let changed = false;
      const env = await fixture((config) => {
        if (changed) {
          if (change === "request" && config.url === base + fundingPath)
            return res({ ...funding, requestedAmount: 300 });
          if (change === "policy" && config.url === base + fundingPolicy)
            return res({ ...policy, version: 14 });
          if (change === "position" && config.url === base + ledgerPosition)
            return res({ ...position, balance: 300 });
          if (change === "branch" && config.url === base + branchPath)
            return res(branch(north, { currentManager: summary(candidate) }));
        }
        return financeFallback(config);
      });
      const handle = env.route(fundingPath);
      const ref = await draft(handle, "fundingDecision", grant);
      changed = true;
      expect(await handle.submit(ref)).toHaveProperty(
        "error.code",
        "ADMIN_REVIEW_CHANGED",
      );
      expect(env.writes()).toHaveLength(0);
    },
  );
  it.each(["receipt", "shortfall"])(
    "recovers the original %s without a new preflight",
    async (outcome) => {
      let count = 0;
      const env = await fixture((config) => {
        if (config.method === "post") {
          if (++count === 1) throw new Error("lost");
          if (count === 2 && outcome === "shortfall")
            return problem("INSUFFICIENT_CENTRAL_LEDGER_FUNDS");
          return res(decision(admin.userId, { ...grant, approvedAmount: 200 }));
        }
        if (count === 1) return problem("BRANCH_FUNDING_REQUEST_RESOLVED");
        return financeFallback(config);
      });
      let handle = env.route(fundingPath);
      const ref = await draft(handle, "fundingDecision", grant);
      expect(await handle.submit(ref)).toHaveProperty("error.code", "NETWORK");
      env.route(financeHome);
      handle = env.route(fundingPath);
      expect(await handle.review("fundingDecision", reject)).toHaveProperty(
        "error.code",
        "ADMIN_ACTION_OPEN",
      );
      const recovered = await handle.submit(ref, true);
      expect(env.writes().map(calls)[1]).toEqual(env.writes().map(calls)[0]);
      if (outcome === "shortfall") {
        expect(recovered.data).toEqual({ shortfall: true });
        expect(await read(handle, fundingPath)).toHaveProperty(
          "data.status",
          "PENDING",
        );
        const retry = await draft(handle, "fundingDecision", grant);
        expect(await handle.submit(retry)).toHaveProperty(
          "data.status",
          "APPROVED",
        );
        expect(env.writes().map(calls)[2].key).not.toBe(
          env.writes().map(calls)[0].key,
        );
      } else expect(recovered).toHaveProperty("data.status", "APPROVED");
    },
  );
  it.each(["wall", "monotonic"])(
    "retains an ambiguous decision lock after the %s boundary",
    async (clock) => {
      const start = Date.now();
      let wall = start;
      const mono = vi.spyOn(performance, "now");
      try {
        const env = await fixture(
          (config) =>
            config.method === "post"
              ? problem("IDEMPOTENCY_CONFLICT")
              : financeFallback(config),
          { now: () => wall },
        );
        const handle = env.route(fundingPath);
        const ref = await draft(handle, "fundingDecision", grant);
        await handle.submit(ref);
        expect(handle.recoverable(ref)).toBe(true);
        const until = handle.getSnapshot()[0].recoverUntil;
        if (clock === "wall") wall = until.wall;
        else mono.mockReturnValue(until.mono);
        expect(handle.recoverable(ref)).toBe(false);
        expect(await handle.submit(ref, true)).toHaveProperty(
          "notDispatched",
          true,
        );
        expect(await handle.review("fundingDecision", reject)).toHaveProperty(
          "error.code",
          "ADMIN_ACTION_OPEN",
        );
        expect(env.writes()).toHaveLength(1);
      } finally {
        mono.mockRestore();
      }
    },
  );
  it("retains malformed decision receipts and conflicts after a lost reply", async () => {
    let count = 0;
    const env = await fixture((config) => {
      if (config.method !== "post") return financeFallback(config);
      if (++count === 1)
        return res(decision(account, { ...grant, approvedAmount: 200 }));
      return problem("BRANCH_FUNDING_REQUEST_RESOLVED");
    });
    const handle = env.route(fundingPath);
    const ref = await draft(handle, "fundingDecision", grant);
    expect(await handle.submit(ref)).toHaveProperty(
      "error.code",
      "INVALID_RESPONSE",
    );
    expect(await handle.submit(ref, true)).toHaveProperty(
      "error.code",
      "BRANCH_FUNDING_REQUEST_RESOLVED",
    );
    expect(handle.getSnapshot()[0].status).toBe("unconfirmed");
  });
});
describe("Finance session isolation and bank outcomes", () => {
  it("keeps the reporting period through same-identity renewal and clears it on a different login", async () => {
    const env = await fixture(financeFallback);
    const handle = env.route(financeHome);
    handle.setPeriod(period);
    expect(env.route("/admin/finance/activity").period).toEqual(period);
    handle.setPeriod({});
    expect(env.route("/admin/dashboard").period).toEqual(period);
    await env.login({ ...admin, userId: account });
    expect(env.route(financeHome).period).toEqual({});
  });
  it("holds a dispatched injection after a late success on a closed route", async () => {
    const started = deferred();
    const released = deferred();
    const env = await fixture(async (config) => {
      if (config.method !== "post") return financeFallback(config);
      started.resolve();
      await released.promise;
      return res(injected, 201);
    });
    const handle = env.route(injectCapital);
    const ref = await draft(handle, "inject", capital);
    const pendingResult = handle.submit(ref);
    await started.promise;
    env.route(ledgerHome);
    released.resolve();
    expect(await pendingResult).toHaveProperty("error.code", "CANCELLED");
    const next = env.route(injectCapital);
    expect(next.getSnapshot()[0]).toMatchObject({ status: "unconfirmed", ref });
    expect(await next.submit(ref, true)).toHaveProperty("notDispatched", true);
  });
  it("does not release a decision on a conflicting shortfall envelope", async () => {
    const env = await fixture((config) =>
      config.method === "post"
        ? res(
            { code: "INSUFFICIENT_CENTRAL_LEDGER_FUNDS", status: "APPROVED" },
            409,
          )
        : financeFallback(config),
    );
    const handle = env.route(fundingPath);
    const ref = await draft(handle, "fundingDecision", grant);
    expect(await handle.submit(ref)).toHaveProperty(
      "error.code",
      "INVALID_RESPONSE",
    );
    expect(handle.getSnapshot()[0].status).toBe("unconfirmed");
  });
  it.each([
    ["BRANCH_FUNDING_AMOUNT_OUT_OF_RANGE", 422],
    ["BRANCH_FUNDING_REQUEST_NOT_FOUND", 404],
    ["BRANCH_FUNDING_BRANCH_UNAVAILABLE", 409],
    ["BRANCH_FUNDING_REQUEST_RESOLVED", 409],
  ])(
    "releases only a first-attempt definitive %s response",
    async (code, http) => {
      const env = await fixture((config) =>
        config.method === "post"
          ? problem(code, http)
          : financeFallback(config),
      );
      const handle = env.route(fundingPath);
      const ref = await draft(handle, "fundingDecision", grant);
      expect(await handle.submit(ref)).toHaveProperty("error.code", code);
      expect(handle.getSnapshot()).toEqual([]);
      expect(env.writes()).toHaveLength(1);
    },
  );
  it("recovers a funding decision after same-identity rate-limited renewal, then erases it on logout", async () => {
    let wall = Date.now();
    const env = await fixture(
      (config) =>
        config.method === "post"
          ? problem("IDEMPOTENCY_CONFLICT")
          : financeFallback(config),
      {
        now: () => wall,
        refresh: (turn) =>
          turn === 2
            ? problem("RATE_LIMIT_EXCEEDED", 429)
            : res({
                ...access("new-" + turn),
                expiresAt: new Date(wall + 300000).toISOString(),
              }),
      },
    );
    let handle = env.route(fundingPath);
    const ref = await draft(handle, "fundingDecision", grant);
    await handle.submit(ref);
    wall += 300001;
    await read(handle, fundingPath);
    expect(env.store.getState().auth).toMatchObject({
      status: "unavailable",
      recoverable: true,
    });
    await env.session.retry();
    handle = env.route(fundingPath);
    expect(handle.recoverable(ref)).toBe(true);
    expect(await handle.submit(ref, true)).toHaveProperty(
      "error.code",
      "IDEMPOTENCY_CONFLICT",
    );
    expect(env.writes().map(calls)[1]).toEqual(env.writes().map(calls)[0]);
    await env.session.signOut();
    expect(env.route(fundingPath)).toBeNull();
    await env.login();
    expect(env.route(fundingPath).getSnapshot()).toEqual([]);
  });
});
