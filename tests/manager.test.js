import axios from "axios";
import { describe, expect, it, vi } from "vitest";
import { createBankStore } from "@/app/store";
import { safeReturnPath } from "@/app/paths";
import { bankBaseQuery } from "@/shared/http/api";
import { createTransport } from "@/shared/http/client";
import {
  managerFilters,
  managerRead,
  managerWrite,
} from "@/shared/http/manager-paths";
import {
  normalizeManagerRead,
  readManagerJson,
} from "@/shared/http/manager-response";
import {
  access,
  admin,
  customer,
  deferred,
  manager,
  memoryTabs,
} from "./fixtures";
import {
  accountRef,
  activeAccount,
  activity,
  assignedPath,
  branches,
  closureRef,
  closureRequest,
  counts,
  customerRef,
  employeeRef,
  north,
  profileRef,
  profileRequest,
  queueRows,
  records,
  reviewedAt,
  scoped,
  snapshot,
  south,
  transferRef,
  transferRequest,
  ui,
} from "./manager-data";

const response = (value, status = 200, headers = {}) => ({
  data: JSON.stringify(value),
  status,
  headers: {
    "content-type": "application/json",
    "cache-control": "no-store",
    ...headers,
  },
});
const path = (branch, suffix) => scoped(branch, suffix).slice(7);
const query = (session, handle, section, branch = north, params) =>
  session.manager.read(handle.key, { path: path(branch, section), params });
const assign = (session, handle) =>
  session.manager.read(handle.key, { path: "/manager/branches" });

async function auth(handler, identity = manager) {
  let token = 0;
  const adapter = vi.fn(async (config) => {
    if (config.url.endsWith("/refresh"))
      return response(access("manager-token-" + ++token));
    if (config.url.endsWith("/auth/me")) return response(identity);
    return handler(config);
  });
  const tabs = memoryTabs();
  const { store, session } = createBankStore({
    transport: axios.create({ adapter }),
    tabs,
  });
  await session.restore(identity === customer ? "customer" : "employee");
  return { adapter, store, session, tabs };
}

describe("Manager wire contracts", () => {
  it("preserves source decimal precision and rejects rounded, truncated and coerced money", () => {
    expect(
      readManagerJson(
        '{"amount":9007199254740993.01,"previousPosition":-12.3e-1,"branchFunds":7e4}',
      ),
    ).toEqual({
      amount: "9007199254740993.01",
      previousPosition: "-1.23",
      branchFunds: "70000.00",
    });
    for (const raw of [
      '{"amount":0.001}',
      '{"amount":"1.23"}',
      '{"amount":1e17}',
      '{"count":9007199254740993}',
      '{"count":2e1}',
    ])
      expect(readManagerJson(raw)).toBeUndefined();
  });

  it("keeps the bank’s branch-code ordering and validates actual assignment fields", () => {
    const spec = managerRead({ path: "/manager/branches" });
    const ordered = [
      { ...branches[0], branchCode: "NORTH" },
      { ...branches[1], branchCode: "NORTH-2" },
    ];
    expect(normalizeManagerRead(spec, { branches: ordered })).toEqual({
      branches: ordered,
    });
    expect(
      normalizeManagerRead(spec, {
        branches: [{ ...branches[0], ifsc: "APEX0000000" }],
      }),
    ).toBeNull();
    expect(
      normalizeManagerRead(spec, {
        branches: [{ ...branches[0], status: "CLOSED" }],
      }),
    ).toBeNull();
    expect(
      normalizeManagerRead(spec, { branches: [branches[0], branches[0]] }),
    ).toBeNull();
  });

  it("checks queue scope, page math and count map and discards unsafe links", () => {
    const spec = managerRead({
      path: path(north, "work-queue"),
      params: { type: "PROFILE_CHANGE" },
    });
    const row = queueRows()[2];
    const raw = {
      ...records([{ ...row, detailPath: "//elsewhere.invalid" }]),
      totalPending: 3,
      countsByType: counts,
    };
    expect(
      normalizeManagerRead(spec, raw, { type: "PROFILE_CHANGE" }).items[0]
        .detail,
    ).toBeNull();
    expect(
      normalizeManagerRead(
        spec,
        { ...raw, totalPending: 2 },
        { type: "PROFILE_CHANGE" },
      ),
    ).toBeNull();
    expect(
      normalizeManagerRead(
        spec,
        { ...raw, items: [{ ...row, branchId: south }] },
        { type: "PROFILE_CHANGE" },
      ),
    ).toBeNull();
    expect(
      normalizeManagerRead(
        spec,
        { ...raw, countsByType: { PROFILE_CHANGE: 3 } },
        { type: "PROFILE_CHANGE" },
      ),
    ).toBeNull();
    expect(
      normalizeManagerRead(
        spec,
        { ...raw, page: 1 },
        { type: "PROFILE_CHANGE" },
      ),
    ).toBeNull();
  });

  it("keeps both immutable activity effects sharing a transaction reference", () => {
    const second = { ...activity, activityId: accountRef, direction: "DEBIT" };
    const spec = managerRead({ path: path(north, "customer-activity") });
    const rows = records([second, activity]);
    expect(
      normalizeManagerRead(spec, readManagerJson(JSON.stringify(rows))).items,
    ).toHaveLength(2);
    expect(
      normalizeManagerRead(
        spec,
        readManagerJson(JSON.stringify(records([activity, activity]))),
      ),
    ).toBeNull();
  });

  it("allows only canonical navigation, typed query values and exact write headers", () => {
    const target = ui(north, "profile-change-requests/" + profileRef);
    expect(safeReturnPath(target, "MANAGER")).toBe(target);
    for (const wrong of [
      target + "#a",
      target + "?a=1",
      target + "/",
      target.replace(profileRef, "%2e%2e"),
      target.replace(north, north.toUpperCase()),
    ])
      expect(safeReturnPath(wrong, "MANAGER")).toBeNull();
    expect(safeReturnPath(target, "ADMIN")).toBeNull();
    expect(managerFilters("customers", { q: "%_!" })).toBe(true);
    expect(managerFilters("customers", { q: " Test " })).toBe(false);
    expect(managerFilters("customers", { q: "test\u0000" })).toBe(false);
    expect(managerFilters("customers", { sort: "accountId,asc" })).toBe(false);
    expect(managerFilters("customer-activity", { from: "2025-02-29" })).toBe(
      false,
    );
    expect(
      managerFilters("financial-movements", {
        from: "2025-04-01",
        until: "2025-03-01",
      }),
    ).toBe(false);
    const valid = {
      path: path(north, "accounts/" + accountRef + "/reactivation"),
      method: "POST",
      headers: { "Idempotency-Key": employeeRef },
    };
    expect(managerWrite(valid)).toBeTruthy();
    expect(managerWrite({ ...valid, body: {} })).toBeNull();
    expect(
      managerWrite({
        ...valid,
        headers: { ...valid.headers, Accept: "text/html" },
      }),
    ).toBeNull();
  });
});

describe("Manager transport and scope", () => {
  it("rejects direct transport, generic base queries and arbitrary writes before the adapter", async () => {
    const adapter = vi.fn();
    const raw = createTransport(axios.create({ adapter }));
    expect(
      await raw({ path: "/manager/branches" }, "candidate", "MANAGER"),
    ).toMatchObject({ error: { code: "CANCELLED" }, notDispatched: true });
    for (const variant of [
      "/MANAGER/branches",
      "/%6dAnager/branches",
      "/api/v1/manager/branches",
      "/manager/branches?x=1",
    ]) {
      await expect(
        raw({ path: variant }, "candidate", "MANAGER"),
      ).rejects.toThrow();
    }
    const { session, store } = await auth(adapter);
    const route = {
      path: "/manager/branches",
      protected: true,
      replay: "safe-read",
    };
    expect(await session.authorizedRequest(route)).toMatchObject({
      error: { status: 403 },
    });
    expect(
      await bankBaseQuery(route, {
        getState: store.getState,
        extra: { session },
      }),
    ).toMatchObject({ error: { status: 403 } });
    expect(adapter).not.toHaveBeenCalled();
  });

  it.each([admin, customer])(
    "keeps $role outside the Manager channel",
    async (identity) => {
      const handler = vi.fn();
      const { session } = await auth(handler, identity);
      expect(
        session.manager.open(north, () => ui(north, "dashboard")),
      ).toBeNull();
      expect(handler).not.toHaveBeenCalled();
    },
  );

  it("denies missing, malformed and wrong-branch assignment before scoped traffic", async () => {
    const handler = vi.fn(() => response({ branches: [branches[1]] }));
    const { session } = await auth(handler);
    const handle = session.manager.open(north, () => ui(north, "dashboard"));
    expect(await query(session, handle, "dashboard")).toMatchObject({
      error: { status: 403 },
    });
    await assign(session, handle);
    expect(handle.snapshot().status).toBe("denied");
    expect(await query(session, handle, "dashboard")).toMatchObject({
      error: { status: 403 },
    });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler.mock.calls[0][0]).toMatchObject({
      url: assignedPath,
      headers: { Authorization: "Bearer manager-token-1" },
    });
    expect(
      await session.manager.read(handle.key, {
        path: "/manager/branches",
        params: {},
      }),
    ).toMatchObject({ error: { status: 403 } });
  });

  it("drops an old response after switching branches even when the adapter ignores abort", async () => {
    const waiting = deferred();
    const handler = vi.fn((config) => {
      if (config.url === assignedPath) return response({ branches });
      return config.url === scoped(north, "dashboard")
        ? waiting.promise
        : response(snapshot(south));
    });
    const { session } = await auth(handler);
    const first = session.manager.open(north, () => ui(north, "dashboard"));
    await assign(session, first);
    const late = query(session, first, "dashboard");
    await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(2));
    const next = session.manager.open(south, () => ui(south, "dashboard"));
    await assign(session, next);
    expect(await query(session, next, "dashboard", south)).toMatchObject({
      data: { branch: branches[1] },
    });
    waiting.resolve(response(snapshot()));
    expect(await late).toMatchObject({ error: { code: "CANCELLED" } });
    expect(handler.mock.calls[1][0].signal.aborted).toBe(true);
    expect(await query(session, next, "dashboard", north)).toMatchObject({
      error: { status: 403 },
    });
  });

  it("revokes the selected branch on 403 and leaves the verified Manager signed in", async () => {
    let assignment = branches;
    const { session, store } = await auth(({ url }) =>
      url === assignedPath
        ? response({ branches: assignment })
        : response({ code: "ACCESS_DENIED" }, 403),
    );
    const handle = session.manager.open(north, () => ui(north, "dashboard"));
    await assign(session, handle);
    assignment = [branches[1]];
    expect(await query(session, handle, "dashboard")).toMatchObject({
      error: { status: 403 },
    });
    await vi.waitFor(() =>
      expect(handle.snapshot().branches).toEqual(assignment),
    );
    expect(handle.snapshot().status).toBe("denied");
    expect(store.getState().auth.status).toBe("verified");
  });

  it("re-verifies assignments after bearer renewal before any child replay", async () => {
    let assignment = branches;
    const managerHandler = vi.fn(({ url }) =>
      url === assignedPath
        ? response({ branches: assignment })
        : response({ code: "AUTHENTICATION_REQUIRED" }, 401, {
            "www-authenticate": 'Bearer error="invalid_token"',
          }),
    );
    const { session, store } = await auth(managerHandler);
    const handle = session.manager.open(north, () => ui(north, "dashboard"));
    await assign(session, handle);
    assignment = [];
    expect(await query(session, handle, "dashboard")).toMatchObject({
      error: { code: "CANCELLED" },
    });
    expect(store.getState().auth.revision).toBe(2);
    const renewed = session.manager.open(north, () => ui(north, "dashboard"));
    await assign(session, renewed);
    expect(await query(session, renewed, "dashboard")).toMatchObject({
      error: { status: 403 },
    });
    expect(
      managerHandler.mock.calls.filter(([request]) =>
        request.url.endsWith("/dashboard"),
      ),
    ).toHaveLength(1);
  });

  it.each([
    ["cache-control", "private"],
    ["content-type", "text/html"],
  ])(
    "rejects successful assignment responses with invalid %s",
    async (key, value) => {
      const { session } = await auth(() =>
        response({ branches }, 200, { [key]: value }),
      );
      const handle = session.manager.open(north, () => ui(north, "dashboard"));
      expect(await assign(session, handle)).toMatchObject({
        error: { code: "INVALID_RESPONSE" },
      });
      expect(handle.snapshot().status).toBe("unavailable");
    },
  );
});

describe("reviewed Manager actions", () => {
  const section = "account-closure-requests";
  const detailPath = section + "/" + closureRef;
  const intent = {
    section,
    id: closureRef,
    proposal: closureRequest,
    operation: "decision",
    body: { decision: "APPROVE" },
  };
  const signal = () => new AbortController().signal;

  it("preflights assignment and proposal, sends a single keyed write and recovers exactly that attempt", async () => {
    const writes = [];
    let row = closureRequest;
    const receipt = {
      ...closureRequest,
      status: "APPROVED",
      reviewedBy: employeeRef,
      reviewedAt,
    };
    const { session } = await auth((request) => {
      if (request.url === assignedPath) return response({ branches });
      if (request.method === "get") return response(row);
      writes.push([
        request.url,
        request.data,
        request.headers.get("Idempotency-Key"),
      ]);
      row = receipt;
      return writes.length === 1 ? response({}, 503) : response(receipt);
    });
    const handle = session.manager.open(north, () => ui(north, detailPath));
    await assign(session, handle);
    const reviewed = handle.review(intent, signal());
    const both = await Promise.all([reviewed.confirm(), reviewed.confirm()]);
    expect(both[0]).toMatchObject({ unknown: true });
    expect(both[1]).toMatchObject({ notDispatched: true });
    expect(handle.review(intent, signal())).toBeNull();
    expect(await handle.recover(section, closureRef, signal())).toMatchObject({
      data: receipt,
    });
    expect(writes).toHaveLength(2);
    expect(writes[1]).toEqual(writes[0]);
    expect(writes[0][2]).toMatch(/^[a-f0-9-]{36}$/);
  });

  it("cancels during preflight assignment loss and on logout", async () => {
    const pending = deferred();
    let checks = 0;
    const handler = vi.fn(({ url }) =>
      url === assignedPath
        ? ++checks === 1
          ? response({ branches })
          : pending.promise
        : response(null, 204),
    );
    const { session, tabs } = await auth(handler);
    const handle = session.manager.open(north, () => ui(north, detailPath));
    await assign(session, handle);
    const confirmation = handle.review(intent, signal()).confirm();
    await vi.waitFor(() => expect(checks).toBe(2));
    tabs.invalidate(true);
    pending.resolve(response({ branches: [branches[1]] }));
    expect(await confirmation).toMatchObject({ notDispatched: true });
    expect(
      handler.mock.calls.filter(([request]) => request.method === "post"),
    ).toHaveLength(0);
  });

  it("cancels a changed proposal and never dispatches a decision for an obsolete version", async () => {
    const handler = vi.fn(({ url }) =>
      url === assignedPath
        ? response({ branches })
        : response({ ...profileRequest, reason: "Updated request" }),
    );
    const { session } = await auth(handler);
    const section = "profile-change-requests";
    const handle = session.manager.open(north, () =>
      ui(north, section + "/" + profileRef),
    );
    await assign(session, handle);
    const reviewed = handle.review(
      {
        section,
        id: profileRef,
        proposal: profileRequest,
        operation: "approval",
        body: { decision: "REJECT", reason: "Reason" },
      },
      signal(),
    );
    expect(await reviewed.confirm()).toMatchObject({ notDispatched: true });
    expect(
      handler.mock.calls.filter(([request]) => request.method === "post"),
    ).toHaveLength(0);
  });

  it("handles scoped transfer recovery after source work moved to the destination", async () => {
    const section = "branch-transfer-requests";
    const writes = [];
    const { session } = await auth((request) => {
      if (request.url === assignedPath) return response({ branches });
      if (request.method === "get")
        return writes.length
          ? response({ code: "BRANCH_TRANSFER_NOT_FOUND" }, 404)
          : response(transferRequest);
      writes.push(request.headers.get("Idempotency-Key"));
      return writes.length === 1
        ? response({}, 200, { "cache-control": "private" })
        : response({
            ...transferRequest,
            status: "PENDING_DESTINATION_BRANCH_APPROVAL",
            sourceApprovedAt: reviewedAt,
          });
    });
    const handle = session.manager.open(north, () =>
      ui(north, section + "/" + transferRef),
    );
    await assign(session, handle);
    const reviewed = handle.review(
      {
        section,
        id: transferRef,
        proposal: transferRequest,
        operation: "decision",
        body: { decision: "APPROVE" },
      },
      signal(),
    );
    expect(await reviewed.confirm()).toMatchObject({ unknown: true });
    expect(await handle.recover(section, transferRef, signal())).toMatchObject({
      data: { status: "PENDING_DESTINATION_BRANCH_APPROVAL" },
    });
    expect(writes[0]).toBe(writes[1]);
  });

  it("reactivates only reviewed suspended accounts and sends no body", async () => {
    const suspended = { ...activeAccount, status: "SUSPENDED" };
    const handler = vi.fn(({ url, method }) =>
      url === assignedPath
        ? response({ branches })
        : method === "get"
          ? response({ accounts: [suspended] })
          : response({
              accountId: accountRef,
              status: "ACTIVE",
              suspendedUntil: null,
            }),
    );
    const { session } = await auth(handler);
    const handle = session.manager.open(north, () =>
      ui(north, "customers/" + customerRef),
    );
    await assign(session, handle);
    const review = {
      section: "accounts",
      customerId: customerRef,
      id: accountRef,
      operation: "reactivation",
    };
    expect(
      handle.review({ ...review, proposal: activeAccount }, signal()),
    ).toBeNull();
    expect(
      await handle
        .review({ ...review, proposal: suspended }, signal())
        .confirm(),
    ).toMatchObject({ data: { status: "ACTIVE" } });
    const post = handler.mock.calls.find(
      ([request]) => request.method === "post",
    )[0];
    expect(post.data).toBeUndefined();
    expect(post.headers.get("Idempotency-Key")).toMatch(/^[a-f0-9-]{36}$/);
  });
});

describe("Manager outcomes across concurrent changes", () => {
  it("keeps an ambiguous reactivation unconfirmed when another action can explain the active state", async () => {
    let account = { ...activeAccount, status: "SUSPENDED" };
    const handler = vi.fn(({ url, method }) => {
      if (url === assignedPath) return response({ branches });
      if (method === "get") return response({ accounts: [account] });
      account = activeAccount;
      return response({}, 503);
    });
    const { session } = await auth(handler);
    const signal = new AbortController().signal;
    const handle = session.manager.open(north, () =>
      ui(north, "customers/" + customerRef),
    );
    await assign(session, handle);
    const reviewed = handle.review(
      {
        section: "accounts",
        customerId: customerRef,
        id: accountRef,
        operation: "reactivation",
        proposal: account,
      },
      signal,
    );
    expect(await reviewed.confirm()).toMatchObject({ unknown: true });
    expect(await handle.recover("accounts", accountRef, signal)).toMatchObject({
      unknown: true,
      error: { code: "ACCOUNT_REACTIVATION_UNCONFIRMED" },
    });
    expect(
      handler.mock.calls.filter(([request]) => request.method === "post"),
    ).toHaveLength(1);
  });

  it("never sends a write once a fresh assignment snapshot has removed the branch", async () => {
    const handler = vi.fn(({ url }) =>
      url === assignedPath
        ? response({
            branches:
              handler.mock.calls.length === 1 ? branches : [branches[1]],
          })
        : response(closureRequest),
    );
    const { session } = await auth(handler);
    const section = "account-closure-requests";
    const handle = session.manager.open(north, () =>
      ui(north, section + "/" + closureRef),
    );
    await assign(session, handle);
    const reviewed = handle.review(
      {
        section,
        id: closureRef,
        operation: "decision",
        proposal: closureRequest,
        body: { decision: "REJECT" },
      },
      new AbortController().signal,
    );
    expect(await reviewed.confirm()).toMatchObject({ notDispatched: true });
    expect(handle.snapshot()).toMatchObject({
      status: "denied",
      branches: [branches[1]],
    });
    expect(handler.mock.calls.map(([request]) => request.url)).toEqual([
      assignedPath,
      assignedPath,
    ]);
  });

  it("rejects a suspension dependency conflict without fabricating any lifecycle status", async () => {
    const handler = vi.fn(({ url, method }) =>
      url === assignedPath
        ? response({ branches })
        : method === "get"
          ? response({ accounts: [activeAccount] })
          : response({ code: "ACCOUNT_SUSPENSION_NOT_ALLOWED" }, 409),
    );
    const { session } = await auth(handler);
    const handle = session.manager.open(north, () =>
      ui(north, "customers/" + customerRef),
    );
    await assign(session, handle);
    const intent = {
      section: "accounts",
      customerId: customerRef,
      id: accountRef,
      operation: "suspension",
      proposal: activeAccount,
    };
    for (const value of [0, 90.1, 91]) {
      expect(
        handle.review(
          {
            ...intent,
            body: { duration: { value, unit: "DAYS" }, reason: "Review" },
          },
          new AbortController().signal,
        ),
      ).toBeNull();
    }
    const reviewed = handle.review(
      {
        ...intent,
        body: { duration: { value: 90, unit: "DAYS" }, reason: "Review" },
      },
      new AbortController().signal,
    );
    expect(await reviewed.confirm()).toMatchObject({
      error: { status: 409, code: "ACCOUNT_SUSPENSION_NOT_ALLOWED" },
    });
    expect(await reviewed.confirm()).toMatchObject({ notDispatched: true });
    expect(
      handler.mock.calls.filter(([request]) => request.method === "post"),
    ).toHaveLength(1);
  });

  it.each([
    [
      "profile-change-requests",
      profileRequest,
      north,
      "approval",
      { decision: "APPROVE" },
      { ...profileRequest, status: "APPROVED", decidedAt: reviewedAt },
    ],
    [
      "account-closure-requests",
      closureRequest,
      north,
      "decision",
      { decision: "REJECT" },
      {
        ...closureRequest,
        status: "REJECTED",
        reviewedBy: employeeRef,
        reviewedAt,
      },
    ],
    [
      "branch-transfer-requests",
      transferRequest,
      north,
      "decision",
      { decision: "REJECT", reason: "Synthetic rejection" },
      {
        ...transferRequest,
        status: "REJECTED",
        resolvedAt: reviewedAt,
        outcome: "SOURCE_REJECTED",
        rejectionReason: "Synthetic rejection",
        cancellationAllowed: false,
      },
    ],
  ])(
    "recognizes only the matching receipt for %s",
    async (section, proposal, branch, operation, body, receipt) => {
      const id = proposal.requestId;
      let malformed = true;
      const handler = vi.fn(({ url, method }) =>
        url === assignedPath
          ? response({ branches })
          : method === "get"
            ? response(proposal)
            : response(
                malformed ? { ...receipt, requestId: accountRef } : receipt,
              ),
      );
      const { session } = await auth(handler);
      const signal = new AbortController().signal;
      const handle = session.manager.open(branch, () =>
        ui(branch, section + "/" + id),
      );
      await assign(session, handle);
      const reviewed = handle.review(
        { section, id, proposal, operation, body },
        signal,
      );
      expect(await reviewed.confirm()).toMatchObject({
        unknown: true,
        error: { code: "INVALID_RESPONSE" },
      });
      malformed = false;
      expect(await handle.recover(section, id, signal)).toMatchObject({
        data: receipt,
      });
    },
  );
});
