import { afterEach, expect, it, vi } from "vitest";
import { createBankStore } from "@/app/store";
import { apiError } from "@/shared/http/errors";
import { transferPath } from "@/shared/http/paths";
import {
  accountDetail,
  accountId,
  openingBranches,
} from "../../../tests/customer-data";
import {
  access,
  customer,
  deferred,
  memoryTabs,
} from "../../../tests/fixtures";
import { parseAccountDetails } from "./contracts";
import { createCustomerTransfer } from "./branch-transfer-operation";
import { transferApi } from "./branch-transfer-queries";

const account = accountId(1);
const other = accountId(2);
const requestId = accountId(80);
const exact = transferPath + "/" + requestId;
const arg = { userId: customer.userId, accountId: account };
const first = "PENDING_CURRENT_BRANCH_APPROVAL";
const second = "PENDING_DESTINATION_BRANCH_APPROVAL";
const iso = (time) => new Date(time).toISOString();
const dispose = [];
afterEach(() => dispose.splice(0).forEach((release) => release()));

async function setup() {
  const start = Date.now();
  const state = {
    wall: start,
    elapsed: 0,
    now: start,
    row: null,
    account: accountDetail(1),
    branches: openingBranches,
  };
  const ok = (data, status = 200) => ({
    data,
    status,
    serverDate: new Date(state.now).toUTCString(),
  });
  const fail = (status, code, retryAt) => ({
    error: apiError(status, { code, message: "Private diagnostic" }),
    retryAt,
  });
  const make = (fields) => ({
    requestId,
    accountId: account,
    status: first,
    currentBranch: openingBranches[0],
    destinationBranch: openingBranches[1],
    createdAt: iso(state.now),
    validTill: iso(state.now + 60_000),
    cancellationAllowed: true,
    ...fields,
  });
  const intercept = new Map();
  const visible = () =>
    state.row &&
    (![first, second].includes(state.row.status) ||
      Date.parse(state.row.validTill) > state.now);
  const list = (params) => {
    const { status, page, pageSize, accountId: id } = params;
    const items =
      visible() && id === account && (!status || state.row.status === status)
        ? [state.row]
        : [];
    return ok({
      items,
      page,
      pageSize,
      totalElements: items.length,
      totalPages: items.length,
    });
  };
  const request = vi.fn(async (args) => {
    const { method = "GET", path, params, body } = args;
    const handler = intercept.get(method + " " + path);
    if (handler) return handler(args);
    switch (method + " " + path) {
      case "POST /auth/refresh":
        return ok({
          ...access("transfer-fixture"),
          expiresAt: iso(state.wall + 100_000),
        });
      case "GET /auth/me":
        return ok(customer);
      case "POST /auth/logout":
        return ok(null, 204);
      case "GET /accounts/" + account:
        return ok(state.account);
      case "GET /accounts/" + other:
        return ok(accountDetail(2));
      case "GET /branches":
        return ok({ items: state.branches });
      case "GET /account-closure-requests":
        return ok({
          items: [],
          page: 0,
          pageSize: 1,
          totalElements: 0,
          totalPages: 0,
        });
      case "GET " + transferPath:
        return list(params);
      case "GET " + exact:
        return visible()
          ? ok(state.row)
          : fail(404, "BRANCH_TRANSFER_NOT_FOUND");
      case "POST " + transferPath:
        return ok((state.row = make({ reason: body.reason })), 201);
      case "DELETE " + exact:
        state.row = {
          ...state.row,
          status: "CANCELLED",
          cancellationAllowed: false,
          outcome: "CANCELLED_BY_CUSTOMER",
          resolvedAt: iso(state.now),
        };
        return ok(null, 204);
      default:
        throw Error("Unexpected fixture request " + method + " " + path);
    }
  });
  const { store, session } = createBankStore({
    request,
    tabs: memoryTabs(),
    now: () => state.wall,
  });
  dispose.push(() => session.dispose());
  await session.restore("customer");
  const locks = new Set();
  function acquireWrite(id) {
    if (locks.has(id)) return null;
    locks.add(id);
    return () => locks.delete(id);
  }
  const owner = createCustomerTransfer({
    acquireWrite,
    wall: () => state.wall,
    mono: () => performance.now() + state.elapsed,
    createKey: () => accountId(99),
  });
  owner.connect(store, customer, session.verifiedWorkSignal(customer));
  const view = () => owner.get().get(account);
  const submit = (
    reason = "  private <b>reason</b> ",
    snapshot = state.account,
  ) =>
    owner.submit({
      account: parseAccountDetails(snapshot, account),
      destination: openingBranches[1],
      reason,
    });
  const writes = () =>
    request.mock.calls
      .map(([args]) => args)
      .filter(
        ({ method, path }) => method !== "GET" && path.startsWith(transferPath),
      );
  return {
    state,
    make,
    list,
    ok,
    fail,
    request,
    owner,
    view,
    submit,
    writes,
    intercept,
    store,
    session,
    locks,
    acquireWrite,
  };
}

it("requires all four scope checks and refreshes authoritative account details after a confirmed 201", async () => {
  const h = await setup();
  await h.owner.check(account);
  expect(
    h.request.mock.calls.flatMap(([args]) =>
      args.path === transferPath && args.params?.status
        ? [args.params.status]
        : [],
    ),
  ).toEqual([first, second, "SCHEDULED", "PROCESSING"]);
  await h.submit();
  expect(h.writes()).toHaveLength(1);
  expect(h.writes()[0]).toMatchObject({
    path: transferPath,
    method: "POST",
    body: {
      accountId: account,
      destinationBranchId: openingBranches[1].branchId,
      reason: "private <b>reason</b>",
    },
    headers: { "Idempotency-Key": accountId(99) },
  });
  expect(h.view()).toMatchObject({
    action: { kind: "confirmed", requestId },
    receipt: {
      createdAt: h.state.row.createdAt,
      validTill: h.state.row.validTill,
    },
    evidence: { current: { status: first } },
    exact: { status: first },
  });
  expect(h.view().receipt).not.toHaveProperty("status");
  expect(JSON.stringify(h.store.getState())).not.toContain(accountId(99));
  expect(h.locks.size).toBe(0);
});

it.each(["source", "destination", "open", "partial", "competing"])(
  "blocks posting on changed or incomplete %s evidence",
  async (kind) => {
    const h = await setup();
    const accountAtReview = h.state.account;
    if (kind === "source")
      h.state.account = {
        ...accountAtReview,
        branch: { ...accountAtReview.branch, ifsc: "APEX0000008" },
      };
    if (kind === "destination")
      h.state.branches = [
        openingBranches[0],
        { ...openingBranches[1], ifsc: "APEX0000009" },
      ];
    if (kind === "open") h.state.row = h.make();
    if (kind === "partial" || kind === "competing") {
      h.intercept.set("GET " + transferPath, ({ params }) =>
        params.status === "PROCESSING"
          ? kind === "partial"
            ? h.fail(503)
            : h.ok({
                ...h.list(params).data,
                items: [
                  h.make({
                    status: "PROCESSING",
                    cancellationAllowed: false,
                    sourceApprovedAt: iso(h.state.now),
                    destinationApprovedAt: iso(h.state.now),
                    scheduledAt: iso(h.state.now + 1000),
                  }),
                ],
                totalElements: 1,
                totalPages: 1,
              })
          : h.list(params),
      );
    }
    await h.submit("", accountAtReview);
    expect(h.writes()).toHaveLength(0);
    expect(h.locks.size).toBe(0);
    if (kind === "competing") expect(h.view().conflict).toBe(true);
  },
);

it("keeps a confirmed receipt when the follow-up fails and uses GETs to discover a newer scheduled state", async () => {
  const h = await setup();
  let receipt;
  h.intercept.set("POST " + transferPath, () => {
    receipt = h.make();
    h.state.row = receipt;
    h.intercept.set("GET " + exact, () => h.fail(503));
    return h.ok(receipt, 201);
  });
  await h.submit("");
  expect(h.view()).toMatchObject({
    action: { kind: "confirmed" },
    warning: true,
  });
  h.state.row = {
    ...receipt,
    status: "SCHEDULED",
    cancellationAllowed: false,
    sourceApprovedAt: receipt.createdAt,
    destinationApprovedAt: receipt.createdAt,
    scheduledAt: iso(h.state.now + 90_000),
  };
  h.intercept.delete("GET " + exact);
  await h.owner.check(account);
  expect(h.view()).toMatchObject({
    action: { kind: "confirmed" },
    warning: false,
    exact: { status: "SCHEDULED" },
  });
  expect(h.writes()).toHaveLength(1);
});

it.each(["lost", "invalid-success", "unexpected-success", "busy-service"])(
  "recovers an ambiguous %s and stops offering replay after a newer record",
  async (reply) => {
    const h = await setup();
    h.intercept.set(
      "POST " + transferPath,
      () =>
        ({
          lost: h.fail("NETWORK"),
          "invalid-success": h.ok({ status: first }, 201),
          "unexpected-success": h.ok(h.make(), 202),
          "busy-service": h.fail(503),
        })[reply],
    );
    await h.submit("");
    expect(h.view().action.kind).toBe("unknown");
    expect(h.owner.canReplay(account)).toBe(true);
    h.state.row = h.make({
      status: "CANCELLED",
      cancellationAllowed: false,
      outcome: "CANCELLED_BY_CUSTOMER",
      resolvedAt: iso(h.state.now),
    });
    await h.owner.check(account);
    expect(h.view().evidence.latest.items[0].status).toBe("CANCELLED");
    expect(h.view().action.requestId).toBeUndefined();
    expect(h.owner.canReplay(account)).toBe(false);
  },
);

it("keeps private replay across navigation but retires it at the first elapsed clock limit", async () => {
  const h = await setup();
  h.intercept.set("POST " + transferPath, () => h.fail("NETWORK"));
  await h.submit("same request");
  const review = h.owner.replayReview(account);
  h.owner.leave(account);
  await h.owner.check(other);
  await h.owner.check(account);
  expect(h.owner.replayReview(account)).toBe(review);
  h.state.elapsed += 86_400_000;
  expect(h.owner.canReplay(account)).toBe(false);
  expect(h.owner.submit(review, true)).toBeUndefined();
  expect(h.writes()).toHaveLength(1);
});

it("does not reuse an unknown write during a server wait and clears work on logout", async () => {
  const h = await setup();
  h.intercept.set("POST " + transferPath, () =>
    h.fail(503, "SERVICE_UNAVAILABLE", h.state.wall + 60_000),
  );
  await h.submit("");
  expect(h.view().action.kind).toBe("unknown");
  expect(h.owner.canReplay(account)).toBe(false);
  const count = h.request.mock.calls.length;
  expect(h.owner.check(account)).toBeUndefined();
  expect(h.request.mock.calls).toHaveLength(count);
  await h.session.signOut();
  expect(h.owner.get().size).toBe(0);
});

it("keeps a lost cancellation unconfirmed while showing the bank’s retained Cancelled status", async () => {
  const h = await setup();
  h.state.row = h.make({ status: second, sourceApprovedAt: iso(h.state.now) });
  await h.owner.check(account);
  await h.owner.cancellation(account, h.view().evidence.current);
  h.intercept.set("DELETE " + exact, () => {
    h.state.row = {
      ...h.state.row,
      status: "CANCELLED",
      cancellationAllowed: false,
      outcome: "CANCELLED_BY_CUSTOMER",
      resolvedAt: iso(h.state.now),
    };
    return h.fail("NETWORK");
  });
  await h.owner.confirmCancellation(account, h.view().cancellation);
  expect(h.view()).toMatchObject({
    action: { kind: "unknown", requestId, operation: "cancel" },
    exact: { status: "CANCELLED" },
  });
  await h.owner.check(account);
  expect(h.writes().map(({ method }) => method)).toEqual(["DELETE"]);
});

it("uses the same-account lock during deferred preflight and fences a pre-write history read", async () => {
  const h = await setup();
  await h.owner.check(account);
  const pending = deferred();
  const started = deferred();
  const older = deferred();
  const historyStarted = deferred();
  let firstHistory;
  h.intercept.set("GET " + transferPath, ({ params }) => {
    if (params.pageSize === 20 && !firstHistory) {
      firstHistory = h.list(params);
      historyStarted.resolve();
      return older.promise;
    }
    if (params.status === first && !h.state.row) {
      started.resolve();
      return pending.promise;
    }
    return h.list(params);
  });
  const history = h.store.dispatch(
    transferApi.endpoints.transferHistory.initiate(arg),
  );
  await historyStarted.promise;
  const write = h.submit();
  await started.promise;
  expect(h.acquireWrite(account)).toBeNull();
  const unrelated = h.acquireWrite(other);
  expect(unrelated).toBeTypeOf("function");
  expect(h.submit()).toBeUndefined();
  unrelated();
  pending.resolve(
    h.list({ page: 0, pageSize: 1, status: first, accountId: account }),
  );
  await write;
  older.resolve(firstHistory);
  await history;
  expect(h.view().evidence.current.status).toBe(first);
  expect(
    transferApi.endpoints.transferHistory.select(arg)(h.store.getState()).data
      .pages[0].items[0].status,
  ).toBe(first);
  expect(h.writes()).toHaveLength(1);
  history.unsubscribe();
});

it("protects only a bodyless customer cancellation path in the real coordinator", async () => {
  const h = await setup();
  const scope = { audience: "customer", identity: customer };
  const base = { method: "DELETE", path: exact };
  for (const changes of [
    { params: {} },
    { headers: {} },
    { body: null },
    { path: transferPath },
    { path: exact + "/more" },
    { path: exact + "?x=y" },
    { path: transferPath + "/invalid" },
    { path: "/auth/refresh" },
  ]) {
    expect(
      await h.session.protectedWriteRequest(scope, { ...base, ...changes }),
    ).toMatchObject({ notDispatched: true });
  }
  expect(
    await h.session.protectedWriteRequest(
      { ...scope, audience: "employee" },
      base,
    ),
  ).toMatchObject({ notDispatched: true });
  expect(h.writes()).toHaveLength(0);
  h.state.row = h.make();
  expect(await h.session.protectedWriteRequest(scope, base)).toMatchObject({
    status: 204,
    data: null,
  });
  expect(h.writes()).toHaveLength(1);
});

it("uses the original replay response only as a receipt after the bank has already cancelled", async () => {
  const h = await setup();
  const receipt = h.make();
  h.intercept.set("POST " + transferPath, () => h.fail("NETWORK"));
  await h.submit("");
  const review = h.owner.replayReview(account);
  h.intercept.set("POST " + transferPath, () => {
    h.state.row = {
      ...receipt,
      status: "CANCELLED",
      cancellationAllowed: false,
      outcome: "CANCELLED_BY_CUSTOMER",
      resolvedAt: receipt.createdAt,
    };
    return h.ok(receipt, 201);
  });
  await h.owner.submit(review, true);
  expect(h.view()).toMatchObject({
    receipt: { createdAt: receipt.createdAt },
    action: { kind: "confirmed" },
    exact: { status: "CANCELLED" },
  });
  expect(h.owner.hasOpen(account)).toBe(false);
  expect(h.writes().map(({ body, headers }) => ({ body, headers }))).toEqual(
    Array.from({ length: 2 }, () => ({
      body: {
        accountId: account,
        destinationBranchId: openingBranches[1].branchId,
      },
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": accountId(99),
      },
    })),
  );
});

it("abandons deferred preflight on navigation without issuing a write", async () => {
  const h = await setup();
  const blocked = deferred();
  h.intercept.set("GET /branches", () => blocked.promise);
  const operation = h.submit();
  await vi.waitFor(() =>
    expect(h.request).toHaveBeenCalledWith(
      expect.objectContaining({ path: "/branches" }),
      expect.anything(),
    ),
  );
  h.owner.leave(account);
  expect(h.locks.size).toBe(0);
  blocked.resolve(h.ok({ items: openingBranches }));
  await operation;
  expect(h.writes()).toHaveLength(0);
  expect(h.view().action).toBeUndefined();
});

it("renews the same verified session before the final fresh checks", async () => {
  const h = await setup();
  await h.owner.check(account);
  h.state.wall += 101_000;
  await h.submit("");
  const paths = h.request.mock.calls.map(([args]) => args.path);
  const renewal = paths.lastIndexOf("/auth/refresh");
  expect(renewal).toBeGreaterThan(paths.indexOf("/auth/refresh"));
  expect(paths.slice(renewal)).toContain("/branches");
  const posted = h.request.mock.calls.findIndex(
    ([{ method, path }]) => method === "POST" && path === transferPath,
  );
  expect(posted).toBeGreaterThan(renewal);
  expect(paths.indexOf(exact)).toBeGreaterThan(posted);
  expect(h.writes()).toHaveLength(1);
});

it("distinguishes a missing transfer from an account denial and clears private evidence on denial", async () => {
  const h = await setup();
  await h.submit("");
  h.state.row = null;
  await h.owner.check(account);
  expect(h.view()).toMatchObject({
    accountVerified: true,
    exactUnavailable: true,
    action: { kind: "confirmed" },
  });
  h.intercept.set("GET " + transferPath, ({ params }) =>
    params.status === first ? h.fail(403, "ACCESS_DENIED") : h.fail(503),
  );
  await h.owner.check(account);
  expect(h.view()).toMatchObject({
    action: null,
    forbidden: true,
    receipt: null,
    evidence: null,
  });
  expect(h.owner.canReplay(account)).toBe(false);
  expect(h.writes()).toHaveLength(1);
});
