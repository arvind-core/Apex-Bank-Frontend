import axios from "axios";
import {
  loan,
  cardApplication as card,
  creditLimit as credit,
  debitLimit as debit,
  funding,
  workSections,
  reviewPending,
  pageLimit,
} from "@/shared/http/manager-paths";
import { normalizeManagerReceipt } from "@/shared/http/manager-response";
import { productEligible } from "@/shared/http/manager-products";
import {
  loanReview,
  loanDisbursed,
  loanOffer,
  cardApplication,
  creditLimit,
  debitLimit,
  limitApproval,
  fundingRequest,
  fundingApproved,
  notice,
} from "./manager-products";
import { pending, answered, applicationId } from "./loan-data";
import { moneyPosition } from "./manager-data";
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

async function auth(
  handler,
  identity = manager,
  { beforeRequest, refresh, verify, now } = {},
) {
  let token = 0;
  let activeIdentity = identity;
  const adapter = vi.fn(async (config) => {
    if (config.url.endsWith("/refresh")) {
      token += 1;
      return refresh?.(token) ?? response(access("manager-token-" + token));
    }
    if (config.url.endsWith("/auth/me"))
      return verify?.(token, config) ?? response(activeIdentity);
    if (config.url.endsWith("/logout")) return response(null, 204);
    return handler(config);
  });
  const tabs = memoryTabs();
  const transport = axios.create({ adapter });
  const request = createTransport(transport);
  const { store, session } = createBankStore({
    ...(beforeRequest
      ? { request: (...args) => beforeRequest(request, ...args) }
      : { transport }),
    tabs,
    now,
  });
  await session.restore(identity === customer ? "customer" : "employee");
  return {
    adapter,
    store,
    session,
    tabs,
    async signIn(nextIdentity) {
      activeIdentity = nextIdentity;
      return session.acceptSignIn(
        nextIdentity === customer ? "customer" : "employee",
        async () => ({
          status: 200,
          data: {
            ...access("fresh-login"),
            status: "AUTHENTICATED",
            user: nextIdentity,
          },
        }),
      );
    },
  };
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

  it.each(["branch switch", "assignment refresh", "bearer renewal"])(
    "blocks a replacement decision and recovers the original write after %s",
    async (change) => {
      const writes = [];
      const receipt = {
        ...closureRequest,
        status: "APPROVED",
        reviewedBy: employeeRef,
        reviewedAt,
      };
      let expireBearer = false;
      const { session, store } = await auth((request) => {
        if (request.url === assignedPath) return response({ branches });
        if (request.method === "get") {
          if (expireBearer) {
            expireBearer = false;
            return response({ code: "AUTHENTICATION_REQUIRED" }, 401, {
              "www-authenticate": 'Bearer error="invalid_token"',
            });
          }
          return response(closureRequest);
        }
        writes.push([
          request.method,
          request.url,
          request.data,
          request.headers.get("Idempotency-Key"),
        ]);
        return writes.length === 1 ? response({}, 503) : response(receipt);
      });
      const openNorth = () =>
        session.manager.open(north, () => ui(north, detailPath));
      let handle = openNorth();
      await assign(session, handle);
      expect(await handle.review(intent, signal()).confirm()).toMatchObject({
        unknown: true,
      });
      if (change === "branch switch") {
        const other = session.manager.open(south, () => ui(south, "dashboard"));
        await assign(session, other);
        handle = openNorth();
      }
      if (change === "bearer renewal") {
        expireBearer = true;
        await query(session, handle, detailPath);
        expect(store.getState().auth.revision).toBe(2);
        handle = openNorth();
      }
      await assign(session, handle);
      expect(handle.review(intent, signal())).toBeNull();
      expect(
        handle.review({ ...intent, body: { decision: "REJECT" } }, signal()),
      ).toBeNull();
      expect(writes).toHaveLength(1);
      expect(await handle.recover(section, closureRef, signal())).toMatchObject(
        { data: receipt },
      );
      expect(writes).toEqual([writes[0], writes[0]]);
      expect(writes[0].slice(0, 3)).toEqual([
        "post",
        scoped(north, detailPath + "/decision"),
        '{"decision":"APPROVE"}',
      ]);
    },
  );

  const approval = {
    ...closureRequest,
    status: "APPROVED",
    reviewedBy: employeeRef,
    reviewedAt,
  };
  const openClosure = (session) =>
    session.manager.open(north, () => ui(north, detailPath));
  const postCalls = (adapter) =>
    adapter.mock.calls
      .map(([config]) => config)
      .filter(
        ({ method, url }) => method === "post" && url.startsWith(assignedPath),
      );
  const writeShape = ({ method, url, data, headers }) => [
    method,
    url,
    data,
    headers.get("Idempotency-Key"),
  ];

  const invalidBearer = () =>
    response({ code: "AUTHENTICATION_REQUIRED" }, 401, {
      "www-authenticate": 'Bearer error="invalid_token"',
    });

  function transientRefresh(status) {
    return response(
      { code: status === 429 ? "RATE_LIMIT_EXCEEDED" : "SESSION_UNAVAILABLE" },
      status,
      { "retry-after": "3" },
    );
  }

  async function quarantine({
    status = 503,
    refresh,
    verify,
    firstWrite,
    beforeRequest,
  } = {}) {
    let wall = Date.now();
    let invalidateRead = false;
    let writes = 0;
    const bank = await auth(
      (config) => {
        if (config.url === assignedPath) return response({ branches });
        if (config.method === "get") {
          if (invalidateRead) {
            invalidateRead = false;
            return invalidBearer();
          }
          return response(closureRequest);
        }
        if (++writes === 1)
          return firstWrite ? firstWrite() : response({}, 503);
        return response(approval);
      },
      manager,
      {
        now: () => wall,
        verify,
        refresh: (turn) =>
          turn === 2 ? transientRefresh(status) : refresh?.(turn),
        beforeRequest,
      },
    );
    const first = openClosure(bank.session);
    await assign(bank.session, first);
    return {
      ...bank,
      first,
      async invalidate() {
        invalidateRead = true;
        await query(bank.session, first, detailPath);
      },
      setTime(value) {
        wall = value;
      },
    };
  }

  it.each([429, 503])(
    "preserves the exact closure attempt after recoverable refresh HTTP %s",
    async (status) => {
      const { session, store, adapter, first, invalidate, setTime } =
        await quarantine({ status });
      expect(await first.review(intent, signal()).confirm()).toMatchObject({
        unknown: true,
      });
      await invalidate();
      const originalKey = postCalls(adapter)[0].headers.get("Idempotency-Key");
      expect(JSON.stringify(store.getState())).not.toContain(originalKey);
      const { retryAt } = store.getState().auth;
      expect(store.getState().auth).toMatchObject({
        status: "unavailable",
        recoverable: true,
        audience: "employee",
      });
      expect(store.getState().auth).not.toHaveProperty("accessToken");
      expect(retryAt).toBeGreaterThan(0);
      expect(first.actions(ui(north, detailPath))).toEqual([]);
      expect(openClosure(session)).toBeNull();
      expect(first.review(intent, signal())).toBeNull();
      expect(await first.recover(section, closureRef, signal())).toMatchObject({
        notDispatched: true,
      });
      setTime(retryAt - 1);
      await session.retry();
      expect(
        adapter.mock.calls.filter(([config]) =>
          config.url.endsWith("/refresh"),
        ),
      ).toHaveLength(2);
      setTime(retryAt);
      await session.retry();
      expect(store.getState().auth).toMatchObject({
        status: "verified",
        identity: manager,
      });
      const otherRoute = ui(south, detailPath);
      const other = session.manager.open(south, () => otherRoute);
      await assign(session, other);
      expect(other.actions(otherRoute)).toEqual([]);
      expect(await other.recover(section, closureRef, signal())).toMatchObject({
        notDispatched: true,
      });
      const reopened = openClosure(session);
      expect(reopened.actions(ui(north, detailPath))).toEqual([]);
      expect(
        await reopened.recover(section, closureRef, signal()),
      ).toMatchObject({ notDispatched: true });
      await assign(session, reopened);
      expect(JSON.stringify(store.getState())).not.toContain(originalKey);
      expect(reopened.review(intent, signal())).toBeNull();
      expect(
        reopened.review({ ...intent, body: { decision: "REJECT" } }, signal()),
      ).toBeNull();
      expect(postCalls(adapter)).toHaveLength(1);
      expect(
        await reopened.recover(section, closureRef, signal()),
      ).toMatchObject({ data: approval });
      const writes = postCalls(adapter);
      expect(writes.map(writeShape)).toEqual([
        writeShape(writes[0]),
        writeShape(writes[0]),
      ]);
      expect(writes[0].headers.get("Authorization")).toBe(
        "Bearer manager-token-1",
      );
      expect(writes[1].headers.get("Authorization")).toBe(
        "Bearer manager-token-3",
      );
    },
  );

  function retryWhenReady({ session, store, setTime }) {
    setTime(store.getState().auth.retryAt);
    return session.retry();
  }

  it.each([false, true])(
    "retains dispatch age across repeated refresh failures (expired: %s)",
    async (expire) => {
      const mono = vi.spyOn(performance, "now").mockReturnValue(1000);
      try {
        const bank = await quarantine({
          refresh: (turn) => (turn === 3 ? transientRefresh(429) : undefined),
        });
        const { first, session, store, adapter } = bank;
        expect(await first.review(intent, signal()).confirm()).toMatchObject({
          unknown: true,
        });
        await bank.invalidate();
        await retryWhenReady(bank);
        expect(store.getState().auth).toMatchObject({
          status: "unavailable",
          recoverable: true,
        });
        expect(openClosure(session)).toBeNull();
        mono.mockReturnValue(1000 + (expire ? 86400000 : 60000));
        await retryWhenReady(bank);
        const reopened = openClosure(session);
        await assign(session, reopened);
        expect(reopened.actions(ui(north, detailPath))).toMatchObject([
          { pending: "unknown", expiresAt: 86401000 },
        ]);
        expect(reopened.review(intent, signal())).toBeNull();
        const outcome = await reopened.recover(section, closureRef, signal());
        if (expire) {
          expect(outcome).toMatchObject({
            unknown: true,
            error: { code: "RECOVERY_EXPIRED" },
          });
          expect(reopened.review(intent, signal())).toBeNull();
          expect(postCalls(adapter)).toHaveLength(1);
        } else {
          expect(outcome).toMatchObject({ data: approval });
          const writes = postCalls(adapter);
          expect(writes.map(writeShape)).toEqual([
            writeShape(writes[0]),
            writeShape(writes[0]),
          ]);
        }
      } finally {
        mono.mockRestore();
      }
    },
  );

  it("preserves a dispatched write through quarantine and publishes only its unsettled status after retry", async () => {
    const sent = deferred();
    const late = deferred();
    const bank = await quarantine({
      firstWrite: () => {
        sent.resolve();
        return late.promise;
      },
    });
    const { first, session, adapter } = bank;
    const inFlight = first.review(intent, signal()).confirm();
    await sent.promise;
    await bank.invalidate();
    expect(first.actions(ui(north, detailPath))).toEqual([]);
    await retryWhenReady(bank);
    const reopened = openClosure(session);
    await assign(session, reopened);
    expect(reopened.actions(ui(north, detailPath))).toMatchObject([
      { pending: "working" },
    ]);
    expect(reopened.review(intent, signal())).toBeNull();
    expect(await reopened.recover(section, closureRef, signal())).toMatchObject(
      { notDispatched: true },
    );
    expect(postCalls(adapter)).toHaveLength(1);
    late.resolve(response(approval));
    expect(await inFlight).toMatchObject({
      error: { code: "CANCELLED" },
      notDispatched: false,
    });
    expect(reopened.actions(ui(north, detailPath))).toMatchObject([
      { pending: "unknown" },
    ]);
    expect(await reopened.recover(section, closureRef, signal())).toMatchObject(
      { data: approval },
    );
    const writes = postCalls(adapter);
    expect(writes.map(writeShape)).toEqual([
      writeShape(writes[0]),
      writeShape(writes[0]),
    ]);
  });

  it("releases a confirmation that has not reached the transport permit when renewal fails", async () => {
    const ready = deferred();
    const late = deferred();
    let paused = false;
    const bank = await quarantine({
      beforeRequest: async (request, ...args) => {
        if (
          !paused &&
          args[0].method === "POST" &&
          args[0].path.startsWith("/manager/")
        ) {
          paused = true;
          ready.resolve();
          await late.promise;
        }
        return request(...args);
      },
    });
    const { first, session, adapter } = bank;
    const abandoned = first.review(intent, signal()).confirm();
    await ready.promise;
    await bank.invalidate();
    await retryWhenReady(bank);
    const reopened = openClosure(session);
    await assign(session, reopened);
    expect(postCalls(adapter)).toHaveLength(0);
    expect(reopened.actions(ui(north, detailPath))).toEqual([]);
    expect(await reopened.review(intent, signal()).confirm()).toMatchObject({
      unknown: true,
    });
    late.resolve();
    expect(await abandoned).toMatchObject({ notDispatched: true });
    expect(reopened.actions(ui(north, detailPath))).toMatchObject([
      { pending: "unknown" },
    ]);
    expect(postCalls(adapter)).toHaveLength(1);
  });

  it.each([
    [
      "refresh 401",
      () => response({ code: "INVALID_REFRESH_TOKEN" }, 401),
      undefined,
      "signed-out",
    ],
    [
      "refresh 403",
      () => response({ code: "ACCESS_DENIED" }, 403),
      undefined,
      "forbidden",
    ],
    [
      "unrecoverable refresh",
      () => response({}, 502),
      undefined,
      "unavailable",
    ],
    [
      "identity check failure",
      undefined,
      () => response({ code: "SESSION_UNAVAILABLE" }, 503),
      "unavailable",
    ],
    [
      "different Manager",
      undefined,
      () => response({ ...manager, userId: employeeRef }),
      "signed-out",
    ],
    ["wrong employee role", undefined, () => response(admin), "signed-out"],
    ["wrong audience", undefined, () => response(customer), "signed-out"],
  ])(
    "discards the quarantined journal after %s",
    async (_event, refreshFailure, verifyFailure, state) => {
      const bank = await quarantine({
        refresh: (turn) => (turn === 3 ? refreshFailure?.() : undefined),
        verify: (_, request) =>
          request.headers.get("Authorization") === "Bearer manager-token-3"
            ? verifyFailure?.()
            : undefined,
      });
      const { first, session, store, signIn, adapter } = bank;
      await first.review(intent, signal()).confirm();
      await bank.invalidate();
      await retryWhenReady(bank);
      expect(store.getState().auth.status).toBe(state);
      expect(openClosure(session)).toBeNull();
      expect(first.actions(ui(north, detailPath))).toEqual([]);
      expect(await signIn(manager)).toBe(true);
      const newLogin = openClosure(session);
      await assign(session, newLogin);
      expect(newLogin.actions(ui(north, detailPath))).toEqual([]);
      expect(
        await newLogin.recover(section, closureRef, signal()),
      ).toMatchObject({ notDispatched: true });
      expect(postCalls(adapter)).toHaveLength(1);
      expect(await newLogin.review(intent, signal()).confirm()).toMatchObject({
        data: approval,
      });
      const [original, replacement] = postCalls(adapter);
      expect(replacement.headers.get("Idempotency-Key")).not.toBe(
        original.headers.get("Idempotency-Key"),
      );
    },
  );

  it.each([
    "replacement same Manager",
    "replacement different Manager",
    "cross-tab sign-out",
    "logout",
    "disposal",
  ])(
    "discards the quarantined journal when %s interrupts a pending retry",
    async (event) => {
      const retryEntered = deferred();
      const lateRetry = deferred();
      const bank = await quarantine({
        refresh: (turn) => {
          if (turn !== 3) return;
          retryEntered.resolve();
          return lateRetry.promise;
        },
      });
      const { first, session, store, tabs, signIn, adapter } = bank;
      await first.review(intent, signal()).confirm();
      await bank.invalidate();
      const pending = retryWhenReady(bank);
      await retryEntered.promise;
      expect(store.getState().auth.status).toBe("pending");
      expect(openClosure(session)).toBeNull();
      expect(first.actions(ui(north, detailPath))).toEqual([]);
      let termination;
      if (event === "cross-tab sign-out") tabs.invalidate(true);
      else if (event === "logout") termination = session.signOut();
      else if (event === "disposal") session.dispose();
      else
        termination = signIn(
          event === "replacement same Manager"
            ? manager
            : { ...manager, userId: employeeRef },
        );
      lateRetry.resolve(response(access("late-credential")));
      await pending;
      await termination;
      expect(
        adapter.mock.calls.some(
          ([config]) =>
            config.headers.get("Authorization") === "Bearer late-credential",
        ),
      ).toBe(false);
      expect(first.actions(ui(north, detailPath))).toEqual([]);
      if (!event.startsWith("replacement")) {
        expect(store.getState().auth.status).toBe("signed-out");
        if (event === "disposal") return;
        expect(await signIn(manager)).toBe(true);
      }
      const newLogin = openClosure(session);
      await assign(session, newLogin);
      expect(newLogin.actions(ui(north, detailPath))).toEqual([]);
      expect(
        await newLogin.recover(section, closureRef, signal()),
      ).toMatchObject({ notDispatched: true });
      expect(postCalls(adapter)).toHaveLength(1);
    },
  );

  it("recovers an initial employee restore without authorizing any journal during the retry", async () => {
    let wall = Date.now();
    const { session, store, adapter } = await auth(
      ({ url }) =>
        url === assignedPath
          ? response({ branches })
          : response(closureRequest),
      manager,
      {
        now: () => wall,
        refresh: (turn) => (turn === 1 ? transientRefresh(503) : undefined),
      },
    );
    expect(store.getState().auth).toMatchObject({
      status: "unavailable",
      recoverable: true,
    });
    expect(openClosure(session)).toBeNull();
    wall = store.getState().auth.retryAt;
    await session.retry();
    const handle = openClosure(session);
    await assign(session, handle);
    expect(handle.actions(ui(north, detailPath))).toEqual([]);
    expect(handle.review(intent, signal())).toBeTruthy();
    expect(postCalls(adapter)).toHaveLength(0);
  });

  it.each(["assignments", "detail", "permit"])(
    "releases an undispatched confirmation after leaving during %s",
    async (phase) => {
      const slow = deferred();
      const entered = deferred();
      let hold = false;
      const { session, adapter } = await auth(
        (config) => {
          const assignment = config.url === assignedPath;
          const reply = response(
            assignment
              ? { branches }
              : config.method === "get"
                ? closureRequest
                : approval,
          );
          if (hold && phase === (assignment ? "assignments" : "detail")) {
            hold = false;
            entered.resolve();
            return slow.promise.then(() => reply);
          }
          return reply;
        },
        manager,
        {
          beforeRequest: async (request, ...args) => {
            if (
              hold &&
              phase === "permit" &&
              args[0].method === "POST" &&
              args[0].path.includes("/manager/")
            ) {
              hold = false;
              entered.resolve();
              await slow.promise;
            }
            return request(...args);
          },
        },
      );
      const first = openClosure(session);
      await assign(session, first);
      hold = true;
      const abandoned = first.review(intent, signal()).confirm();
      await entered.promise;
      const other = session.manager.open(south, () => ui(south, "dashboard"));
      await assign(session, other);
      const reopened = openClosure(session);
      await assign(session, reopened);
      expect(reopened.actions(ui(north, detailPath))).toEqual([]);
      expect(await reopened.review(intent, signal()).confirm()).toMatchObject({
        data: approval,
      });
      slow.resolve();
      expect(await abandoned).toMatchObject({ notDispatched: true });
      expect(postCalls(adapter)).toHaveLength(1);
    },
  );

  it.each(["security roundtrip", "assignment refresh"])(
    "keeps a dispatched action locked through %s and publishes settlement to the authorized scope",
    async (change) => {
      const late = deferred();
      const entered = deferred();
      let posts = 0;
      const { session, adapter } = await auth((config) => {
        if (config.url === assignedPath) return response({ branches });
        if (config.method === "get") return response(closureRequest);
        if (++posts !== 1) return response(approval);
        entered.resolve();
        return late.promise;
      });
      const original = openClosure(session);
      await assign(session, original);
      const inFlight = original.review(intent, signal()).confirm();
      await entered.promise;
      let active = original;
      if (change === "security roundtrip") {
        original.close();
        expect(original.actions(ui(north, detailPath))).toEqual([]);
        active = openClosure(session);
      }
      await assign(session, active);
      const updates = vi.fn();
      const unsubscribe = active.subscribe(updates);
      expect(active.actions(ui(north, detailPath))).toMatchObject([
        { pending: "working" },
      ]);
      expect(active.review(intent, signal())).toBeNull();
      expect(await active.recover(section, closureRef, signal())).toMatchObject(
        { notDispatched: true },
      );
      late.resolve(response(approval));
      expect(await inFlight).toMatchObject({
        error: { code: "CANCELLED" },
        notDispatched: false,
      });
      expect(updates).toHaveBeenCalled();
      expect(active.actions(ui(north, detailPath))).toMatchObject([
        { pending: "unknown" },
      ]);
      expect(await active.recover(section, closureRef, signal())).toMatchObject(
        { data: approval },
      );
      expect(postCalls(adapter).map(writeShape)).toEqual([
        writeShape(postCalls(adapter)[0]),
        writeShape(postCalls(adapter)[0]),
      ]);
      expect(active.actions(ui(north, detailPath))).toMatchObject([
        { receipt: { status: "APPROVED" } },
      ]);
      expect(await active.recover(section, closureRef, signal())).toMatchObject(
        { notDispatched: true },
      );
      unsubscribe();
    },
  );

  it("hides the journal during assignment denial and unavailability, then recovers after reassignment", async () => {
    let assignments = response({ branches });
    let detail = response(closureRequest);
    let writes = 0;
    const { session, adapter } = await auth((config) => {
      if (config.url === assignedPath) return assignments;
      if (config.method === "get") return detail;
      return ++writes === 1 ? response({}, 503) : response(approval);
    });
    const handle = openClosure(session);
    const route = ui(north, detailPath);
    await assign(session, handle);
    await handle.review(intent, signal()).confirm();
    assignments = response({ branches: [branches[1]] });
    detail = response({ code: "ACCESS_DENIED" }, 403);
    await query(session, handle, detailPath);
    await vi.waitFor(() => expect(handle.snapshot().status).toBe("denied"));
    expect(handle.actions(route)).toEqual([]);
    expect(await handle.recover(section, closureRef, signal())).toMatchObject({
      notDispatched: true,
    });
    assignments = response({}, 503);
    await assign(session, handle);
    expect(handle.snapshot().status).toBe("unavailable");
    expect(handle.actions(route)).toEqual([]);
    expect(handle.review(intent, signal())).toBeNull();
    assignments = response({ branches });
    detail = response(closureRequest);
    await assign(session, handle);
    expect(handle.actions(route)).toMatchObject([{ pending: "unknown" }]);
    expect(handle.review(intent, signal())).toBeNull();
    expect(await handle.recover(section, closureRef, signal())).toMatchObject({
      data: approval,
    });
    expect(postCalls(adapter).map(writeShape)).toEqual([
      writeShape(postCalls(adapter)[0]),
      writeShape(postCalls(adapter)[0]),
    ]);
  });

  it.each(["logout", "cross-tab reset", "invalid session"])(
    "erases the old generation after %s even if a late write settles after signing back in",
    async (reason) => {
      const late = deferred();
      const entered = deferred();
      const nextEntered = deferred();
      const nextResponse = deferred();
      let deniedRead = false;
      let writes = 0;
      const { session, tabs, signIn, adapter } = await auth((config) => {
        if (config.url === assignedPath) return response({ branches });
        if (config.method === "get")
          return deniedRead
            ? response({ code: "AUTHENTICATION_REQUIRED" }, 401)
            : response(closureRequest);
        if (++writes > 1) {
          nextEntered.resolve();
          return nextResponse.promise;
        }
        entered.resolve();
        return late.promise;
      });
      const old = openClosure(session);
      await assign(session, old);
      const inFlight = old.review(intent, signal()).confirm();
      await entered.promise;
      if (reason === "cross-tab reset") tabs.invalidate(true);
      else if (reason === "logout") await session.signOut();
      else {
        deniedRead = true;
        await query(session, old, detailPath);
        deniedRead = false;
      }
      expect(old.actions(ui(north, detailPath))).toEqual([]);
      expect(await signIn(admin)).toBe(true);
      expect(openClosure(session)).toBeNull();
      expect(await signIn({ ...manager, userId: employeeRef })).toBe(true);
      const otherIdentity = openClosure(session);
      await assign(session, otherIdentity);
      expect(otherIdentity.actions(ui(north, detailPath))).toEqual([]);
      expect(await signIn(manager)).toBe(true);
      const fresh = openClosure(session);
      await assign(session, fresh);
      expect(fresh.actions(ui(north, detailPath))).toEqual([]);
      expect(await fresh.recover(section, closureRef, signal())).toMatchObject({
        notDispatched: true,
      });
      const nextWrite = fresh.review(intent, signal()).confirm();
      await nextEntered.promise;
      late.resolve(response(approval));
      expect(await inFlight).toMatchObject({
        error: { code: "CANCELLED" },
        notDispatched: false,
      });
      expect(fresh.actions(ui(north, detailPath))).toMatchObject([
        { pending: "working" },
      ]);
      nextResponse.resolve(response(approval));
      expect(await nextWrite).toMatchObject({ data: approval });
      const [oldWrite, newWrite] = postCalls(adapter);
      expect(newWrite.headers.get("Idempotency-Key")).not.toBe(
        oldWrite.headers.get("Idempotency-Key"),
      );
    },
  );

  it("retains the original dispatch age through renewal and never opens a new write after expiration", async () => {
    let current = 1000;
    const clock = vi
      .spyOn(performance, "now")
      .mockImplementation(() => current);
    try {
      let expireBearer = false;
      const { session, adapter } = await auth((config) => {
        if (config.url === assignedPath) return response({ branches });
        if (config.method !== "get") return response({}, 503);
        if (expireBearer)
          return response({ code: "AUTHENTICATION_REQUIRED" }, 401, {
            "www-authenticate": 'Bearer error="invalid_token"',
          });
        return response(closureRequest);
      });
      const first = openClosure(session);
      await assign(session, first);
      await first.review(intent, signal()).confirm();
      const deadline = 1000 + 86400000;
      current = deadline - 1;
      expireBearer = true;
      await query(session, first, detailPath);
      const next = openClosure(session);
      await assign(session, next);
      expect(next.actions(ui(north, detailPath))).toMatchObject([
        { pending: "unknown", expiresAt: deadline },
      ]);
      current = deadline;
      expect(await next.recover(section, closureRef, signal())).toMatchObject({
        unknown: true,
        error: { code: "RECOVERY_EXPIRED" },
      });
      expect(next.review(intent, signal())).toBeNull();
      expect(postCalls(adapter)).toHaveLength(1);
    } finally {
      clock.mockRestore();
    }
  });

  it("keeps an expired pending review locked without replaying it", async () => {
    let expired = false;
    const { session, adapter } = await auth((config) => {
      if (config.url === assignedPath) return response({ branches });
      if (config.method === "get")
        return response(
          closureRequest,
          200,
          expired
            ? { date: new Date(closureRequest.validTill).toUTCString() }
            : {},
        );
      return response({}, 503);
    });
    const handle = openClosure(session);
    await assign(session, handle);
    expect(await handle.review(intent, signal()).confirm()).toMatchObject({
      unknown: true,
    });
    expired = true;
    expect(await handle.recover(section, closureRef, signal())).toMatchObject({
      notDispatched: true,
    });
    expect(handle.actions(ui(north, detailPath))).toMatchObject([
      { pending: "unknown" },
    ]);
    expect(handle.review(intent, signal())).toBeNull();
    expect(postCalls(adapter)).toHaveLength(1);
  });

  it("preserves the uncertain key after a network failure and recovery conflict", async () => {
    let writes = 0;
    const { session, adapter } = await auth((config) => {
      if (config.url === assignedPath) return response({ branches });
      if (config.method === "get")
        return response(writes > 1 ? approval : closureRequest);
      if (++writes === 1) throw new Error("Connection interrupted");
      return response({ code: "REQUEST_ALREADY_RESOLVED" }, 409);
    });
    const first = openClosure(session);
    await assign(session, first);
    expect(await first.review(intent, signal()).confirm()).toMatchObject({
      unknown: true,
      error: { code: "NETWORK" },
    });
    const next = openClosure(session);
    await assign(session, next);
    expect(await next.recover(section, closureRef, signal())).toMatchObject({
      unknown: true,
      error: { status: 409 },
    });
    expect((await query(session, next, detailPath)).data.status).toBe(
      "APPROVED",
    );
    expect(next.actions(ui(north, detailPath))).toMatchObject([
      { pending: "unknown" },
    ]);
    expect(next.review(intent, signal())).toBeNull();
    expect(postCalls(adapter).map(writeShape)).toEqual([
      writeShape(postCalls(adapter)[0]),
      writeShape(postCalls(adapter)[0]),
    ]);
  });

  it("keeps the same key when recovery receives an invalid bearer and requires a fresh explicit confirmation", async () => {
    let count = 0;
    const { session, store, adapter } = await auth((config) => {
      if (config.url === assignedPath) return response({ branches });
      if (config.method === "get") return response(closureRequest);
      count += 1;
      if (count === 1) return response({}, 503);
      if (count === 2)
        return response({ code: "AUTHENTICATION_REQUIRED" }, 401, {
          "www-authenticate": 'Bearer error="invalid_token"',
        });
      return response(approval);
    });
    const first = openClosure(session);
    await assign(session, first);
    await first.review(intent, signal()).confirm();
    await first.recover(section, closureRef, signal());
    expect(store.getState().auth.revision).toBe(2);
    expect(postCalls(adapter)).toHaveLength(2);
    expect(first.actions(ui(north, detailPath))).toEqual([]);
    const current = openClosure(session);
    await assign(session, current);
    expect(current.actions(ui(north, detailPath))).toMatchObject([
      { pending: "unknown" },
    ]);
    expect(await current.recover(section, closureRef, signal())).toMatchObject({
      data: approval,
    });
    const writes = postCalls(adapter);
    expect(writes.map(writeShape)).toEqual(
      Array(3).fill(writeShape(writes[0])),
    );
    expect(writes.map(({ headers }) => headers.get("Authorization"))).toEqual([
      "Bearer manager-token-1",
      "Bearer manager-token-1",
      "Bearer manager-token-2",
    ]);
  });

  it("keeps account controls locked for the original customer route and freezes the suspension payload", async () => {
    let account = activeAccount;
    let runs = 0;
    const { session, adapter } = await auth((config) => {
      if (config.url === assignedPath) return response({ branches });
      if (config.method === "get") return response({ accounts: [account] });
      if (++runs === 1) {
        account = { ...account, status: "SUSPENDED" };
        return response({}, 503);
      }
      return response({
        accountId: accountRef,
        status: "SUSPENDED",
        suspendedUntil: "2090-01-01T00:00:00Z",
      });
    });
    const target = ui(north, "customers/" + customerRef);
    const record = {
      section: "accounts",
      id: accountRef,
      customerId: customerRef,
      proposal: activeAccount,
      operation: "suspension",
      body: { duration: { unit: "DAYS", value: 2 }, reason: "Reviewed" },
    };
    const original = session.manager.open(north, () => target);
    await assign(session, original);
    const attempt = original.review(record, signal());
    record.body.duration.value = 14;
    record.body.reason = "Later draft";
    expect(await attempt.confirm()).toMatchObject({ unknown: true });
    const wrongTarget = ui(north, "customers/" + employeeRef);
    const wrong = session.manager.open(north, () => wrongTarget);
    await assign(session, wrong);
    expect(wrong.actions(wrongTarget)).toEqual([]);
    expect(
      await wrong.recover("accounts", accountRef, signal(), employeeRef),
    ).toMatchObject({ notDispatched: true });
    const next = session.manager.open(north, () => target);
    await assign(session, next);
    expect(
      next.review(
        {
          ...record,
          proposal: account,
          operation: "reactivation",
          body: undefined,
        },
        signal(),
      ),
    ).toBeNull();
    expect(next.actions(target)).toMatchObject([
      { id: accountRef, pending: "unknown" },
    ]);
    expect(
      await next.recover("accounts", accountRef, signal(), customerRef),
    ).toMatchObject({ data: { status: "SUSPENDED" } });
    const writes = postCalls(adapter);
    expect(writes.map(writeShape)).toEqual([
      writeShape(writes[0]),
      writeShape(writes[0]),
    ]);
    expect(JSON.parse(writes[0].data)).toEqual({
      duration: { unit: "DAYS", value: 2 },
      reason: "Reviewed",
    });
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

  it.each([
    ["source denial", north, transferRequest, 403, "ACCESS_DENIED"],
    ["source general missing route", north, transferRequest, 404, "HTTP_404"],
    [
      "destination stage missing",
      south,
      {
        ...transferRequest,
        status: "PENDING_DESTINATION_BRANCH_APPROVAL",
        sourceApprovedAt: reviewedAt,
      },
      404,
      "BRANCH_TRANSFER_NOT_FOUND",
    ],
  ])(
    "blocks transfer recovery for %s",
    async (_meaning, branch, proposal, status, code) => {
      const section = "branch-transfer-requests";
      const target = ui(branch, section + "/" + transferRef);
      let route = target;
      let missing = false;
      const { session, adapter } = await auth((request) => {
        if (request.url === assignedPath) return response({ branches });
        if (request.method === "post") {
          missing = true;
          return response({}, 503);
        }
        return missing ? response({ code }, status) : response(proposal);
      });
      const handle = session.manager.open(branch, () => route);
      await assign(session, handle);
      expect(
        await handle
          .review(
            {
              section,
              id: transferRef,
              proposal,
              operation: "decision",
              body: { decision: "APPROVE" },
            },
            signal(),
          )
          .confirm(),
      ).toMatchObject({ unknown: true });
      route = ui(branch, section + "/" + profileRef);
      expect(
        (await query(session, handle, section + "/" + profileRef, branch)).error
          .status,
      ).toBe(status);
      expect(handle.actions(route)).toEqual([]);
      expect(
        await handle.recover(section, transferRef, signal()),
      ).toMatchObject({ notDispatched: true });
      route = target;
      expect(
        await handle.recover(section, transferRef, signal()),
      ).toMatchObject({ notDispatched: true });
      expect(
        adapter.mock.calls.filter(([request]) =>
          request.url.endsWith("/decision"),
        ),
      ).toHaveLength(1);
      if (status === 403) expect(handle.actions(target)).toEqual([]);
    },
  );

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
    expect(
      await handle.recover("accounts", accountRef, signal, customerRef),
    ).toMatchObject({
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
      const reopened = session.manager.open(branch, () =>
        ui(branch, section + "/" + id),
      );
      await assign(session, reopened);
      expect(
        reopened.review({ section, id, proposal, operation, body }, signal),
      ).toBeNull();
      expect(await reopened.recover(section, id, signal)).toMatchObject({
        data: receipt,
      });
    },
  );
});

describe("Manager product contracts", () => {
  const decode = (value) => readManagerJson(JSON.stringify(value));
  const approved = {
    decision: "APPROVE",
    approvedLimit: "7000.01",
    reason: "Within policy",
  };
  const decisions = [
    [loan, applicationId, loanReview(), { decision: "APPROVE" }, loanDisbursed],
    [
      loan,
      applicationId,
      loanReview(),
      {
        decision: "APPROVE_WITH_DIFFERENT_AMOUNT",
        approvedAmount: "600.00",
        reason: "Lower limit",
      },
      loanOffer,
    ],
    [
      loan,
      applicationId,
      loanReview(pending),
      { decision: "REJECT", reason: "Eligibility" },
      loanReview({
        ...pending,
        status: "REJECTED",
        cancellationAllowed: false,
        updatedAt: reviewedAt,
        review: { decision: "REJECT", reason: "Eligibility", reviewedAt },
      }),
    ],
    [
      card,
      profileRef,
      cardApplication,
      { decision: "APPROVE" },
      {
        ...cardApplication,
        status: "APPROVED",
        cardId: accountRef,
        approvedLimit: 50000,
        reviewedAt,
      },
    ],
    [
      card,
      profileRef,
      cardApplication,
      { decision: "REJECT" },
      { ...cardApplication, status: "REJECTED", reviewedAt },
    ],
    [
      credit,
      closureRef,
      creditLimit,
      approved,
      { ...creditLimit, ...limitApproval },
    ],
    [
      debit,
      closureRef,
      debitLimit,
      approved,
      {
        ...debitLimit,
        ...limitApproval,
        reviewedBy: employeeRef,
        reviewedBranchId: north,
      },
    ],
    [
      credit,
      closureRef,
      creditLimit,
      { decision: "REJECT" },
      { ...creditLimit, status: "REJECTED", reviewedAt },
    ],
    [
      debit,
      closureRef,
      debitLimit,
      { decision: "REJECT" },
      {
        ...debitLimit,
        status: "REJECTED",
        reviewedAt,
        reviewedBy: employeeRef,
        reviewedBranchId: north,
      },
    ],
    [
      funding,
      undefined,
      null,
      { requestedAmount: "100000.01", reason: "Lending" },
      fundingRequest,
    ],
  ];
  const route = (section, id) => section + (id ? "/" + id : "");
  const intent = (section, id, raw, body) => ({
    section,
    id,
    proposal: raw
      ? normalizeManagerRead({ section, branch: north, id }, decode(raw))
      : { available: true },
    body,
    operation: section === funding ? "create" : "decision",
  });
  const signal = () => new AbortController().signal;
  it.each(decisions)(
    "validates %s preflight, exact wire body and outcome",
    async (section, id, raw, body, receipt) => {
      const url = scoped(north, route(section, id));
      const { session, adapter } = await auth((config) => {
        if (config.url === assignedPath) return response({ branches });
        if (config.method === "get") {
          expect(config.url).toBe(url);
          if (!id)
            expect(config.params).toEqual({
              page: 0,
              pageSize: 1,
              status: "PENDING",
            });
          return response(raw ?? records([], 0, 1));
        }
        return response(receipt, id ? 200 : 201);
      });
      const handle = session.manager.open(north, () =>
        ui(north, route(section, id)),
      );
      await assign(session, handle);
      const review = handle.review(intent(section, id, raw, body), signal());
      const [first, second] = await Promise.all([
        review.confirm(),
        review.confirm(),
      ]);
      expect(first.data).toMatchObject({
        status: receipt.status ?? receipt.review.application.status,
      });
      expect(second.notDispatched).toBe(true);
      const writes = adapter.mock.calls
        .map(([config]) => config)
        .filter(
          (config) =>
            config.method === "post" && !config.url.endsWith("/refresh"),
        );
      expect(writes).toHaveLength(1);
      const [write] = writes;
      expect(write.url).toBe(url + (id ? "/decision" : ""));
      expect(write.headers.get("Idempotency-Key")).toMatch(/^[a-f0-9-]{36}$/);
      expect(write.headers.get("Authorization")).toBe("Bearer manager-token-1");
      expect(write.data).toBe(
        JSON.stringify(body).replace(/"([0-9]+\.\d+)"/, "$1"),
      );
      expect(
        handle.actions(ui(north, route(section, id)))[0].receipt.status,
      ).toBe(first.data.status);
    },
  );
  it.each(decisions.slice(0, 7))(
    "locks malformed %s responses and conflicts after ambiguity",
    async (section, id, raw, body, receipt) => {
      const writes = [];
      const { session } = await auth((config) => {
        if (config.url === assignedPath) return response({ branches });
        if (config.method === "get") return response(raw);
        writes.push([
          config.url,
          config.data,
          config.headers.get("Idempotency-Key"),
        ]);
        return writes.length === 1
          ? response({ ...receipt, untrusted: "secret" })
          : response({ code: "REQUEST_ALREADY_RESOLVED" }, 409);
      });
      const handle = session.manager.open(north, () =>
        ui(north, route(section, id)),
      );
      await assign(session, handle);
      const entry = intent(section, id, raw, body);
      expect(await handle.review(entry, signal()).confirm()).toMatchObject({
        unknown: true,
      });
      expect(
        handle.review(
          { ...entry, body: { decision: "REJECT", reason: "Changed" } },
          signal(),
        ),
      ).toBeNull();
      const retry = await handle.recover(section, id, signal());
      if (section === card) {
        expect(retry.notDispatched).toBe(true);
        expect(writes).toHaveLength(1);
      } else {
        expect(retry.unknown).toBe(true);
        expect(writes[1]).toEqual(writes[0]);
      }
      expect(handle.review(entry, signal())).toBeNull();
    },
  );
  it("checks frozen terms, requested and revised EMI, destination, expiry and offer history", () => {
    const spec = { section: loan, branch: north, id: applicationId };
    const proposal = intent(loan, applicationId, loanReview(), {
      decision: "APPROVE",
    }).proposal;
    const read = (raw) => normalizeManagerRead(spec, decode(raw));
    const offerBody = decisions[1][3];
    for (const bad of [
      {
        ...loanOffer,
        revisedPreview: { ...loanOffer.revisedPreview, regularEmi: 50.01 },
      },
      {
        ...loanOffer,
        requestedPreview: { ...loanOffer.requestedPreview, netProceeds: 1187 },
      },
      { ...loanOffer, review: { ...loanOffer.review, customerId: south } },
      {
        ...loanOffer,
        review: {
          ...loanOffer.review,
          application: { ...loanOffer.review.application, productVersion: 2 },
        },
      },
      {
        ...loanOffer,
        review: { ...loanOffer.review, destinationLastFour: "1111" },
      },
    ])
      expect(
        normalizeManagerReceipt(spec, decode(bad), proposal, offerBody),
      ).toBeNull();
    expect(
      productEligible(loan, read(loanReview(pending)), { decision: "APPROVE" }),
    ).toBe(false);
    expect(
      productEligible(loan, proposal, {
        decision: "APPROVE_WITH_DIFFERENT_AMOUNT",
        approvedAmount: "1200",
      }),
    ).toBe(false);
    expect(
      productEligible(loan, proposal, {
        decision: "APPROVE_WITH_DIFFERENT_AMOUNT",
        approvedAmount: "0.99",
      }),
    ).toBe(false);
    expect(
      productEligible(
        loan,
        read(loanReview(answered("ACCEPTED_AWAITING_FUNDS"))),
        { decision: "REJECT", reason: "Expired" },
      ),
    ).toBe(false);
    expect(
      readManagerJson(
        '{"annualInterestRate":1.2345e1,"approvedLimit":9.00719925474099301e15}',
      ),
    ).toEqual({
      annualInterestRate: "12.3450",
      approvedLimit: "9007199254740993.01",
    });
    expect(readManagerJson('{"processingFeeRate":0.00001}')).toBeUndefined();
  });
  it.each([
    [credit, creditLimit],
    [debit, debitLimit],
  ])("validates %s scope and limit bounds", (section, row) => {
    const spec = { section, branch: north, id: closureRef };
    const proposal = normalizeManagerRead(spec, decode(row));
    for (const approvedLimit of ["0", "5000.00", "8000.26", "5000.001", "1e4"])
      expect(
        productEligible(section, proposal, {
          decision: "APPROVE",
          approvedLimit,
        }),
      ).toBe(false);
    expect(
      productEligible(section, proposal, {
        decision: "REJECT",
        approvedLimit: "7000",
      }),
    ).toBe(false);
    for (const status of ["INVALIDATED", "EXPIRED"])
      expect(productEligible(section, { ...proposal, status }, approved)).toBe(
        false,
      );
    expect(
      normalizeManagerRead({ ...spec, branch: south }, decode(row)),
    ).toBeNull();
    expect(
      normalizeManagerReceipt(
        spec,
        decode({
          ...row,
          ...limitApproval,
          approvedLimit: 7000.02,
          ...(section === debit && {
            reviewedBy: employeeRef,
            reviewedBranchId: north,
          }),
        }),
        proposal,
        approved,
      ),
    ).toBeNull();
  });
  it("requires a definite retained shortfall before replacing a lost loan decision", async () => {
    let funds = 0;
    const writes = [];
    const { session } = await auth((config) => {
      if (config.url === assignedPath) return response({ branches });
      if (config.url.endsWith("/financial-position"))
        return response({ ...moneyPosition(), branchFunds: funds });
      if (config.method === "get") return response(loanReview());
      writes.push(config.headers.get("Idempotency-Key"));
      if (writes.length === 1) throw new Error("lost");
      return writes.length === 2
        ? response({ code: "INSUFFICIENT_BRANCH_FUNDS" }, 409)
        : response(loanDisbursed);
    });
    const target = ui(north, route(loan, applicationId));
    const handle = session.manager.open(north, () => target);
    await assign(session, handle);
    const entry = intent(loan, applicationId, loanReview(), {
      decision: "APPROVE",
    });
    expect(await handle.review(entry, signal()).confirm()).toMatchObject({
      unknown: true,
    });
    expect(
      handle.actions(target)[0].expiresAt - performance.now(),
    ).toBeGreaterThan(90 * 86400000);
    expect(await handle.recover(loan, applicationId, signal())).toMatchObject({
      error: { code: "INSUFFICIENT_BRANCH_FUNDS" },
    });
    expect(writes[0]).toBe(writes[1]);
    expect(await handle.review(entry, signal()).confirm()).toMatchObject({
      notDispatched: true,
    });
    expect(writes).toHaveLength(2);
    funds = 1200;
    expect((await handle.review(entry, signal()).confirm()).data.status).toBe(
      "DISBURSED",
    );
    expect(writes[2]).not.toBe(writes[1]);
  });
  it("locks funding per branch, replays through a pending row and permits a new request after resolution", async () => {
    const writes = [];
    let active = false;
    const { session } = await auth((config) => {
      if (config.url === assignedPath) return response({ branches });
      if (config.method === "get")
        return response(records(active ? [fundingRequest] : [], 0, 1));
      writes.push([
        config.url,
        config.data,
        config.headers.get("Idempotency-Key"),
      ]);
      active = true;
      return writes.length === 1
        ? response(fundingRequest, 200)
        : response(fundingRequest, 201);
    });
    const open = async (branch) => {
      const handle = session.manager.open(branch, () => ui(branch, funding));
      await assign(session, handle);
      return handle;
    };
    const entry = intent(funding, undefined, null, {
      requestedAmount: "100000.01",
      reason: "Lending",
    });
    const first = await open(north);
    expect(await first.review(entry, signal()).confirm()).toMatchObject({
      unknown: true,
    });
    expect(
      first.review({ ...entry, body: { requestedAmount: "200.00" } }, signal()),
    ).toBeNull();
    const other = await open(south);
    expect(other.actions(ui(south, funding))).toEqual([]);
    expect(other.review(entry, signal())).toBeTruthy();
    const again = await open(north);
    expect(
      (await again.recover(funding, undefined, signal())).data.requestId,
    ).toBe(transferRef);
    expect(writes[1]).toEqual(writes[0]);
    expect(await again.review(entry, signal()).confirm()).toMatchObject({
      notDispatched: true,
      error: { code: "BRANCH_FUNDING_PENDING" },
    });
    active = false;
    expect((await again.review(entry, signal()).confirm()).data.status).toBe(
      "PENDING",
    );
    expect(writes[2][2]).not.toBe(writes[1][2]);
  });
  it.each([
    [loan, loanReview()],
    [card, cardApplication],
    [debit, debitLimit],
    [credit, creditLimit],
    [funding, fundingApproved],
  ])("validates %s pages and filters", (section, row) => {
    const spec = { section, branch: north };
    const params = {
      page: 0,
      pageSize: 20,
      status: row.status ?? "PENDING_REVIEW",
      sort: "createdAt,asc",
    };
    const result = (items) =>
      section === loan
        ? { content: items, page: 0, pageSize: 20, hasNext: false }
        : records(items);
    expect(
      managerFilters(section, { ...params, page: pageLimit(section) }),
    ).toBe(true);
    expect(
      managerFilters(section, { ...params, page: pageLimit(section) + 1 }),
    ).toBe(false);
    expect(managerFilters(section, { ...params, pageSize: 101 })).toBe(false);
    expect(
      normalizeManagerRead(spec, decode(result([row])), params),
    ).toBeTruthy();
    expect(
      normalizeManagerRead(spec, decode(result([row, row])), params),
    ).toBeNull();
    expect(
      normalizeManagerRead(spec, decode(result([row])), {
        ...params,
        from: section === funding ? "2025-12-24" : "2090-01-01T00:00:00Z",
      }),
    ).toBeNull();
    expect(normalizeManagerRead(spec, decode(result([])), params)).toBeTruthy();
  });
  it("allows all seven work types only through canonical branch routes", () => {
    const rows = Object.entries(workSections)
      .map(([type, section]) => ({
        ...queueRows()[0],
        type,
        status:
          type === "BRANCH_TRANSFER"
            ? "PENDING_CURRENT_BRANCH_APPROVAL"
            : reviewPending(section),
        detailPath: scoped(north, section + "/" + closureRef),
      }))
      .sort((a, b) => a.type.localeCompare(b.type));
    const result = normalizeManagerRead(
      { section: "work-queue", branch: north },
      {
        ...records(rows),
        countsByType: Object.fromEntries(rows.map((row) => [row.type, 1])),
        totalPending: 7,
      },
    );
    for (const row of result.items) {
      expect(safeReturnPath(row.detail, "MANAGER")).toBe(row.detail);
      expect(safeReturnPath(row.detail, "CUSTOMER")).toBeNull();
      expect(safeReturnPath(row.detail, "ADMIN")).toBeNull();
    }
  });
  it("isolates notice capabilities and strips unsafe links across assignment loss", async () => {
    let assigned = branches;
    let link = ui(north, "funding-requests/" + transferRef);
    const { session } = await auth((config) => {
      if (config.url === assignedPath) return response({ branches: assigned });
      if (config.url.endsWith("unread-count")) return response({ count: 1 });
      if (config.url.endsWith("read-all")) return response({ updatedCount: 1 });
      const item = {
        ...notice,
        deepLink: link,
        read: config.method === "post",
      };
      return response(
        config.url.endsWith("/notifications") ? records([item]) : item,
      );
    });
    const handle = session.manager.open(
      undefined,
      () => "/manager/notifications",
    );
    await assign(session, handle);
    const read = (
      path,
      method = "GET",
      scope = handle.snapshot().noticeScope,
    ) => handle.notice({ path, method }, signal(), scope);
    const scope = handle.snapshot().noticeScope;
    expect((await read("/notifications")).data.items[0].to).toBe(link);
    expect((await read("/notifications/unread-count")).data.count).toBe(1);
    expect(
      (await read("/notifications/" + notice.id + "/read", "POST")).data.read,
    ).toBe(true);
    expect(
      (await read("/notifications/read-all", "POST")).data.updatedCount,
    ).toBe(1);
    expect((await read("/customers/me")).error.status).toBe(403);
    for (link of [
      "//foreign.test",
      "/manager/branch-funding-requests",
      "/manager/branches/%2e%2e/dashboard",
      "/customer/dashboard",
      "https://foreign.test/manager/dashboard",
    ]) {
      expect((await read("/notifications/" + notice.id)).data.to).toBeNull();
    }
    link = ui(north, "funding-requests/" + transferRef);
    assigned = [];
    await handle.revalidate();
    expect((await read("/notifications", "GET", scope)).error.status).toBe(403);
    expect((await read("/notifications")).data.items[0].to).toBeNull();
    expect(
      safeReturnPath("/manager/notifications/" + notice.id, "MANAGER"),
    ).toBe("/manager/notifications/" + notice.id);
  });
});

describe("Manager review boundaries", () => {
  const endpoint = "loan-applications/" + applicationId;
  const read = (value) =>
    normalizeManagerRead(
      { branch: north, section: loan, id: applicationId },
      readManagerJson(JSON.stringify(value)),
    );
  const proposal = read(loanReview());
  const entry = {
    operation: "decision",
    section: loan,
    id: applicationId,
    proposal,
    body: { decision: "APPROVE" },
  };
  const signal = () => new AbortController().signal;
  it.each([
    "expired",
    "changed",
    "cancelled",
    "wrong branch",
    "lost assignment",
  ])("prevents a stale %s loan decision", async (situation) => {
    let assigned = 0;
    const { session, adapter } = await auth((config) => {
      if (config.url === assignedPath) {
        assigned++;
        return response({
          branches:
            situation === "lost assignment" && assigned > 1 ? [] : branches,
        });
      }
      if (situation === "wrong branch")
        return response({ code: "LOAN_APPLICATION_NOT_FOUND" }, 404);
      if (situation === "cancelled")
        return response(
          loanReview({
            ...pending,
            status: "CANCELLED",
            cancellationAllowed: false,
          }),
        );
      if (situation === "changed")
        return response({
          ...loanReview(),
          review: { ...loanReview().review, currentTrustScore: 64 },
        });
      return response(loanReview(), 200, {
        date: new Date(proposal.validTill).toUTCString(),
      });
    });
    const handle = session.manager.open(north, () => ui(north, endpoint));
    await assign(session, handle);
    expect((await handle.review(entry, signal()).confirm()).notDispatched).toBe(
      true,
    );
    expect(
      adapter.mock.calls.some(([config]) => config.url.endsWith("/decision")),
    ).toBe(false);
  });
  it.each([
    ["card-limit-requests", creditLimit],
    ["debit-card-limit-requests", debitLimit],
    ["loan-applications", loanReview()],
    ["funding-requests", null],
  ])(
    "retains %s across renewal and rejects replay beyond the original dispatch window",
    async (section, row) => {
      const mono = vi.spyOn(performance, "now").mockReturnValue(1000);
      try {
        const id = row
          ? section === loan
            ? applicationId
            : closureRef
          : undefined;
        const path = ui(north, section + (id ? "/" + id : ""));
        const proposal = row
          ? normalizeManagerRead(
              { section, branch: north, id },
              readManagerJson(JSON.stringify(row)),
            )
          : { available: true };
        const intent = {
          section,
          id,
          proposal,
          operation: row ? "decision" : "create",
          body:
            section === loan
              ? entry.body
              : row
                ? { decision: "APPROVE", approvedLimit: "7000.01" }
                : { requestedAmount: "100000.01" },
        };
        const { session, adapter } = await auth((config) => {
          if (config.url === assignedPath) return response({ branches });
          if (config.method === "get")
            return response(row ?? records([], 0, 1));
          return response({}, 503);
        });
        const handle = session.manager.open(north, () => path);
        await assign(session, handle);
        expect(await handle.review(intent, signal()).confirm()).toMatchObject({
          unknown: true,
        });
        const expires = handle.actions(path)[0].expiresAt;
        expect(expires).toBe(1000 + (section === loan ? 91 : 1) * 86400000);
        handle.close();
        const reopened = session.manager.open(north, () => path);
        await assign(session, reopened);
        mono.mockReturnValue(expires);
        expect(await reopened.recover(section, id, signal())).toMatchObject({
          error: { code: "RECOVERY_EXPIRED" },
        });
        expect(reopened.review(intent, signal())).toBeNull();
        expect(
          adapter.mock.calls.filter(
            ([config]) =>
              config.url.endsWith(row ? "/decision" : "/funding-requests") &&
              config.method === "post",
          ),
        ).toHaveLength(1);
      } finally {
        mono.mockRestore();
      }
    },
  );
  it("blocks a late response after a branch transition and preserves the original resource lock", async () => {
    const sent = deferred(),
      late = deferred();
    const { session } = await auth((config) => {
      if (config.url === assignedPath) return response({ branches });
      if (config.method === "get") return response(loanReview());
      sent.resolve();
      return late.promise;
    });
    const path = ui(north, endpoint);
    const handle = session.manager.open(north, () => path);
    await assign(session, handle);
    const result = handle.review(entry, signal()).confirm();
    await sent.promise;
    const other = session.manager.open(south, () => ui(south, endpoint));
    await assign(session, other);
    late.resolve(response(loanDisbursed));
    expect(await result).toMatchObject({ notDispatched: false });
    expect(other.actions(ui(south, endpoint))).toEqual([]);
    const reopened = session.manager.open(north, () => path);
    await assign(session, reopened);
    expect(reopened.actions(path)).toMatchObject([{ pending: "unknown" }]);
    expect(reopened.review(entry, signal())).toBeNull();
  });
  it.each([
    [422, "BRANCH_FUNDING_AMOUNT_OUT_OF_RANGE"],
    [409, "BRANCH_FUNDING_PENDING"],
    [409, "IDEMPOTENCY_CONFLICT"],
  ])("handles funding %s %s", async (status, code) => {
    const { session } = await auth((config) => {
      if (config.url === assignedPath) return response({ branches });
      if (config.method === "get") return response(records([], 0, 1));
      return response({ code, message: "private" }, status);
    });
    const handle = session.manager.open(north, () => ui(north, funding));
    await assign(session, handle);
    const intent = {
      section: funding,
      operation: "create",
      proposal: { available: true },
      body: { requestedAmount: "100000.01" },
    };
    const result = await handle.review(intent, signal()).confirm();
    expect(result.error.code).toBe(code);
    expect(result.error.message).not.toBe("private");
    expect(handle.review(intent, signal()) === null).toBe(
      code === "IDEMPOTENCY_CONFLICT",
    );
  });
  it("rejects unpermitted employee notifications and hidden personal endpoints", async () => {
    const adapter = vi.fn();
    const raw = createTransport(axios.create({ adapter }));
    expect(
      await raw({ path: "/notifications" }, "token", "MANAGER"),
    ).toMatchObject({ notDispatched: true });
    await expect(
      raw({ path: "/customers/me" }, "token", "MANAGER"),
    ).rejects.toThrow();
    await expect(
      raw({ path: "/notifications" }, "token", "ADMIN"),
    ).rejects.toThrow();
    expect(adapter).not.toHaveBeenCalled();
  });
  it("ignores an expired notification and refuses a false read confirmation", async () => {
    const { session } = await auth((config) =>
      config.url === assignedPath
        ? response({ branches })
        : response(notice, 200, {
            date: new Date(notice.validUntil).toUTCString(),
          }),
    );
    const handle = session.manager.open(
      undefined,
      () => "/manager/notifications",
    );
    await assign(session, handle);
    const path = "/notifications/" + notice.id;
    for (const args of [{ path }, { path: path + "/read", method: "POST" }]) {
      expect(
        (await handle.notice(args, signal(), handle.snapshot().noticeScope))
          .error.code,
      ).toBe("INVALID_RESPONSE");
    }
  });
});
