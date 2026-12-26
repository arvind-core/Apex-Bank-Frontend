import axios from "axios";
import { afterEach, expect, it, vi } from "vitest";
import { createBankStore } from "@/app/store";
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
  emptyDashboard,
} from "../../../tests/customer-data";
import { createCustomerClosure } from "./closure-operation";
import {
  closureApi,
  currentClosureRead,
  freshClosureRead,
} from "./closure-queries";
import { customerApi, freshCustomerRead } from "./queries";

const account = accountId(1);
const other = accountId(2);
const arg = { userId: customer.userId, accountId: account };
const otherUser = { ...customer, userId: accountId(500) };
const list = "/api/v1/account-closure-requests";
const uuid = (index) =>
  "bbbbbbbb-bbbb-4bbb-8bbb-" + String(index).padStart(12, "0");
const exact = list + "/" + uuid(1);
const accountUrl = "/api/v1/accounts/" + account;
const dashboardUrl = "/api/v1/customers/me/dashboard";
const iso = (time) => new Date(time).toISOString();
const response = (data, status = 200, headers = {}) => ({
  status,
  data: status === 204 ? "" : JSON.stringify(data),
  headers: { "content-type": "application/json", ...headers },
});
const reject = (status, code, headers) =>
  response({ code, message: "Untrusted diagnostic" }, status, headers);
const lost = () => {
  throw new Error("synthetic lost response");
};

const disposables = [];
afterEach(() => {
  disposables.splice(0).forEach((dispose) => dispose());
  vi.restoreAllMocks();
});

async function setup({ acquireWrite } = {}) {
  const initial = Date.now();
  const tabs = memoryTabs();
  const clock = { wall: initial, elapsed: 0, bank: initial };
  const state = {
    identity: customer,
    account: accountDetail(1),
    rows: [],
    rotate: 0,
  };
  const intercept = new Map();
  const bankDate = () => ({ date: new Date(clock.bank).toUTCString() });
  const row = (fields = {}) => ({
    accountId: account,
    requestId: uuid(1),
    customerId: uuid(800),
    status: "PENDING",
    createdAt: iso(clock.bank - 2000),
    validTill: iso(clock.bank + 60_000),
    ...fields,
  });
  function page(params, source = state.rows) {
    const { page = 0, pageSize = 20, status, accountId } = params;
    const items = source.filter(
      (item) =>
        item.accountId === accountId &&
        (!status || item.status === status) &&
        Date.parse(item.validTill) > clock.bank,
    );
    return response(
      {
        page,
        pageSize,
        items: items.slice(page * pageSize, (page + 1) * pageSize),
        totalElements: items.length,
        totalPages: Math.ceil(items.length / pageSize),
      },
      200,
      bankDate(),
    );
  }

  const adapter = vi.fn(async (request) => {
    const handle = intercept.get(request.method + " " + request.url);
    if (handle) return handle(request);
    if (request.url === "/api/v1/auth/refresh") {
      state.rotate++;
      return response({
        ...access("fixture-" + state.rotate),
        expiresAt: iso(clock.wall + 100_000),
      });
    }
    if (request.url === "/api/v1/auth/me") return response(state.identity);
    if (request.url === "/api/v1/auth/logout") return response(null, 204);
    if (request.url === accountUrl)
      return response(state.account, 200, bankDate());
    if (request.url === "/api/v1/accounts/" + other)
      return response(accountDetail(2), 200, bankDate());
    if (request.url === dashboardUrl) return response(emptyDashboard());
    if (request.url === list && request.method === "get")
      return page(request.params);
    if (request.url === list && request.method === "post") {
      const created = row({
        ...JSON.parse(request.data),
        createdAt: iso(clock.bank),
      });
      state.rows.push(created);
      return response(created, 201, bankDate());
    }
    if (request.url === exact && request.method === "get") {
      const known = state.rows.find(
        ({ requestId, validTill }) =>
          requestId === uuid(1) && Date.parse(validTill) > clock.bank,
      );
      return known
        ? response(known, 200, bankDate())
        : reject(404, "CLOSURE_REQUEST_NOT_FOUND");
    }
    if (request.url === exact && request.method === "delete") {
      state.rows = [];
      return response(null, 204);
    }
    throw new Error("Unexpected fixture traffic");
  });
  const { store, session } = createBankStore({
    tabs,
    request: createTransport(axios.create({ adapter })),
    now: () => clock.wall,
  });
  const owner = createCustomerClosure({
    wall: () => clock.wall,
    mono: () => performance.now() + clock.elapsed,
    acquireWrite,
  });
  disposables.push(() => session.dispose());
  await session.restore("customer");
  const signal = session.verifiedWorkSignal(customer);
  owner.connect(store, customer, signal);

  const pending = () => currentClosureRead(store, "closurePending", arg);
  const view = () => owner.get().views.get(account);
  const writes = () =>
    adapter.mock.calls
      .map(([request]) => request)
      .filter(({ method, url }) => url.startsWith(list) && method !== "get");
  async function review(reason = "private reason") {
    const [owned] = await Promise.all([
      freshCustomerRead(store, "customerAccountDetails", arg),
      freshClosureRead(store, "closurePending", arg, signal),
    ]);
    expect(owner.review(owned.data, reason)).toBe(true);
  }
  async function cancel(source = row()) {
    state.rows = [source];
    await owner.startCancellation(account, source);
    expect(view().kind).toBe("cancel");
  }
  return {
    owner,
    store,
    session,
    signal,
    state,
    clock,
    adapter,
    intercept,
    row,
    page,
    pending,
    view,
    writes,
    review,
    cancel,
    bankDate,
    tabs,
  };
}

function received(gate, handler) {
  const request = deferred();
  const hold = deferred();
  gate.set(handler, (args) => {
    request.resolve(args);
    return hold.promise;
  });
  return { request: request.promise, release: hold.resolve };
}

it("drops preflight on A → B → A, while preserving a dispatched A result through navigation", async () => {
  const h = await setup();
  await h.review();
  const old = received(h.intercept, "get " + accountUrl);
  const off = h.owner.confirm(account);
  await old.request;
  h.owner.leave(account);
  await freshCustomerRead(h.store, "customerAccountDetails", {
    ...arg,
    accountId: other,
  });
  old.release(response(h.state.account));
  await off;
  expect(h.writes()).toHaveLength(0);
  expect(h.owner.get().views.size).toBe(0);

  h.intercept.delete("get " + accountUrl);
  await h.review();
  const send = received(h.intercept, "post " + list);
  const operation = h.owner.confirm(account);
  expect(h.owner.confirm(account)).toBeUndefined();
  await send.request;
  h.owner.leave(account);
  h.state.rows = [h.row()];
  send.release(response(h.state.rows[0], 201));
  await operation;
  expect(h.view().kind).toBe("confirmed");
  expect(h.owner.get().views.get(other)).toBeUndefined();
  expect(h.writes()).toHaveLength(1);
  expect(JSON.stringify(h.store.getState())).not.toContain("private reason");
  expect(JSON.stringify(h.store.getState())).not.toContain(
    h.writes()[0].headers.get("Idempotency-Key"),
  );
});

it("does not write when pending evidence is malformed or a newly pending request arrives after review", async () => {
  const h = await setup();
  await h.review();
  const pending = h.row();
  h.state.rows = [pending, h.row({ requestId: uuid(2) })];
  await h.owner.confirm(account);
  expect(h.writes()).toEqual([]);
  expect(h.view().kind).toBe("rejected");
  expect(h.pending().verified).toBeNull();
  h.state.rows = [pending];
  await h.owner.check(account);
  expect(h.pending().verified.items).toHaveLength(1);
  h.owner.dismiss(account);
  const current = await freshCustomerRead(
    h.store,
    "customerAccountDetails",
    arg,
  );
  expect(h.owner.review(current.data, "new")).toBe(false);
});

it.each([
  ["lost after commit", true, false],
  ["malformed 201", true, true],
  ["lost before commit", false, false],
])(
  "checks %s using only GETs and keeps replay contingent on fresh evidence",
  async (_name, committed, malformed) => {
    const h = await setup();
    await h.review();
    h.intercept.set("post " + list, () => {
      if (committed) h.state.rows = [h.row({ createdAt: iso(h.clock.bank) })];
      return malformed
        ? response({ accountId: account, requestId: uuid(1) }, 201)
        : lost();
    });
    await h.owner.confirm(account);
    expect(h.view().kind).toBe("unknown");
    expect(h.view().requestId).toBeUndefined();
    await h.owner.check(account);
    expect(h.writes()).toHaveLength(1);
    expect(h.pending().verified?.items).toHaveLength(committed ? 1 : 0);
    expect(h.view().canReplay).toBe(!committed);
    expect(h.view().requestId).toBeUndefined();
  },
);

it.each([
  [409, "REQUEST_STATE_CONFLICT"],
  [409, "IDEMPOTENCY_CONFLICT"],
  [400, "REQUEST_VALIDATION_FAILED"],
  [503, "ACCOUNT_CLOSURE_POLICY_UNAVAILABLE"],
])("ends replay after %s %s without rotating the key", async (status, code) => {
  const h = await setup();
  await h.review();
  h.intercept.set("post " + list, lost);
  await h.owner.confirm(account);
  await h.owner.check(account);
  expect(h.view().canReplay).toBe(true);
  h.owner.retryReview(account);
  h.intercept.set("post " + list, () => reject(status, code));
  await h.owner.confirm(account);
  const [first, retry] = h.writes();
  expect(retry.data).toBe(first.data);
  expect(retry.headers.get("Idempotency-Key")).toBe(
    first.headers.get("Idempotency-Key"),
  );
  expect(h.view()).toMatchObject({
    kind: "rejected",
    message: expect.not.stringContaining("Untrusted"),
  });
  await h.owner.check(account);
  h.owner.dismiss(account);
  expect(h.view()).toBeUndefined();
});

it.each([
  [409, "ACCOUNT_NOT_ELIGIBLE_FOR_CLOSURE", "financial obligation"],
  [409, "ACTIVE_BRANCH_TRANSFER_EXISTS", "branch transfer"],
  [409, "ACTIVE_CLOSURE_REQUEST_EXISTS", "was already pending"],
  [403, "ACCESS_DENIED", "unavailable"],
  [404, "ACCOUNT_NOT_FOUND", "account is unavailable"],
])(
  "handles a definitive %s %s with scoped guidance",
  async (status, code, label) => {
    const h = await setup();
    await h.review();
    h.intercept.set("post " + list, () => reject(status, code));
    await h.owner.confirm(account);
    expect(h.view().kind).toBe("rejected");
    expect(h.view().message).toContain(label);
    expect(h.writes()).toHaveLength(1);
  },
);

it.each([429, 503])(
  "honors Retry-After for %s across remount, GET-only checks and invalidation",
  async (status) => {
    const h = await setup();
    await h.review();
    h.intercept.set("post " + list, () =>
      reject(status, "TEMPORARY_FAILURE", { "retry-after": "30" }),
    );
    await h.owner.confirm(account);
    h.owner.leave(account);
    const calls = h.adapter.mock.calls.length;
    expect(h.owner.check(account)).toBeUndefined();
    expect(h.owner.confirm(account)).toBeUndefined();
    await h.owner.refreshVisible(account);
    expect(
      h.adapter.mock.calls
        .slice(calls)
        .filter(([{ url }]) => url.startsWith(list)),
    ).toEqual([]);
    expect(h.owner.waitUntil(account)).toBeGreaterThan(h.clock.wall);
    expect(h.writes()).toHaveLength(1);
    expect(h.view().kind).toBe(status === 429 ? "rejected" : "unknown");
  },
);

it("retires replay after the earlier elapsed clock crosses retention without resetting it on review", async () => {
  const h = await setup();
  await h.review();
  h.intercept.set("post " + list, lost);
  await h.owner.confirm(account);
  await h.owner.check(account);
  h.owner.retryReview(account);
  expect(h.view().kind).toBe("retry");
  h.clock.wall -= 900_000;
  h.clock.elapsed += 86_400_000;
  window.dispatchEvent(new Event("pageshow"));
  expect(h.view()).toMatchObject({ kind: "unknown", recoveryRetired: true });
  expect(h.owner.confirm(account)).toBeUndefined();
  expect(h.writes()).toHaveLength(1);
});

it.each(["retained", "gone", "resolved"])(
  "reconciles a lost DELETE with %s bank state, without an implicit second DELETE",
  async (outcome) => {
    const h = await setup();
    await h.cancel();
    h.intercept.set("delete " + exact, () => {
      if (outcome === "gone") h.state.rows = [];
      if (outcome === "resolved")
        h.state.rows = [
          h.row({
            status: "REJECTED",
            reviewedBy: uuid(10),
            reviewedAt: iso(h.clock.bank),
          }),
        ];
      return lost();
    });
    await h.owner.confirm(account);
    await h.owner.check(account);
    expect(h.view().kind).toBe("unknown");
    const detail = currentClosureRead(h.store, "closureDetail", {
      ...arg,
      requestId: uuid(1),
    });
    if (outcome === "gone")
      expect(detail.error?.code).toBe("CLOSURE_REQUEST_NOT_FOUND");
    else
      expect(detail.verified?.status).toBe(
        outcome === "retained" ? "PENDING" : "REJECTED",
      );
    expect(h.view()).not.toHaveProperty("observation");
    expect(h.writes().map(({ method }) => method)).toEqual(["delete"]);
    if (outcome === "retained") {
      await h.owner.startCancellation(account, h.row());
      expect(h.view().kind).toBe("cancel");
      expect(h.writes()).toHaveLength(1);
    }
  },
);

it.each([404, 409])(
  "reports a competing decision after the DELETE is dispatched and returns %s",
  async (status) => {
    const h = await setup();
    await h.cancel();
    h.intercept.set("delete " + exact, () => {
      h.state.rows =
        status === 404
          ? []
          : [
              h.row({
                status: "APPROVED",
                reviewedBy: uuid(10),
                reviewedAt: iso(h.clock.bank),
              }),
            ];
      return reject(
        status,
        status === 404
          ? "CLOSURE_REQUEST_NOT_FOUND"
          : "CLOSURE_REQUEST_NOT_CANCELLABLE",
      );
    });
    await h.owner.confirm(account);
    expect(h.view().kind).toBe("rejected");
    const detail = currentClosureRead(h.store, "closureDetail", {
      ...arg,
      requestId: uuid(1),
    });
    if (status === 404)
      expect(detail.error?.code).toBe("CLOSURE_REQUEST_NOT_FOUND");
    else expect(detail.verified?.status).toBe("APPROVED");
    expect(h.view().message).toMatch(
      /The bank (?:could not find|declined cancellation)/,
    );
    expect(h.writes()).toHaveLength(1);
    const [{ method, data, params, headers }] = h.writes();
    expect(method).toBe("delete");
    expect(data).toBeUndefined();
    expect(params).toBeUndefined();
    expect(headers.get("Content-Type")).toBeUndefined();
    expect(headers.get("Idempotency-Key")).toBeUndefined();
  },
);

it("fences older pending, history, detail and dashboard reads after a confirmed 204", async () => {
  const h = await setup();
  const row = h.row({ reason: "synthetic private reason" });
  await h.cancel(row);
  const inFlight = received(h.intercept, "delete " + exact);
  const committing = h.owner.confirm(account);
  await inFlight.request;
  const listReads = [];
  h.intercept.set("get " + list, ({ params }) => {
    const pending = deferred();
    listReads.push([params, pending]);
    return pending.promise;
  });
  const earlyDetail = received(h.intercept, "get " + exact);
  const earlyDashboard = received(h.intercept, "get " + dashboardUrl);
  const reads = [
    h.store.dispatch(
      closureApi.endpoints.closurePending.initiate(arg, { forceRefetch: true }),
    ),
    h.store.dispatch(
      closureApi.endpoints.closureHistory.initiate({
        ...arg,
        status: "PENDING",
      }),
    ),
    h.store.dispatch(
      closureApi.endpoints.closureDetail.initiate(
        { ...arg, requestId: row.requestId },
        { forceRefetch: true },
      ),
    ),
    h.store.dispatch(
      customerApi.endpoints.customerDashboard.initiate({ userId: arg.userId }),
    ),
  ];
  await Promise.all([earlyDetail.request, earlyDashboard.request]);
  await vi.waitFor(() => expect(listReads).toHaveLength(2));
  h.state.rows = [];
  h.intercept.set("get " + list, () => reject(500, "TEMPORARY_FAILURE"));
  h.intercept.set("get " + exact, () =>
    reject(404, "CLOSURE_REQUEST_NOT_FOUND"),
  );
  h.intercept.delete("get " + dashboardUrl);
  inFlight.release(response(null, 204));
  await committing;
  expect(h.view().kind).toBe("confirmed");
  earlyDashboard.release(
    response(
      emptyDashboard({
        pendingRequests: {
          totalElements: 1,
          items: [
            {
              requestType: "ACCOUNT_CLOSURE",
              status: row.status,
              summary: "Account closure request",
              requestId: row.requestId,
              validTill: row.validTill,
              createdAt: row.createdAt,
            },
          ],
        },
      }),
    ),
  );
  earlyDetail.release(response(row));
  for (const [params, pending] of listReads.reverse())
    pending.resolve(h.page(params, [row]));
  await Promise.all(reads);
  await vi.waitFor(() => {
    expect(h.pending().data?.items ?? []).toEqual([]);
    expect(
      currentClosureRead(h.store, "closureHistory", {
        ...arg,
        status: "PENDING",
      }).data?.pages ?? [],
    ).toEqual([]);
    expect(
      currentClosureRead(h.store, "closureDetail", {
        ...arg,
        requestId: row.requestId,
      }).verified,
    ).toBeNull();
    const dashboard = customerApi.endpoints.customerDashboard.select({
      userId: arg.userId,
    })(h.store.getState());
    expect(dashboard.data?.pendingRequests.totalElements).toBe(0);
  });
  expect(h.writes()).toHaveLength(1);
  reads.forEach((read) => read.unsubscribe());
});

it.each(["renewal", "sign-out", "replacement", "other tab"])(
  "fences closure work across %s before dispatch",
  async (mode) => {
    const h = await setup();
    await h.review();
    const hold = received(h.intercept, "get " + accountUrl);
    const writing = h.owner.confirm(account);
    await hold.request;
    h.clock.wall += 101_000;
    if (mode === "sign-out") await h.session.signOut();
    if (mode === "other tab") h.tabs.write(true);
    if (mode === "replacement") {
      h.state.identity = otherUser;
      await h.session.acceptSignIn("customer", {
        ...access("replacement"),
        status: "AUTHENTICATED",
        user: otherUser,
      });
    }
    hold.release(response(h.state.account));
    await writing;
    if (mode === "renewal") {
      expect(h.writes()).toHaveLength(1);
      expect(h.writes()[0].headers.get("Authorization")).toBe(
        "Bearer fixture-2",
      );
      expect(h.view().kind).toBe("confirmed");
    } else {
      expect(h.writes()).toHaveLength(0);
      expect(h.owner.get().views.size).toBe(0);
    }
  },
);

it("blocks overlapping final writes for this account without locking a separate account", async () => {
  const locked = new Set([account]);
  const h = await setup({
    acquireWrite: (id) => {
      if (locked.has(id)) return null;
      locked.add(id);
      return () => locked.delete(id);
    },
  });
  await h.review();
  expect(h.owner.confirm(account)).toBeUndefined();
  expect(h.writes()).toHaveLength(0);
  const target = { ...arg, accountId: other };
  const details = await freshCustomerRead(
    h.store,
    "customerAccountDetails",
    target,
  );
  await freshClosureRead(h.store, "closurePending", target, h.signal);
  h.intercept.set("post " + list, () =>
    response(h.row({ accountId: other }), 201),
  );
  expect(h.owner.review(details.data, "")).toBe(true);
  await h.owner.confirm(other);
  expect(h.owner.get().views.get(other).kind).toBe("confirmed");
  expect(h.owner.get().views.get(account).kind).toBe("review");
  expect(locked.has(account)).toBe(true);
});

it.each(["sign-out", "replacement", "other tab"])(
  "discards a delayed 201 and its private payload after %s",
  async (mode) => {
    const h = await setup();
    await h.review("private synthetic data");
    const out = received(h.intercept, "post " + list);
    const sending = h.owner.confirm(account);
    await out.request;
    if (mode === "sign-out") await h.session.signOut();
    if (mode === "other tab") h.tabs.write(true);
    if (mode === "replacement") {
      h.state.identity = otherUser;
      await h.session.acceptSignIn("customer", {
        ...access("replacement"),
        status: "AUTHENTICATED",
        user: otherUser,
      });
      h.owner.connect(
        h.store,
        otherUser,
        h.session.verifiedWorkSignal(otherUser),
      );
    }
    out.release(
      response(h.row({ reason: "private synthetic data" }), 201, h.bankDate()),
    );
    await sending;
    expect(h.owner.get().views.size).toBe(0);
    expect(h.owner.get().busy.size).toBe(0);
    expect(h.writes()).toHaveLength(1);
    expect(JSON.stringify(h.store.getState())).not.toContain(
      "private synthetic data",
    );
  },
);

it.each([
  ["one paisa", { balance: "0.01" }],
  ["a different account", { accountId: other }],
  ["suspension", { status: "SUSPENDED" }],
  ["cooling", { status: "CLOSURE_COOLING" }],
  ["closed", { status: "CLOSED" }],
  ["invalid balance", { balance: "0.000" }],
])("stops a reviewed write when preflight finds %s", async (_name, fields) => {
  const h = await setup();
  await h.review();
  h.state.account = { ...h.state.account, ...fields };
  await h.owner.confirm(account);
  expect(h.view().kind).toBe("rejected");
  expect(h.writes()).toHaveLength(0);
});

it("fences submission when a history response contradicts the latest pending lookup during preflight", async () => {
  const h = await setup();
  await h.review();
  const owned = received(h.intercept, "get " + accountUrl);
  const operation = h.owner.confirm(account, { historyStatus: "" });
  await owned.request;
  h.intercept.set("get " + list, ({ params }) =>
    h.page(params, params.pageSize === 20 ? [h.row()] : []),
  );
  await freshClosureRead(
    h.store,
    "closureHistory",
    { ...arg, status: "" },
    h.signal,
  );
  owned.release(response(h.state.account, 200, h.bankDate()));
  await operation;
  expect(h.view().kind).toBe("rejected");
  expect(h.writes()).toHaveLength(0);
});

it("keeps the newer decision and the replacement pending request when older recovery reads return last", async () => {
  const h = await setup();
  const original = h.row({ reason: "private text for the earlier request" });
  const detailArg = { ...arg, requestId: original.requestId };
  await h.cancel(original);
  h.intercept.set("delete " + exact, lost);
  await h.owner.confirm(account);
  await h.owner.check(account);
  const oldPending = received(h.intercept, "get " + list);
  const oldDetail = received(h.intercept, "get " + exact);
  const pendingRead = h.store.dispatch(
    closureApi.endpoints.closurePending.initiate(arg, { forceRefetch: true }),
  );
  const detailRead = h.store.dispatch(
    closureApi.endpoints.closureDetail.initiate(detailArg, {
      forceRefetch: true,
    }),
  );
  const pendingConfig = await oldPending.request;
  await oldDetail.request;

  const decision = {
    ...original,
    status: "REJECTED",
    reviewedAt: iso(h.clock.bank),
    reviewedBy: uuid(10),
  };
  const replacement = h.row({ requestId: uuid(2) });
  h.state.rows = [decision, replacement];
  h.intercept.delete("get " + list);
  h.intercept.delete("get " + exact);
  await h.owner.refreshVisible(account);
  const latestDetail = () =>
    currentClosureRead(h.store, "closureDetail", detailArg);
  await vi.waitFor(() => {
    expect(latestDetail().verified?.status).toBe("REJECTED");
    expect(h.pending().verified?.items[0].requestId).toBe(
      replacement.requestId,
    );
  });
  const latestGenerations = [h.pending().requestId, latestDetail().requestId];
  oldDetail.release(response(original, 200, h.bankDate()));
  oldPending.release(h.page(pendingConfig.params, [original]));
  await Promise.all([pendingRead, detailRead]);
  expect([h.pending().requestId, latestDetail().requestId]).toEqual(
    latestGenerations,
  );
  expect(latestDetail().verified?.status).toBe("REJECTED");
  expect(h.pending().verified?.items[0].requestId).toBe(replacement.requestId);
  expect(h.view()).toMatchObject({
    kind: "unknown",
    requestId: original.requestId,
  });
  expect(h.writes().map(({ method }) => method)).toEqual(["delete"]);
  pendingRead.unsubscribe();
  detailRead.unsubscribe();
});

it("cannot restore a retired creation replay by abandoning withdrawal after the competing request expires", async () => {
  const h = await setup();
  await h.review();
  h.intercept.set("post " + list, lost);
  await h.owner.confirm(account);
  await h.owner.check(account);
  expect(h.view().canReplay).toBe(true);
  const replacement = h.row();
  await h.cancel(replacement);
  h.clock.bank += 60_001;
  h.owner.abandon(account);
  await h.owner.check(account);
  expect(h.pending().verified?.totalElements).toBe(0);
  expect(h.view()).toMatchObject({ kind: "unknown", recoveryRetired: true });
  expect(h.view().canReplay).toBeFalsy();
  h.owner.retryReview(account);
  expect(h.view().kind).toBe("unknown");
  expect(h.writes().map(({ method }) => method)).toEqual(["post"]);
});

it("drops a previous customer's unresolved cancellation and ignores the delayed reason after sign-in replacement", async () => {
  const h = await setup();
  const original = h.row({ reason: "first customer private reason" });
  const detailArg = { ...arg, requestId: original.requestId };
  await h.cancel(original);
  h.intercept.set("delete " + exact, lost);
  await h.owner.confirm(account);
  const oldDetail = received(h.intercept, "get " + exact);
  const checking = h.owner.check(account);
  await oldDetail.request;
  h.state.identity = otherUser;
  await h.session.acceptSignIn("customer", {
    ...access("replacement"),
    status: "AUTHENTICATED",
    user: otherUser,
  });
  const newSignal = h.session.verifiedWorkSignal(otherUser);
  h.owner.connect(h.store, otherUser, newSignal);
  oldDetail.release(response(original, 200, h.bankDate()));
  await checking;
  const query = currentClosureRead(h.store, "closureDetail", detailArg);
  expect(query.isUninitialized).toBe(true);
  expect(h.view()).toBeUndefined();
  expect(JSON.stringify(h.store.getState())).not.toContain(original.reason);
  expect(h.writes().map(({ method }) => method)).toEqual(["delete"]);
});
