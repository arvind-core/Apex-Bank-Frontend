import axios from "axios";
import { afterEach, expect, it, vi } from "vitest";
import { createBankStore } from "@/app/store";
import { bankApi } from "@/shared/http/api";
import { createTransport } from "@/shared/http/client";
import { formatInr } from "@/shared/format";
import {
  accountDetail,
  accountId,
  accountPage,
  accountRow,
  accountsApiPath,
  branchesApiPath,
  createdAccount,
  dashboardApiPath,
  emptyDashboard,
  openingBranches,
  openingTypes,
  typesApiPath,
} from "../../../tests/customer-data";
import {
  access,
  admin,
  customer,
  deferred,
  memoryTabs,
} from "../../../tests/fixtures";
import { parseOpeningBranches, parseOpeningTypes } from "./contracts";
import { createCustomerOpening } from "./opening-operation";
import { customerApi } from "./queries";

const paths = {
  refresh: "/api/v1/auth/refresh",
  me: "/api/v1/auth/me",
  logout: "/api/v1/auth/logout",
};
const arg = { userId: customer.userId };
const review = { type: openingTypes().items[0], branch: openingBranches[0] };
const failure = (status, code, headers) =>
  reply({ code, message: "synthetic internal text" }, status, headers);
const reply = (data, status = 200, headers) => ({
  data: JSON.stringify(data),
  status,
  headers: { "content-type": "application/json", ...headers },
});
const invalidBearer = () =>
  failure(401, "AUTHENTICATION_REQUIRED", {
    "www-authenticate": 'Bearer error="invalid_token"',
  });
const exact = (balance) => ({
  ...reply(createdAccount(), 201),
  data: JSON.stringify(createdAccount()).replace('"15.23"', balance),
});

const sessions = [];
afterEach(() => {
  for (const session of sessions.splice(0)) session.dispose();
  vi.restoreAllMocks();
});

async function setup(handlers = {}) {
  const actions = [];
  const middleware = bankApi.middleware;
  const recording = vi
    .spyOn(bankApi, "middleware")
    .mockImplementation((api) => {
      const invoke = middleware(api);
      return (next) => {
        const forward = invoke(next);
        return (action) => {
          actions.push(action);
          return forward(action);
        };
      };
    });
  const tabs = memoryTabs();
  let time = Date.now();
  let expiresAt;
  let rotations = 0;
  const adapter = vi.fn(async (request) => {
    const { url, method } = request;
    if (url === paths.refresh) {
      rotations += 1;
      expiresAt = time + 300_000;
      return (
        handlers.refresh?.(rotations) ??
        reply({
          ...access("fixture-" + rotations),
          expiresAt: new Date(expiresAt).toISOString(),
        })
      );
    }
    if (url === paths.me) return handlers.me?.(rotations) ?? reply(customer);
    if (url === paths.logout) return reply(null, 204);
    if (url === typesApiPath)
      return handlers.types?.(request) ?? reply(openingTypes());
    if (url === branchesApiPath)
      return handlers.branches?.(request) ?? reply({ items: openingBranches });
    if (url === accountsApiPath && method === "post") {
      if (!handlers.post) throw new Error("Unexpected account write");
      return handlers.post(request);
    }
    if (url === accountsApiPath && method === "get")
      return handlers.accounts?.(request) ?? reply(accountPage([]));
    if (url === dashboardApiPath && handlers.dashboard)
      return handlers.dashboard(request);
    if (url === accountsApiPath + "/" + accountId(1) && handlers.detail)
      return handlers.detail(request);
    throw new Error("Unexpected transport call");
  });
  const request = vi.fn(createTransport(axios.create({ adapter })));
  const { store, session } = createBankStore({
    request,
    tabs,
    now: () => time,
  });
  recording.mockRestore();
  sessions.push(session);
  await session.restore("customer");
  const opening = createCustomerOpening();
  opening.connect(store, customer, session.verifiedWorkSignal(customer));
  return {
    opening,
    store,
    session,
    actions,
    adapter,
    request,
    tabs,
    expire: () => {
      time = expiresAt;
    },
    writes: () =>
      adapter.mock.calls
        .map(([args]) => args)
        .filter(
          ({ url, method }) => url === accountsApiPath && method === "post",
        ),
  };
}

it("adapts metadata in the service order, accepts empty lists, and rejects malformed or duplicate options", () => {
  const reordered = { items: openingTypes(false, true).items.toReversed() };
  expect(parseOpeningTypes(reordered)).toEqual(reordered);
  expect(parseOpeningTypes(openingTypes(false, false))).toEqual(
    openingTypes(false, false),
  );
  expect(parseOpeningTypes({ items: [] })).toEqual({ items: [] });
  expect(
    parseOpeningTypes({ items: [...reordered.items, reordered.items[0]] }),
  ).toBeNull();
  expect(
    parseOpeningTypes({ items: [{ ...review.type, available: 1 }] }),
  ).toBeNull();
  expect(
    parseOpeningTypes({ items: [{ ...review.type, code: "OTHER" }] }),
  ).toBeNull();
  const [first, second] = openingBranches;
  expect(parseOpeningBranches({ items: [second, first] }).items).toEqual([
    second,
    first,
  ]);
  expect(
    parseOpeningBranches({ items: [{ ...first, active: false }] }),
  ).toEqual({ items: [] });
  expect(
    parseOpeningBranches({
      items: [first, { ...first, branchId: first.branchId.toUpperCase() }],
    }),
  ).toBeNull();
  for (const patch of [
    { ifsc: undefined },
    { ifsc: first.branchCode },
    { address: "" },
    { branchId: "wrong" },
  ])
    expect(
      parseOpeningBranches({ items: [{ ...first, ...patch }] }),
    ).toBeNull();
});

it("locks before any network wait and serializes one exact protected POST with a masked exact receipt", async () => {
  const started = deferred();
  const response = deferred();
  const f = await setup({
    post: () => {
      started.resolve();
      return response.promise;
    },
  });
  const pending = f.opening.confirm(review);
  expect(f.opening.get().kind).toBe("opening");
  expect(f.writes()).toHaveLength(0);
  void f.opening.confirm(review);
  await started.promise;
  void f.opening.confirm(review);
  const [post] = f.writes();
  expect(f.writes()).toHaveLength(1);
  expect(post.params).toBeUndefined();
  expect(post.data).toBe(
    JSON.stringify({
      accountType: "SAVINGS",
      branchId: review.branch.branchId,
    }),
  );
  expect(Buffer.byteLength(post.data)).toBeLessThanOrEqual(4096);
  expect(post.headers.get("Authorization")).toBe("Bearer fixture-1");
  expect(post.headers.get("Content-Type")).toBe("application/json");
  expect(
    Object.keys(post.headers.toJSON()).filter(
      (key) => key.toLowerCase() === "idempotency-key",
    ),
  ).toEqual(["Idempotency-Key"]);
  const key = post.headers.get("Idempotency-Key");
  expect(key).toMatch(/^[0-9a-f-]{36}$/);
  expect(
    f.request.mock.calls.find(
      ([args]) => args.method === "POST" && args.path === "/accounts",
    )[0].replay,
  ).toBeUndefined();
  response.resolve(exact("12345678901234567.89"));
  await pending;
  const state = f.opening.get();
  expect(state).toMatchObject({
    kind: "success",
    receipt: {
      maskedAccountNumber: "****0001",
      openingBalance: "12345678901234567.89",
      primaryAtOpening: true,
    },
  });
  expect(formatInr(state.receipt.openingBalance)).toBe(
    "₹12,34,56,78,90,12,34,567.89",
  );
  const serialized = JSON.stringify([
    state,
    f.actions,
    f.store.getState(),
    localStorage,
    sessionStorage,
  ]);
  expect(serialized).not.toContain(key);
  expect(serialized).not.toContain(createdAccount().accountNumber);
});

it.each([
  ["200", () => reply(createdAccount(), 200)],
  ["202", () => reply(createdAccount(), 202)],
  ["malformed JSON", () => ({ ...exact("15.23"), data: "{broken" })],
  [
    "wrong account type",
    () => reply(createdAccount(1, { accountType: "CURRENT" }), 201),
  ],
  [
    "wrong branch",
    () => reply(createdAccount(1, { branch: openingBranches[1] }), 201),
  ],
  [
    "invalid account ID",
    () => reply(createdAccount(1, { accountId: "bad" }), 201),
  ],
  [
    "numeric account number",
    () => reply(createdAccount(1, { accountNumber: 123456789012 }), 201),
  ],
  [
    "missing receipt IFSC",
    () =>
      reply(
        {
          ...createdAccount(),
          branch: { ...createdAccount().branch, ifsc: undefined },
        },
        201,
      ),
  ],
  [
    "unexpected status",
    () => reply(createdAccount(1, { status: "SUSPENDED" }), 201),
  ],
  ["sub-paise", () => exact("15.231")],
  ["exponent", () => exact("1e2")],
  ["amount beyond banking precision", () => exact("999999999999999999.99")],
  ["unsupported amount", () => exact("null")],
])(
  "treats a %s success response as an unresolved outcome",
  async (_name, post) => {
    const f = await setup({ post });
    await f.opening.confirm(review);
    expect(f.opening.get()).toMatchObject({ kind: "unknown" });
    expect(f.opening.get().receipt).toBeUndefined();
    expect(f.writes()).toHaveLength(1);
  },
);

it.each([
  [400, "VALIDATION_FAILED", "rejected", "request was rejected"],
  [401, "AUTHENTICATION_REQUIRED", "rejected", "Sign in again"],
  [403, "ACCESS_DENIED", "rejected", "access is unavailable"],
  [409, "ACCOUNT_TYPE_UNAVAILABLE", "selection", "type is no longer available"],
  [
    409,
    "ACCOUNT_TYPE_ALREADY_EXISTS",
    "selection",
    "type is no longer available",
  ],
  [409, "BRANCH_NOT_AVAILABLE", "selection", "branch is no longer available"],
  [409, "CONCURRENT_ACCOUNT_CREATION", "conflict", "Check your accounts"],
  [409, "IDEMPOTENCY_CONFLICT", "conflict", "Check your accounts"],
  [
    409,
    "INSUFFICIENT_CENTRAL_LEDGER_FUNDS",
    "rejected",
    "couldn’t fund the opening deposit",
  ],
  [
    409,
    "ACCOUNT_CREATION_NOT_ALLOWED",
    "rejected",
    "couldn’t open the account at this time",
  ],
  [429, "RATE_LIMITED", "rejected", "Too many requests"],
  [503, "ACCOUNT_CREATION_NOT_ALLOWED", "rejected", "temporarily unavailable"],
  [503, "INTERNAL_SERVER_ERROR", "unknown", "couldn’t confirm"],
  [409, "UNEXPECTED_CODE", "unknown", "couldn’t confirm"],
  [400, "BRANCH_NOT_AVAILABLE", "unknown", "couldn’t confirm"],
])(
  "maps %s %s to %s with safe feedback",
  async (status, code, kind, message) => {
    const f = await setup({
      post: () =>
        failure(status, code, status === 429 ? { "retry-after": "60" } : {}),
    });
    await f.opening.confirm(review);
    expect(f.opening.get()).toMatchObject({
      kind,
      message: expect.stringContaining(message),
    });
    expect(JSON.stringify(f.opening.get())).not.toContain(
      "synthetic internal text",
    );
    expect(f.store.getState().auth.status).toBe("verified");
    expect(
      f.adapter.mock.calls.filter(([{ url }]) => url === paths.refresh),
    ).toHaveLength(1);
    if (status === 429) {
      expect(f.opening.get().retryAt).toBeGreaterThan(Date.now());
      f.opening.startNew();
      expect(f.opening.get().kind).toBe("rejected");
    }
    if (kind === "conflict") {
      await f.opening.retry();
      f.opening.startNew();
      expect(f.opening.get().kind).toBe("conflict");
    }
    expect(f.writes()).toHaveLength(1);
  },
);

it.each([
  ["type eligibility", { types: () => reply(openingTypes(false, true)) }],
  [
    "branch eligibility",
    { branches: () => reply({ items: [openingBranches[1]] }) },
  ],
  [
    "reviewed branch facts",
    {
      branches: () =>
        reply({
          items: [{ ...review.branch, name: "Renamed synthetic branch" }],
        }),
    },
  ],
  ["account type HTTP status", { types: () => reply(openingTypes(), 202) }],
  [
    "branch HTTP status",
    { branches: () => reply({ items: openingBranches }, 201) },
  ],
])("sends no write after a change in %s", async (_name, handlers) => {
  const f = await setup(handlers);
  await f.opening.confirm(review);
  expect(f.opening.get().kind).toBe("selection");
  expect(f.writes()).toEqual([]);
});

it("retries an interrupted committed request with the frozen body and key and keeps live details distinct", async () => {
  let first;
  const post = vi.fn(async (request) => {
    if (!first) {
      first = request;
      throw new axios.AxiosError("synthetic disconnect", "ECONNRESET");
    }
    expect(request.data).toBe(first.data);
    expect(request.headers.get("Idempotency-Key")).toBe(
      first.headers.get("Idempotency-Key"),
    );
    return exact("15.23");
  });
  const f = await setup({
    post,
    types: () => reply(openingTypes(!first, true)),
    branches: () =>
      reply({ items: first ? [openingBranches[1]] : openingBranches }),
    dashboard: ({ headers }) =>
      headers.get("Authorization") === "Bearer fixture-1"
        ? invalidBearer()
        : reply(emptyDashboard()),
    // The account was closed after committing. The non-closed checks are empty.
    detail: () =>
      reply(
        accountDetail(1, {
          status: "CLOSED",
          balance: 0,
          isPrimaryForDefaultPhoneUpi: false,
          branch: openingBranches[1],
        }),
      ),
  });
  await f.opening.confirm(review);
  expect(f.opening.get().kind).toBe("unknown");
  await f.store.dispatch(customerApi.endpoints.customerDashboard.initiate(arg));
  expect(f.store.getState().auth.accessToken).toBe("fixture-2");
  expect(f.opening.get().kind).toBe("unknown");
  await f.opening.retry();
  expect(post).toHaveBeenCalledTimes(1);
  await f.opening.checkAccounts();
  expect(f.opening.get()).toMatchObject({ kind: "unknown", checked: true });
  const second = f.opening.retry();
  void f.opening.retry();
  await second;
  expect(post).toHaveBeenCalledTimes(2);
  expect(f.opening.get().receipt).toMatchObject({
    branch: { name: review.branch.name },
    openingBalance: "15.23",
    primaryAtOpening: true,
  });
  const detail = await f.store.dispatch(
    customerApi.endpoints.customerAccountDetails.initiate({
      ...arg,
      accountId: accountId(1),
    }),
  );
  expect(detail.data).toMatchObject({
    status: "CLOSED",
    primary: false,
    balance: 0,
    branch: { name: openingBranches[1].name },
  });
});

it.each([
  ["BRANCH_NOT_AVAILABLE", "branchId"],
  ["ACCOUNT_TYPE_UNAVAILABLE", "accountType"],
  ["ACCOUNT_TYPE_ALREADY_EXISTS", "accountType"],
])(
  "returns to selection after reconciling a retry rejected with %s",
  async (code, field) => {
    let attempts = 0;
    let selectionChanged = false;
    const alternative = {
      type: openingTypes().items[field === "accountType" ? 1 : 0],
      branch: openingBranches[field === "branchId" ? 1 : 0],
    };
    const f = await setup({
      post: () => {
        attempts += 1;
        if (attempts === 1)
          throw new axios.AxiosError("synthetic disconnect", "ECONNRESET");
        if (attempts === 2) {
          selectionChanged = true;
          return failure(409, code);
        }
        return reply(
          createdAccount(1, {
            accountType: alternative.type.code,
            branch: alternative.branch,
          }),
          201,
        );
      },
      types: () =>
        reply(openingTypes(!selectionChanged || field !== "accountType")),
      branches: () =>
        reply({
          items:
            selectionChanged && field === "branchId"
              ? [alternative.branch]
              : openingBranches,
        }),
    });
    const { opening } = f;
    await opening.confirm(review);
    await opening.checkAccounts();
    expect(opening.get()).toMatchObject({ kind: "unknown", checked: true });
    const retry = opening.retry();
    void opening.retry();
    await retry;

    const rejected = opening.get();
    expect(rejected.kind).toBe("unknown");
    opening.startNew();
    expect(opening.get()).toBe(rejected);
    await opening.checkAccounts();
    expect(opening.get()).toMatchObject({ kind: "unknown", checked: true });
    await opening.retry();
    await opening.confirm(alternative);
    expect(f.writes()).toHaveLength(2);
    opening.startNew();
    expect(opening.get()).toEqual({ kind: "idle" });
    expect(rejected).toMatchObject({
      recoveryReason: "selection-rejected",
      clear: field,
    });
    expect(f.writes()).toHaveLength(2);

    const sameKey = (left, right) =>
      left.headers.get("Idempotency-Key") ===
      right.headers.get("Idempotency-Key");
    const [original, repeated] = f.writes();
    expect(repeated.data).toBe(original.data);
    expect(sameKey(original, repeated)).toBe(true);
    await opening.retry();
    expect(f.writes()).toHaveLength(2);
    const newOpening = opening.confirm(alternative);
    void opening.confirm(alternative);
    await newOpening;
    expect(f.writes()).toHaveLength(3);
    const [, , replacement] = f.writes();
    expect(JSON.parse(replacement.data)).toEqual({
      accountType: alternative.type.code,
      branchId: alternative.branch.branchId,
    });
    expect(sameKey(original, replacement)).toBe(false);
    expect(opening.get()).toMatchObject({ kind: "success" });
  },
);

async function rejectedBranchRetry(handlers) {
  let attempted = false;
  const fixture = await setup({
    ...handlers,
    post: () => {
      if (attempted) return failure(409, "BRANCH_NOT_AVAILABLE");
      attempted = true;
      throw new axios.AxiosError("synthetic disconnect", "ECONNRESET");
    },
  });
  await fixture.opening.confirm(review);
  await fixture.opening.checkAccounts();
  await fixture.opening.retry();
  expect(fixture.opening.get()).toMatchObject({
    kind: "unknown",
    recoveryReason: "selection-rejected",
  });
  return fixture;
}

it.each([
  ["accounts", 503],
  ["types", 503],
  ["accounts", 429],
  ["types", 429],
])(
  "keeps selection blocked after a %s recheck returns %s",
  async (endpoint, status) => {
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    let failRecheck = false;
    const failed = () =>
      failure(
        status,
        "TEMPORARILY_UNAVAILABLE",
        status === 429 ? { "retry-after": "15" } : {},
      );
    const f = await rejectedBranchRetry({
      accounts: ({ params }) =>
        failRecheck && endpoint === "accounts" && params.status === "SUSPENDED"
          ? failed()
          : reply(accountPage([])),
      types: () =>
        failRecheck && endpoint === "types" ? failed() : reply(openingTypes()),
    });
    const { opening } = f;
    failRecheck = true;
    const recheck = opening.checkAccounts();
    await opening.checkAccounts();
    expect(opening.startNew()).toBe(false);
    await recheck;
    expect(opening.get()).toMatchObject({ checkError: true, checked: false });
    expect(opening.startNew()).toBe(false);
    await opening.retry();
    expect(f.writes()).toHaveLength(2);

    failRecheck = false;
    if (status === 429) {
      expect(opening.get().retryAt).toBe(now + 15_000);
      const calls = f.adapter.mock.calls.length;
      await opening.checkAccounts();
      expect(f.adapter.mock.calls).toHaveLength(calls);
      clock.mockReturnValue(now + 15_000);
    }
    const start = f.adapter.mock.calls.length;
    await opening.checkAccounts();
    const reads = f.adapter.mock.calls.slice(start).map(([request]) => request);
    expect(
      reads
        .filter(({ url }) => url === accountsApiPath)
        .map(({ params }) => params),
    ).toEqual(
      ["ACTIVE", "SUSPENDED", "CLOSURE_COOLING"].map((status) => ({
        status,
        accountType: "SAVINGS",
        page: 0,
        pageSize: 20,
      })),
    );
    expect(reads.filter(({ url }) => url === typesApiPath)).toHaveLength(1);
    expect(opening.get()).toMatchObject({ checked: true, checkError: false });
    expect(opening.startNew()).toBe(true);
    expect(f.writes()).toHaveLength(2);
  },
);

it("uses a fresh matching account for recovery without claiming the original opening succeeded", async () => {
  let recheck = false;
  const f = await rejectedBranchRetry({
    accounts: ({ params }) =>
      reply(
        accountPage(
          recheck && params.status === "CLOSURE_COOLING"
            ? [accountRow(1, { status: "CLOSURE_COOLING" })]
            : [],
        ),
      ),
  });
  recheck = true;
  await f.opening.checkAccounts();
  expect(f.opening.get()).toMatchObject({
    kind: "unknown",
    match: accountId(1),
  });
  expect(f.opening.get().receipt).toBeUndefined();
  await f.opening.retry();
  expect(f.writes()).toHaveLength(2);
});

it("discards a delayed matching result after logout during selection reconciliation", async () => {
  let recheck = false;
  const started = deferred();
  const delayed = deferred();
  const f = await rejectedBranchRetry({
    accounts: ({ params, signal }) => {
      if (!recheck || params.status !== "ACTIVE") return reply(accountPage([]));
      started.resolve(signal);
      return delayed.promise;
    },
  });
  recheck = true;
  const checking = f.opening.checkAccounts();
  const signal = await started.promise;
  expect(f.opening.startNew()).toBe(false);
  await f.session.signOut();
  expect(signal.aborted).toBe(true);
  delayed.resolve(reply(accountPage([accountRow(1)])));
  await checking;
  expect(f.opening.get()).toEqual({ kind: "idle" });
  expect(f.writes()).toHaveLength(2);
});

it("keeps the customer in recovery when a required account read is aborted", async () => {
  const started = deferred();
  const delayed = deferred();
  let recheck = false;
  const f = await rejectedBranchRetry({
    accounts: ({ params, signal }) => {
      if (!recheck || params.status !== "SUSPENDED")
        return reply(accountPage([]));
      started.resolve(signal);
      return delayed.promise;
    },
  });
  recheck = true;
  const checking = f.opening.checkAccounts();
  const signal = await started.promise;
  f.store
    .dispatch(
      customerApi.util.getRunningQueryThunk("customerAccounts", {
        ...arg,
        status: "SUSPENDED",
        accountType: "SAVINGS",
      }),
    )
    .abort();
  await checking;
  expect(signal.aborted).toBe(true);
  delayed.resolve(reply(accountPage([accountRow(1, { status: "SUSPENDED" })])));
  expect(f.opening.get()).toMatchObject({
    checked: false,
    checkError: true,
    match: undefined,
  });
  expect(f.opening.startNew()).toBe(false);
  expect(f.writes()).toHaveLength(2);
});

it("keeps the same intent after an unrecognized retry rejection and an empty account check", async () => {
  let attempts = 0;
  const f = await setup({
    post: () => {
      attempts += 1;
      if (attempts === 1)
        throw new axios.AxiosError("synthetic disconnect", "ECONNRESET");
      return attempts === 2
        ? failure(409, "UNRECOGNIZED_CONFLICT")
        : exact("15.23");
    },
  });
  await f.opening.confirm(review);
  await f.opening.checkAccounts();
  await f.opening.retry();
  await f.opening.checkAccounts();
  expect(f.opening.get()).toMatchObject({ kind: "unknown", checked: true });
  expect(f.opening.get().recoveryReason).toBeUndefined();
  expect(f.opening.startNew()).toBe(false);
  await f.opening.retry();
  const writes = f.writes();
  expect(writes).toHaveLength(3);
  expect(new Set(writes.map(({ data }) => data)).size).toBe(1);
  expect(
    new Set(writes.map(({ headers }) => headers.get("Idempotency-Key"))).size,
  ).toBe(1);
  expect(f.opening.get().kind).toBe("success");
});

it("keeps the original uncertainty through retry rate limits and recognizes a retained funding failure", async () => {
  let attempts = 0;
  const f = await setup({
    post: () => {
      attempts += 1;
      if (attempts === 1)
        throw new axios.AxiosError("synthetic timeout", "ETIMEDOUT");
      return attempts === 2
        ? failure(429, "RATE_LIMITED", { "retry-after": "10" })
        : failure(409, "INSUFFICIENT_CENTRAL_LEDGER_FUNDS");
    },
  });
  await f.opening.confirm(review);
  await f.opening.checkAccounts();
  await f.opening.retry();
  expect(f.opening.get()).toMatchObject({
    kind: "unknown",
    followup: expect.stringContaining("Too many requests"),
  });
  await f.opening.checkAccounts();
  expect(attempts).toBe(2);
  const date = Date.now;
  const retryAt = f.opening.get().retryAt;
  const clock = vi
    .spyOn(Date, "now")
    .mockImplementation(() => Math.max(date(), retryAt));
  await f.opening.checkAccounts();
  await f.opening.retry();
  expect(f.opening.get().kind).toBe("rejected");
  expect(attempts).toBe(3);
  const keys = () =>
    f.writes().map(({ headers }) => headers.get("Idempotency-Key"));
  expect(new Set(keys()).size).toBe(1);
  f.opening.startNew();
  await f.opening.confirm(review);
  expect(keys()).toHaveLength(4);
  expect(new Set(keys()).size).toBe(2);
  clock.mockRestore();
});

it("offers current details instead of a retry when the server returns a matching account", async () => {
  const f = await setup({
    post: () => {
      throw new axios.AxiosError("synthetic disconnect", "ECONNRESET");
    },
    accounts: ({ params }) =>
      reply(
        accountPage(
          params.status === "SUSPENDED"
            ? [accountRow(1, { status: "SUSPENDED" })]
            : [],
        ),
      ),
  });
  await f.opening.confirm(review);
  await f.opening.checkAccounts();
  expect(f.opening.get()).toMatchObject({
    kind: "unknown",
    match: accountId(1),
    checked: true,
  });
  await f.opening.retry();
  expect(f.writes()).toHaveLength(1);
});

it("shares one expiry renewal and verifies the customer before sending the write", async () => {
  const renewal = deferred();
  const began = deferred();
  const profile = deferred();
  const verifying = deferred();
  const f = await setup({
    refresh: (rotation) => {
      if (rotation < 2) return;
      began.resolve();
      return renewal.promise;
    },
    me: (rotation) => {
      if (rotation < 2) return;
      verifying.resolve();
      return profile.promise;
    },
    dashboard: ({ headers }) =>
      headers.get("Authorization") === "Bearer fixture-1"
        ? invalidBearer()
        : reply(emptyDashboard()),
    post: () => exact("15.23"),
  });
  f.expire();
  const pending = f.opening.confirm(review);
  await began.promise;
  const read = f.store.dispatch(
    customerApi.endpoints.customerDashboard.initiate(arg),
  );
  renewal.resolve(
    reply({
      ...access("renewed"),
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
    }),
  );
  await verifying.promise;
  expect(f.writes()).toHaveLength(0);
  profile.resolve(reply(customer));
  await Promise.all([pending, read]);
  expect(
    f.adapter.mock.calls.filter(([{ url }]) => url === paths.refresh),
  ).toHaveLength(2);
  expect(
    f.adapter.mock.calls.filter(([{ url }]) => url === paths.me),
  ).toHaveLength(2);
  expect(f.writes()).toHaveLength(1);
  expect(f.writes()[0].headers.get("Authorization")).toBe("Bearer renewed");
});

it.each([
  "logout",
  "cross-tab",
  "different role",
  "different identity",
  "failed renewal",
])("sends no opening when preflight encounters %s", async (scenario) => {
  const began = deferred();
  const rotation = deferred();
  const f = await setup({
    refresh: (attempt) => {
      if (attempt === 1) return;
      began.resolve();
      return rotation.promise;
    },
    me: (attempt) => {
      if (attempt === 1) return;
      if (scenario === "different role") return reply(admin);
      if (scenario === "different identity")
        return reply({ ...customer, userId: admin.userId });
    },
  });
  f.expire();
  const opening = f.opening.confirm(review);
  await began.promise;
  const logout = scenario === "logout" ? f.session.signOut() : undefined;
  if (scenario === "cross-tab") f.tabs.invalidate(true);
  rotation.resolve(
    scenario === "failed renewal"
      ? failure(401, "INVALID_REFRESH_TOKEN")
      : reply({
          ...access("new"),
          expiresAt: new Date(Date.now() + 600_000).toISOString(),
        }),
  );
  await opening;
  await logout;
  expect(f.writes()).toHaveLength(0);
  expect(f.opening.get()).toEqual({ kind: "idle" });
  expect(f.store.getState().auth.status).not.toBe("verified");
});

it("requires reauthentication after invalid bearer on a dispatched POST and never renews or replays it", async () => {
  const f = await setup({ post: invalidBearer });
  await f.opening.confirm(review);
  expect(f.writes()).toHaveLength(1);
  expect(
    f.adapter.mock.calls.filter(([{ url }]) => url === paths.refresh),
  ).toHaveLength(1);
  expect(f.store.getState().auth).toMatchObject({
    status: "signed-out",
    reauthenticate: "check-accounts",
  });
  expect(f.session.returnTarget.consume("CUSTOMER")).toBe("/customer/accounts");
  expect(f.opening.get()).toEqual({ kind: "idle" });
});

it.each([201, 401])(
  "ignores a delayed %s from another identity and allocates a new key only after consent",
  async (status) => {
    const began = deferred();
    const delayed = deferred();
    const other = { ...customer, userId: admin.userId };
    let switched = false;
    const f = await setup({
      post: () => {
        if (switched) return exact("15.23");
        began.resolve();
        return delayed.promise;
      },
      me: () => reply(switched ? other : customer),
    });
    const old = f.opening.confirm(review);
    await began.promise;
    await f.session.signOut();
    switched = true;
    const replacement = { userId: other.userId, role: other.role };
    await f.session.acceptSignIn("customer", async () => ({
      status: 200,
      data: {
        ...access("different"),
        status: "AUTHENTICATED",
        user: replacement,
      },
    }));
    f.opening.connect(f.store, other, f.session.verifiedWorkSignal(other));
    delayed.resolve(status === 201 ? exact("15.23") : invalidBearer());
    await old;
    expect(f.store.getState().auth.identity).toEqual(other);
    expect(f.opening.get()).toEqual({ kind: "idle" });
    await f.opening.confirm(review);
    expect(f.writes()).toHaveLength(2);
    expect(f.writes()[0].headers.get("Idempotency-Key")).not.toBe(
      f.writes()[1].headers.get("Idempotency-Key"),
    );
    expect(f.opening.get().kind).toBe("success");
  },
);
