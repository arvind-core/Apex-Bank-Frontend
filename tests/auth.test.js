import { describe, expect, it, vi } from "vitest";
import { createBankStore } from "@/app/store";
import { createAuthCommands } from "@/features/auth";
import { createCustomerAvatar } from "@/features/customer-profile";
import { createTransport } from "@/shared/http/client";
import { profilePhotoPath } from "@/shared/http/paths";
import { apiError } from "@/shared/http/errors";
import {
  access,
  admin,
  customer,
  manager,
  deferred,
  memoryTabs,
} from "./fixtures";

const id = "55555555-5555-4555-8555-555555555555";
const code = "001234";
const ok = (data, status = 200) => ({ status, data });
const error = (status, value) => ({ error: apiError(status, { code: value }) });
function passwordStage(
  audience,
  verified = false,
  status = verified ? 200 : 202,
) {
  const serverTime = "2026-12-15T09:00:00Z";
  const expiresAt = verified ? "2026-12-15T09:01:00Z" : "2026-12-15T09:05:00Z";
  return ok(
    {
      status: verified ? "VERIFIED" : "SECOND_FACTOR_REQUIRED",
      challengeId: id,
      serverTime,
      expiresAt,
      ...(verified
        ? {
            consumptionExpiresAt: expiresAt,
            ...(audience === "customer" && { purpose: "CHANGE_PASSWORD" }),
          }
        : { codeLength: 6, resendAvailableAt: serverTime }),
    },
    status,
  );
}
const handoff = ({ userId, role }) =>
  ok({ ...access(), status: "AUTHENTICATED", user: { userId, role } });

describe("authentication wire contracts", () => {
  it.each(["customer", "employee"])(
    "sends exact %s request bodies, endpoints and bearer placement",
    async (audience) => {
      const identity = audience === "employee" ? manager : customer;
      const root = audience === "employee" ? "/auth/employee" : "/auth";
      const request = vi.fn(async (args, token) => {
        if (args.path === "/auth/me") return ok(identity);
        if (args.path.endsWith("/verify-second-factor"))
          return handoff(identity);
        if (
          args.path.endsWith("/change-password") &&
          !args.body.verificationChallengeId
        )
          return passwordStage(audience);
        if (token && args.path.endsWith("/verify"))
          return passwordStage(audience, true);
        return ok(null, 204);
      });
      const tabs = memoryTabs();
      const { store, session } = createBankStore({ request, tabs });
      const commands = createAuthCommands(session.publicRequest, session);
      const values = {
        loginId: "CaseUser",
        password: " synthetic ",
        confirmation: "omit me",
      };
      const signal = new AbortController().signal;
      await commands.login(audience, values, signal);
      await commands.resend(audience, "login", id, signal);
      await commands.recover(audience, "id", "fake@example.test", signal);
      await commands.recover(audience, "reset", values.loginId, signal);
      await commands.resend(audience, "reset", id, signal);
      expect(await commands.signIn(audience, id, code, signal)).toBe(true);
      await commands.verify(audience, "reset", id, code, signal);
      await commands.reset(audience, id, values.password, signal);
      const passwords = {
        currentPassword: values.password,
        newPassword: "changed synthetic value",
        confirmation: "omit me",
      };
      await commands.change(audience, passwords, signal);
      await commands.verify(audience, "change", id, code, signal);
      await commands.finishChange(audience, passwords, id, signal);
      const { currentPassword, newPassword } = passwords;
      const bearer = access().accessToken;
      const shared = "/auth/challenges/" + id;
      expect(
        request.mock.calls.map(([{ path, method, body }, token]) => [
          path,
          method ?? "GET",
          body,
          token,
        ]),
      ).toEqual([
        [
          root + "/login",
          "POST",
          { loginId: values.loginId, password: values.password },
          undefined,
        ],
        [root + "/challenges/" + id + "/resend", "POST", undefined, undefined],
        [
          root + "/forgot-user-id",
          "POST",
          { email: "fake@example.test" },
          undefined,
        ],
        [
          root + "/forgot-password",
          "POST",
          { loginId: values.loginId },
          undefined,
        ],
        [
          audience === "employee"
            ? root + "/recovery/challenges/" + id + "/resend"
            : shared + "/resend",
          "POST",
          undefined,
          undefined,
        ],
        [
          root + "/verify-second-factor",
          "POST",
          { challengeId: id, code },
          undefined,
        ],
        ["/auth/me", "GET", undefined, bearer],
        [
          audience === "employee"
            ? root + "/recovery/verify"
            : shared + "/verify",
          "POST",
          audience === "employee" ? { challengeId: id, code } : { code },
          undefined,
        ],
        [
          root + "/reset-password",
          "POST",
          { challengeId: id, newPassword: values.password },
          undefined,
        ],
        [
          root + "/change-password",
          "POST",
          { currentPassword, newPassword },
          bearer,
        ],
        [
          audience === "employee"
            ? root + "/change-password/" + id + "/verify"
            : shared + "/verify",
          "POST",
          { code },
          bearer,
        ],
        [
          root + "/change-password",
          "POST",
          { currentPassword, newPassword, verificationChallengeId: id },
          bearer,
        ],
      ]);
      expect(store.getState().auth).toMatchObject({
        status: "signed-out",
        passwordChanged: true,
      });
      expect(tabs.read().blocked).toBe(true);
      for (const value of [
        code,
        currentPassword,
        newPassword,
        id,
        "omit me",
        bearer,
      ]) {
        expect(JSON.stringify(store.getState()).includes(value)).toBe(false);
      }
    },
  );

  it("rejects photo grants outside the exact same-origin path and processes only authenticated JPEGs", async () => {
    const path = "/customer-profile-photos/view/" + "a".repeat(43);
    for (const url of [
      "https://example.test/api/v1" + path,
      "/api/v1" + path + "?",
      "/api/v1" + path + "\n",
      "/api/v1" + path + "#x",
      "/api/v1/customer-profile-photos/view/../" + "a".repeat(43),
      "/api/v1" + path + "a",
      path,
    ])
      expect(profilePhotoPath(url)).toBeNull();
    expect(profilePhotoPath("/api/v1" + path)).toBe(path);
    const blob = new Blob(["synthetic bytes"], { type: "image/jpeg" });
    const instance = {
      request: vi.fn().mockResolvedValue({
        status: 200,
        data: blob,
        headers: { "content-type": "image/jpeg" },
      }),
    };
    const transport = createTransport(instance);
    expect(
      await transport({ path, responseMedia: "jpeg" }, "synthetic"),
    ).toEqual(ok(blob));
    expect(instance.request.mock.calls[0][0]).toMatchObject({
      url: "/api/v1" + path,
      responseType: "blob",
      fetchOptions: { redirect: "error", cache: "no-store" },
      headers: { Accept: "image/jpeg", Authorization: "Bearer synthetic" },
    });
    instance.request.mockResolvedValueOnce({
      status: 200,
      data: blob,
      headers: { "content-type": "text/html" },
    });
    expect(
      (await transport({ path, responseMedia: "jpeg" }, "synthetic")).error
        .status,
    ).toBe("INVALID_RESPONSE");
    await expect(transport({ path, responseMedia: "jpeg" })).rejects.toThrow(
      TypeError,
    );
    expect(instance.request).toHaveBeenCalledTimes(2);
  });
});

describe("sign-in handoff", () => {
  it("waits for the shared lock, lets a later valid OTP succeed and preserves a different tab after a definitive failure", async () => {
    const tabs = memoryTabs();
    const hold = deferred();
    const request = vi.fn(async () => ok(customer));
    const { session, store } = createBankStore({ request, tabs });
    const lock = tabs.lock(() => hold.promise);
    const reject = vi.fn(async () => error(400, "INVALID_OTP"));
    const first = session.acceptSignIn("customer", reject);
    expect(reject).not.toHaveBeenCalled();
    hold.resolve();
    await lock;
    expect(await first).toMatchObject({ error: { code: "INVALID_OTP" } });
    expect(tabs.read()).toMatchObject({ id: "initial", blocked: false });
    expect(
      await session.acceptSignIn("customer", async () => handoff(customer)),
    ).toBe(true);
    expect(store.getState().auth.identity).toEqual(customer);
  });

  it.each([
    ["employee role mismatch", "employee", manager, admin],
    ["employee audience mismatch", "employee", admin, customer],
    ["replaced UUID", "customer", customer, { ...customer, userId: id }],
    [
      "inactive user",
      "customer",
      customer,
      { ...customer, status: "INACTIVE" },
    ],
  ])(
    "rejects an authenticated response with %s before publishing private state",
    async (_name, audience, claimed, verified) => {
      const tabs = memoryTabs();
      const request = vi.fn(async () => ok(verified));
      const { store, session } = createBankStore({ tabs, request });
      const states = [];
      store.subscribe(() => states.push(store.getState().auth));
      expect(
        await session.acceptSignIn(audience, async () => handoff(claimed)),
      ).toBe(false);
      expect(request).toHaveBeenCalledTimes(1);
      expect(states.some(({ accessToken }) => accessToken)).toBe(false);
      expect(tabs.read().blocked).toBe(true);
    },
  );

  it("discards a candidate after cancellation during identity verification", async () => {
    const tabs = memoryTabs();
    const response = deferred();
    const request = vi.fn(() => response.promise);
    const controller = new AbortController();
    const { store, session } = createBankStore({ request, tabs });
    const task = session.acceptSignIn(
      "customer",
      async () => handoff(customer),
      controller.signal,
    );
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    controller.abort();
    expect(request.mock.calls[0][0].signal.aborted).toBe(true);
    response.resolve(ok(customer));
    expect(await task).toBe(false);
    expect(store.getState().auth.accessToken).toBeUndefined();
    expect(tabs.read().blocked).toBe(true);
  });
});

describe("in-memory customer avatar", () => {
  it("deduplicates reads across same-identity rotation and revokes on logout", async () => {
    const path = "/customer-profile-photos/view/" + "b".repeat(43);
    const urls = {
      createObjectURL: vi.fn(() => "blob:fake"),
      revokeObjectURL: vi.fn(),
    };
    const request = vi.fn(async ({ path: actual }, token) => {
      if (actual === "/auth/me") return ok(customer);
      if (actual === "/auth/refresh")
        return ok(
          access(
            request.mock.calls.filter(([args]) => args.path === actual)
              .length === 1
              ? "first"
              : "second",
          ),
        );
      if (actual === "/customers/me")
        return ok({
          nickname: "Sample",
          unrelated: "private-sentinel",
          profilePhoto: { available: true, url: "/api/v1" + path },
        });
      if (actual === path) return ok(new Blob(["test"]));
      if (actual === "/auth/logout") return ok(null, 204);
      return token === "first"
        ? { ...error(401, "AUTHENTICATION_REQUIRED"), invalidBearer: true }
        : ok({});
    });
    const { session, store } = createBankStore({ request, tabs: memoryTabs() });
    const avatar = createCustomerAvatar({
      session,
      store,
      urls,
      decode: async () => true,
    });
    await session.restore("customer");
    await vi.waitFor(() => expect(avatar.get().url).toBe("blob:fake"));
    await session.authorizedRequest({ path: "/resource", replay: "safe-read" });
    expect(avatar.get()).toEqual({ url: "blob:fake", label: "Sample" });
    expect(
      request.mock.calls.filter(([{ path }]) => path === "/customers/me"),
    ).toHaveLength(1);
    for (const sentinel of ["private-sentinel", "blob:fake", path])
      expect(JSON.stringify(store.getState()).includes(sentinel)).toBe(false);
    const logout = session.signOut();
    expect(avatar.get()).toEqual({});
    expect(urls.revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:fake");
    await logout;
    avatar.dispose();
  });

  it.each(["logout", "invalidation", "disposal"])(
    "ignores a photo response that arrives after %s",
    async (transition) => {
      const photo = deferred();
      const urls = { createObjectURL: vi.fn(), revokeObjectURL: vi.fn() };
      const tabs = memoryTabs();
      const request = vi.fn(async ({ path }) => {
        if (path === "/auth/me") return ok(customer);
        if (path === "/auth/refresh") return ok(access());
        if (path === "/auth/logout") return ok(null, 204);
        if (path === "/customers/me")
          return ok({
            fullName: "Sample",
            profilePhoto: {
              available: true,
              url: "/api/v1/customer-profile-photos/view/" + "a".repeat(43),
            },
          });
        return photo.promise;
      });
      const { session, store } = createBankStore({ request, tabs });
      const avatar = createCustomerAvatar({
        session,
        store,
        urls,
        decode: async () => true,
      });
      await session.restore("customer");
      await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(4));
      const signal = request.mock.calls[3][0].signal;
      if (transition === "logout") await session.signOut();
      else if (transition === "invalidation") tabs.invalidate(true);
      else avatar.dispose();
      expect(signal.aborted).toBe(true);
      photo.resolve(ok(new Blob(["late"])));
      await photo.promise;
      expect(avatar.get()).toEqual({});
      expect(urls.createObjectURL).not.toHaveBeenCalled();
    },
  );
});

const changePasswords = {
  currentPassword: "synthetic current password",
  newPassword: "synthetic replacement password",
};
const tokenLifetime = 300_000;
const rejectedBearer = {
  ...error(401, "AUTHENTICATION_REQUIRED"),
  invalidBearer: true,
};

function passwordSession(identity = customer, intercept) {
  const tabs = memoryTabs();
  let now = Date.parse("2026-12-15T09:00:00Z");
  const audience = identity.role === "CUSTOMER" ? "customer" : "employee";
  const root = audience === "customer" ? "/auth" : "/auth/employee";
  const refresh = root + "/refresh";
  const change = root + "/change-password";
  const verify =
    (audience === "customer" ? "/auth/challenges" : change) +
    "/" +
    id +
    "/verify";
  let rotations = 0;
  const request = vi.fn(async (args, token) => {
    const response = await intercept?.(args, token);
    if (response) return response;
    if (args.path === refresh)
      return ok({
        ...access(`test-token-${++rotations}`),
        expiresAt: new Date(now + tokenLifetime).toISOString(),
      });
    if (args.path === "/auth/me") return ok(identity);
    if (args.path === change && args.body.verificationChallengeId)
      return ok(null, 204);
    if (args.path === change) return passwordStage(audience);
    if (args.path === verify) return passwordStage(audience, true);
    return ok(null, 204);
  });
  const { session, store } = createBankStore({ tabs, request, now: () => now });
  const commands = createAuthCommands(session.publicRequest, session);
  const begin = (signal) => commands.change(audience, changePasswords, signal);
  const verifyIssued = () => commands.verify(audience, "change", id, code);
  const prepare = async () => {
    await begin();
    await verifyIssued();
  };
  const finish = (signal) =>
    commands.finishChange(audience, changePasswords, id, signal);
  return {
    tabs,
    request,
    session,
    store,
    commands,
    audience,
    refresh,
    change,
    verify,
    begin,
    finish,
    prepare,
    verifyIssued,
    advance: (ms = tokenLifetime) => {
      now += ms;
    },
    calls: () => request.mock.calls.map(([args, token]) => [args.path, token]),
  };
}

describe("password-change credential preflight", () => {
  it.each([customer, manager, admin])(
    "renews expired $role credentials before initiation and requires a fresh attempt for stale stages",
    async (identity) => {
      const f = passwordSession(identity, ({ path, body }, token) => {
        if (
          identity !== customer &&
          token === "test-token-5" &&
          path === f.change &&
          !body.verificationChallengeId
        )
          return passwordStage(f.audience, true, 202);
      });
      await f.session.restore(f.audience);
      f.advance();
      await f.begin();
      f.advance();
      await f.begin();
      f.advance();
      expect(await f.verifyIssued()).toMatchObject({ restart: true });
      await f.begin();
      await f.verifyIssued();
      f.advance();
      if (identity === customer) {
        expect(await f.finish()).toMatchObject({ restart: true });
        await f.prepare();
      }
      await f.finish();
      const calls = f.calls().slice(2);
      expect(calls).toEqual([
        ...[2, 3, 4].flatMap((index) => [
          [f.refresh, undefined],
          ["/auth/me", "test-token-" + index],
          [f.change, "test-token-" + index],
        ]),
        [f.verify, "test-token-4"],
        [f.refresh, undefined],
        ["/auth/me", "test-token-5"],
        [f.change, "test-token-5"],
        ...(identity === customer ? [[f.verify, "test-token-5"]] : []),
        [f.change, "test-token-5"],
      ]);
      expect(
        f.request.mock.calls
          .filter(([{ path }]) => [f.refresh, "/auth/me"].includes(path))
          .every(([args]) => args.body === undefined),
      ).toBe(true);
      expect(f.store.getState().auth).toMatchObject({
        status: "signed-out",
        passwordChanged: true,
      });
      expect(f.tabs.read().blocked).toBe(true);
    },
  );

  it("shares one in-flight renewal with a safe read and releases a cancelled waiter", async () => {
    const response = deferred();
    const started = deferred();
    const f = passwordSession(customer, ({ path }, token) => {
      if (
        path === "/auth/refresh" &&
        f.request.mock.calls.filter(([args]) => args.path === path).length > 1
      ) {
        started.resolve();
        return response.promise;
      }
      if (path === "/test-read" && token === "test-token-1")
        return rejectedBearer;
    });
    await f.session.restore(f.audience);
    f.advance();
    const controller = new AbortController();
    const cancelledWrite = f.begin(controller.signal);
    const write = f.begin();
    const read = f.session.authorizedRequest({
      path: "/test-read",
      replay: "safe-read",
    });
    await started.promise;
    controller.abort();
    expect((await cancelledWrite).error.status).toBe("CANCELLED");
    expect(f.calls().filter(([path]) => path === f.change)).toHaveLength(0);
    response.resolve(
      ok({ ...access("shared-fresh"), expiresAt: "2026-12-15T09:10:00Z" }),
    );
    await Promise.all([write, read]);
    expect(f.calls().filter(([path]) => path === f.refresh)).toHaveLength(2);
    expect(f.calls().filter(([path]) => path === f.change)).toEqual([
      [f.change, "shared-fresh"],
    ]);
    expect(f.calls().at(-1)[1]).toBe("shared-fresh");
  });

  it.each([
    {
      label: "retryable outage",
      refreshError: error(503, "SESSION_UNAVAILABLE"),
      state: { status: "unavailable", recoverable: true },
    },
    {
      label: "invalid refresh",
      refreshError: error(401, "INVALID_REFRESH_TOKEN"),
      state: { status: "signed-out", reauthenticate: true },
    },
    {
      label: "different identity",
      verified: { ...manager, userId: id },
      state: { status: "signed-out", reauthenticate: true },
    },
    {
      label: "different employee role",
      verified: { ...manager, role: "ADMIN" },
      state: { status: "signed-out", reauthenticate: true },
    },
  ])(
    "suppresses a pending completion on $label",
    async ({ refreshError, verified, state }) => {
      const f = passwordSession(manager, ({ path }, token) => {
        if (path === f.refresh && f.request.mock.calls.length > 2)
          return refreshError;
        if (path === "/auth/me" && token === "test-token-2" && verified)
          return ok(verified);
      });
      await f.session.restore(f.audience);
      await f.prepare();
      const before = f.calls().length;
      f.advance();
      expect((await f.finish()).error.status).toBe("CANCELLED");
      expect(
        f
          .calls()
          .slice(before)
          .some(([path]) => path === f.change),
      ).toBe(false);
      expect(f.store.getState().auth).toMatchObject(state);
    },
  );

  it("drops a waiting write if another tab signs out during renewal", async () => {
    const response = deferred();
    const started = deferred();
    const f = passwordSession(customer, ({ path }) => {
      if (path === f.refresh && f.request.mock.calls.length > 2) {
        started.resolve();
        return response.promise;
      }
    });
    await f.session.restore(f.audience);
    f.advance();
    const write = f.begin();
    await started.promise;
    f.tabs.invalidate(true);
    expect((await write).error.status).toBe("CANCELLED");
    response.resolve(
      ok({ ...access("discarded"), expiresAt: "2026-12-15T09:10:00Z" }),
    );
    await f.tabs.lock(() => {});
    expect(f.calls().slice(2)).toEqual([[f.refresh, undefined]]);
    expect(f.store.getState().auth.status).toBe("signed-out");
  });

  it("reauthenticates if a credential expires while a completion waits for the lock", async () => {
    const hold = deferred();
    const f = passwordSession(admin);
    await f.session.restore(f.audience);
    await f.prepare();
    const lock = f.tabs.lock(() => hold.promise);
    const write = f.finish();
    f.advance();
    hold.resolve();
    await lock;
    expect((await write).error.status).toBe("CANCELLED");
    expect(f.store.getState().auth).toMatchObject({
      status: "signed-out",
      audience: "employee",
      reauthenticate: "expired",
    });
    expect(f.calls().slice(2)).toEqual([
      [f.change, "test-token-1"],
      [f.verify, "test-token-1"],
    ]);
  });

  it("observes a dispatched completion after the caller cancels", async () => {
    const started = deferred();
    const response = deferred();
    const f = passwordSession(admin, (args) => {
      if (args.path === f.change && args.body.verificationChallengeId) {
        started.resolve(args.signal);
        return response.promise;
      }
    });
    await f.session.restore(f.audience);
    await f.prepare();
    const controller = new AbortController();
    const write = f.finish(controller.signal);
    const requestSignal = await started.promise;
    controller.abort();
    expect(requestSignal.aborted).toBe(false);
    response.resolve(ok(null, 204));
    expect((await write).status).toBe(204);
    expect(f.store.getState().auth).toMatchObject({
      status: "signed-out",
      passwordChanged: true,
    });
    expect(f.tabs.read().blocked).toBe(true);
  });

  it("drops a delayed invalid bearer from a superseded credential without clearing the newer session", async () => {
    const delayed = deferred();
    const f = passwordSession(admin, ({ path }, token) => {
      if (path === "/notifications/unread-count")
        return token === "test-token-1" ? rejectedBearer : ok({ count: 0 });
      if (path === f.change) return delayed.promise;
    });
    await f.session.restore(f.audience);
    const old = f.begin();
    const oldScope = f.session.admin.open("/admin/dashboard", () => true);
    const count = { path: "/notifications/unread-count" };
    expect(await oldScope.read(count)).toHaveProperty("notDispatched", true);
    const freshScope = f.session.admin.open("/admin/dashboard", () => true);
    expect(await freshScope.read(count)).toEqual({ data: { count: 0 } });
    delayed.resolve(rejectedBearer);
    expect(await old).toMatchObject({
      restart: true,
      error: { status: "CANCELLED" },
    });
    expect(f.store.getState().auth).toMatchObject({
      status: "verified",
      accessToken: "test-token-2",
    });
    expect(f.calls().filter(([path]) => path === f.change)).toHaveLength(1);
  });

  it("clears the session and customer avatar after an explicit invalid bearer, without replay", async () => {
    const photo = "/customer-profile-photos/view/" + "a".repeat(43);
    const f = passwordSession(customer, ({ path }) => {
      if (path === "/customers/me")
        return ok({
          profilePhoto: { available: true, url: "/api/v1" + photo },
        });
      if (path === photo) return ok(new Blob(["synthetic photo"]));
      if (path === f.change) return rejectedBearer;
    });
    const urls = {
      createObjectURL: vi.fn(() => "blob:avatar"),
      revokeObjectURL: vi.fn(),
    };
    const avatar = createCustomerAvatar({
      session: f.session,
      store: f.store,
      urls,
      decode: async () => true,
    });
    await f.session.restore(f.audience);
    await vi.waitFor(() => expect(avatar.get().url).toBe("blob:avatar"));
    await f.begin();
    expect(f.store.getState().auth).toMatchObject({
      status: "signed-out",
      reauthenticate: "expired",
    });
    expect(urls.revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:avatar");
    expect(avatar.get()).toEqual({});
    expect(f.calls().filter(([path]) => path === f.change)).toEqual([
      [f.change, "test-token-1"],
    ]);
    expect(f.calls().filter(([path]) => path === f.refresh)).toHaveLength(1);
    expect(
      JSON.stringify(f.store.getState()).includes(
        changePasswords.currentPassword,
      ),
    ).toBe(false);
    avatar.dispose();
  });

  it.each([
    [400, "INVALID_OTP"],
    [400, "CURRENT_PASSWORD_INVALID"],
    [401, "AUTHENTICATION_FAILED"],
    [403, "FORBIDDEN"],
    [429, "RATE_LIMIT_EXCEEDED"],
    ["NETWORK", "NETWORK"],
  ])(
    "preserves a %s %s response without changing the session",
    async (status, value) => {
      const failure = {
        ...error(status, value),
        ...(status === 429 && { retryAt: 12345 }),
      };
      const f = passwordSession(manager, ({ path }) =>
        path === f.verify ? failure : undefined,
      );
      await f.session.restore(f.audience);
      await f.begin();
      expect(await f.commands.verify(f.audience, "change", id, code)).toEqual(
        failure,
      );
      expect(f.store.getState().auth.status).toBe("verified");
      expect(f.calls().slice(2)).toEqual([
        [f.change, "test-token-1"],
        [f.verify, "test-token-1"],
      ]);
    },
  );
});
