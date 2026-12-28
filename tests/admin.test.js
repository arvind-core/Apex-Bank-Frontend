import axios from "axios";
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
