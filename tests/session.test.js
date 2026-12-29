import { describe, expect, it, vi } from "vitest";
import { createBankStore } from "@/app/store";
import { bankApi, bankBaseQuery } from "@/shared/http/api";
import { apiError } from "@/shared/http/errors";
import { access, admin, customer, deferred, memoryTabs } from "./fixtures";

const expired = { error: apiError(401), invalidBearer: true };
const json = (data, status = 200) => ({ status, data });
const handoff = (token, { userId, role } = customer) =>
  json({
    ...access(token),
    status: "AUTHENTICATED",
    user: { userId, role },
  });
const fail = (status, code, retryAt = 0) => ({
  error: apiError(status, { code }),
  retryAt,
});
const read = { path: "/test-resource", protected: true, replay: "safe-read" };

const profile = { ...read, path: "/customers/me" };
const rejectedIdentity = fail(401, "AUTHENTICATION_FAILED");

const testApi = bankApi.injectEndpoints({
  endpoints: (builder) => ({
    testResource: builder.query({ query: () => read }),
    testSibling: builder.query({
      query: () => ({ ...read, path: "/test-sibling" }),
    }),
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
    const exchange = vi.fn();
    expect(await session.acceptSignIn("customer", exchange)).toBe(false);
    expect(exchange).not.toHaveBeenCalled();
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
    await session.retrySignOut(auth().logoutMarker);
    expect(auth()).toMatchObject({ status: "signed-out", logout: "confirmed" });
    expect(tabs.read().blocked).toBe(true);
    await session.acceptSignIn("customer", async () =>
      handoff("deliberate-signin"),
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

describe("replacing an unconfirmed logout with deliberate sign-in", () => {
  it.each([
    ["customer", customer, "/auth/refresh"],
    ["employee", admin, "/auth/employee/refresh"],
  ])(
    "rotates a verified %s replacement without retrying the old logout",
    async (audience, identity, refreshPath) => {
      const employeeRead = { path: "/notifications/unread-count" };
      const readPath = audience === "employee" ? employeeRead.path : read.path;
      const exchange = deferred();
      const exchangeStarted = deferred();
      const { auth, session, tabs, request } = testStore(({ path }, token) => {
        if (path.endsWith("/logout")) return fail(503, "SESSION_UNAVAILABLE");
        if (path === "/auth/me" && token !== "candidate-1")
          return json(identity);
        if (path === readPath && token === "replacement-bearer") return expired;
        if (path === employeeRead.path) return json({ count: 0 });
      });
      await session.restore("customer");
      await session.signOut();
      expect(auth()).toMatchObject({
        status: "signed-out",
        logout: "unconfirmed",
      });
      const logoutMarker = auth().logoutMarker;
      const retryOldLogout = () => session.retrySignOut(logoutMarker);
      const signIn = session.acceptSignIn(audience, () => {
        exchangeStarted.resolve();
        return exchange.promise;
      });
      await exchangeStarted.promise;
      expect(tabs.read().blocked).toBe(true);
      expect(auth()).toEqual({ status: "pending", audience });
      if (audience === "employee") expect(retryOldLogout()).toBeUndefined();
      exchange.resolve(handoff("replacement-bearer", identity));
      expect(await signIn).toBe(true);
      if (audience === "employee") {
        const open = () => session.admin.open("/admin/dashboard", () => true);
        expect(await open().read(employeeRead)).toHaveProperty(
          "notDispatched",
          true,
        );
        expect(await open().read(employeeRead)).toEqual({ data: { count: 0 } });
      } else {
        expect(await session.authorizedRequest(read)).toEqual(
          json({ safe: "synthetic" }),
        );
      }
      expect(retryOldLogout()).toBeUndefined();
      expect(auth()).toMatchObject({
        status: "verified",
        audience,
        identity,
        accessToken: "candidate-2",
        revision: 3,
      });
      expect(tabs.read().blocked).toBe(false);
      expect(
        request.mock.calls.map(([{ path, method = "GET" }, token]) => [
          path,
          method,
          token,
        ]),
      ).toEqual([
        ["/auth/refresh", "POST", undefined],
        ["/auth/me", "GET", "candidate-1"],
        ["/auth/logout", "POST", undefined],
        ["/auth/me", "GET", "replacement-bearer"],
        [readPath, "GET", "replacement-bearer"],
        [refreshPath, "POST", undefined],
        ["/auth/me", "GET", "candidate-2"],
        [readPath, "GET", "candidate-2"],
      ]);

      await session.signOut();
      expect(auth()).toMatchObject({
        status: "signed-out",
        logout: "unconfirmed",
      });
      expect(auth().logoutMarker).not.toBe(logoutMarker);
      expect(retryOldLogout()).toBeUndefined();
      expect(request).toHaveBeenCalledTimes(9);
    },
  );

  it("keeps an unconfirmed notice while waiting for the lock and blocks restoration after a failed exchange", async () => {
    const releaseLock = deferred();
    const exchange = deferred();
    const exchangeStarted = deferred();
    const { auth, session, store, tabs, request } = testStore(
      ({ path }) => path === "/auth/logout" && fail(503, "SESSION_UNAVAILABLE"),
    );
    await session.restore("customer");
    await store.dispatch(
      testApi.util.upsertQueryData("testResource", undefined, {
        private: "old",
      }),
    );
    await session.signOut();
    const oldMarker = tabs.read();
    const authBeforeReplacement = auth();
    const retryOldLogout = () =>
      session.retrySignOut(authBeforeReplacement.logoutMarker);
    const holding = tabs.lock(() => releaseLock.promise);
    const signIn = session.acceptSignIn("employee", async () => {
      exchangeStarted.resolve();
      await exchange.promise;
      throw new Error("Synthetic exchange failure");
    });
    expect(auth()).toEqual(authBeforeReplacement);
    expect(auth()).toMatchObject({
      status: "signed-out",
      logout: "unconfirmed",
    });
    expect(tabs.read()).toEqual(oldMarker);
    releaseLock.resolve();
    await holding;
    await exchangeStarted.promise;
    expect(tabs.read()).toMatchObject({ blocked: true });
    expect(tabs.read().id).not.toBe(oldMarker.id);
    expect(retryOldLogout()).toBeUndefined();
    exchange.resolve();
    expect(await signIn).toBe(false);
    expect(retryOldLogout()).toBeUndefined();
    await session.restore("employee");
    expect(auth()).toMatchObject({
      status: "unavailable",
      audience: "employee",
      recoverable: false,
    });
    expect(auth().accessToken).toBeUndefined();
    expect(tabs.read().blocked).toBe(true);
    expect(
      testApi.endpoints.testResource.select()(store.getState()).data,
    ).toBeUndefined();
    expect(request.mock.calls.map(([{ path }]) => path)).toEqual([
      "/auth/refresh",
      "/auth/me",
      "/auth/logout",
    ]);
  });

  it("leaves another tab's sign-out marker intact if it changes during the exchange", async () => {
    const exchange = deferred();
    const started = deferred();
    const { auth, session, tabs, request } = testStore(
      ({ path }) => path === "/auth/logout" && fail(503, "SESSION_UNAVAILABLE"),
    );
    await session.restore("customer");
    await session.signOut();
    const signIn = session.acceptSignIn("customer", () => {
      started.resolve();
      return exchange.promise;
    });
    await started.promise;
    tabs.invalidate(true);
    const otherMarker = tabs.read();
    exchange.resolve(handoff("late-exchange"));
    expect(await signIn).toBe(false);
    expect(tabs.read()).toEqual(otherMarker);
    expect(auth()).toEqual({ status: "signed-out" });
    expect(request.mock.calls.map(([{ path }]) => path)).toEqual([
      "/auth/refresh",
      "/auth/me",
      "/auth/logout",
    ]);
  });
});

describe("definitive rejection of a verified customer identity", () => {
  it.each([false, true])(
    "clears the session and cache on a current denial (after replay: %s)",
    async (replay) => {
      const sibling = deferred();
      const siblingStarted = deferred();
      const tabs = memoryTabs();
      let block = null;
      tabs.rememberRestorationBlock = (value) => {
        block = value;
      };
      tabs.restorationBlock = () => block;
      const { auth, session, store, request } = testStore(
        ({ path, signal }, token) => {
          if (path === "/test-sibling") {
            siblingStarted.resolve(signal);
            return sibling.promise;
          }
          if (path === profile.path)
            return replay && token === "candidate-1"
              ? expired
              : rejectedIdentity;
        },
        { tabs },
      );
      await session.restore("customer");
      await store.dispatch(
        testApi.util.upsertQueryData("testResource", undefined, {
          private: "fixture",
        }),
      );
      expect(
        testApi.endpoints.testResource.select()(store.getState()).data,
      ).toEqual({ private: "fixture" });
      const pending = store.dispatch(
        testApi.endpoints.testSibling.initiate(undefined, { subscribe: false }),
      );
      const siblingSignal = await siblingStarted.promise;
      expect(siblingSignal.aborted).toBe(false);
      expect(await session.authorizedRequest(profile)).toEqual(
        rejectedIdentity,
      );
      expect(auth()).toEqual({
        status: "signed-out",
        audience: "customer",
        reauthenticate: true,
      });
      expect(block).toBe("blocked");
      expect(siblingSignal.aborted).toBe(true);
      expect(
        testApi.endpoints.testResource.select()(store.getState())
          .isUninitialized,
      ).toBe(true);
      sibling.resolve(json({ private: "ignored-late-response" }));
      await pending;
      expect(
        testApi.endpoints.testSibling.select()(store.getState())
          .isUninitialized,
      ).toBe(true);
      const reloaded = testStore(undefined, { tabs });
      await reloaded.session.restore("customer");
      expect(reloaded.auth()).toEqual({
        status: "signed-out",
        audience: "customer",
      });
      expect(reloaded.request).not.toHaveBeenCalled();
      expect(
        request.mock.calls.map(([{ path }, token]) => [path, token]),
      ).toEqual([
        ["/auth/refresh", undefined],
        ["/auth/me", "candidate-1"],
        ["/test-sibling", "candidate-1"],
        [profile.path, "candidate-1"],
        ...(replay
          ? [
              ["/auth/refresh", undefined],
              ["/auth/me", "candidate-2"],
              [profile.path, "candidate-2"],
            ]
          : []),
      ]);
    },
  );

  it.each([false, true])(
    "ignores denial for an older credential revision (from a replay: %s)",
    async (replay) => {
      const oldResponse = deferred();
      const oldStarted = deferred();
      const oldToken = replay ? "candidate-2" : "candidate-1";
      const { auth, session, store, request } = testStore(({ path }, token) => {
        if (path === profile.path) {
          if (replay && token === "candidate-1") return expired;
          oldStarted.resolve();
          return oldResponse.promise;
        }
        if (path === read.path && token === oldToken) return expired;
      });
      await session.restore("customer");
      const pending = session.authorizedRequest(profile);
      await oldStarted.promise;
      await session.authorizedRequest(read);
      await store.dispatch(
        testApi.util.upsertQueryData("testResource", undefined, {
          private: "current",
        }),
      );
      const revision = replay ? 3 : 2;
      expect(auth()).toMatchObject({ status: "verified", revision });
      oldResponse.resolve(rejectedIdentity);
      expect((await pending).error.status).toBe("CANCELLED");
      expect(auth()).toMatchObject({
        status: "verified",
        revision,
        accessToken: `candidate-${revision}`,
      });
      expect(
        testApi.endpoints.testResource.select()(store.getState()).data,
      ).toEqual({ private: "current" });
      expect(
        request.mock.calls.filter(([{ path }]) => path === "/auth/refresh"),
      ).toHaveLength(revision);
      expect(
        request.mock.calls.filter(([{ path }]) => path.endsWith("/logout")),
      ).toHaveLength(0);
    },
  );

  it("ignores a stale denial after sign-in verifies a different customer", async () => {
    const oldResponse = deferred();
    const replacement = {
      ...customer,
      userId: "44444444-4444-4444-8444-444444444444",
    };
    const { auth, session, store, request } = testStore(({ path }, token) => {
      if (path === profile.path) return oldResponse.promise;
      if (path === "/auth/me" && token === "new-customer")
        return json(replacement);
    });
    await session.restore("customer");
    const pending = session.authorizedRequest(profile);
    expect(
      await session.acceptSignIn("customer", async () =>
        handoff("new-customer", replacement),
      ),
    ).toBe(true);
    await store.dispatch(
      testApi.util.upsertQueryData("testResource", undefined, {
        private: "new",
      }),
    );
    oldResponse.resolve(rejectedIdentity);
    expect((await pending).error.status).toBe("CANCELLED");
    expect(auth()).toMatchObject({
      status: "verified",
      identity: replacement,
      accessToken: "new-customer",
    });
    expect(
      testApi.endpoints.testResource.select()(store.getState()).data,
    ).toEqual({ private: "new" });
    expect(
      request.mock.calls.map(([{ path }, token]) => [path, token]),
    ).toEqual([
      ["/auth/refresh", undefined],
      ["/auth/me", "candidate-1"],
      [profile.path, "candidate-1"],
      ["/auth/me", "new-customer"],
    ]);
  });

  it("rejects generic profile writes before dispatch without revoking the session", async () => {
    const { auth, session, request } = testStore(
      ({ path }) => path === profile.path && rejectedIdentity,
    );
    await session.restore("customer");
    expect(
      (await session.authorizedRequest({ ...profile, method: "POST" })).error
        .status,
    ).toBe(403);
    expect(
      (
        await session.authorizedRequest({
          ...read,
          path: "/auth/login",
          method: "POST",
        })
      ).error.status,
    ).toBe(403);
    expect(auth().status).toBe("verified");
    expect(request.mock.calls.map(([args]) => args.path)).toEqual([
      "/auth/refresh",
      "/auth/me",
    ]);
    session.dispose();
  });
  it.each([
    [read, rejectedIdentity],

    [profile, fail(401, "OTP_REQUIRED")],
    [profile, fail(403, "ACCESS_DENIED")],
  ])("keeps unrelated denials local to their request", async (args, denial) => {
    const { auth, session, store, request } = testStore(
      ({ path }) => path === args.path && denial,
    );
    await session.restore("customer");
    await store.dispatch(
      testApi.util.upsertQueryData("testResource", undefined, {
        private: "fixture",
      }),
    );
    expect(await session.authorizedRequest(args)).toEqual(denial);
    expect(auth()).toMatchObject({
      status: "verified",
      accessToken: "candidate-1",
      revision: 1,
    });
    expect(
      testApi.endpoints.testResource.select()(store.getState()).data,
    ).toEqual({ private: "fixture" });
    expect(request.mock.calls.map(([{ path }]) => path)).toEqual([
      "/auth/refresh",
      "/auth/me",
      args.path,
    ]);
  });
});

describe("protected closure cancellation", () => {
  const path = "/account-closure-requests/10000000-0000-4000-8000-000000000001";
  const args = { path, method: "DELETE" };
  const writeFor = { identity: customer, audience: "customer" };

  it("dispatches one verified bodyless DELETE and preserves the 204 through base query", async () => {
    const { store, session, request } = testStore(({ method }) =>
      method === "DELETE" ? json(null, 204) : undefined,
    );
    await session.restore("customer");
    const result = await store.dispatch((_dispatch, _getState, extra) =>
      bankBaseQuery({ ...args, writeFor }, { extra }),
    );
    expect(result).toMatchObject({ data: null, meta: { status: 204 } });
    expect(request.mock.lastCall).toEqual([
      { ...args, signal: expect.any(AbortSignal) },
      "candidate-1",
    ]);
  });

  it("rejects other DELETE paths, methods, body, query, headers and audiences before dispatch", async () => {
    const { session, request } = testStore();
    await session.restore("customer");
    for (const change of [
      { path: path + "/" },
      { path: path + "?x=1" },
      { path: path + "\n" },
      { path: path.replace("000001", "00000A") },
      { path: path.replace("000001", "1") },
      { path: "/accounts/10000000-0000-4000-8000-000000000001" },
      { path: "/auth/logout" },
      { method: "PATCH" },
      { method: "GET" },
      { body: null },
      { params: {} },
      { headers: { "Content-Type": "application/json" } },
    ])
      expect(
        await session.protectedWriteRequest(writeFor, { ...args, ...change }),
      ).toMatchObject({ notDispatched: true });
    expect(
      await session.protectedWriteRequest(
        { ...writeFor, audience: "employee" },
        args,
      ),
    ).toMatchObject({ notDispatched: true });
    expect(
      await session.protectedWriteRequest(
        { identity: admin, audience: "employee" },
        args,
      ),
    ).toMatchObject({ notDispatched: true });
    expect(
      await session.protectedWriteRequest(
        { ...writeFor, beforeDispatch: () => false },
        args,
      ),
    ).toMatchObject({ notDispatched: true });
    expect(
      await session.protectedWriteRequest(writeFor, {
        path: "/auth/logout",
        method: "POST",
      }),
    ).toMatchObject({ notDispatched: true });
    expect(request).toHaveBeenCalledTimes(2);
    await session.protectedWriteRequest(writeFor, {
      path: "/accounts",
      method: "POST",
      body: {},
    });
    expect(request.mock.lastCall[0]).toMatchObject({
      path: "/accounts",
      method: "POST",
      body: {},
    });
  });

  it("never replays an invalid bearer on the DELETE and invalidates the session", async () => {
    const { session, request, auth } = testStore(({ method }) =>
      method === "DELETE" ? expired : undefined,
    );
    await session.restore("customer");
    const signal = session.verifiedWorkSignal(customer);
    const result = await session.protectedWriteRequest(writeFor, args);
    expect(result.error.status).toBe("CANCELLED");
    expect(result).not.toHaveProperty("notDispatched");
    expect(signal.aborted).toBe(true);
    expect(auth().status).toBe("signed-out");
    expect(
      request.mock.calls.filter(([arg]) => arg.method === "DELETE"),
    ).toHaveLength(1);
    expect(
      request.mock.calls.filter(([arg]) => arg.path === "/auth/refresh"),
    ).toHaveLength(1);
  });
});
