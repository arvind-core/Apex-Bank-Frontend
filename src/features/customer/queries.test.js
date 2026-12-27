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
  openingBranches,
  openingTypes,
} from "../../../tests/customer-data";
import {
  customerApi,
  refreshCustomerReads,
  readLifecycleDetails,
} from "./queries";

const ok = (data, status = 200) => ({ status, data });
const fail = (status, extras) => ({ error: apiError(status), ...extras });
const expired = fail(401, { invalidBearer: true });
const args = { userId: customer.userId };
const list = customerApi.endpoints.customerAccounts;
const detail = customerApi.endpoints.customerAccountDetails;
const dashboard = customerApi.endpoints.customerDashboard;
const types = customerApi.endpoints.customerAccountTypes;
const branches = customerApi.endpoints.customerOpeningBranches;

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

it("joins the running post-invalidation detail by its real request ID", async () => {
  const gate = deferred();
  const arg = { userId: customer.userId, accountId: accountId(1) };
  let first = true;
  const { session, store } = await setup(() => {
    if (first) {
      first = false;
      return gate.promise;
    }
    return ok(accountDetail(1));
  });
  const pending = store.dispatch(detail.initiate(arg));
  const snapshot = readLifecycleDetails(
    store,
    arg,
    session.verifiedWorkSignal(customer),
    true,
  );
  store.dispatch(
    customerApi.util.invalidateTags([
      { type: "CustomerAccount", id: arg.userId + "/" + arg.accountId },
    ]),
  );
  gate.resolve(ok(accountDetail(1)));
  expect((await snapshot).requestId).toBe(
    detail.select(arg)(store.getState()).requestId,
  );
  expect(detail.select(arg)(store.getState()).requestId).not.toBe(
    pending.requestId,
  );
  session.dispose();
});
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

it("scopes account metadata to the verified customer and sends a single active status parameter", async () => {
  const f = await setup(({ path }) =>
    path === "/account-types"
      ? ok(openingTypes())
      : ok({ items: openingBranches }),
  );
  const wrong = { userId: admin.userId };
  expect((await f.store.dispatch(types.initiate(wrong))).error.status).toBe(
    401,
  );
  expect((await f.store.dispatch(branches.initiate(wrong))).error.status).toBe(
    401,
  );
  await f.store.dispatch(types.initiate(args));
  await f.store.dispatch(branches.initiate(args));
  expect(
    f.request.mock.calls
      .slice(2)
      .map(([read, token]) => [
        read.path,
        read.method,
        read.params,
        read.protected,
        read.replay,
        token,
      ]),
  ).toEqual([
    ["/account-types", "GET", undefined, true, "safe-read", "bearer-1"],
    ["/branches", "GET", { status: "ACTIVE" }, true, "safe-read", "bearer-1"],
  ]);
  f.session.dispose();
});

it("honors the metadata retry window through remount and reconciliation", async () => {
  const time = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(time);
  const retryAt = time + 15_000;
  const f = await setup(({ path }) =>
    Date.now() < retryAt
      ? fail(429, { retryAt })
      : ok(
          path === "/account-types"
            ? openingTypes()
            : { items: openingBranches },
        ),
  );
  try {
    const initial = [types, branches].map((endpoint) =>
      f.store.dispatch(endpoint.initiate(args)),
    );
    await Promise.all(initial);
    initial.forEach((read) => read.unsubscribe());
    await refreshCustomerReads(f.store, args.userId, { branches: true });
    const remount = [types, branches].map((endpoint) =>
      f.store.dispatch(endpoint.initiate(args, { forceRefetch: true })),
    );
    const results = await Promise.all(remount);
    expect(results.map(({ error }) => error.retryAt)).toEqual([
      retryAt,
      retryAt,
    ]);
    expect(f.request.mock.calls.slice(2)).toHaveLength(2);
    clock.mockReturnValue(retryAt);
    await Promise.all(remount.map((read) => read.refetch()));
    expect(f.request.mock.calls.slice(2)).toHaveLength(4);
  } finally {
    f.session.dispose();
    clock.mockRestore();
  }
});

it("keeps availability separate from lists with suspended, cooling and closed accounts", async () => {
  let status = "SUSPENDED";
  const f = await setup(({ path, params }) => {
    if (path === "/account-types")
      return ok(openingTypes(status === "CLOSED", false));
    return ok(
      accountPage(params.status === status ? [accountRow(1, { status })] : []),
    );
  });
  const filter = { ...args, status: "CLOSED" };
  for (const lifecycle of ["SUSPENDED", "CLOSURE_COOLING", "CLOSED"]) {
    status = lifecycle;
    const [eligible, visibleList] = await Promise.all([
      f.store.dispatch(types.initiate(args, { forceRefetch: true })),
      f.store.dispatch(list.initiate(filter, { forceRefetch: true })),
    ]);
    expect(visibleList.data.pages[0].items.length).toBe(
      status === "CLOSED" ? 1 : 0,
    );
    expect(eligible.data.items.map(({ available }) => available)).toEqual([
      status === "CLOSED",
      false,
    ]);
  }
  f.session.dispose();
});

it.each(["customerAccountTypes", "customerOpeningBranches"])(
  "clears an ineligible identity on %s while keeping an ordinary 403 local",
  async (endpoint) => {
    const responses = [
      {
        error: apiError(403, {
          code: "ACCESS_DENIED",
          message: "private text",
        }),
      },
      { error: apiError(401, { code: "AUTHENTICATION_FAILED" }) },
    ];
    const f = await setup(() => responses.shift());
    const read = () =>
      f.store.dispatch(
        customerApi.endpoints[endpoint].initiate(args, { forceRefetch: true }),
      );
    expect((await read()).error).toEqual(apiError(403));
    expect(f.store.getState().auth.status).toBe("verified");
    await read();
    expect(f.store.getState().auth.status).toBe("signed-out");
    expect(
      f.request.mock.calls.filter(([r]) => r.path === "/auth/refresh"),
    ).toHaveLength(1);
    f.session.dispose();
  },
);

it("refreshes all subscribed list variants, target detail and eligibility and fences an untagged dashboard read", async () => {
  const oldDashboard = deferred();
  const firstDashboard = deferred();
  let committed = false;
  const initialPage = Array.from({ length: 20 }, (_, index) =>
    accountRow(index + 20, { status: "CLOSED" }),
  );
  const { store, session, request } = await setup(
    ({ path, params, signal }) => {
      if (path === "/customers/me/dashboard") {
        if (!committed) {
          firstDashboard.resolve(signal);
          return oldDashboard.promise;
        }
        return ok(emptyDashboard({ combinedActiveBalance: 155 }));
      }
      if (path === "/account-types") return ok(openingTypes(!committed));
      if (path === "/accounts") {
        if (params.status === "CLOSED") {
          const rows = params.page
            ? [accountRow(40, { status: "CLOSED" })]
            : initialPage;
          return ok(accountPage(rows, params.page, 21));
        }
        if (params.accountType === "CURRENT") return ok(accountPage([]));
        return ok(
          accountPage(committed ? [accountRow(1, { balance: 155 })] : []),
        );
      }
      if (path === "/accounts/" + accountId(1))
        return ok(accountDetail(1, { balance: committed ? 155 : 0 }));
      if (path === "/accounts/" + accountId(2)) return ok(accountDetail(2));
      throw new Error("Unexpected path");
    },
  );
  const closed = { ...args, status: "CLOSED", version: 7 };
  const other = { ...args, accountType: "CURRENT", version: 8 };
  const detailArg = { ...args, accountId: accountId(1) };
  const otherDetail = { ...args, accountId: accountId(2) };
  const obsolete = store.dispatch(list.initiate(other));
  await Promise.all([
    obsolete,
    store.dispatch(list.initiate(args)),
    store.dispatch(list.initiate(closed)),
    store.dispatch(types.initiate(args)),
    store.dispatch(detail.initiate(detailArg)),
    store.dispatch(detail.initiate(otherDetail)),
  ]);
  obsolete.unsubscribe();
  await store.dispatch(list.initiate(closed, { direction: "forward" }));
  const dashboardRead = store.dispatch(dashboard.initiate(args));
  const signal = await firstDashboard.promise;
  committed = true;
  await refreshCustomerReads(store, args.userId, { accountId: accountId(1) });
  expect(signal.aborted).toBe(true);
  oldDashboard.resolve(ok(emptyDashboard({ combinedActiveBalance: 900 })));
  await dashboardRead;
  await vi.waitFor(() => {
    expect(
      dashboard.select(args)(store.getState()).data?.combinedActiveBalance,
    ).toBe(155);
    expect(detail.select(detailArg)(store.getState()).data?.balance).toBe(155);
    expect(types.select(args)(store.getState()).data?.items[0].available).toBe(
      false,
    );
    expect(
      list.select(args)(store.getState()).data?.pages[0].items[0].balance,
    ).toBe(155);
    expect(list.select(closed)(store.getState()).data?.pageParams).toEqual([0]);
  });
  expect(list.select(other)(store.getState()).isUninitialized).toBe(true);
  expect(
    request.mock.calls.filter(
      ([{ path }]) => path === "/accounts/" + accountId(2),
    ),
  ).toHaveLength(1);
  expect(
    request.mock.calls
      .filter(([{ params }]) => params?.status === "CLOSED")
      .map(([{ params }]) => params.page),
  ).toEqual([0, 1, 0]);
  session.dispose();
});
