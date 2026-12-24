import { describe, expect, it, vi } from "vitest";
import { createBankStore } from "@/app/store";
import { bankApi } from "@/shared/http/api";
import { apiError } from "@/shared/http/errors";
import { access, admin, customer, deferred, memoryTabs } from "./fixtures";

const expired = { error: apiError(401), invalidBearer: true };
const json = (data, status = 200) => ({ status, data });
const fail = (status, code, retryAt = 0) => ({
  error: apiError(status, { code }),
  retryAt,
});
const read = { path: "/test-resource", protected: true, replay: "safe-read" };

const testApi = bankApi.injectEndpoints({
  endpoints: (builder) => ({
    testResource: builder.query({ query: () => read }),
  }),
});

function testStore(handler, options = {}) {
  let rotations = 0;
  const request = vi.fn(async (args, token) => {
    const custom = await handler?.(args, token);
    if (custom) return custom;
    if (args.path.endsWith("/refresh"))
      return json(access(`candidate-${++rotations}`));
    if (args.path === "/auth/me") return json(customer);
    if (args.path.endsWith("/logout")) return json(null, 204);
    return json({ safe: "synthetic" });
  });
  const tabs = options.tabs ?? memoryTabs();
  const { store, session } = createBankStore({
    request,
    tabs,
    now: options.now,
  });
  return { auth: () => store.getState().auth, session, tabs, store, request };
}

describe("session coordination", () => {
  it("starts one restore, verifies before publication and never probes the other audience", async () => {
    const verification = deferred();
    const { auth, session, request } = testStore(({ path }) =>
      path === "/auth/me" ? verification.promise : undefined,
    );
    expect(auth()).toEqual({ status: "unresolved" });
    expect(request).not.toHaveBeenCalled();
    const restore = session.restore("customer");
    expect(session.restore("customer")).toBe(restore);
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    expect(auth()).toEqual({ status: "pending", audience: "customer" });
    expect(
      request.mock.calls.map(([args, token]) => [args.path, token]),
    ).toEqual([
      ["/auth/refresh", undefined],
      ["/auth/me", "candidate-1"],
    ]);
    verification.resolve(json(customer));
    await restore;
    expect(auth()).toMatchObject({
      status: "verified",
      revision: 1,
      identity: customer,
      accessToken: "candidate-1",
    });
  });

  it.each([
    [fail(401, "INVALID_REFRESH_TOKEN"), "signed-out"],
    [fail(403, "ACCESS_DENIED"), "forbidden"],
    [fail(503, "SESSION_UNAVAILABLE"), "unavailable"],
    [fail("NETWORK"), "unavailable"],
    [json({ invalid: true }), "unavailable"],
  ])(
    "classifies definitive and uncertain refresh responses",
    async (response, status) => {
      const { auth, session, request } = testStore(() => response);
      await session.restore("employee");
      expect(auth().status).toBe(status);
      expect(auth().accessToken).toBeUndefined();
      await session.restore("employee");
      expect(request).toHaveBeenCalledTimes(1);
      expect(request.mock.calls[0][0].path).toBe("/auth/employee/refresh");
    },
  );

  it("rejects unknown or ineligible identities, unexpected fields and mismatched audiences", async () => {
    for (const identity of [
      { ...customer, role: "OTHER" },
      { ...customer, status: "SUSPENDED" },
      { ...customer, userId: "bad" },
      { ...customer, secret: "discard" },
      admin,
    ]) {
      const { auth, session } = testStore(
        ({ path }) => path === "/auth/me" && json(identity),
      );
      await session.restore("customer");
      expect(auth().status).toBe("signed-out");
      expect(auth().accessToken).toBeUndefined();
    }
  });

  it("shares one rotation across concurrent reads and reuses the newer verified revision for a delayed 401", async () => {
    const late = deferred();
    const verification = deferred();
    let reads = 0;
    const { auth, session, request } = testStore(({ path }, token) => {
      if (path === "/auth/me" && token === "candidate-2")
        return verification.promise;
      if (path === read.path && token === "candidate-1") {
        reads += 1;
        return reads === 3 ? late.promise : expired;
      }
      if (path === read.path && token === "candidate-2")
        return json({ tokenRevision: 2 });
    });
    await session.restore("customer");
    const tasks = [1, 2, 3].map(() => session.authorizedRequest(read));
    await vi.waitFor(() =>
      expect(
        request.mock.calls.filter(([{ path }]) => path === "/auth/me"),
      ).toHaveLength(2),
    );
    expect(auth().revision).toBe(1);
    expect(
      request.mock.calls.filter(([, token]) => token === "candidate-2"),
    ).toHaveLength(1);
    verification.resolve(json(customer));
    await Promise.all(tasks.slice(0, 2));
    late.resolve(expired);
    expect((await Promise.all(tasks)).map(({ data }) => data)).toEqual(
      Array(3).fill({ tokenRevision: 2 }),
    );
    expect(
      request.mock.calls.filter(([{ path }]) => path === "/auth/refresh"),
    ).toHaveLength(2);
    expect(
      request.mock.calls.filter(([{ path }]) => path === read.path),
    ).toHaveLength(6);
  });

  it("replays at most once and keeps writes, feature-specific 401s, 403s and auth endpoints out of renewal", async () => {
    const { session, request } = testStore(({ path }) => {
      if (path === "/feature-error") return fail(401, "OTP_INVALID");
      if (path === "/forbidden") return fail(403, "ACCESS_DENIED");
      if (path === read.path || path === "/auth/challenges/fixture")
        return expired;
    });
    await session.restore("customer");
    await session.authorizedRequest({ ...read, method: "POST" });
    await session.authorizedRequest({ ...read, path: "/feature-error" });
    await session.authorizedRequest({ ...read, path: "/forbidden" });
    await session.authorizedRequest({
      ...read,
      path: "/auth/challenges/fixture",
    });
    expect(
      request.mock.calls.filter(([{ path }]) => path === "/auth/refresh"),
    ).toHaveLength(1);
    const result = await session.authorizedRequest(read);
    expect(result).toBe(expired);
    expect(
      request.mock.calls.filter(([{ path }]) => path === "/auth/refresh"),
    ).toHaveLength(2);
    expect(
      request.mock.calls.filter(
        ([{ path, method }]) => path === read.path && !method,
      ),
    ).toHaveLength(2);
  });

  it("does not let an aborted waiter cancel another caller’s renewal", async () => {
    const rotation = deferred();
    let attempts = 0;
    const { session, request } = testStore(({ path }, token) => {
      if (path.endsWith("/refresh") && ++attempts === 2)
        return rotation.promise;
      if (path === read.path && token === "candidate-1") return expired;
    });
    await session.restore("customer");
    const controller = new AbortController();
    const first = session.authorizedRequest(read, controller.signal);
    const second = session.authorizedRequest(read);
    await vi.waitFor(() => expect(attempts).toBe(2));
    controller.abort();
    expect((await first).error.status).toBe("CANCELLED");
    rotation.resolve(json(access("candidate-2")));
    expect((await second).status).toBe(200);
    expect(
      request.mock.calls.filter(
        ([{ path }, token]) => path === read.path && token === "candidate-2",
      ),
    ).toHaveLength(1);
  });

  it.each([customer, admin])(
    "drops the candidate and resets cached data when the verified identity changes",
    async (identity) => {
      const { auth, session, store, request } = testStore(({ path }, token) => {
        if (path === read.path && token === "candidate-1") return expired;
        if (path === "/auth/me" && token === "candidate-2")
          return json(identity);
        if (path === "/auth/me")
          return json({
            ...customer,
            userId: "44444444-4444-4444-8444-444444444444",
          });
      });
      await session.restore("customer");
      await store.dispatch(
        testApi.util.upsertQueryData("testResource", undefined, {
          private: "fixture",
        }),
      );
      expect(
        testApi.endpoints.testResource.select()(store.getState()).data,
      ).toEqual({ private: "fixture" });
      await session.authorizedRequest(read);
      expect(auth().status).toBe("signed-out");
      expect(
        testApi.endpoints.testResource.select()(store.getState()).data,
      ).toBeUndefined();
      expect(
        request.mock.calls.some(
          ([{ path }, token]) => path === read.path && token === "candidate-2",
        ),
      ).toBe(false);
    },
  );

  it("quarantines 429 and enforces server retry timing before a deliberate attempt", async () => {
    let now = Date.now();
    let tries = 0;
    const { auth, session, request } = testStore(
      ({ path }) => {
        if (path.endsWith("/refresh") && ++tries === 1)
          return fail(429, "RATE_LIMIT_EXCEEDED", now + 3000);
      },
      { now: () => now },
    );
    await session.restore("customer");
    expect(auth()).toMatchObject({
      status: "unavailable",
      retryAt: now + 3000,
      recoverable: true,
    });
    await session.retry();
    expect(request).toHaveBeenCalledTimes(1);
    now += 3000;
    await session.retry();
    expect(auth().status).toBe("verified");
  });

  it("blocks restoration immediately, waits behind a rotation, and retries an unconfirmed logout deliberately", async () => {
    const rotation = deferred();
    let rotations = 0;
    let logouts = 0;
    const { auth, session, tabs, request } = testStore(({ path }) => {
      if (path.endsWith("/refresh") && ++rotations === 2)
        return rotation.promise;
      if (path === read.path) return expired;
      if (path.endsWith("/logout") && ++logouts === 1)
        return fail(503, "SESSION_UNAVAILABLE");
    });
    await session.restore("customer");
    const readTask = session.authorizedRequest(read);
    await vi.waitFor(() => expect(rotations).toBe(2));
    const logout = session.signOut();
    expect(auth()).toMatchObject({ status: "signed-out", logout: "pending" });
    expect(tabs.read().blocked).toBe(true);
    expect(logouts).toBe(0);
    rotation.resolve(json(access("late-rotation")));
    await logout;
    expect((await readTask).error.status).toBe("CANCELLED");
    expect(auth()).toMatchObject({
      status: "signed-out",
      logout: "unconfirmed",
    });
    expect(
      request.mock.calls.some(([, token]) => token === "late-rotation"),
    ).toBe(false);
    await session.retrySignOut();
    expect(auth()).toMatchObject({ status: "signed-out", logout: "confirmed" });
    expect(tabs.read().blocked).toBe(true);
    await session.acceptSignIn("customer", async () =>
      access("deliberate-signin"),
    );
    expect(tabs.read().blocked).toBe(false);
    expect(auth()).toMatchObject({
      status: "verified",
      accessToken: "deliberate-signin",
    });
  });

  it("avoids unknown audience revocation and fails safely without coordination", async () => {
    const tabs = memoryTabs();
    tabs.lock.mockResolvedValue(undefined);
    const { auth, session, request } = testStore(undefined, { tabs });
    await session.signOut();
    await session.restore("unknown");
    expect(auth().status).toBe("unresolved");
    await session.restore("employee");
    expect(auth().status).toBe("unavailable");
    expect(request).not.toHaveBeenCalled();
  });

  it("cancels private requests and drops an ignored late response after external invalidation", async () => {
    const late = deferred();
    const { session, tabs, auth, request } = testStore(
      ({ path }) => path === read.path && late.promise,
    );
    await session.restore("customer");
    const readTask = session.authorizedRequest(read);
    expect(request.mock.lastCall[0].signal.aborted).toBe(false);
    tabs.invalidate(true);
    expect(auth().status).toBe("signed-out");
    expect(request.mock.lastCall[0].signal.aborted).toBe(true);
    late.resolve(json({ private: "value" }));
    expect((await readTask).error.status).toBe("CANCELLED");
  });
});
