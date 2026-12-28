import axios from "axios";
import { describe, it, expect, vi, afterEach } from "vitest";
import { createBankStore } from "@/app/store";
import { createTransport } from "@/shared/http/client";
import { createChallengeChannel } from "@/shared/http/private-challenge";
import { bankBaseQuery } from "@/shared/http/api";
import { createAuthCommands } from "@/features/auth";
import {
  access,
  customer,
  manager,
  admin,
  memoryTabs,
  deferred,
} from "./fixtures";
import { accountId } from "./customer-data";

const id = accountId(11),
  next = accountId(12);
const code = "001234";
const body = {
  currentPassword: " Current synthetic password ",
  newPassword: " New synthetic password ",
};
const time = "2026-12-28T09:00:00.123456Z";
const expiry = "2026-12-28T09:05:00.123456Z";
const verifiedUntil = "2026-12-28T09:01:05.123456Z";
const start = (challengeId = id) => ({
  status: "SECOND_FACTOR_REQUIRED",
  challengeId,
  serverTime: time,
  expiresAt: expiry,
  codeLength: 6,
  resendAvailableAt: time,
});
const proof = (challengeId = id, purpose = "CHANGE_PASSWORD") => ({
  status: "VERIFIED",
  challengeId,
  serverTime: "2026-12-28T09:00:05.123456Z",
  expiresAt: verifiedUntil,
  consumptionExpiresAt: verifiedUntil,
  ...(purpose && { purpose }),
});
const reply = (data, status = 200) => ({
  data: status === 204 ? "" : JSON.stringify(data),
  status,
  headers: { "content-type": "application/json", "cache-control": "no-store" },
});
const complete = () => reply(null, 204);
const cleanups = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.restoreAllMocks();
});
async function setup(identity = customer) {
  const audience = identity === customer ? "customer" : "employee";
  const root = audience === "customer" ? "/auth" : "/auth/employee";
  const change = root + "/change-password";
  const verify = (ref) =>
    (audience === "customer" ? root + "/challenges" : change) +
    "/" +
    ref +
    "/verify";
  const handlers = new Map();
  const tabs = memoryTabs();
  let clock = Date.now(),
    rotation = 0;
  const adapter = vi.fn(async (config) => {
    const path = config.url.slice(7);
    if (path === root + "/refresh")
      return reply({
        ...access("synthetic-" + ++rotation),
        expiresAt: new Date(clock + 300000).toISOString(),
      });
    const handle = handlers.get(path);
    if (handle) return handle(config);
    if (path === "/auth/me") return reply(identity);
    if (path === change)
      return JSON.parse(config.data).verificationChallengeId
        ? complete()
        : reply(start(), 202);
    if (path === verify(id))
      return reply(proof(id, identity === customer ? "CHANGE_PASSWORD" : null));
    if (path === "/auth/logout") return complete();
    return reply({ code: "INVALID_CHALLENGE" }, 400);
  });
  const transport = createTransport(axios.create({ adapter }));
  const { session, store } = createBankStore({
    request: transport,
    tabs,
    now: () => clock,
  });
  cleanups.push(session.dispose);
  await session.restore(audience);
  const commands = createAuthCommands(session.publicRequest, session);
  const initiate = (signal) =>
    session.passwordChangeRequest(audience, { path: change, body }, signal);
  const check = (ref = id, value = code, signal) =>
    session.passwordChangeRequest(
      audience,
      { path: verify(ref), body: { code: value } },
      signal,
    );
  const finish = (ref = id, proposal = body, signal) =>
    session.completePasswordChange(
      audience,
      { path: change, body: { ...proposal, verificationChallengeId: ref } },
      signal,
    );
  const calls = () =>
    adapter.mock.calls
      .slice(2)
      .map(([c]) => [
        c.url.slice(7),
        c.headers.get("Authorization") || undefined,
        c.data && JSON.parse(c.data),
      ]);
  return {
    session,
    store,
    adapter,
    transport,
    tabs,
    handlers,
    commands,
    audience,
    change,
    verify,
    initiate,
    check,
    finish,
    calls,
    advance: () => {
      clock += 300000;
    },
  };
}
describe("password authorization through the Axios adapter", () => {
  it.each([customer, manager, admin])(
    "requires explicit completion and uses the $role route and bearer",
    async (identity) => {
      const f = await setup(identity);
      await f.initiate();
      await f.check();
      expect(f.calls()).toEqual([
        [f.change, "Bearer synthetic-1", body],
        [f.verify(id), "Bearer synthetic-1", { code }],
      ]);
      expect(f.store.getState().auth.status).toBe("verified");
      expect(JSON.stringify(f.store.getState())).not.toContain(id);
      expect(await f.finish()).toMatchObject({ status: 204 });
      expect(f.calls().at(-1)).toEqual([
        f.change,
        "Bearer synthetic-1",
        { ...body, verificationChallengeId: id },
      ]);
      expect(f.store.getState().auth).toMatchObject({
        status: "signed-out",
        passwordChanged: true,
      });
      expect(f.tabs.read().blocked).toBe(true);
      expect(
        f.adapter.mock.calls
          .slice(2)
          .every(
            ([c]) =>
              c.method === "post" &&
              c.withCredentials === false &&
              c.headers.get("Content-Type") === "application/json",
          ),
      ).toBe(true);
    },
  );
  it("rejects unrelated routes, unissued IDs, fake permits, invalid bodies and changed proposals", async () => {
    const f = await setup();
    const { session, change, verify } = f;
    const input = { path: verify(id), body: { code } };
    const final = {
      path: change,
      body: { ...body, verificationChallengeId: id },
    };
    await f.finish();
    await f.initiate();
    for (const args of [
      { ...input, path: "/auth/login" },
      { ...input, path: "/customers/me/email/change" },
      { ...input, path: "/auth/employee/change-password/" + id + "/verify" },
      { ...input, path: verify(id).replace("verify", "resend") },
      { ...input, path: verify("malformed") },
      { ...input, path: verify(id.toUpperCase()) },
      { ...input, method: "PUT" },
      { ...input, params: {} },
      { ...input, headers: {} },
      { ...input, body: { code, extra: true } },
      { ...input, body: { code: 123456 } },
      { ...input, body: { code: "12345" } },
      { ...input, body: { code: "1234567" } },
      { ...input, guard: () => true },
      { ...input, purpose: "CHANGE_PASSWORD" },
      { ...input, verified: true },
      { path: change, body: { ...body, unexpected: "field" } },
      final,
    ])
      await session.passwordChangeRequest("customer", args);
    await session.passwordChangeRequest("employee", input);
    await session.completePasswordChange("customer", input);
    await f.finish();
    for (const other of [
      next,
      ...Array.from({ length: 8 }, (_, i) => accountId(20 + i)),
    ])
      await f.check(other);
    await session.passwordWorkflow().passwordChangeRequest("customer", input);
    const opts = {
      audience: "customer",
      identity: customer,
      prepareDispatch: () => true,
      beforeDispatch: () => true,
    };
    const args = { ...input, method: "POST" };
    await session.protectedWriteRequest(opts, args);
    await session.authorizedRequest(args);
    await expect(
      f.transport(args, "synthetic-1", "CUSTOMER"),
    ).rejects.toThrow();
    await expect(
      f.transport({ ...final, method: "POST" }, "synthetic-1", "CUSTOMER"),
    ).rejects.toThrow();
    await bankBaseQuery(
      { ...args, protected: true, writeFor: opts },
      { extra: { session, request: f.transport }, getState: f.store.getState },
    );
    expect(f.calls()).toEqual([[change, "Bearer synthetic-1", body]]);
    await f.check();
    await f.check();
    await f.finish(next);
    await f.finish(id, {
      ...body,
      currentPassword: body.currentPassword.trim(),
    });
    await f.finish(id, { ...body, newPassword: body.newPassword.trim() });
    await session.completePasswordChange("customer", {
      ...final,
      path: "/auth/login",
    });
    await session.completePasswordChange("customer", {
      ...final,
      body: { ...final.body, extra: true },
    });
    expect(f.calls()).toHaveLength(2);
    expect(f.store.getState().auth.status).toBe("verified");
    await f.finish();
    expect(f.calls()).toHaveLength(3);
  });
  it("keeps actual email, Telegram and mobile stages separate from the password attempt", async () => {
    const f = await setup();
    const base = "/customers/me/";
    const link = base + "telegram-link";
    const email = base + "email/change";
    const mobile = base + "mobile-number/change";
    const refs = [20, 21, 22, 23, 24].map(accountId);
    const [current, newEmail, linkId, unlinkId, phone] = refs;
    const flow = (kind, proposal, headers) =>
      f.session.profileVerification({
        identity: customer,
        kind,
        proposal,
        headers,
        customerId: accountId(90),
        prepareDispatch: () => true,
        beforeDispatch: () => true,
      });
    const mail = flow("email", { newEmail: "synthetic@example.test" });
    const linking = flow("link");
    const unlinking = flow("unlink");
    const phoneChange = flow(
      "mobile",
      { mobileNumber: "9876543210", confirmScheduledPaymentDeletion: false },
      { "Idempotency-Key": next },
    );
    f.handlers.set(email, () =>
      reply({ ...start(current), status: "VERIFICATION_REQUIRED" }, 202),
    );
    f.handlers.set(f.verify(current), () =>
      reply({
        ...start(newEmail),
        status: "NEW_EMAIL_VERIFICATION_REQUIRED",
        purpose: "CUSTOMER_EMAIL_CHANGE_NEW",
      }),
    );
    f.handlers.set(f.verify(newEmail), () =>
      reply(proof(newEmail, "CUSTOMER_EMAIL_CHANGE_NEW")),
    );
    f.handlers.set(link, () => reply(start(linkId), 202));
    f.handlers.set(link + "/unlink", () => reply(start(unlinkId), 202));
    f.handlers.set(f.verify(linkId), () =>
      reply(proof(linkId, "TELEGRAM_LINK")),
    );
    f.handlers.set(f.verify(unlinkId), () =>
      reply(proof(unlinkId, "TELEGRAM_UNLINK")),
    );
    f.handlers.set(mobile + "/challenges", () =>
      reply({ ...start(phone), affectedScheduledPaymentCount: 0 }, 202),
    );
    f.handlers.set(mobile + "/challenges/" + phone + "/verify", () =>
      reply(proof(phone, null)),
    );
    f.handlers.set("/auth/challenges/" + linkId + "/resend", () =>
      reply({ ...start(linkId), status: "RESENT", resendOutcome: "REQUESTED" }),
    );
    await f.initiate();
    for (const controller of [mail, linking, unlinking, phoneChange])
      await controller.run("start");
    const before = f.calls().length;
    for (const reference of refs) await f.check(reference);
    for (const controller of [mail, linking, unlinking, phoneChange])
      await controller.run("verify", id);
    expect(f.calls()).toHaveLength(before);
    expect((await mail.run("verify", code)).stage.id).toBe(newEmail);
    expect((await linking.run("resend")).stage.outcome).toBe("REQUESTED");
    for (const controller of [mail, linking, unlinking, phoneChange])
      expect((await controller.run("verify", code)).stage.proof).toBe(true);
    expect(
      f
        .calls()
        .slice(before)
        .map(([url]) => url),
    ).toEqual([
      f.verify(current),
      "/auth/challenges/" + linkId + "/resend",
      f.verify(newEmail),
      f.verify(linkId),
      f.verify(unlinkId),
      mobile + "/challenges/" + phone + "/verify",
    ]);
    for (const controller of [mail, linking, unlinking, phoneChange])
      await controller.run("verify", code);
    expect(f.calls()).toHaveLength(before + 6);
    expect(
      f.calls().every(([, bearer]) => bearer === "Bearer synthetic-1"),
    ).toBe(true);
    await f.check();
    await f.finish();
    expect(f.store.getState().auth.passwordChanged).toBe(true);
  });
  it("requires the initiating workflow even with a valid proof and clears it on logout", async () => {
    const f = await setup();
    const workflow = f.session.passwordWorkflow();
    const commands = createAuthCommands(f.session.publicRequest, workflow);
    await commands.change("customer", body);
    await f.check();
    expect(f.calls()).toHaveLength(1);
    await commands.verify("customer", "change", id, code);
    await f.finish();
    expect(f.calls()).toHaveLength(2);
    workflow.dispose();
    await commands.finishChange("customer", body, id);
    await f.initiate();
    await f.check();
    await f.session.signOut();
    await f.finish();
    expect(f.calls().map(([path]) => path)).toEqual([
      f.change,
      f.verify(id),
      f.change,
      f.verify(id),
      "/auth/logout",
    ]);
    expect(f.store.getState().auth).toMatchObject({
      status: "signed-out",
      logout: "confirmed",
    });
    expect(f.store.getState().auth.passwordChanged).toBeUndefined();
  });
  it.each([manager, { ...customer, userId: next }])(
    "loses the attempt on renewal with a different identity or role $role",
    async (identity) => {
      const f = await setup();
      await f.initiate();
      f.handlers.set("/auth/me", () => reply(identity));
      f.advance();
      await f.check();
      await f.finish();
      expect(f.calls().map(([path]) => path)).toEqual([
        f.change,
        "/auth/refresh",
        "/auth/me",
      ]);
      expect(f.store.getState().auth.status).not.toBe("verified");
      expect(f.store.getState().auth.passwordChanged).toBeUndefined();
    },
  );
  it("rejects a stale verification after a concurrent read renews the session", async () => {
    const f = await setup();
    const held = deferred();
    f.handlers.set(f.verify(id), () => held.promise);
    f.handlers.set("/resource", (config) =>
      config.headers.get("Authorization") === "Bearer synthetic-1"
        ? {
            ...reply({ code: "AUTHENTICATION_REQUIRED" }, 401),
            headers: {
              "content-type": "application/json",
              "www-authenticate": 'Bearer error="invalid_token"',
            },
          }
        : reply({}),
    );
    await f.initiate();
    const verification = f.check();
    await vi.waitFor(() => expect(f.calls()).toHaveLength(2));
    await f.session.authorizedRequest({
      path: "/resource",
      replay: "safe-read",
    });
    held.resolve(reply(proof()));
    expect(await verification).toMatchObject({ restart: true });
    await f.finish();
    expect(f.calls().map(([path]) => path)).toEqual([
      f.change,
      f.verify(id),
      "/resource",
      "/auth/refresh",
      "/auth/me",
      "/resource",
    ]);
    expect(f.store.getState().auth.revision).toBe(2);
  });
  it("rejects a fabricated stage even when a caller supplies an invented sender and guard", async () => {
    const f = await setup();
    const flow = createChallengeChannel({
      kind: "password",
      owner: f.session.verifiedWorkSignal(customer),
      proposal: body,
      send: (raw) =>
        raw.path === f.change
          ? { status: 202, data: start() }
          : f.transport(raw, "synthetic-1", "CUSTOMER"),
    });
    await flow.run("start", undefined, () => true);
    await flow.run("verify", code, () => true);
    expect(f.calls()).toEqual([]);
    flow.close();
  });
  it.each([
    ["unexpected purpose", { purpose: "TELEGRAM_LINK" }],
    ["wrong ID", { challengeId: next }],
    ["wrong stage", { status: "PENDING" }],
    ["expired", { expiresAt: time, consumptionExpiresAt: time }],
    ["missing consumption deadline", { consumptionExpiresAt: undefined }],
    ["inconsistent expiry", { expiresAt: expiry }],
    ["extra field", { token: "private" }],
  ])(
    "refuses completion after verification with %s",
    async (_label, changes) => {
      const f = await setup();
      f.handlers.set(f.verify(id), () => reply({ ...proof(), ...changes }));
      await f.initiate();
      expect((await f.check()).error.status).toBe("INVALID_RESPONSE");
      await f.finish();
      expect(f.calls()).toHaveLength(2);
      expect(f.store.getState().auth.status).toBe("verified");
    },
  );
  it.each([
    { codeLength: "6" },
    { codeLength: 0 },
    { challengeId: "bad" },
    { status: "VERIFIED" },
    { expiresAt: time },
    { serverTime: undefined },
    { purpose: "CHANGE_PASSWORD" },
    { resendAvailableAt: "bad" },
  ])("refuses malformed issuance %o", async (changes) => {
    const f = await setup();
    f.handlers.set(f.change, () => reply({ ...start(), ...changes }, 202));
    expect((await f.initiate()).error.status).toBe("INVALID_RESPONSE");
    await f.check();
    await f.finish();
    expect(f.calls()).toHaveLength(1);
  });
  it("prevents a 204 on initiation or a malformed completion from signing out", async () => {
    const f = await setup();
    f.handlers.set(f.change, complete);
    expect((await f.initiate()).error.status).toBe("INVALID_RESPONSE");
    await f.finish();
    expect(f.calls()).toHaveLength(1);
    f.handlers.delete(f.change);
    await f.initiate();
    await f.check();
    f.handlers.set(f.change, () => ({ ...complete(), data: "unexpected" }));
    expect((await f.finish()).error.status).toBe("INVALID_RESPONSE");
    await f.finish();
    expect(f.calls()).toHaveLength(4);
    expect(f.store.getState().auth.status).toBe("verified");
  });
  it("keeps retryable invalid OTP separate from the proof and sanitizes a rejection", async () => {
    const f = await setup();
    await f.initiate();
    f.handlers.set(f.verify(id), () =>
      reply(
        { code: "INVALID_OTP", message: body.newPassword, details: { code } },
        400,
      ),
    );
    const failure = await f.check();
    expect(failure.error.code).toBe("INVALID_OTP");
    expect(JSON.stringify(failure)).not.toContain(body.newPassword);
    expect(JSON.stringify(failure)).not.toContain(code);
    await f.finish();
    expect(f.calls()).toHaveLength(2);
    f.handlers.delete(f.verify(id));
    await f.check();
    await f.finish();
    expect(f.calls()).toHaveLength(4);
  });
  it.each(["start", "verify"])(
    "fences late %s after route cancellation and a replacement attempt",
    async (step) => {
      const f = await setup();
      const gate = deferred();
      const controller = new AbortController();
      if (step === "verify") await f.initiate();
      f.handlers.set(
        step === "start" ? f.change : f.verify(id),
        () => gate.promise,
      );
      const old =
        step === "start"
          ? f.initiate(controller.signal)
          : f.check(id, code, controller.signal);
      await vi.waitFor(() =>
        expect(f.calls()).toHaveLength(step === "start" ? 1 : 2),
      );
      controller.abort();
      f.handlers.set(f.change, () => reply(start(next), 202));
      await f.initiate();
      gate.resolve(step === "start" ? reply(start(), 202) : reply(proof()));
      await old;
      const before = f.calls().length;
      await f.check();
      await f.finish();
      expect(f.calls()).toHaveLength(before);
      f.handlers.set(f.verify(next), () => reply(proof(next)));
      await f.check(next);
      expect(f.calls().at(-1)[0]).toBe(f.verify(next));
    },
  );
  it("expires the issued stage on either clock and prevents mutation after invalidation", async () => {
    const f = await setup();
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now);
    await f.initiate();
    Date.now.mockReturnValue(now + 300001);
    await f.check();
    expect(f.calls()).toHaveLength(1);
    Date.now.mockReturnValue(now);
    await f.initiate();
    await f.check();
    f.tabs.invalidate(true);
    await f.finish();
    expect(f.calls()).toHaveLength(3);
    expect(f.store.getState().auth.status).toBe("signed-out");
  });
  it("uses the monotonic deadline even when the wall clock rolls back", async () => {
    const f = await setup();
    const mono = performance.now();
    vi.spyOn(performance, "now").mockReturnValue(mono);
    await f.initiate();
    await f.check();
    vi.spyOn(Date, "now").mockReturnValue(Date.now() - 5000);
    performance.now.mockReturnValue(mono + 60001);
    await f.finish();
    expect(f.calls()).toHaveLength(2);
    expect(f.store.getState().auth.status).toBe("verified");
  });
  it("drops a proof after renewal and refuses completion after a credential expires during a lock", async () => {
    const f = await setup();
    await f.initiate();
    await f.check();
    f.advance();
    await f.finish();
    expect(f.calls().map(([path]) => path)).toEqual([
      f.change,
      f.verify(id),
      "/auth/refresh",
      "/auth/me",
    ]);
    expect(f.store.getState().auth.status).toBe("verified");
    await f.initiate();
    await f.check();
    const lock = deferred();
    const held = f.tabs.lock(() => lock.promise);
    const finish = f.finish();
    f.advance();
    lock.resolve();
    await held;
    await finish;
    expect(
      f
        .calls()
        .filter(
          ([path, , data]) => path === f.change && data.verificationChallengeId,
        ),
    ).toHaveLength(0);
    expect(f.store.getState().auth.reauthenticate).toBe("expired");
  });
  it("observes an already dispatched completion after the workflow closes", async () => {
    const f = await setup();
    const controller = new AbortController();
    const replyGate = deferred();
    await f.initiate();
    await f.check();
    f.handlers.set(f.change, () => replyGate.promise);
    const task = f.finish(id, body, controller.signal);
    await vi.waitFor(() => expect(f.calls()).toHaveLength(3));
    controller.abort();
    replyGate.resolve(complete());
    await task;
    expect(f.store.getState().auth.passwordChanged).toBe(true);
  });
  it("keeps employee recovery public and prevents the employee wrapper from using the shared route", async () => {
    const f = await setup(manager);
    await f.initiate();
    await f.session.passwordChangeRequest("employee", {
      path: "/auth/challenges/" + id + "/verify",
      body: { code },
    });
    await f.commands.verify("customer", "change", id, code);
    await f.commands.verify("employee", "reset", next, code);
    await f.commands.resend("employee", "reset", next);
    expect(f.calls()).toEqual([
      [f.change, "Bearer synthetic-1", body],
      [
        "/auth/employee/recovery/verify",
        undefined,
        { challengeId: next, code },
      ],
      [
        "/auth/employee/recovery/challenges/" + next + "/resend",
        undefined,
        undefined,
      ],
    ]);
    await f.check();
    await f.finish();
    expect(f.store.getState().auth.passwordChanged).toBe(true);
  });
  it("does not let public registration or recovery code requests acquire bearer authority", async () => {
    const f = await setup();
    await f.initiate();
    for (const flow of ["register", "reset", "id"])
      await f.commands.verify("customer", flow, id, code);
    await f.commands.resend("customer", "login", id);
    await f.commands.resend("customer", "change", id);
    expect(f.calls().slice(1)).toEqual([
      ...Array(3).fill([f.verify(id), undefined, { code }]),
      ["/auth/challenges/" + id + "/resend", undefined, undefined],
    ]);
    await f.finish();
    expect(f.calls()).toHaveLength(5);
  });
});
