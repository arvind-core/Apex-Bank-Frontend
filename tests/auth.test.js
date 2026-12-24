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
const handoff = ({ userId, role }) =>
  ok({ ...access(), status: "AUTHENTICATED", user: { userId, role } });

describe("authentication wire contracts", () => {
  it.each(["customer", "employee"])(
    "sends exact %s request bodies, endpoints and bearer placement",
    async (audience) => {
      const identity = audience === "employee" ? manager : customer;
      const root = audience === "employee" ? "/auth/employee" : "/auth";
      const request = vi.fn(async (args) => {
        if (args.path === "/auth/me") return ok(identity);
        if (args.path.endsWith("/verify-second-factor"))
          return handoff(identity);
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
