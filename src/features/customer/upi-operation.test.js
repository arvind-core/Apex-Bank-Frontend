// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { createBankStore } from "@/app/store";
import { safeReturnPath } from "@/app/paths";
import { apiError } from "@/shared/http/errors";
import {
  createUpiPath,
  defaultUpiPath,
  primaryUpiPath,
  upiDetailPath,
  upiPinPath,
  upiPinStatusPath,
  upiPinVerifyPath,
  upisPath,
} from "@/shared/http/upi-paths";
import {
  access,
  admin,
  customer,
  deferred,
  memoryTabs,
} from "../../../tests/fixtures";
import { accountDetail, accountId } from "../../../tests/customer-data";
import { parseAccountDetails } from "./contracts";
import { createCustomerUpi } from "./upi-operation";
import {
  awaitingResend,
  createCustomerUpiPin,
  parsePinChallenge,
} from "./upi-pin-operation";
import {
  parsePinStatus,
  parseUpis,
  pinSchema,
  prefixSchema,
} from "./upi-contract";
import { upiApi } from "./upi-queries";
import { refreshCustomerReads } from "./queries";

const recordedActions = vi.hoisted(() => new WeakMap());
vi.mock("@reduxjs/toolkit", async (loadOriginal) => {
  const toolkit = await loadOriginal();
  return {
    ...toolkit,
    configureStore(options) {
      const actions = [];
      const capture = () => (next) => (action) => {
        actions.push(action);
        return next(action);
      };
      const store = toolkit.configureStore({
        ...options,
        middleware: (defaults) => options.middleware(defaults).concat(capture),
      });
      recordedActions.set(store, actions);
      return store;
    },
  };
});

const one = accountId(1);
const two = accountId(2);
const proof = accountId(81);
const code = "008173";
const pin = "067209";
const pinFields = { newPin: pin, confirmation: pin };
const route = Symbol("upi");
const custom = (n, fields) => ({
  upiId: accountId(100 + n),
  upiAddress: "demo" + n + "@fixture-bank",
  type: "CUSTOM",
  accountId: one,
  status: "ACTIVE",
  isPrimary: false,
  ...fields,
});
const phone = (fields) => ({
  upiId: accountId(99),
  upiAddress: "9500000141@fixture-bank",
  type: "DEFAULT_PHONE",
  accountId: one,
  status: "ACTIVE",
  isPrimary: false,
  ...fields,
});
const json = (data, status = 200) => ({ status, data });
const fail = (status, code, details, retryAt) => ({
  error: apiError(status, { code, details, message: pin }),
  retryAt,
});
const iso = (time) => new Date(time).toISOString();

function pending(time = Date.now(), fields) {
  return json(
    {
      status: "SECOND_FACTOR_REQUIRED",
      challengeId: proof,
      codeLength: 6,
      serverTime: iso(time),
      expiresAt: iso(time + 60_000),
      resendAvailableAt: iso(time + 2_000),
      ...fields,
    },
    202,
  );
}

function verified(time = Date.now(), status = 200, fields) {
  const expiresAt = iso(time + 60_000);
  return json(
    {
      status: "VERIFIED",
      challengeId: proof,
      expiresAt,
      serverTime: iso(time),
      consumptionExpiresAt: expiresAt,
      ...fields,
    },
    status,
  );
}

const dispose = [];
afterEach(() => {
  dispose.splice(0).forEach((close) => close());
  vi.restoreAllMocks();
});

async function fixture(identity = customer) {
  const data = {
    items: [phone(), custom(1)],
    accounts: new Map([
      [one, accountDetail(1)],
      [two, accountDetail(2)],
    ]),
  };
  const handlers = new Map();
  const tabs = memoryTabs();
  const request = vi.fn(async (args, token) => {
    const name = (args.method ?? "GET") + " " + args.path;
    if (handlers.has(name)) return handlers.get(name)(args, token);
    if (args.path.endsWith("/refresh")) return json(access("upi-fixture"));
    if (args.path === "/auth/me") return json(identity);
    if (args.path.endsWith("/logout")) return json(null, 204);
    if (args.method === "GET" && args.path === upisPath)
      return json({ items: structuredClone(data.items) });
    const account = data.accounts.get(args.path.slice("/accounts/".length));
    if (args.method === "GET" && account) return json(account);
    return fail(403, "UNEXPECTED_FIXTURE_REQUEST");
  });
  const { store, session } = createBankStore({
    request,
    tabs,
    now: () => Date.now(),
  });
  dispose.push(() => session.dispose());
  await session.restore(identity.role === "CUSTOMER" ? "customer" : "employee");
  const locks = new Set();
  const acquireWrite = (id) => {
    if (locks.has(id)) return null;
    locks.add(id);
    return () => locks.delete(id);
  };
  const owner = createCustomerUpi({ acquireWrite });
  const pins = createCustomerUpiPin();
  owner.connect(store, identity, session.verifiedWorkSignal(identity));
  pins.connect(store, identity, session.verifiedWorkSignal(identity));
  const account = (id = one) => parseAccountDetails(data.accounts.get(id), id);
  const writes = () =>
    request.mock.calls
      .map(([args]) => args)
      .filter(
        (args) =>
          /(^\/upis|\/upis$|\/default-upi$)/.test(args.path) &&
          args.method !== "GET",
      );
  return {
    account,
    owner,
    pins,
    session,
    store,
    handlers,
    data,
    writes,
    request,
    locks,
    tabs,
  };
}

it.each(["a0-", "0012345", "0012345678901", "a".repeat(30), "A._-"])(
  "normalizes the allowed prefix %s",
  (prefix) => {
    expect(prefixSchema.parse({ prefix })).toEqual({
      prefix: prefix.toLowerCase(),
    });
  },
);

it.each([
  "",
  "xy",
  "a".repeat(31),
  "00123456",
  "001234567890",
  "a@bank",
  " abc",
  "abc\n",
  "Ａbc",
  ".bc",
  "ab c",
])("rejects invalid prefix %j", (prefix) => {
  expect(prefixSchema.safeParse({ prefix }).success).toBe(false);
});

it("validates all identities, reservation and per-account primary constraints", () => {
  const first = custom(1, { isPrimary: true });
  const second = custom(2, { isPrimary: true, accountId: two });
  const reserved = phone({
    accountId: null,
    status: "RESERVED",
    diagnostic: "discard",
  });
  expect(parseUpis({ items: [] })).toEqual({ items: [] });
  expect(
    parseUpis({ items: [reserved, first, second] })?.items[0],
  ).not.toHaveProperty("diagnostic");
  for (const items of [
    [first, first],
    [first, { ...second, upiAddress: first.upiAddress }],
    [phone(), reserved],
    [first, { ...second, accountId: one }],
    [custom(1, { upiId: "bad" })],
    [custom(1, { upiAddress: "NOT@a" })],
    [custom(1, { status: "DELETED" })],
    [custom(1, { type: "OTHER" })],
    [custom(1, { accountId: null })],
    [phone({ status: "RESERVED" })],
    [phone({ isPrimary: true })],
    [phone({ accountId: null })],
    [{ ...phone(), accountId: undefined }],
  ])
    expect(parseUpis({ items })).toBeNull();
});

it("accepts only the boolean status projection and exact authenticated GET", async () => {
  for (const configured of [true, false])
    expect(parsePinStatus({ configured })).toEqual({ configured });
  for (const value of [
    null,
    {},
    { configured: "false" },
    { configured: 0 },
    { configured: true, pin },
  ])
    expect(parsePinStatus(value)).toBeNull();
  const h = await fixture();
  const path = upiPinStatusPath;
  h.handlers.set("GET " + path, () => json({ configured: false }));
  const read = (args) => h.session.authorizedRequest({ path, ...args });
  expect((await read()).data).toEqual({ configured: false });
  const calls = h.request.mock.calls.length;
  for (const args of [
    { method: "POST" },
    { params: {} },
    { headers: {} },
    { body: {} },
    { responseMedia: "jpeg" },
    { path: path + "/other" },
  ])
    expect((await read(args)).error.status).toBe(403);
  expect(h.request.mock.calls).toHaveLength(calls);
  const employee = await fixture(admin);
  expect(
    (await employee.session.authorizedRequest({ path })).error.status,
  ).toBe(403);
});

it("discards a late PIN status read after logout", async () => {
  const h = await fixture();
  const pending = deferred();
  const started = deferred();
  h.handlers.set("GET " + upiPinStatusPath, () => {
    started.resolve();
    return pending.promise;
  });
  const query = upiApi.endpoints.customerUpiPinStatus;
  const arg = { userId: customer.userId };
  const read = h.store.dispatch(query.initiate(arg));
  await started.promise;
  await h.session.signOut();
  pending.resolve(json({ configured: true }));
  await read;
  expect(query.select(arg)(h.store.getState()).data).toBeUndefined();
});

it("allows only the exact customer UPI wire methods and leaves other allowed requests intact", async () => {
  const h = await fixture();
  const dispatch = (args) =>
    h.session.protectedWriteRequest(
      {
        audience: "customer",
        identity: customer,
      },
      args,
    );
  const good = [
    {
      method: "POST",
      path: createUpiPath(one),
      body: { prefix: "demo" },
      headers: { "Idempotency-Key": proof },
    },
    { method: "POST", path: primaryUpiPath(proof) },
    { method: "DELETE", path: upiDetailPath(proof) },
    {
      method: "DELETE",
      path: upiDetailPath(proof),
      params: { confirmScheduledPaymentDeletion: true },
    },
    { method: "PATCH", path: defaultUpiPath, body: { accountId: one } },
    { method: "POST", path: upiPinPath("setup"), body: { newPin: pin } },
    {
      method: "POST",
      path: upiPinPath("change"),
      body: {
        currentPin: "009134",
        newPin: pin,
        verificationChallengeId: proof,
      },
    },
    { method: "POST", path: upiPinPath("reset"), body: { newPin: pin } },
    { method: "POST", path: upiPinVerifyPath(proof), body: { code } },
  ];
  for (const args of good)
    expect((await dispatch(args)).notDispatched).toBeUndefined();
  const bad = [
    { ...good[0], path: "/accounts/invalid/upis" },
    { ...good[0], body: { prefix: "Demo" } },
    { ...good[0], headers: { "idempotency-key": proof } },
    { ...good[1], body: {} },
    { ...good[1], responseMedia: "jpeg" },
    { ...good[1], path: good[1].path + "/" },
    { ...good[1], params: {} },
    { ...good[2], headers: {} },
    { ...good[2], path: "/upis/old@fixture-bank" },
    { ...good[3], params: { confirmScheduledPaymentDeletion: "true" } },
    {
      ...good[3],
      params: { confirmScheduledPaymentDeletion: true, other: true },
    },
    { ...good[3], path: "/account-closure-requests/" + proof },
    { ...good[3], path: "/branch-transfer-requests/" + proof },
    { ...good[4], path: "/customers/me/unknown" },
    { ...good[4], body: { accountId: one, fee: 0 } },
    { ...good[5], path: "/auth/login" },
    { ...good[5], body: { newPin: pin, confirmation: pin } },
    { ...good[6], body: { newPin: pin } },
    { ...good[7], body: { newPin: pin, currentPin: pin } },
    { ...good[8], body: { code: 1234 } },
  ];
  const total = h.request.mock.calls.length;
  for (const args of bad)
    expect((await dispatch(args)).notDispatched).toBe(true);
  expect(h.request.mock.calls).toHaveLength(total);
  for (const path of [
    "/account-closure-requests/" + proof,
    "/branch-transfer-requests/" + proof,
  ])
    expect(
      (await dispatch({ method: "DELETE", path })).notDispatched,
    ).toBeUndefined();
  expect(
    (await dispatch({ method: "POST", path: "/accounts", body: {} }))
      .notDispatched,
  ).toBeUndefined();
  const employee = await fixture(admin);
  expect(
    (
      await employee.session.protectedWriteRequest(
        {
          audience: "employee",
          identity: admin,
        },
        good[5],
      )
    ).notDispatched,
  ).toBe(true);
  expect(
    (await employee.session.authorizedRequest({ path: upisPath })).error.status,
  ).toBe(403);
  expect(employee.writes()).toHaveLength(0);
  expect(safeReturnPath("/customer/upi", "CUSTOMER")).toBe("/customer/upi");
  for (const path of [
    "/customer/upi?x=1",
    "/customer/upi#pin",
    "//external.example/customer/upi",
  ])
    expect(safeReturnPath(path, "CUSTOMER")).toBeNull();
  expect(safeReturnPath("/customer/upi", "ADMIN")).toBeNull();
});

it("fences an existing list refresh after a create receipt, without trusting stale data", async () => {
  const h = await fixture();
  const delayed = deferred();
  const started = deferred();
  let hold = false;
  const made = custom(3);
  h.handlers.set("GET /upis", () => {
    if (!hold) return json({ items: h.data.items });
    hold = false;
    started.resolve();
    return delayed.promise;
  });
  h.handlers.set("POST " + createUpiPath(one), async () => {
    hold = true;
    const read = h.store.dispatch(
      upiApi.endpoints.customerUpis.initiate(
        { userId: customer.userId },
        { forceRefetch: true },
      ),
    );
    dispose.push(() => read.unsubscribe());
    await started.promise;
    h.data.items = [...h.data.items, made];
    return json(made, 201);
  });
  await h.owner.submit(
    { kind: "create", account: h.account(), prefix: "demo3" },
    route,
  );
  delayed.resolve(json({ items: [phone(), custom(1)] }));
  await vi.waitFor(() =>
    expect(
      upiApi.endpoints.customerUpis.select({ userId: customer.userId })(
        h.store.getState(),
      ).data?.items,
    ).toContainEqual(made),
  );
  expect(h.owner.get().notice.kind).toBe("confirmed");
  expect(h.locks.size).toBe(0);
});

it("uses a fresh reviewed retry with the original key and body after an ambiguous create", async () => {
  const h = await fixture();
  h.handlers.set("POST " + createUpiPath(one), () =>
    h.writes().length === 1 ? fail("NETWORK") : json(custom(5), 201),
  );
  await h.owner.submit(
    { kind: "create", account: h.account(), prefix: "demo5" },
    route,
  );
  expect(h.owner.get()).toMatchObject({
    recoverable: true,
    retryReady: false,
    notice: { kind: "unknown" },
  });
  await h.owner.check([one]);
  expect(h.writes()).toHaveLength(1);
  const retry = h.owner.retryFor(h.account());
  expect(retry).toBeTruthy();
  await h.owner.submit(retry, route, "retry");
  const [initial, repeated] = h.writes();
  expect(repeated.headers).toEqual(initial.headers);
  expect(repeated.body).toEqual(initial.body);
  const serialized = JSON.stringify([
    h.store.getState(),
    recordedActions.get(h.store),
  ]);
  expect(serialized).not.toContain(initial.headers["Idempotency-Key"]);
  expect(serialized).not.toContain('"prefix":"demo5"');
  expect(h.owner.get()).toMatchObject({
    recoverable: false,
    notice: { kind: "confirmed" },
  });
});

it("retires create recovery after a fresh matching identity appears without claiming it was created", async () => {
  const h = await fixture();
  h.handlers.set("POST " + createUpiPath(one), () => {
    h.data.items.push(custom(5));
    return fail("NETWORK");
  });
  await h.owner.submit(
    { kind: "create", account: h.account(), prefix: "demo5" },
    route,
  );
  await h.owner.check([one]);
  expect(h.owner.get()).toMatchObject({
    recoverable: false,
    notice: { kind: "unknown" },
  });
  expect(h.owner.get().notice.text).toContain("matching custom UPI");
  h.data.items.pop();
  await h.owner.check([one]);
  expect(h.owner.retryFor(h.account())).toBeNull();
  expect(h.writes()).toHaveLength(1);
});

it.each([null, -1, 1.5, "2", Number.MAX_SAFE_INTEGER + 1])(
  "rejects a malformed schedule count %j",
  async (count) => {
    const h = await fixture();
    const row = h.data.items[1];
    h.handlers.set("DELETE " + upiDetailPath(row.upiId), () =>
      fail(409, "SCHEDULED_PAYMENT_DELETION_CONFIRMATION_REQUIRED", {
        affectedScheduledPaymentCount: count,
      }),
    );
    const review = { kind: "delete", target: row, account: h.account() };
    expect(await h.owner.submit(review, route)).not.toHaveProperty(
      "scheduleCount",
    );
    expect(await h.owner.submit(review, route, "schedule")).toHaveProperty(
      "message",
    );
    expect(h.writes()).toHaveLength(1);
  },
);

it("rejects a replacement UUID and unrelated schedule-confirmation codes", async () => {
  const h = await fixture();
  const target = h.data.items[1];
  const review = { kind: "delete", account: h.account(), target };
  const path = "DELETE " + upiDetailPath(target.upiId);
  h.handlers.set(path, () =>
    fail(409, "SCHEDULED_PAYMENT_CONFIRMATION_REQUIRED", {
      affectedScheduledPaymentCount: 2,
    }),
  );
  expect(await h.owner.submit(review, route)).not.toHaveProperty(
    "scheduleCount",
  );
  h.handlers.set(path, () =>
    fail(409, "SCHEDULED_PAYMENT_DELETION_CONFIRMATION_REQUIRED", {
      affectedScheduledPaymentCount: 2,
    }),
  );
  expect(await h.owner.submit(review, route)).toEqual({ scheduleCount: 2 });
  h.data.items[1] = { ...target, upiId: accountId(888) };
  expect(await h.owner.submit(review, route, "schedule")).toHaveProperty(
    "message",
  );
  expect(h.writes()).toHaveLength(2);
  expect(h.writes().every(({ params }) => params === undefined)).toBe(true);
});

it("rolls back multi-account acquisition and blocks overlapping identity writes", async () => {
  const h = await fixture();
  const review = {
    kind: "map",
    account: h.account(two),
    oldAccount: h.account(),
    target: h.data.items[0],
  };
  h.locks.add(two);
  expect(await h.owner.submit(review, route)).toHaveProperty("message");
  expect(Array.from(h.locks)).toEqual([two]);
  h.locks.delete(two);
  const response = deferred();
  h.handlers.set("PATCH " + defaultUpiPath, () => response.promise);
  const first = h.owner.submit(review, route);
  await vi.waitFor(() => expect(h.writes()).toHaveLength(1));
  expect(h.locks).toEqual(new Set([one, two]));
  expect(await h.owner.submit(review, route)).toHaveProperty("message");
  expect(
    await h.owner.submit(
      { kind: "primary", account: h.account(), target: h.data.items[1] },
      route,
    ),
  ).toHaveProperty("message");
  response.resolve(fail("NETWORK"));
  await first;
  expect(h.owner.get().notice.kind).toBe("unknown");
  expect(h.locks.size).toBe(0);
  expect(h.writes()).toHaveLength(1);
});

it("blocks primary and default mapping when their reviewed bank evidence changes", async () => {
  const h = await fixture();
  const target = h.data.items[1];
  const staleDefault = h.data.items[0];
  h.data.items.push(custom(2, { isPrimary: true }));
  await h.owner.submit(
    { kind: "primary", account: h.account(), target },
    route,
  );
  h.data.items[0] = phone({ upiId: accountId(881) });
  await h.owner.submit(
    {
      kind: "map",
      account: h.account(two),
      oldAccount: h.account(),
      target: staleDefault,
    },
    route,
  );
  h.data.accounts.set(one, accountDetail(1, { status: "SUSPENDED" }));
  await h.owner.submit(
    { kind: "create", account: h.account(), prefix: "demo5" },
    route,
  );
  expect(h.writes()).toHaveLength(0);
});

it("checks challenge timing before dispatch, caps equivalent expiry replays, and rejects contradictions", () => {
  const time = Date.parse("2030-01-01T00:00:00Z");
  const started = { mono: 300, wall: 1000 };
  const original = parsePinChallenge(
    pending(time),
    "request",
    started,
    undefined,
    started,
  );
  expect(original.end).toEqual({
    expiry: time + 60_000,
    mono: 60_300,
    wall: 61_000,
  });
  expect(awaitingResend(original.resend, { mono: 500, wall: 120_000 })).toBe(
    true,
  );
  const later = { mono: 4000, wall: 5000 };
  expect(
    parsePinChallenge(pending(time), "request", later, original, later).end,
  ).toEqual(original.end);
  expect(
    parsePinChallenge(pending(time), "request", started, original, {
      mono: 30_000,
      wall: 61_001,
    }),
  ).toBeNull();
  for (const fields of [
    { codeLength: 13 },
    { codeLength: 2.5 },
    { resendOutcome: "OTHER" },
    { consumptionExpiresAt: iso(time + 59_000) },
    { serverTime: "invalid" },
    { expiresAt: iso(time - 1000) },
    { resendAvailableAt: null },
  ])
    expect(
      parsePinChallenge(
        pending(time, fields),
        "request",
        started,
        undefined,
        started,
      ),
    ).toBeNull();
  expect(
    parsePinChallenge(
      verified(time, 200, { challengeId: one }),
      "verify",
      started,
      original,
      started,
    ),
  ).toBeNull();
  expect(
    parsePinChallenge(
      verified(time, 200, { consumptionExpiresAt: undefined }),
      "verify",
      started,
      original,
      started,
    ),
  ).toBeNull();
  expect(
    parsePinChallenge(
      verified(time, 202),
      "verify",
      started,
      original,
      started,
    ),
  ).toBeNull();
  expect(
    parsePinChallenge(verified(time, 200), "verify", started, original, started)
      ?.verified,
  ).toBe(true);
});

it.each(["setup", "change", "reset"])(
  "runs explicit %s stages and keeps credentials out of state",
  async (action) => {
    const h = await fixture();
    const name = "POST " + upiPinPath(action);
    const values =
      action === "change" ? { ...pinFields, currentPin: "089231" } : pinFields;
    const expected =
      action === "change"
        ? { currentPin: values.currentPin, newPin: pin }
        : { newPin: pin };
    const states = [];
    const stop = h.store.subscribe(() =>
      states.push(JSON.stringify(h.store.getState())),
    );
    dispose.push(stop);
    h.handlers.set(name, ({ body }) => {
      if (body.verificationChallengeId) {
        expect(body).toEqual({ ...expected, verificationChallengeId: proof });
        return json(null, 204);
      }
      expect(body).toEqual(expected);
      return pending();
    });
    h.handlers.set("POST " + upiPinVerifyPath(proof), ({ body }) => {
      expect(body).toEqual({ code });
      return verified();
    });
    h.pins.choose(action, route);
    await h.pins.run("request", route, { ...values, confirmation: "111111" });
    expect(h.writes()).toHaveLength(0);
    await h.pins.run("request", route, values);
    await h.pins.run("complete", route);
    expect(h.writes()).toHaveLength(1);
    await h.pins.run("verify", route, { code });
    expect(h.writes()).toHaveLength(2);
    expect(h.pins.get().stage).toBe("verified");
    await h.pins.run("complete", route);
    expect(h.writes()).toHaveLength(3);
    expect(h.pins.get()).toMatchObject({
      stage: "choose",
      notice: { kind: "confirmed" },
    });
    const output =
      states.join("") +
      JSON.stringify([h.pins.get(), recordedActions.get(h.store)]);
    for (const secret of [
      pin,
      code,
      proof,
      "089231",
      "verificationChallengeId",
      "newPin",
    ])
      expect(output).not.toContain(secret);
  },
);

it.each(["", "12345", "1234567", "１２３４５６", "012345\n", 123456])(
  "rejects invalid PIN %j",
  (value) => {
    expect(
      pinSchema("setup").safeParse({ newPin: value, confirmation: value })
        .success,
    ).toBe(false);
  },
);

it("retries an ambiguous verification only with the same code and never repeats completion", async () => {
  const h = await fixture();
  h.handlers.set("POST " + upiPinPath("reset"), ({ body }) =>
    body.verificationChallengeId ? verified(Date.now(), 202) : pending(),
  );
  const verifyPath = upiPinVerifyPath(proof);
  let tries = 0;
  h.handlers.set("POST " + verifyPath, ({ body }) => {
    expect(body).toEqual({ code });
    tries += 1;
    return tries === 1 ? fail("NETWORK") : verified();
  });
  h.pins.choose("reset", route);
  await h.pins.run("request", route, pinFields);
  await h.pins.run("verify", route, { code });
  expect(h.pins.get().verifyRetry).toBe(true);
  await h.pins.run("verify", route, { code: "111111" });
  await h.pins.run("complete", route);
  expect(h.pins.get()).toMatchObject({
    stage: "choose",
    notice: { kind: "unknown" },
  });
  await h.pins.run("complete", route);
  expect(h.writes()).toHaveLength(4);
});

it("wipes a change rejected by the bank during completion and honors block Retry-After across route entry", async () => {
  const h = await fixture();
  h.handlers.set("POST " + upiPinPath("change"), ({ body }) =>
    body.verificationChallengeId
      ? fail(429, "UPI_PIN_TEMPORARILY_BLOCKED", undefined, Date.now() + 5000)
      : verified(Date.now(), 202),
  );
  h.pins.choose("change", route);
  await h.pins.run("request", route, { ...pinFields, currentPin: "123456" });
  await h.pins.run("complete", route);
  expect(h.pins.get()).toMatchObject({
    stage: "choose",
    blockNotice: true,
    notice: { kind: "error" },
  });
  h.pins.choose("change", Symbol("new route"));
  expect(h.pins.get().action).toBeNull();
  h.pins.choose("reset", route);
  expect(h.pins.get().action).toBe("reset");
  expect(h.pins.get().blockNotice).toBe(true);
  expect(h.writes()).toHaveLength(2);
});

it("does not resurrect initiation after route leave or verify another action concurrently", async () => {
  const h = await fixture();
  const delayed = deferred();
  h.handlers.set("POST " + upiPinPath("setup"), () => delayed.promise);
  h.pins.choose("setup", route);
  const first = h.pins.run("request", route, pinFields);
  await vi.waitFor(() => expect(h.writes()).toHaveLength(1));
  h.pins.choose("reset", route);
  expect(h.pins.get().action).toBe("setup");
  h.pins.leave(route);
  delayed.resolve(verified(Date.now(), 202));
  await first;
  expect(h.pins.get()).toMatchObject({
    stage: "choose",
    busy: false,
    action: null,
  });
  await h.pins.run("complete", route);
  expect(h.writes()).toHaveLength(1);
});

it("clears malformed UPI data and treats eligible-customer denial as a session change", async () => {
  const h = await fixture();
  const endpoint = upiApi.endpoints.customerUpis;
  const arg = { userId: customer.userId };
  const read = () =>
    h.store.dispatch(
      endpoint.initiate(arg, { forceRefetch: true, subscribe: false }),
    );
  expect((await read()).data.items).toHaveLength(2);
  h.handlers.set("GET /upis", () => json({ items: [phone(), phone()] }));
  expect((await read()).error.code).toBe("INVALID_RESPONSE");
  expect(endpoint.select(arg)(h.store.getState()).data).toEqual({
    discarded: true,
  });
  h.handlers.set("GET /upis", () => fail(401, "AUTHENTICATION_FAILED"));
  await read();
  expect(h.store.getState().auth.status).toBe("signed-out");
  expect(endpoint.select(arg)(h.store.getState()).data).toBeUndefined();
});

it("does not replay a write rejected by the bank bearer check", async () => {
  const h = await fixture();
  h.handlers.set("POST " + createUpiPath(one), () => ({
    ...fail(401, "AUTHENTICATION_REQUIRED"),
    invalidBearer: true,
  }));
  await h.owner.submit(
    { kind: "create", account: h.account(), prefix: "demo5" },
    route,
  );
  expect(h.writes()).toHaveLength(1);
  expect(
    h.request.mock.calls.filter(([args]) => args.path === "/auth/refresh"),
  ).toHaveLength(1);
  expect(h.store.getState().auth).toMatchObject({
    status: "signed-out",
    reauthenticate: "check-upis",
  });
  expect(h.session.returnTarget.consume("CUSTOMER")).toBe("/customer/upi");
});

it.each([
  [409, "CUSTOM_UPI_LIMIT_REACHED", "limit"],
  [409, "UPI_ADDRESS_UNAVAILABLE", "different prefix"],
  [410, "UPI_REMOVED", "removed"],
  [503, "UPI_POLICY_UNAVAILABLE", "policy"],
])(
  "handles creation refusal %s %s without replaying",
  async (status, code, text) => {
    const h = await fixture();
    h.handlers.set("POST " + createUpiPath(one), () =>
      fail(
        status,
        code,
        undefined,
        status === 503 ? Date.now() + 10_000 : undefined,
      ),
    );
    const result = await h.owner.submit(
      { kind: "create", account: h.account(), prefix: "demo5" },
      route,
    );
    expect(result.message).toContain(text);
    expect(h.owner.get().recoverable).toBe(false);
    if (status === 503)
      expect(h.owner.get().retryAt).toBeGreaterThan(Date.now());
    expect(h.writes()).toHaveLength(1);
  },
);

it("retires creation retry after 24 hours even when a previously reviewed retry was ready", async () => {
  const h = await fixture();
  h.handlers.set("POST " + createUpiPath(one), () => fail("NETWORK"));
  await h.owner.submit(
    { kind: "create", account: h.account(), prefix: "demo5" },
    route,
  );
  await h.owner.check([one]);
  const reviewed = h.owner.retryFor(h.account());
  expect(reviewed).toBeTruthy();
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 24 * 60 * 60 * 1000);
  window.dispatchEvent(new Event("pageshow"));
  expect(await h.owner.submit(reviewed, route, "retry")).toHaveProperty(
    "message",
  );
  expect(h.owner.get().recoverable).toBe(false);
  expect(h.writes()).toHaveLength(1);
});

it("never replays an initial request after a cross-tab session invalidation", async () => {
  const h = await fixture();
  const delayed = deferred();
  h.handlers.set("POST " + upiPinPath("reset"), () => delayed.promise);
  h.pins.choose("reset", route);
  const waiting = h.pins.run("request", route, pinFields);
  await vi.waitFor(() => expect(h.writes()).toHaveLength(1));
  h.tabs.invalidate(true);
  delayed.resolve(verified(Date.now(), 202));
  await waiting;
  expect(h.store.getState().auth.status).toBe("signed-out");
  expect(h.pins.get()).toMatchObject({
    stage: "choose",
    busy: false,
    action: null,
  });
  await h.pins.run("complete", route);
  expect(h.writes()).toHaveLength(1);
});

it.each([
  ["setup", "UPI_PIN_ALREADY_SET", 409, "already exists"],
  ["change", "UPI_PIN_NOT_SET", 409, "Setup UPI PIN"],
  ["change", "INVALID_UPI_PIN", 403, "incorrect"],
  ["reset", "STRONG_AUTHENTICATION_REQUIRED", 403, "no longer valid"],
])("clears refused PIN intent %s %s", async (action, code, status, copy) => {
  const h = await fixture();
  h.handlers.set("POST " + upiPinPath(action), () => fail(status, code));
  h.pins.choose(action, route);
  await h.pins.run("request", route, { ...pinFields, currentPin: "012345" });
  expect(h.pins.get()).toMatchObject({
    stage: "choose",
    action: null,
    notice: { kind: "error" },
  });
  expect(h.pins.get().notice.text).toContain(copy);
  expect(h.pins.get().notice.text).not.toContain(pin);
  await h.pins.run("complete", route);
  expect(h.writes()).toHaveLength(1);
});

it("observes a failed old code, waits for resend, then handles VERIFIED reuse without completing", async () => {
  const h = await fixture();
  const start = Date.now();
  const normal = pending(start, { resendAvailableAt: iso(start + 5000) });
  const handler = vi.fn(() => normal);
  h.handlers.set("POST " + upiPinPath("setup"), handler);
  h.handlers.set("POST " + upiPinVerifyPath(proof), () =>
    fail(400, "INVALID_OTP"),
  );
  h.pins.choose("setup", route);
  await h.pins.run("request", route, pinFields);
  await h.pins.run("request", route);
  expect(handler).toHaveBeenCalledTimes(1);
  await h.pins.run("verify", route, { code });
  expect(h.pins.get().notice.text).toContain("incorrect");
  vi.spyOn(Date, "now").mockReturnValue(start + 6000);
  const elapsed = performance.now();
  vi.spyOn(performance, "now").mockReturnValue(elapsed + 6000);
  handler.mockReturnValue(verified(start + 6000, 202));
  await h.pins.run("request", route);
  expect(handler).toHaveBeenCalledTimes(2);
  expect(h.pins.get().stage).toBe("verified");
  expect(h.writes()).toHaveLength(3);
});

it("reads fresh account evidence after same-customer renewal while fencing stale versions", async () => {
  const h = await fixture();
  const stale = h.data.items[1];
  const firstAccess = h.store.getState().auth.accessToken;
  const first = h.request.mock.calls.filter(
    ([args]) => args.path === "/auth/refresh",
  ).length;
  const expiry = Date.parse(h.store.getState().auth.expiresAt);
  const live = expiry + 100_000;
  h.handlers.set("POST /auth/refresh", () =>
    json({ ...access("upi-fixture-renewed"), expiresAt: iso(live) }),
  );
  vi.spyOn(Date, "now").mockReturnValue(expiry + 1000);
  h.data.accounts.set(one, accountDetail(1, { status: "SUSPENDED" }));
  await h.owner.submit(
    {
      kind: "primary",
      target: stale,
      account: parseAccountDetails(accountDetail(1), one),
    },
    route,
  );
  expect(
    h.request.mock.calls.filter(([args]) => args.path === "/auth/refresh"),
  ).toHaveLength(first + 1);
  expect(h.store.getState().auth.accessToken).not.toBe(firstAccess);
  expect(h.writes()).toHaveLength(0);
});

it("fences the first untagged UPI read when account opening changes the default mapping", async () => {
  const h = await fixture();
  const initial = deferred();
  const sent = deferred();
  const reserved = phone({ accountId: null, status: "RESERVED" });
  let calls = 0;
  h.handlers.set("GET /upis", () => {
    if (++calls === 1) {
      sent.resolve();
      return initial.promise;
    }
    return json({ items: [phone()] });
  });
  const endpoint = upiApi.endpoints.customerUpis;
  const arg = { userId: customer.userId };
  const first = h.store.dispatch(endpoint.initiate(arg));
  dispose.push(() => first.unsubscribe());
  await sent.promise;
  await refreshCustomerReads(h.store, customer.userId, {
    accountId: one,
    branches: true,
  });
  initial.resolve(json({ items: [reserved] }));
  await vi.waitFor(() =>
    expect(endpoint.select(arg)(h.store.getState()).data?.items).toEqual([
      phone(),
    ]),
  );
  expect(calls).toBe(2);
});

it("never confirms a changed primary or mapping based on a malformed success response", async () => {
  const h = await fixture();
  const row = h.data.items[1];
  h.handlers.set("POST " + primaryUpiPath(row.upiId), () =>
    json({ ...row, upiAddress: "different@fixture-bank", isPrimary: true }),
  );
  await h.owner.submit(
    { kind: "primary", target: row, account: h.account() },
    route,
  );
  expect(h.owner.get().notice.kind).toBe("unknown");
  h.handlers.set("PATCH " + defaultUpiPath, () =>
    json({ accountId: one, upiAddress: phone().upiAddress }),
  );
  await h.owner.submit(
    {
      kind: "map",
      account: h.account(two),
      oldAccount: h.account(),
      target: phone(),
    },
    route,
  );
  expect(h.owner.get().notice.kind).toBe("unknown");
  expect(h.writes()).toHaveLength(2);
});

it("holds late PIN receipts only for the same verified customer and wipes inputs on leave", async () => {
  const h = await fixture();
  const done = deferred();
  h.handlers.set("POST " + upiPinPath("reset"), ({ body }) =>
    body.verificationChallengeId ? done.promise : verified(Date.now(), 202),
  );
  h.pins.choose("reset", route);
  await h.pins.run("request", route, pinFields);
  const final = h.pins.run("complete", route);
  await vi.waitFor(() => expect(h.writes()).toHaveLength(2));
  h.pins.leave(route);
  expect(h.pins.get()).toMatchObject({
    stage: "choose",
    notice: { kind: "unknown" },
  });
  done.resolve(json(null, 204));
  await final;
  expect(h.pins.get()).toMatchObject({
    stage: "choose",
    busy: false,
    notice: { kind: "confirmed" },
  });
  await h.pins.run("complete", route);
  expect(h.writes()).toHaveLength(2);
});

it("keeps generic 5xx write outcomes uncertain even when they carry a familiar error code", async () => {
  const h = await fixture();
  h.handlers.set("POST " + createUpiPath(one), () =>
    fail(500, "UPI_ADDRESS_UNAVAILABLE"),
  );
  await h.owner.submit(
    { kind: "create", account: h.account(), prefix: "demo2" },
    route,
  );
  expect(h.owner.get()).toMatchObject({
    recoverable: true,
    notice: { kind: "unknown" },
  });
  h.handlers.set("POST " + upiPinPath("change"), ({ body }) =>
    body.verificationChallengeId
      ? fail(500, "INVALID_UPI_PIN")
      : verified(Date.now(), 202),
  );
  h.pins.choose("change", route);
  await h.pins.run("request", route, { ...pinFields, currentPin: "012345" });
  await h.pins.run("complete", route);
  expect(h.pins.get()).toMatchObject({
    stage: "choose",
    notice: { kind: "unknown" },
  });
});

it("retires a PIN action on expiry while a dispatched receipt can still settle", async () => {
  const h = await fixture();
  const result = deferred();
  h.handlers.set("POST " + upiPinPath("reset"), ({ body }) =>
    body.verificationChallengeId ? result.promise : verified(Date.now(), 202),
  );
  h.pins.choose("reset", route);
  await h.pins.run("request", route, pinFields);
  const deadline = h.pins.get().until.wall;
  const final = h.pins.run("complete", route);
  await vi.waitFor(() => expect(h.writes()).toHaveLength(2));
  vi.spyOn(Date, "now").mockReturnValue(deadline + 1000);
  window.dispatchEvent(new Event("pageshow"));
  expect(h.pins.get()).toMatchObject({
    action: null,
    stage: "choose",
    notice: { kind: "unknown" },
  });
  result.resolve(json(null, 204));
  await final;
  expect(h.pins.get()).toMatchObject({
    stage: "choose",
    notice: { kind: "confirmed" },
  });
});

const readUpis = (h, identity = customer) =>
  h.store.dispatch(
    upiApi.endpoints.customerUpis.initiate(
      { userId: identity.userId },
      { forceRefetch: true, subscribe: false },
    ),
  );
const listRequests = (h) =>
  h.request.mock.calls.filter(
    ([{ path, method }]) => path === upisPath && method === "GET",
  );

it.each([429, 503])(
  "retains a sanitized %s UPI wait across cache reset, renewal, invalidations and write preflight",
  async (status) => {
    const h = await fixture();
    const wait = Date.now() + 180_000;
    const original = h.session.verifiedWorkSignal(customer);
    h.handlers.set("GET /upis", () =>
      fail(
        status,
        "BANK_PRIVATE_CODE",
        { privateAddress: "private@fixture-bank" },
        wait,
      ),
    );
    expect((await readUpis(h)).error).toMatchObject({ status, retryAt: wait });
    h.store.dispatch(upiApi.util.resetApiState());

    h.handlers.set("POST /auth/refresh", () =>
      json(access("renewed-upi-fixture")),
    );
    h.handlers.set("GET /accounts/" + one, (_args, token) =>
      token === "upi-fixture"
        ? { ...fail(401, "AUTHENTICATION_REQUIRED"), invalidBearer: true }
        : json(h.data.accounts.get(one)),
    );
    const details = await h.session.authorizedRequest({
      path: "/accounts/" + one,
      method: "GET",
      replay: "safe-read",
    });
    expect(details.status).toBe(200);
    expect(h.store.getState().auth.accessToken).toBe("renewed-upi-fixture");
    expect(h.session.verifiedWorkSignal(customer)).toBe(original);

    const held = await readUpis(h);
    expect(held.error).toEqual({ ...apiError(status), retryAt: wait });
    await refreshCustomerReads(h.store, customer.userId, { accountId: one });
    h.store.dispatch(upiApi.util.resetApiState());
    await h.owner.submit(
      { kind: "create", account: h.account(), prefix: "retry-name" },
      route,
    );
    expect(h.writes()).toEqual([]);
    expect(listRequests(h)).toHaveLength(1);
    const recorded = JSON.stringify([
      h.store.getState(),
      recordedActions.get(h.store),
    ]);
    for (const privateValue of [
      pin,
      "private@fixture-bank",
      "BANK_PRIVATE_CODE",
      "retry-name",
    ])
      expect(recorded).not.toContain(privateValue);

    vi.spyOn(Date, "now").mockReturnValue(wait);
    h.handlers.delete("GET /upis");
    expect((await readUpis(h)).data.items).toEqual(h.data.items);
    expect(listRequests(h)).toHaveLength(2);
  },
);

it("clears the UPI wait at sign-out, including when the same customer signs in again", async () => {
  const h = await fixture();
  h.handlers.set("GET /upis", () =>
    fail(429, "RATE_LIMIT_EXCEEDED", undefined, Date.now() + 180_000),
  );
  expect((await readUpis(h)).error.status).toBe(429);
  const previous = h.session.verifiedWorkSignal(customer);
  await h.session.signOut();
  expect(previous.aborted).toBe(true);
  const reauthenticate = (identity) =>
    h.session.acceptSignIn("customer", async () =>
      json({
        ...access("replacement-upi"),
        status: "AUTHENTICATED",
        user: identity,
      }),
    );
  expect(await reauthenticate(customer)).toBe(true);
  h.handlers.delete("GET /upis");
  expect((await readUpis(h)).data.items).toEqual(h.data.items);
  await h.session.signOut();
  const second = {
    ...customer,
    userId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0081",
  };
  h.handlers.set("GET /auth/me", () => json(second));
  expect(await reauthenticate(second)).toBe(true);
  expect((await readUpis(h)).error.status).toBe(401);
  expect((await readUpis(h, second)).data.items).toEqual(h.data.items);
  expect(listRequests(h)).toHaveLength(3);
});

it("ignores a late UPI Retry-After from a query aborted by session invalidation", async () => {
  const h = await fixture();
  const delayed = deferred();
  h.handlers.set("GET /upis", () => delayed.promise);
  const first = readUpis(h);
  await vi.waitFor(() => expect(listRequests(h)).toHaveLength(1));
  h.tabs.invalidate(true);
  expect(h.store.getState().auth.status).toBe("signed-out");
  const second = {
    ...customer,
    userId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0081",
  };
  h.handlers.set("GET /auth/me", () => json(second));
  expect(
    await h.session.acceptSignIn("customer", async () =>
      json({
        ...access("replacement-upi"),
        status: "AUTHENTICATED",
        user: second,
      }),
    ),
  ).toBe(true);
  h.handlers.delete("GET /upis");
  expect((await readUpis(h, second)).data.items).toEqual(h.data.items);
  delayed.resolve(fail(503, "PRIVATE_ERROR", undefined, Date.now() + 180_000));
  await first;
  expect((await readUpis(h, second)).data.items).toEqual(h.data.items);
  expect(listRequests(h)).toHaveLength(3);
  expect(JSON.stringify(h.store.getState())).not.toContain("PRIVATE_ERROR");
});

it.each(["SUSPENDED", "CLOSURE_COOLING"])(
  "allows removal while %s is current and refuses it at the exact deadline or after closing",
  async (status) => {
    const now = Math.floor(Date.now() / 1000) * 1000;
    vi.spyOn(Date, "now").mockReturnValue(now);
    const h = await fixture();
    const until =
      status === "SUSPENDED" ? "suspendedUntil" : "closureCoolingEndsAt";
    const uuid = h.data.items[1].upiId;
    const review = {
      kind: "delete",
      account: h.account(),
      target: h.data.items[1],
    };
    const initial = { status, [until]: iso(now + 10_000) };
    h.data.accounts.set(one, accountDetail(1, initial));
    h.handlers.set("DELETE " + upiDetailPath(uuid), () =>
      fail(409, "SCHEDULED_PAYMENT_DELETION_CONFIRMATION_REQUIRED", {
        affectedScheduledPaymentCount: 1,
      }),
    );
    expect(await h.owner.submit(review, route)).toEqual({ scheduleCount: 1 });
    vi.mocked(Date.now).mockReturnValue(now + 10_000);
    expect(await h.owner.submit(review, route, "schedule")).toHaveProperty(
      "message",
    );
    h.data.accounts.set(
      one,
      accountDetail(1, { status: "CLOSED", closedAt: iso(now + 10_000) }),
    );
    expect(await h.owner.submit(review, route)).toHaveProperty("message");
    expect(h.writes()).toHaveLength(1);
  },
);
