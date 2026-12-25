import { expect, it, vi } from "vitest";
import { createBankStore } from "@/app/store";
import { apiError } from "@/shared/http/errors";
import {
  access,
  admin,
  customer,
  deferred,
  memoryTabs,
} from "../../../tests/fixtures";
import {
  accountDetail,
  accountId,
  accountPage,
  accountRow,
  emptyDashboard,
} from "../../../tests/customer-data";
import { customerApi } from "./queries";

const ok = (data, status = 200) => ({ status, data });
const fail = (status, extras) => ({ error: apiError(status), ...extras });
const expired = fail(401, { invalidBearer: true });
const args = { userId: customer.userId };
const list = customerApi.endpoints.customerAccounts;
const detail = customerApi.endpoints.customerAccountDetails;
const dashboard = customerApi.endpoints.customerDashboard;

async function setup(handler, verify = () => customer) {
  let rotation = 0;
  const tabs = memoryTabs();
  const request = vi.fn((request, token) => {
    if (request.path === "/auth/refresh")
      return ok(access("bearer-" + ++rotation));
    if (request.path === "/auth/me") return ok(verify(token));
    return handler(request, token);
  });
  const { store, session } = createBankStore({ request, tabs });
  await session.restore("customer");
  return { store, session, tabs, request };
}

it("issues exact protected GETs, shares renewal and replays each read at most once", async () => {
  const detailsArg = { ...args, accountId: accountId(1) };
  const { store, request, session } = await setup(({ path }, token) => {
    if (token === "bearer-1") return expired;
    if (path === "/customers/me/dashboard") return ok(emptyDashboard());
    if (path === "/accounts/" + accountId(1)) return expired;
    throw new Error("Unexpected path");
  });
  const requests = [
    store.dispatch(dashboard.initiate(args)),
    store.dispatch(detail.initiate(detailsArg)),
  ];
  await Promise.all(requests);
  expect(
    request.mock.calls.map(([request, token]) => [request.path, token]),
  ).toEqual([
    ["/auth/refresh", undefined],
    ["/auth/me", "bearer-1"],
    ["/customers/me/dashboard", "bearer-1"],
    ["/accounts/" + accountId(1), "bearer-1"],
    ["/auth/refresh", undefined],
    ["/auth/me", "bearer-2"],
    ["/customers/me/dashboard", "bearer-2"],
    ["/accounts/" + accountId(1), "bearer-2"],
  ]);
  for (const [read] of [2, 3, 6, 7].map((index) => request.mock.calls[index])) {
    expect(read).toMatchObject({
      method: "GET",
      protected: true,
      replay: "safe-read",
    });
    expect(read.params).toBeUndefined();
  }
  expect(dashboard.select(args)(store.getState()).data.asOf).toBeTruthy();
  expect(detail.select(detailsArg)(store.getState()).error.status).toBe(401);
  session.dispose();
});

it("discards old detail data on wrong-account and wrong-status responses", async () => {
  const detailArg = { ...args, accountId: accountId(1) };
  const statuses = [
    ok(accountDetail(1)),
    ok(accountDetail(2)),
    fail(503),
    ok(accountDetail(1), 202),
    ok(accountDetail(1)),
  ];
  const { store, session } = await setup(() => statuses.shift());
  const read = () =>
    store.dispatch(detail.initiate(detailArg, { forceRefetch: true }));
  expect((await read()).data.maskedAccountNumber).toBe("****0001");
  expect((await read()).error.status).toBe("INVALID_RESPONSE");
  expect((await read()).data).toEqual({ discarded: true });
  expect((await read()).error.status).toBe("INVALID_RESPONSE");
  expect((await read()).data.maskedAccountNumber).toBe("****0001");
  session.dispose();
});

it("preserves only sanitized retry timing when a protected read is rate limited", async () => {
  const retryAt = Date.now() + 5_000;
  const { store, request, session } = await setup(() => ({
    error: apiError(429, {
      message: "do not display",
      details: { hint: "private" },
      traceId: "private",
    }),
    retryAt,
  }));
  const result = await store.dispatch(dashboard.initiate(args));
  expect(result.error).toEqual({ ...apiError(429), retryAt });
  expect(
    request.mock.calls.filter(([request]) => request.path === "/auth/refresh"),
  ).toHaveLength(1);
  session.dispose();
});

it("stops on a shrinking beyond-end page and uses only page zero for refresh", async () => {
  const first = Array.from({ length: 20 }, (_, index) =>
    accountRow(index + 1, { status: "CLOSED" }),
  );
  const { store, request, session } = await setup(({ params }) =>
    ok(params.page === 0 ? accountPage(first, 0, 21) : accountPage([], 1, 1)),
  );
  const arg = { ...args, accountType: "SAVINGS", status: "CLOSED", version: 1 };
  await store.dispatch(list.initiate(arg));
  const next = await store.dispatch(
    list.initiate(arg, { direction: "forward" }),
  );
  expect(next.data.pages.at(-1).items).toEqual([]);
  expect(next.data.pageParams).toEqual([0, 1]);
  expect(next.hasNextPage).toBe(false);
  const refresh = await store.dispatch(
    list.initiate(arg, { forceRefetch: true }),
  );
  expect(refresh.data.pageParams).toEqual([0]);
  expect(request.mock.calls.slice(2).map(([{ params }]) => params)).toEqual(
    [0, 1, 0].map((page) => ({
      page,
      pageSize: 20,
      accountType: "SAVINGS",
      status: "CLOSED",
    })),
  );
  expect(JSON.stringify(refresh.data)).not.toContain("751204310001");
  session.dispose();
});

it("aborts pending detail data on cross-tab invalidation and never caches the delayed success", async () => {
  const active = deferred();
  const delayed = deferred();
  const { store, tabs, session } = await setup(({ signal }) => {
    active.resolve(signal);
    return delayed.promise;
  });
  const arg = { ...args, accountId: accountId(1) };
  const pending = store.dispatch(detail.initiate(arg));
  const signal = await active.promise;
  tabs.invalidate(true);
  expect(signal.aborted).toBe(true);
  delayed.resolve(ok(accountDetail(1)));
  await pending;
  expect(detail.select(arg)(store.getState()).data).toBeUndefined();
  expect(store.getState().auth.status).toBe("signed-out");
  session.dispose();
});

it.each([
  ["role", admin],
  ["identity", { ...customer, userId: "22222222-2222-4222-8222-222222222222" }],
])(
  "clears the dashboard when renewal changes the verified %s",
  async (_label, renewedIdentity) => {
    let reads = 0;
    const { store, session } = await setup(
      () => (++reads === 1 ? ok(emptyDashboard()) : expired),
      (token) => (token === "bearer-1" ? customer : renewedIdentity),
    );
    await store.dispatch(dashboard.initiate(args));
    await store.dispatch(dashboard.initiate(args, { forceRefetch: true }));
    expect(dashboard.select(args)(store.getState()).data).toBeUndefined();
    expect(store.getState().auth.status).toBe("signed-out");
    session.dispose();
  },
);
