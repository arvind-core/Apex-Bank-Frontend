import axios from "axios";
import { afterEach, expect, it, vi } from "vitest";
import { createBankStore } from "@/app/store";
import { bankApi } from "@/shared/http/api";
import { createTransport } from "@/shared/http/client";
import {
  access,
  customer,
  deferred,
  memoryTabs,
} from "../../../tests/fixtures";
import {
  accountDetail,
  accountId,
  accountsApiPath,
} from "../../../tests/customer-data";
import {
  instant,
  lifecycleNow,
  nextProofId,
  otp,
  pendingCode,
  proofId,
  verifiedCode,
} from "../../../tests/lifecycle-data";
import { parseAccountDetails } from "./contracts";
import {
  availableOperation,
  durationHours,
  parseLifecycleStage,
  parseLifecycleState,
} from "./lifecycle-contract";
import { createCustomerLifecycle } from "./lifecycle-operation";
import {
  customerApi,
  currentLifecycleDetail,
  freshCustomerRead,
  lifecycleDetailRead,
} from "./queries";

const a = accountId(1);
const b = accountId(2);
const root = (id) => accountsApiPath + "/" + id;
const start = (id = a) => root(id) + "/lifecycle-verification";
const verify = (id = a, challengeId = proofId) =>
  start(id) + "/" + challengeId + "/verify";
const final = (operation = "suspend", id = a) => root(id) + "/" + operation;
const candidate = "/api/v1/auth/refresh";
const identity = "/api/v1/auth/me";
const arg = { accountId: a, userId: customer.userId };
const clientSkew = 6 * 60 * 60 * 1000;
const until = instant(lifecycleNow + 200_000);

const json = (data, status = 200, headers = {}) => ({
  data: JSON.stringify(data),
  status,
  headers: { "content-type": "application/json", ...headers },
});
const failure = (status, code, headers) =>
  json({ code, message: "Raw internal message" }, status, headers);
const invalidBearer = () =>
  failure(401, "AUTHENTICATION_REQUIRED", {
    "www-authenticate": 'Bearer error="invalid_token"',
  });
const lifecycleState = (status, fields) => ({
  accountId: a,
  status,
  suspendedUntil: status === "SUSPENDED" ? until : null,
  ...fields,
});
const disposables = [];
afterEach(() => {
  disposables.splice(0).forEach((dispose) => dispose());
  vi.restoreAllMocks();
});

async function setup({ initial = accountDetail(1), handlers = {} } = {}) {
  let time = Date.now();
  let mono = 12_000;
  let wall = lifecycleNow + clientSkew;
  let server = lifecycleNow;
  vi.spyOn(Date, "now").mockImplementation(() => wall);
  vi.spyOn(performance, "now").mockImplementation(() => mono);
  let rotation = 0;
  const actions = [];
  const unexpected = [];
  const accounts = new Map([
    [a, initial],
    [b, accountDetail(2, { accountType: "CURRENT" })],
  ]);
  const detailHandlers = new Map();
  const routes = new Map([
    [start(), () => json(pendingCode(server))],
    [verify(), () => json(verifiedCode(server))],
    [
      final(),
      () => {
        accounts.set(
          a,
          accountDetail(1, {
            status: "SUSPENDED",
            updatedAt: instant(server),
            suspendedUntil: until,
          }),
        );
        return json(lifecycleState("SUSPENDED"));
      },
    ],
    [
      final("reactivate"),
      () => {
        accounts.set(a, accountDetail(1, { updatedAt: instant(server) }));
        return json(lifecycleState("ACTIVE", { suspendedUntil: undefined }));
      },
    ],
  ]);
  const tabs = memoryTabs();
  const adapter = vi.fn(async (req) => {
    const { url, method } = req;
    if (url === candidate && method === "post") {
      rotation++;
      return (
        handlers.refresh?.(rotation) ??
        json({
          ...access("synthetic-" + rotation),
          expiresAt: instant(time + 300_000),
        })
      );
    }
    if (url === identity && method === "get")
      return handlers.identity?.(rotation) ?? json(customer);
    if (url === "/api/v1/auth/logout" && method === "post")
      return json(null, 204);
    if (method === "get") {
      const id = url.slice(accountsApiPath.length + 1);
      if (url === root(id) && accounts.has(id)) {
        return (
          detailHandlers.get(id)?.(req) ??
          json(accounts.get(id), 200, {
            date: new Date(server).toUTCString(),
          })
        );
      }
    }
    if (method === "post" && routes.has(url)) return routes.get(url)(req);
    unexpected.push([method, url]);
    throw Error("Unexpected synthetic traffic");
  });
  const middleware = bankApi.middleware;
  const spy = vi.spyOn(bankApi, "middleware").mockImplementation((api) => {
    const invoke = middleware(api);
    return (next) => {
      const forward = invoke(next);
      return (action) => {
        actions.push(action);
        return forward(action);
      };
    };
  });
  const { store, session } = createBankStore({
    request: createTransport(axios.create({ adapter })),
    tabs,
    now: () => time,
  });
  spy.mockRestore();
  disposables.push(() => {
    session.dispose();
    expect(unexpected).toEqual([]);
  });
  await session.restore("customer");
  const createKey = vi.fn(() => crypto.randomUUID());
  const owner = createCustomerLifecycle({
    mono: () => mono,
    wall: () => wall,
    createKey,
  });
  owner.connect(store, customer, session.verifiedWorkSignal(customer));

  function review(
    operation = "SUSPEND",
    hours = operation === "SUSPEND" ? 72 : undefined,
    id = a,
  ) {
    const account = parseAccountDetails(accounts.get(id), id);
    // A detail GET samples bank time. Mirror that shape for the review snapshot.
    account.lifecycleClock = { server, mono, wall };
    return owner.review(account, operation, hours);
  }
  return {
    owner,
    adapter,
    routes,
    detailHandlers,
    tabs,
    accounts,
    store,
    session,
    createKey,
    review,
    actions,
    view: (id = a) => owner.get().views.get(id),
    calls: () => adapter.mock.calls.map(([request]) => request),
    posts: () =>
      adapter.mock.calls
        .map(([request]) => request)
        .filter(
          ({ method, url }) =>
            method === "post" && url.startsWith(accountsApiPath),
        ),
    advance(amount, { sessionTime = true } = {}) {
      server += amount;
      mono += amount;
      wall += amount;
      if (sessionTime) time += amount;
    },
    setWall: (sample) => {
      wall = sample;
    },
    server: () => server,
    sessionTime: () => time,
    clock: () => ({ mono, wall }),
  };
}

function assertPost(request, url, body, key) {
  expect(request.url).toBe(url);
  expect(request.method).toBe("post");
  expect(request.params).toBeUndefined();
  expect(JSON.parse(request.data)).toEqual(body);
  expect(request.headers.get("content-type")).toBe("application/json");
  expect(request.headers.get("authorization")).toMatch(/^Bearer synthetic-/);
  expect(
    Object.entries(request.headers.toJSON()).filter(
      ([name]) => name.toLowerCase() === "idempotency-key",
    ),
  ).toEqual(key ? [["Idempotency-Key", key]] : []);
}

async function proof(f, operation) {
  expect(f.review(operation)).toBe(true);
  await f.owner.sendCode(a);
  expect(f.view().kind).toBe("otp");
  await f.owner.verifyCode(a, otp);
  expect(f.view().kind).toBe("confirm");
}

it.each([
  ["24", "", "", 24],
  ["72", "", "", 72],
  ["168", "", "", 168],
  ["custom", "hours", "1", 1],
  ["custom", "hours", "2160", 2160],
  ["custom", "days", "90", 2160],
  ["custom", "days", "91", null],
  ["custom", "hours", "2161", null],
  ["", "", "", null],
  ...[
    "",
    "0",
    "-1",
    "+1",
    "1.2",
    "2e1",
    "1\\n",
    " 3",
    "two",
    "1".repeat(400),
  ].map((value) => ["custom", "hours", value, null]),
])("validates exact duration %s %s %s", (choice, unit, input, expected) => {
  expect(durationHours(choice, unit, input)).toBe(expected);
});

it("preserves the exact reviewed request, leading zeros and a single key without putting secrets in Redux", async () => {
  const f = await setup();
  expect(f.review("SUSPEND", 0)).toBe(false);
  expect(f.review("REACTIVATE", 72)).toBe(false);
  expect(
    f.owner.review({ accountId: "../abc", status: "ACTIVE" }, "SUSPEND", 72),
  ).toBe(false);
  expect(f.review()).toBe(true);
  const pending = deferred();
  f.routes.set(start(), () => pending.promise);
  const run = f.owner.sendCode(a);
  expect(f.owner.sendCode(a)).toBeUndefined();
  pending.resolve(json(pendingCode()));
  await run;
  expect(f.view().kind).toBe("otp");
  await f.owner.sendCode(a);
  expect(f.posts()).toHaveLength(1);
  f.advance(20_000);
  f.routes.set(start(), () =>
    json(
      pendingCode(f.server(), {
        challengeId: nextProofId,
        resendOutcome: "REQUESTED",
      }),
    ),
  );
  await f.owner.sendCode(a);
  f.routes.set(verify(a, nextProofId), () =>
    json(verifiedCode(f.server(), { challengeId: nextProofId })),
  );
  await f.owner.verifyCode(a, otp);
  expect(f.view().kind).toBe("confirm");
  expect(f.posts()).toHaveLength(3);
  const finalAction = f.owner.confirm(a);
  expect(f.owner.confirm(a)).toBeUndefined();
  await finalAction;
  const calls = f.posts();
  const key = f.createKey.mock.results[0].value;
  expect(f.createKey).toHaveBeenCalledTimes(1);
  assertPost(
    calls[0],
    start(),
    { operation: "SUSPEND", durationHours: 72 },
    key,
  );
  assertPost(
    calls[1],
    start(),
    { operation: "SUSPEND", durationHours: 72 },
    key,
  );
  assertPost(calls[2], verify(a, nextProofId), { code: otp });
  assertPost(
    calls[3],
    final(),
    { durationHours: 72, verificationChallengeId: nextProofId },
    key,
  );
  expect(calls).toHaveLength(4);
  expect(f.view()).toMatchObject({
    kind: "confirmed",
    checked: true,
    confirmed: { status: "SUSPENDED" },
  });
  expect(currentLifecycleDetail(f.store, arg)).toMatchObject({
    status: "SUSPENDED",
  });
  const internal = JSON.stringify([f.store.getState(), f.actions]);
  for (const secret of [key, proofId, nextProofId, '"code":"' + otp + '"']) {
    expect(internal).not.toContain(secret);
  }
});

it("abandons a pending request on account switch and requires another intent after editing a duration", async () => {
  const f = await setup();
  const first = deferred();
  f.routes.set(start(), () => first.promise);
  expect(f.review()).toBe(true);
  const run = f.owner.sendCode(a);
  await vi.waitFor(() => expect(f.posts()).toHaveLength(1));
  f.owner.leave(a);
  first.resolve(json(pendingCode()));
  await run;
  expect(f.view()).toBeUndefined();
  expect(f.review("SUSPEND", 24, b)).toBe(true);
  f.routes.set(start(b), () => json(pendingCode()));
  await f.owner.sendCode(b);
  expect(f.view()).toBeUndefined();
  f.owner.leave(b);
  expect(f.review("SUSPEND", 168)).toBe(true);
  f.routes.set(start(), () => json(pendingCode()));
  await f.owner.sendCode(a);
  const keys = f.createKey.mock.results.map(({ value }) => value);
  expect(new Set(keys).size).toBe(3);
  assertPost(
    f.posts()[1],
    start(b),
    { operation: "SUSPEND", durationHours: 24 },
    keys[1],
  );
  assertPost(
    f.posts()[2],
    start(),
    { operation: "SUSPEND", durationHours: 168 },
    keys[2],
  );
});

it("reactivates without duration and treats an already active reply as status", async () => {
  const f = await setup({
    initial: accountDetail(1, { status: "SUSPENDED", suspendedUntil: until }),
  });
  await proof(f, "REACTIVATE");
  await f.owner.confirm(a);
  const key = f.createKey.mock.results[0].value;
  assertPost(f.posts()[0], start(), { operation: "REACTIVATE" }, key);
  assertPost(f.posts()[1], verify(), { code: otp });
  assertPost(
    f.posts()[2],
    final("reactivate"),
    { verificationChallengeId: proofId },
    key,
  );
  expect(f.view()).toMatchObject({
    kind: "confirmed",
    checked: true,
    confirmed: { status: "ACTIVE" },
  });
  expect(currentLifecycleDetail(f.store, arg)).toMatchObject({
    status: "ACTIVE",
  });
});

it.each([201, 202, 204])(
  "rejects status %s for every challenge or state response",
  (status) => {
    const metadata = { meta: { status } };
    const context = { sent: 100, received: 100 };
    expect(
      parseLifecycleStage({ ...metadata, data: pendingCode() }, context),
    ).toBeNull();
    expect(
      parseLifecycleStage(
        { ...metadata, data: verifiedCode() },
        { ...context, verification: true, previous: { id: proofId } },
      ),
    ).toBeNull();
    expect(
      parseLifecycleState({ ...metadata, data: lifecycleState("ACTIVE") }, a),
    ).toBeNull();
  },
);

it("validates strict instants, proof binding and optional serialized timing", () => {
  const result = (data) => ({ data, meta: { status: 200 } });
  const previous = { id: proofId, expires: 2010 };
  const timing = { sent: 100, received: 101, previous };
  for (const fields of [
    { challengeId: "not-a-uuid" },
    { expiresAt: "2026-02-30T00:00:00Z" },
    { serverTime: "soon" },
    { resendAvailableAt: "yesterday" },
    { resendOutcome: "UNKNOWN" },
    { status: "OK" },
    { codeLength: "6" },
  ])
    expect(
      parseLifecycleStage(result(pendingCode(lifecycleNow, fields)), timing),
    ).toBeNull();
  const legacy = pendingCode(lifecycleNow, {
    codeLength: undefined,
    resendAvailableAt: undefined,
  });
  expect(parseLifecycleStage(result(legacy), timing)).toMatchObject({
    length: undefined,
    resend: null,
    expires: 2010,
  });
  expect(
    parseLifecycleStage(
      result(verifiedCode(lifecycleNow, { challengeId: nextProofId })),
      { ...timing, verification: true },
    ),
  ).toBeNull();
  expect(
    parseLifecycleStage(result(pendingCode()), {
      ...timing,
      verification: true,
    }),
  ).toBeNull();
  expect(
    parseLifecycleStage(
      result(verifiedCode(lifecycleNow, { consumptionExpiresAt: undefined })),
      timing,
    ),
  ).toMatchObject({ verified: true, expires: 120_100 });
  expect(
    parseLifecycleState(
      result(lifecycleState("SUSPENDED", { accountId: b })),
      a,
    ),
  ).toBeNull();
  expect(
    parseLifecycleState(
      result(lifecycleState("SUSPENDED", { suspendedUntil: null })),
      a,
    ),
  ).toBeNull();
  expect(
    parseLifecycleState(
      result(lifecycleState("ACTIVE", { suspendedUntil: undefined })),
      a,
    )?.status,
  ).toBe("ACTIVE");
  expect(
    parseLifecycleState(result(lifecycleState("UNRECOGNIZED")), a),
  ).toBeNull();
});

it("keeps a reused deadline, handles wrong codes and ends an exhausted challenge", async () => {
  const f = await setup();
  f.review();
  await f.owner.sendCode(a);
  const firstExpiry = f.view().expires;
  f.advance(20_000);
  f.routes.set(start(), () =>
    json(pendingCode(f.server(), { resendOutcome: "REUSED" })),
  );
  await f.owner.sendCode(a);
  expect(f.view()).toMatchObject({ expires: firstExpiry, rotation: 1 });
  f.routes.set(verify(), () => failure(400, "INVALID_OTP"));
  await f.owner.verifyCode(a, "001235");
  expect(f.view().message).toMatch(/did not match/);
  f.routes.set(verify(), () => failure(409, "OTP_ATTEMPTS_EXCEEDED"));
  await f.owner.verifyCode(a, "001235");
  expect(f.view()).toMatchObject({ kind: "rejected", checked: true });
  expect(f.view().message).toMatch(/no attempts left/);
  f.owner.dismiss(a);
  expect(f.review()).toBe(true);
});

it("stops at the exclusive pending and proof boundaries even with a skewed or changing wall clock", async () => {
  const f = await setup();
  f.review();
  await f.owner.sendCode(a);
  f.advance(300_000);
  f.setWall(lifecycleNow - clientSkew);
  await f.owner.verifyCode(a, otp);
  expect(f.posts()).toHaveLength(1);
  expect(f.view().kind).toBe("rejected");
  f.owner.dismiss(a);
  await proof(f);
  f.advance(120_000);
  await f.owner.confirm(a);
  expect(f.posts()).toHaveLength(3);
  expect(f.view().kind).toBe("rejected");
});

it("recovers delivery and verification uncertainty with the same start, without replaying the code or confirming", async () => {
  const f = await setup();
  f.review();
  f.routes.set(start(), () => Promise.reject(new Error("network")));
  await f.owner.sendCode(a);
  expect(f.view().kind).toBe("delivery");
  f.routes.set(start(), () => json(pendingCode()));
  await f.owner.sendCode(a);
  f.routes.set(verify(), () => Promise.reject(new Error("network")));
  await f.owner.verifyCode(a, otp);
  expect(f.view().kind).toBe("verify-unknown");
  f.routes.set(start(), () => json(verifiedCode()));
  await f.owner.sendCode(a);
  expect(f.view().kind).toBe("confirm");
  expect(f.posts().map(({ url }) => url)).toEqual([
    start(),
    start(),
    verify(),
    start(),
  ]);
  const repeated = f.posts().filter(({ url }) => url === start());
  expect(
    new Set(repeated.map(({ headers }) => headers.get("Idempotency-Key"))).size,
  ).toBe(1);
});

it("reconciles a lost result through GETs after a failed check and never resends a successful POST", async () => {
  const f = await setup();
  await proof(f);
  f.routes.set(final(), () => {
    f.accounts.set(
      a,
      accountDetail(1, { status: "SUSPENDED", suspendedUntil: until }),
    );
    return Promise.reject(new Error("response lost"));
  });
  await f.owner.confirm(a);
  expect(f.view().kind).toBe("unknown");
  f.detailHandlers.set(a, () => failure(503, "SERVICE_UNAVAILABLE"));
  await f.owner.checkAccount(a);
  expect(f.view()).toMatchObject({
    kind: "unknown",
    checked: false,
    checkError: true,
    canReplay: false,
  });
  f.detailHandlers.delete(a);
  await f.owner.checkAccount(a);
  expect(f.view()).toMatchObject({
    kind: "reconciled",
    checked: true,
  });
  expect(f.view()).not.toHaveProperty("confirmed");
  expect(currentLifecycleDetail(f.store, arg)).toMatchObject({
    status: "SUSPENDED",
  });
  expect(f.posts()).toHaveLength(3);
});

it.each(["current status", "conflict"])(
  "replays only the exact final request and handles %s",
  async (result) => {
    const f = await setup();
    await proof(f);
    f.routes.set(final(), () => json({ accountId: b, status: "ACTIVE" }));
    await f.owner.confirm(a);
    await f.owner.checkAccount(a);
    expect(f.view()).toMatchObject({ kind: "unknown", canReplay: true });
    f.routes.set(final(), () =>
      result === "conflict"
        ? failure(409, "IDEMPOTENCY_CONFLICT")
        : json(lifecycleState("CLOSURE_COOLING")),
    );
    if (result !== "conflict") {
      f.accounts.set(
        a,
        accountDetail(1, {
          status: "CLOSURE_COOLING",
          closureCoolingEndsAt: until,
        }),
      );
    }
    await f.owner.retryFinal(a);
    const [, , first, second] = f.posts();
    expect(second.data).toBe(first.data);
    expect(second.headers.get("Idempotency-Key")).toBe(
      first.headers.get("Idempotency-Key"),
    );
    expect(f.view().kind).toBe(
      result === "conflict" ? "rejected" : "confirmed",
    );
    expect(f.view().checked).toBe(true);
    f.owner.dismiss(a);
    expect(f.view()).toBeUndefined();
  },
);

it.each([
  [409, "ACCOUNT_SUSPENSION_NOT_ALLOWED", /upcoming payment/],
  [403, "STRONG_AUTHENTICATION_REQUIRED", /current verification/],
  [404, "ACCOUNT_NOT_FOUND", /unavailable/],
  [409, "ACCOUNT_CLOSED", /closed account/],
])(
  "handles definitive business status %s %s and allows exit",
  async (status, code, message) => {
    const f = await setup();
    f.review();
    f.routes.set(start(), () => failure(status, code));
    await f.owner.sendCode(a);
    expect(f.view()).toMatchObject({
      kind: "rejected",
      message,
      checked: true,
    });
    expect(f.store.getState().auth.status).toBe("verified");
    f.owner.dismiss(a);
    expect(f.review()).toBe(true);
  },
);

it("retains the final state across navigation and a failed post-success detail read", async () => {
  const f = await setup();
  await proof(f);
  const slow = deferred();
  f.routes.set(final(), () => slow.promise);
  const run = f.owner.confirm(a);
  await vi.waitFor(() => expect(f.posts()).toHaveLength(3));
  f.owner.leave(a);
  f.detailHandlers.set(a, () => failure(503, "INTERNAL_FAILURE"));
  slow.resolve(json(lifecycleState("SUSPENDED")));
  await run;
  expect(f.view(b)).toBeUndefined();
  expect(f.view()).toMatchObject({
    kind: "confirmed",
    checkError: true,
    confirmed: { status: "SUSPENDED" },
  });
  f.detailHandlers.delete(a);
  await f.owner.checkAccount(a);
  expect(f.posts()).toHaveLength(3);
  expect(f.view()).toMatchObject({ kind: "confirmed", checked: true });
});

it("aborts an old detail refresh so it cannot overwrite a confirmed result", async () => {
  const f = await setup();
  await proof(f);
  const commit = deferred();
  f.routes.set(final(), () => commit.promise);
  const run = f.owner.confirm(a);
  await vi.waitFor(() => expect(f.posts()).toHaveLength(3));
  const old = deferred();
  f.detailHandlers.set(a, () => old.promise);
  const read = freshCustomerRead(f.store, "customerAccountDetails", arg);
  f.detailHandlers.delete(a);
  f.accounts.set(
    a,
    accountDetail(1, { status: "SUSPENDED", suspendedUntil: until }),
  );
  commit.resolve(json(lifecycleState("SUSPENDED")));
  await run;
  old.resolve(json(accountDetail(1)));
  await read;
  const detail = customerApi.endpoints.customerAccountDetails.select(arg)(
    f.store.getState(),
  );
  expect(detail.data.status).toBe("SUSPENDED");
});

it("requires a read after the final outcome and leaves a retained response immutable", async () => {
  let activeIdentity = customer;
  const f = await setup({ handlers: { identity: () => json(activeIdentity) } });
  await proof(f);
  const commit = deferred();
  f.routes.set(final(), () => commit.promise);
  const run = f.owner.confirm(a);
  await vi.waitFor(() => expect(f.posts()).toHaveLength(3));
  const before = lifecycleDetailRead(f.store, arg);
  f.detailHandlers.set(a, () => failure(503, "SERVICE_UNAVAILABLE"));
  commit.resolve(json(lifecycleState("SUSPENDED")));
  await run;
  f.owner.observe(a, before.data, true);
  expect(f.view()).toMatchObject({
    kind: "confirmed",
    checked: false,
    readBeforeResult: before.requestId,
  });
  const receipt = f.view().confirmed;
  expect(Object.isFrozen(receipt)).toBe(true);

  f.owner.leave(a);
  f.detailHandlers.delete(a);
  f.accounts.set(
    a,
    accountDetail(1, { updatedAt: instant(lifecycleNow + 400_000) }),
  );
  const after = await freshCustomerRead(f.store, "customerAccountDetails", arg);
  f.owner.observe(a, after.data, true);
  expect(f.view()).toMatchObject({
    kind: "confirmed",
    checked: true,
    checkError: false,
  });
  expect(f.view().confirmed).toBe(receipt);
  expect(f.view().confirmed).toMatchObject({
    status: "SUSPENDED",
    suspendedUntil: until,
  });
  expect(currentLifecycleDetail(f.store, arg).status).toBe("ACTIVE");
  const listener = vi.fn();
  const unsubscribe = f.owner.subscribe(listener);
  f.advance(1000);
  f.owner.observe(a, after.data, true);
  expect(listener).not.toHaveBeenCalled();
  unsubscribe();
  expect(f.posts()).toHaveLength(3);
  await f.session.signOut();
  expect(f.view()).toBeUndefined();
  expect(f.view(b)).toBeUndefined();
  activeIdentity = {
    ...customer,
    userId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  };
  expect(
    await f.session.acceptSignIn("customer", () => ({
      status: 200,
      data: {
        ...access(),
        expiresAt: instant(f.sessionTime() + 300_000),
        status: "AUTHENTICATED",
        user: activeIdentity,
      },
    })),
  ).toBe(true);
  f.owner.connect(
    f.store,
    activeIdentity,
    f.session.verifiedWorkSignal(activeIdentity),
  );
  expect(f.view()).toBeUndefined();
  f.owner.observe(a, after.data, true);
  expect(f.view()).toBeUndefined();
});

it("ignores pre-result matching evidence and cannot replay after a newer matching read", async () => {
  const f = await setup();
  await proof(f);
  const commit = deferred();
  f.routes.set(final(), async () => {
    await commit.promise;
    throw new Error("response lost");
  });
  const run = f.owner.confirm(a);
  await vi.waitFor(() => expect(f.posts()).toHaveLength(3));
  const suspended = accountDetail(1, {
    status: "SUSPENDED",
    suspendedUntil: until,
  });
  f.accounts.set(a, suspended);
  const before = await freshCustomerRead(
    f.store,
    "customerAccountDetails",
    arg,
  );
  commit.resolve();
  await run;
  f.owner.observe(a, before.data, true);
  expect(f.view()).toMatchObject({
    kind: "unknown",
    readBeforeResult: before.requestId,
  });

  f.accounts.set(a, accountDetail(1));
  await f.owner.checkAccount(a);
  expect(f.view()).toMatchObject({ kind: "unknown", canReplay: true });
  f.accounts.set(a, suspended);
  const after = await freshCustomerRead(f.store, "customerAccountDetails", arg);
  await f.owner.retryFinal(a);
  expect(f.posts()).toHaveLength(3);
  f.owner.observe(a, after.data, true);
  expect(f.view()).toMatchObject({ kind: "reconciled", checked: true });
  expect(f.view().confirmed).toBeUndefined();
  expect(f.view().canReplay).toBeUndefined();
});

it("uses the existing single-flight renewal and verifies identity before the next write", async () => {
  const f = await setup();
  f.review();
  f.routes.set(start(), () =>
    json(pendingCode(f.server(), { expiresAt: instant(f.server() + 900_000) })),
  );
  await f.owner.sendCode(a);
  f.advance(300_000);
  f.detailHandlers.set(b, ({ headers }) =>
    headers.get("Authorization") === "Bearer synthetic-1"
      ? invalidBearer()
      : json(f.accounts.get(b)),
  );
  const before = f.calls().length;
  const code = f.owner.verifyCode(a, otp);
  const anotherRead = f.session.authorizedRequest({
    path: root(b).slice("/api/v1".length),
    replay: "safe-read",
  });
  await code;
  await anotherRead;
  const traffic = f
    .calls()
    .slice(before)
    .map(({ url }) => url);
  expect(traffic.filter((url) => url === candidate)).toHaveLength(1);
  expect(traffic.indexOf(identity)).toBeLessThan(traffic.indexOf(verify()));
  expect(f.posts().at(-1).headers.get("authorization")).toBe(
    "Bearer synthetic-2",
  );
});

it.each(["unavailable", "changed identity"])(
  "blocks the next write when renewal has %s",
  async (issue) => {
    const f = await setup({
      handlers: {
        refresh: (rotation) =>
          rotation === 2 && issue === "unavailable"
            ? failure(503, "SERVICE_UNAVAILABLE")
            : undefined,
        identity: (rotation) =>
          rotation === 2 && issue === "changed identity"
            ? json({ ...customer, userId: b })
            : undefined,
      },
    });
    f.review();
    f.routes.set(start(), () =>
      json(
        pendingCode(f.server(), { expiresAt: instant(f.server() + 900_000) }),
      ),
    );
    await f.owner.sendCode(a);
    f.advance(300_000);
    await f.owner.verifyCode(a, otp);
    expect(f.posts()).toHaveLength(1);
    expect(f.view()).toBeUndefined();
    expect(f.store.getState().auth.status).not.toBe("verified");
  },
);

it.each(["logout", "other tab", "replacement"])(
  "discards a late verification on %s",
  async (event) => {
    let activeIdentity = customer;
    const f = await setup({
      handlers: { identity: () => json(activeIdentity) },
    });
    f.review();
    await f.owner.sendCode(a);
    const wait = deferred();
    f.routes.set(verify(), () => wait.promise);
    const run = f.owner.verifyCode(a, otp);
    await vi.waitFor(() => expect(f.posts()).toHaveLength(2));
    if (event === "logout") await f.session.signOut();
    if (event === "other tab") f.tabs.invalidate(true);
    if (event === "replacement") {
      activeIdentity = {
        ...customer,
        userId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      };
      const replacement = await f.session.acceptSignIn("customer", () => ({
        status: 200,
        data: {
          ...access(),
          expiresAt: instant(f.sessionTime() + 300_000),
          status: "AUTHENTICATED",
          user: activeIdentity,
        },
      }));
      expect(replacement).toBe(true);
      f.owner.connect(
        f.store,
        activeIdentity,
        f.session.verifiedWorkSignal(activeIdentity),
      );
      expect(f.review("SUSPEND", 24, b)).toBe(true);
    }
    wait.resolve(json(verifiedCode()));
    await run;
    expect(f.view()).toBeUndefined();
    if (event === "replacement") expect(f.view(b).kind).toBe("review");
    expect(f.posts()).toHaveLength(2);
  },
);

it("hands invalid bearer after final dispatch to the coordinator without POST replay", async () => {
  const f = await setup();
  await proof(f);
  f.routes.set(final(), invalidBearer);
  await f.owner.confirm(a);
  expect(f.posts()).toHaveLength(3);
  expect(f.store.getState().auth).toMatchObject({
    status: "signed-out",
    reauthenticate: "check-account-controls",
  });
  expect(f.session.returnTarget.consume("CUSTOMER")).toBe(
    "/customer/accounts/" + a,
  );
  expect(f.view()).toBeUndefined();
});

it("honors Retry-After across leaving and returning without automatic POST", async () => {
  const f = await setup();
  f.review();
  f.routes.set(start(), () =>
    failure(429, "RATE_LIMITED", { "retry-after": "10" }),
  );
  await f.owner.sendCode(a);
  expect(f.view().kind).toBe("review");
  f.owner.leave(a);
  expect(f.review()).toBe(false);
  f.advance(10_000);
  expect(f.posts()).toHaveLength(1);
  expect(f.review()).toBe(true);
});

it("expires replay retention and a cooling review without sending a stale write", async () => {
  const cooling = accountDetail(1, {
    status: "CLOSURE_COOLING",
    closureCoolingEndsAt: until,
  });
  const f = await setup({ initial: cooling });
  expect(
    availableOperation(parseAccountDetails(cooling, a), {
      wall: lifecycleNow,
      mono: 0,
    }),
  ).toBe("REACTIVATE");
  expect(f.review("REACTIVATE")).toBe(true);
  f.advance(200_000);
  await f.owner.sendCode(a);
  expect(f.posts()).toHaveLength(0);
  expect(f.view().kind).toBe("rejected");
  f.owner.dismiss(a);
  f.accounts.set(a, accountDetail(1));
  await proof(f);
  f.routes.set(final(), () => failure(503, "INTERNAL_FAILURE"));
  await f.owner.confirm(a);
  await f.owner.checkAccount(a);
  expect(f.view().canReplay).toBe(true);
  f.advance(24 * 60 * 60 * 1000, { sessionTime: false });
  await f.owner.retryFinal(a);
  expect(f.view()).toMatchObject({
    kind: "unknown",
    checked: true,
    canReplay: false,
  });
  expect(f.posts()).toHaveLength(3);
});

it("allows a correct code after a wrong code, while keeping verification separate from confirmation", async () => {
  const f = await setup();
  f.review();
  await f.owner.sendCode(a);
  f.routes.set(verify(), () => failure(400, "INVALID_OTP"));
  await f.owner.verifyCode(a, "000001");
  expect(f.view().kind).toBe("otp");
  f.routes.set(verify(), () => json(verifiedCode()));
  await f.owner.verifyCode(a, otp);
  expect(f.view().kind).toBe("confirm");
  expect(f.posts().map(({ url }) => url)).toEqual([
    start(),
    verify(),
    verify(),
  ]);
});

it.each([
  "CHALLENGE_EXPIRED",
  "INVALID_CHALLENGE",
  "CHALLENGE_ALREADY_CONSUMED",
])("discards an unusable challenge on %s", async (code) => {
  const f = await setup();
  f.review();
  await f.owner.sendCode(a);
  f.routes.set(verify(), () =>
    failure(code === "INVALID_CHALLENGE" ? 400 : 409, code),
  );
  await f.owner.verifyCode(a, otp);
  expect(f.view()).toMatchObject({ kind: "rejected", checked: true });
  expect(f.owner.verifyCode(a, otp)).toBeUndefined();
  expect(f.posts()).toHaveLength(2);
});

it.each(["OTP_POLICY_UNAVAILABLE", "OTP_DELIVERY_UNAVAILABLE"])(
  "only retries %s on request and retains the same key",
  async (code) => {
    const f = await setup();
    f.review();
    f.routes.set(start(), () => failure(503, code));
    await f.owner.sendCode(a);
    expect(f.view().kind).toBe("delivery");
    expect(f.posts()).toHaveLength(1);
    f.routes.set(start(), () => json(pendingCode()));
    await f.owner.sendCode(a);
    expect(f.view().kind).toBe("otp");
    const [first, again] = f.posts();
    expect(again.headers.get("Idempotency-Key")).toBe(
      first.headers.get("Idempotency-Key"),
    );
  },
);

it("does not start verification for a different lifecycle version", async () => {
  const f = await setup();
  f.review();
  f.accounts.set(a, accountDetail(1, { updatedAt: instant(lifecycleNow) }));
  await f.owner.sendCode(a);
  expect(f.posts()).toHaveLength(0);
  expect(f.view()).toMatchObject({ kind: "rejected", checked: true });
});

it("ends pending verification if the clock advances while the browser is suspended", async () => {
  const f = await setup();
  f.review();
  await f.owner.sendCode(a);
  f.setWall(f.clock().wall + 300_000);
  await f.owner.verifyCode(a, otp);
  expect(f.posts()).toHaveLength(1);
  expect(f.view().kind).toBe("rejected");
});
