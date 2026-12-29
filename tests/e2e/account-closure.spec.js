import { expect } from "@playwright/test";
import {
  accountDetail,
  accountId,
  accountPage,
  accountsApiPath,
  dashboardApiPath,
  emptyDashboard,
} from "../customer-data";
import {
  accessibility,
  closuresApiPath,
  deferred,
  employeeRefresh,
  screenshot,
  test,
  theme,
  verified,
} from "./bank-fixture";

const account = accountId(1);
const other = accountId(2);
const rid = (index = 1) =>
  "bbbbbbbb-bbbb-4bbb-8bbb-" + String(index).padStart(12, "0");
const path = (id = account) => "/customer/accounts/" + id;
const panel = (page) => page.getByRole("region", { name: "Account closure" });
const action = (page, name) =>
  panel(page).getByRole("button", { name, exact: true });
const current = (page) =>
  page.getByRole("group", { name: "Current account status" });
const writes = (backend) =>
  backend.calls.filter(
    ({ path, method }) => path.startsWith(closuresApiPath) && method !== "GET",
  );
const reject = (route, status, code, headers) =>
  route.fulfill({
    status,
    headers,
    json: { code, message: "Internal diagnostic must not appear" },
  });

function setup(backend) {
  verified(backend, "CUSTOMER");
  const initialTime = Date.now();
  const state = {
    account: accountDetail(1, { balance: "0.00" }),
    rows: [],
    now: initialTime,
    next: 1,
  };
  const date = () => ({ date: new Date(state.now).toUTCString() });
  const json = (route, data, status = 200) =>
    route.fulfill({ status, json: data, headers: date() });
  function add(fields = {}) {
    const row = {
      requestId: rid(state.next++),
      accountId: account,
      customerId: rid(9999),
      status: "PENDING",
      createdAt: new Date(state.now - state.next).toISOString(),
      validTill: new Date(state.now + 3_600_000).toISOString(),
      ...fields,
    };
    state.rows.unshift(row);
    backend.handlers.set(closuresApiPath + "/" + row.requestId, (route) => {
      const latest = state.rows.find(
        ({ requestId, validTill }) =>
          requestId === row.requestId && Date.parse(validTill) > state.now,
      );
      return latest
        ? json(route, latest)
        : reject(route, 404, "CLOSURE_REQUEST_NOT_FOUND");
    });
    backend.deletes.set(closuresApiPath + "/" + row.requestId, (route) => {
      state.rows = state.rows.filter(
        ({ requestId }) => requestId !== row.requestId,
      );
      return route.fulfill({ status: 204, headers: date() });
    });
    return row;
  }
  state.add = add;
  state.decide = (row, status) =>
    Object.assign(row, {
      status,
      reviewedAt: new Date(state.now).toISOString(),
      reviewedBy: rid(9998),
      reviewReason: "Manager’s fixture reason",
    });
  backend.handlers.set(accountsApiPath + "/" + account, (route) =>
    json(route, state.account),
  );
  backend.handlers.set(accountsApiPath + "/" + other, (route) =>
    json(route, accountDetail(2, { accountType: "CURRENT" })),
  );
  backend.handlers.set(accountsApiPath, (route) =>
    json(
      route,
      accountPage([
        state.account,
        accountDetail(2, { accountType: "CURRENT" }),
      ]),
    ),
  );
  backend.handlers.set(dashboardApiPath, (route) => {
    const rows = state.rows.filter(
      ({ status, validTill }) =>
        status === "PENDING" && Date.parse(validTill) > state.now,
    );
    return json(
      route,
      emptyDashboard({
        pendingRequests: {
          totalElements: rows.length,
          items: rows
            .slice(0, 3)
            .map(({ requestId, status, createdAt, validTill }) => ({
              requestId,
              status,
              createdAt,
              validTill,
              requestType: "ACCOUNT_CLOSURE",
              summary: "Account closure request",
              maskedHint: "****0001",
            })),
        },
      }),
    );
  });
  state.list = (route) => {
    const params = new URL(route.request().url()).searchParams;
    const page = Number(params.get("page"));
    const pageSize = Number(params.get("pageSize"));
    const status = params.get("status");
    const rows = state.rows.filter(
      (row) =>
        row.accountId === params.get("accountId") &&
        Date.parse(row.validTill) > state.now &&
        (!status || row.status === status),
    );
    return json(route, {
      items: rows.slice(page * pageSize, (page + 1) * pageSize),
      page,
      pageSize,
      totalElements: rows.length,
      totalPages: Math.ceil(rows.length / pageSize),
    });
  };
  backend.handlers.set(closuresApiPath, state.list);
  backend.writes.set(closuresApiPath, (route) =>
    json(route, add(route.request().postDataJSON()), 201),
  );
  return state;
}

async function open(page) {
  await page.goto(path());
  await expect(panel(page)).toBeVisible();
}

async function review(page, reason) {
  await action(page, "Request account closure").click();
  const input = panel(page).getByRole("textbox", { name: "Reason (optional)" });
  if (reason !== undefined) await input.fill(reason);
  await action(page, "Review request").click();
  await expect(
    panel(page).getByRole("heading", { name: "Review closure request" }),
  ).toBeFocused();
}

async function submit(page) {
  await action(page, "Submit closure request").click();
}

async function cancelDialog(page) {
  await action(page, "Withdraw pending request").click();
  const dialog = page.getByRole("dialog", { name: "Cancel closure request?" });
  await expect(
    dialog.getByRole("button", { name: "Keep request" }),
  ).toBeFocused();
  return dialog;
}

test("reviews one frozen submission and cancels it separately while keeping the current account status and dashboard in sync", async ({
  page,
  backend,
}) => {
  const bank = setup(backend);
  await page.goto("/customer/dashboard");
  await expect(page.getByText("0 pending requests")).toBeVisible();
  await page.goto(path());
  await expect(action(page, "Request account closure")).toBeVisible();
  await accessibility(page);
  await action(page, "Request account closure").press("Enter");
  const input = panel(page).getByRole("textbox", { name: "Reason (optional)" });
  await input.fill("private\ttext");
  await input.press("Enter");
  await input.press("Enter");
  await action(page, "Review request").press("Enter");
  await expect(input).toHaveAttribute("aria-invalid", "true");
  expect(writes(backend)).toHaveLength(0);
  await input.fill("  <b>synthetic</b>   text  ");
  await action(page, "Review request").press("Enter");
  await expect(
    panel(page).getByText("<b>synthetic</b>   text", { exact: true }),
  ).toBeVisible();
  await action(page, "Edit reason").press("Enter");
  await expect(input).toHaveValue("  <b>synthetic</b>   text  ");
  await action(page, "Review request").click();
  await action(page, "Cancel review").click();
  expect(writes(backend)).toHaveLength(0);
  await review(page, "  <b>synthetic</b>   text  ");
  await expect(
    panel(page).getByText("Savings account", { exact: false }),
  ).toContainText("0001");
  await accessibility(page);
  await action(page, "Submit closure request").evaluate((button) => {
    button.click();
    button.click();
  });
  await expect(
    panel(page).getByText("Closure request submitted", { exact: true }),
  ).toBeVisible();
  await expect(
    panel(page).getByRole("heading", { name: "Pending closure request" }),
  ).toBeVisible();
  await expect(current(page)).toHaveText("Active");
  await expect(action(page, "Request account closure")).toHaveCount(0);
  expect(
    writes(backend).map(({ method, body }) => [method, JSON.parse(body)]),
  ).toEqual([
    ["POST", { accountId: account, reason: "<b>synthetic</b>   text" }],
  ]);
  expect(
    backend.calls.filter(
      ({ path, method }) =>
        method === "POST" && path.startsWith(accountsApiPath),
    ),
  ).toHaveLength(0);
  const key = writes(backend)[0].headers["idempotency-key"];

  await page.getByRole("link", { name: "Home", exact: true }).click();
  await expect(page.getByText("1 pending request")).toBeVisible();
  await page.goBack();
  await expect(
    panel(page).getByText("Closure request submitted", { exact: true }),
  ).toBeVisible();
  await action(page, "View details").click();
  await expect(
    panel(page).getByText("<b>synthetic</b>   text", { exact: true }),
  ).toBeVisible();
  await action(page, "Request history").click();
  await expect(
    panel(page).getByRole("button", {
      name: /^View pending request submitted/,
    }),
  ).toBeVisible();
  bank.account = { ...bank.account, balance: "0.01" };
  const first = await cancelDialog(page);
  await accessibility(page);
  await first.getByRole("button", { name: "Keep request" }).press("Enter");
  await expect(action(page, "Withdraw pending request")).toBeFocused();
  expect(writes(backend)).toHaveLength(1);
  const second = await cancelDialog(page);
  await second
    .getByRole("button", { name: "Cancel closure request", exact: true })
    .press("Enter");
  await expect(
    panel(page).getByText("Closure request cancelled", { exact: true }),
  ).toBeVisible();
  await expect(
    panel(page).getByText("No visible requests match this filter."),
  ).toBeVisible();
  await expect(
    panel(page).getByRole("heading", { name: "Closure request details" }),
  ).toHaveCount(0);
  await expect(current(page)).toHaveText("Active");
  expect(
    writes(backend).map(({ method, path, body }) => [method, path, body]),
  ).toEqual([
    [
      "POST",
      closuresApiPath,
      JSON.stringify({ accountId: account, reason: "<b>synthetic</b>   text" }),
    ],
    ["DELETE", closuresApiPath + "/" + rid(), null],
  ]);
  await page.getByRole("link", { name: "Home", exact: true }).click();
  await expect(page.getByText("0 pending requests")).toBeVisible();
  await page.goBack();
  bank.account = { ...bank.account, balance: 0 };
  await action(page, "Back to closure requests").click();
  await review(page, "   ");
  await submit(page);
  await expect(
    panel(page).getByText("Closure request submitted", { exact: true }),
  ).toBeVisible();
  expect(writes(backend).at(-1).headers["idempotency-key"]).not.toBe(key);
  expect(writes(backend).at(-1).body).toBe(
    JSON.stringify({ accountId: account }),
  );
});

test("filters and retries only the failed history page while keeping the pending lookup independent", async ({
  page,
  backend,
}) => {
  const bank = setup(backend);
  for (let index = 0; index < 22; index++) bank.decide(bank.add(), "REJECTED");
  bank.add();
  let failNext = true;
  backend.handlers.set(closuresApiPath, (route) => {
    const { searchParams } = new URL(route.request().url());
    if (failNext && searchParams.get("page") === "1") {
      failNext = false;
      return reject(route, 500, "UNAVAILABLE");
    }
    return bank.list(route);
  });
  await open(page);
  await expect(
    panel(page).getByRole("heading", { name: "Pending closure request" }),
  ).toBeVisible();
  await action(page, "Request history").click();
  await action(page, "Load more").click();
  await expect(panel(page).getByRole("alert")).toContainText("next page");
  await expect(
    panel(page).getByRole("button", {
      name: /^View rejected request submitted/,
    }),
  ).toHaveCount(19);
  await action(page, "Try again").click();
  await expect(
    panel(page).getByRole("button", {
      name: /^View rejected request submitted/,
    }),
  ).toHaveCount(22);
  const select = panel(page).getByLabel("Filter requests");
  await select.selectOption("APPROVED");
  await expect(
    panel(page).getByText("No visible requests match this filter."),
  ).toBeVisible();
  await expect(
    panel(page).getByRole("heading", { name: "Pending closure request" }),
  ).toBeVisible();
  await expect(action(page, "Request account closure")).toHaveCount(0);
  await select.selectOption("PENDING");
  await expect(
    panel(page).getByRole("button", {
      name: /^View pending request submitted/,
    }),
  ).toHaveCount(1);
  await select.selectOption("REJECTED");
  await expect(
    panel(page).getByRole("button", {
      name: /^View rejected request submitted/,
    }),
  ).toHaveCount(20);
  await select.selectOption("");
  await expect(
    panel(page).getByRole("button", {
      name: /^View rejected request submitted/,
    }),
  ).toHaveCount(19);
  const history = backend.calls.filter(
    ({ path, search }) =>
      path === closuresApiPath && search.includes("pageSize=20"),
  );
  expect(
    history.map(({ search }) => new URLSearchParams(search).get("page")),
  ).toEqual(["0", "1", "1", "0", "0", "0", "0"]);
  expect(writes(backend)).toEqual([]);
});

test("shows a Manager decision and later reactivated account independently of the prior submission", async ({
  page,
  backend,
}) => {
  const bank = setup(backend);
  await open(page);
  await review(page);
  await submit(page);
  await expect(
    panel(page).getByText("Closure request submitted", { exact: true }),
  ).toBeVisible();
  await expect(action(page, "View details")).toBeVisible();
  await action(page, "View details").click();
  await expect(
    panel(page).getByRole("heading", { name: "Closure request details" }),
  ).toBeVisible();
  bank.decide(bank.rows[0], "APPROVED");
  bank.account = {
    ...bank.account,
    status: "CLOSURE_COOLING",
    closureCoolingEndsAt: new Date(bank.now + 4_000_000).toISOString(),
  };
  await page.getByRole("button", { name: "Refresh account details" }).click();
  await expect(current(page)).toContainText("Closure in progress");
  await expect(panel(page).getByText("Manager’s fixture reason")).toBeVisible();
  await expect(action(page, "Withdraw pending request")).toHaveCount(0);
  await expect(
    panel(page).getByText("Closure request submitted", { exact: true }),
  ).toBeVisible();
  bank.account = accountDetail(1, { status: "ACTIVE" });
  await page.getByRole("button", { name: "Refresh account details" }).click();
  await expect(current(page)).toHaveText("Active");
  await expect(
    panel(page).getByText("Approved", { exact: true }),
  ).toBeVisible();
  bank.now += 3_600_001;
  await page.getByRole("button", { name: "Refresh account details" }).click();
  await expect(
    panel(page).getByText("This closure request is no longer available."),
  ).toBeVisible();
  await expect(panel(page).getByText("Manager’s fixture reason")).toHaveCount(
    0,
  );
  expect(writes(backend)).toHaveLength(1);
});

for (const decision of ["APPROVED", "REJECTED", "removed"]) {
  test(`sends no cancellation when the request is ${decision.toLowerCase()} during confirmation`, async ({
    page,
    backend,
  }) => {
    const bank = setup(backend);
    const row = bank.add();
    await open(page);
    const dialog = await cancelDialog(page);
    if (decision === "removed") bank.rows = [];
    else bank.decide(row, decision);
    await dialog
      .getByRole("button", { name: "Cancel closure request", exact: true })
      .click();
    await expect(
      panel(page).getByText(/changed or could not be verified/),
    ).toBeVisible();
    await expect(action(page, "Withdraw pending request")).toHaveCount(0);
    await expect(current(page)).toHaveText("Active");
    expect(writes(backend)).toEqual([]);
    if (decision === "REJECTED") {
      await action(page, "Back to closure requests").click();
      await review(page);
      expect(writes(backend)).toEqual([]);
    }
  });
}

test("retains an uncertain POST after navigation and uses GETs before an identical reviewed replay", async ({
  page,
  backend,
}) => {
  const bank = setup(backend);
  const checking = deferred();
  let hold = false;
  const checks = deferred();
  const readAccount = backend.handlers.get(accountsApiPath + "/" + account);
  backend.handlers.set(accountsApiPath + "/" + account, async (route) => {
    if (hold) {
      checking.resolve();
      await checks.promise;
    }
    return readAccount(route);
  });
  const sent = deferred();
  const release = deferred();
  let first = true;
  backend.writes.set(closuresApiPath, async (route) => {
    if (first) {
      first = false;
      sent.resolve();
      await release.promise;
      return route.abort();
    }
    const row = bank.add(route.request().postDataJSON());
    bank.decide(row, "REJECTED");
    return route.fulfill({ status: 201, json: row });
  });
  await open(page);
  await review(page, "Synthetic reason");
  await submit(page);
  await sent.promise;
  await page.getByRole("link", { name: "Back to accounts" }).click();
  await expect(
    page.getByRole("heading", { name: "Accounts", exact: true }),
  ).toBeVisible();
  release.resolve();
  await page.goBack();
  await expect(
    panel(page).getByText("We couldn’t confirm the request."),
  ).toBeVisible();
  await expect(current(page)).toHaveText("Active");
  hold = true;
  await action(page, "Check again").click();
  await checking.promise;
  checks.resolve();
  await expect(action(page, "Retry same request")).toBeVisible();
  expect(writes(backend)).toHaveLength(1);
  await action(page, "Retry same request").click();
  await expect(
    panel(page).getByRole("heading", {
      name: "Review the same closure request",
    }),
  ).toBeFocused();
  await submit(page);
  await expect(
    panel(page).getByText("Earlier bank response: Rejected"),
  ).toBeVisible();
  const [initial, retry] = writes(backend);
  expect(retry.body).toBe(initial.body);
  expect(retry.headers["idempotency-key"]).toBe(
    initial.headers["idempotency-key"],
  );
  await expect(current(page)).toHaveText("Active");
});

test("keeps a lost DELETE uncertain after the row disappears and a successful POST confirmed when reads fail", async ({
  page,
  backend,
}) => {
  const bank = setup(backend);
  backend.writes.set(closuresApiPath, (route) => {
    const row = bank.add();
    backend.handlers.set(closuresApiPath, (read) =>
      reject(read, 500, "UNAVAILABLE"),
    );
    return route.fulfill({ status: 201, json: row });
  });
  await open(page);
  await review(page);
  await submit(page);
  await expect(
    panel(page).getByText("Closure request submitted", { exact: true }),
  ).toBeVisible();
  await expect(
    panel(page).getByText(
      "Current information could not be verified. Check again to refresh it.",
    ),
  ).toBeVisible();
  await accessibility(page);
  backend.handlers.set(closuresApiPath, bank.list);
  await action(page, "Check again").click();
  await expect(
    panel(page).getByRole("heading", { name: "Pending closure request" }),
  ).toBeVisible();
  backend.deletes.set(closuresApiPath + "/" + rid(), (route) => {
    bank.rows = [];
    return route.abort();
  });
  const dialog = await cancelDialog(page);
  await dialog
    .getByRole("button", { name: "Cancel closure request", exact: true })
    .click();
  await expect(
    panel(page).getByText("We couldn’t confirm the request."),
  ).toBeVisible();
  await expect(current(page)).toHaveText("Active");
  await expect(action(page, "Check again")).toHaveAttribute(
    "aria-disabled",
    "false",
  );
  // Let the missing detail settle before the concurrent account refresh.
  const releaseAccount = deferred();
  const accountUrl = accountsApiPath + "/" + account;
  const readAccount = backend.handlers.get(accountUrl);
  backend.handlers.set(accountUrl, async (route) => {
    await releaseAccount.promise;
    return readAccount(route);
  });
  const missing = page.waitForResponse(
    (response) =>
      response.url().endsWith(closuresApiPath + "/" + rid()) &&
      response.request().method() === "GET" &&
      response.status() === 404,
  );
  await action(page, "Check again").click();
  await missing;
  releaseAccount.resolve();
  await expect(
    panel(page).getByText(
      "The request is no longer available. Cancellation could not be confirmed.",
    ),
  ).toBeVisible();
  await expect(panel(page).getByText("Closure request cancelled")).toHaveCount(
    0,
  );
  await action(page, "Back to closure requests").click();
  await expect(
    panel(page).getByText("We couldn’t confirm the request."),
  ).toHaveCount(0);
  await action(page, "View last closure action").click();
  await expect(
    panel(page).getByText(
      "The request is no longer available. Cancellation could not be confirmed.",
    ),
  ).toBeVisible();
  expect(writes(backend).map(({ method }) => method)).toEqual([
    "POST",
    "DELETE",
  ]);
});

test("renders long closure reasons safely at narrow and wide widths in both themes", async ({
  page,
  backend,
}, testInfo) => {
  const bank = setup(backend);
  const reason = "<long>" + "x".repeat(490);
  bank.add({ reason });
  await open(page);
  await action(page, "View details").press("Enter");
  await expect(panel(page).getByText(reason, { exact: true })).toBeVisible();
  for (const [mode, width, zoom] of [
    ["Light", 320, 1],
    ["Dark", 360, 1],
    ["Light", 768, 1],
    ["Dark", 1440, 2],
  ]) {
    await page.setViewportSize({ width, height: 900 });
    await theme(page, mode);
    await page.evaluate((scale) => {
      document.documentElement.style.zoom = scale;
    }, zoom);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
    await screenshot(page, testInfo, `closure-${mode}-${width}`);
  }
});

for (const role of ["MANAGER", "ADMIN"]) {
  test(`does not issue closure reads for a verified ${role.toLowerCase()}`, async ({
    page,
    backend,
  }) => {
    setup(backend);
    verified(backend, role, employeeRefresh);
    await page.goto("/" + role.toLowerCase() + "/dashboard");
    await expect(
      page.getByRole("button", { name: "Profile", exact: true }),
    ).toBeVisible();
    await page.evaluate((destination) => {
      history.pushState({}, "", destination);
      window.dispatchEvent(new PopStateEvent("popstate"));
    }, path());
    await expect(
      page.getByRole("heading", { name: "Access forbidden" }),
    ).toBeVisible();
    await expect(panel(page)).toHaveCount(0);
    expect(
      backend.calls.filter(({ path }) => path.startsWith(closuresApiPath)),
    ).toEqual([]);
  });
}

test("expires a pending request once after waking and keeps an old bank snapshot from restoring cancellation", async ({
  page,
  backend,
}) => {
  const bank = setup(backend);
  bank.now -= 4 * 3600_000;
  const row = bank.add({
    validTill: new Date(bank.now + 30_000).toISOString(),
  });
  await page.clock.install({ time: new Date() });
  await open(page);
  const dialog = await cancelDialog(page);
  const checks = () =>
    backend.calls.filter(
      ({ path, search }) =>
        path === closuresApiPath && search.includes("pageSize=1"),
    ).length;
  const before = checks();
  // The intercepted bank still reports its older snapshot after the browser wakes.
  await page.clock.fastForward(30_000);
  await expect(
    dialog.getByRole("button", { name: "Cancel closure request", exact: true }),
  ).toBeDisabled();
  await expect.poll(checks).toBe(before + 1);
  await page.evaluate(() => {
    window.dispatchEvent(new Event("pageshow"));
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await dialog.getByRole("button", { name: "Keep request" }).press("Enter");
  await expect(action(page, "Withdraw pending request")).toHaveCount(0);
  expect(checks()).toBe(before + 1);
  bank.now = Date.parse(row.validTill);
  await action(page, "Refresh closure requests").click();
  await expect(action(page, "Request account closure")).toBeVisible();
  expect(writes(backend)).toEqual([]);
});

test("ignores a late old history filter and refreshes from page zero after rows disappear between pages", async ({
  page,
  backend,
}) => {
  const bank = setup(backend);
  for (let index = 0; index < 21; index++) bank.decide(bank.add(), "REJECTED");
  const old = deferred();
  const seen = deferred();
  backend.handlers.set(closuresApiPath, async (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get("status") === "APPROVED") {
      seen.resolve();
      await old.promise;
    }
    return bank.list(route);
  });
  await open(page);
  await action(page, "Request history").click();
  const filter = panel(page).getByLabel("Filter requests");
  await filter.selectOption("APPROVED");
  await seen.promise;
  await filter.selectOption("REJECTED");
  const records = panel(page).getByRole("button", {
    name: /^View rejected request submitted/,
  });
  await expect(records).toHaveCount(20);
  bank.rows.splice(0, 3);
  await action(page, "Load more").click();
  await expect(action(page, "Load more")).toHaveCount(0);
  await expect(records).toHaveCount(20);
  old.resolve();
  await action(page, "Refresh history").click();
  await expect(records).toHaveCount(18);
  expect(writes(backend)).toEqual([]);
});

test("suppresses private closure details on scoped denial and clears the panel on lost account access", async ({
  page,
  backend,
}) => {
  const bank = setup(backend);
  const row = bank.add({ reason: "synthetic confidential closure reason" });
  await open(page);
  await action(page, "View details").click();
  await expect(panel(page).getByText(row.reason)).toBeVisible();
  backend.handlers.set(closuresApiPath + "/" + row.requestId, (route) =>
    reject(route, 404, "CLOSURE_REQUEST_NOT_FOUND"),
  );
  await page.getByRole("button", { name: "Refresh account details" }).click();
  await expect(
    panel(page).getByText("This closure request is no longer available."),
  ).toBeVisible();
  await expect(panel(page).getByText(row.reason)).toHaveCount(0);
  await expect(action(page, "Withdraw pending request")).toHaveCount(0);
  await expect(current(page)).toHaveText("Active");
  backend.handlers.set(accountsApiPath + "/" + account, (route) =>
    reject(route, 404, "ACCOUNT_NOT_FOUND"),
  );
  await page.getByRole("button", { name: "Refresh account details" }).click();
  await expect(
    page.getByRole("heading", { name: "Account unavailable" }),
  ).toBeVisible();
  await expect(panel(page)).toHaveCount(0);
  expect(writes(backend)).toEqual([]);
});

test("loses private recovery on reload and shows a lost committed POST via fresh bank reads", async ({
  page,
  backend,
}) => {
  const bank = setup(backend);
  backend.writes.set(closuresApiPath, (route) => {
    bank.add(route.request().postDataJSON());
    return route.abort();
  });
  await open(page);
  await review(page, "<sensitive-looking synthetic reason>");
  await submit(page);
  await expect(
    panel(page).getByText("We couldn’t confirm the request."),
  ).toBeVisible();
  await expect(
    panel(page).getByRole("heading", { name: "Pending closure request" }),
  ).toBeVisible();
  await action(page, "Check again").click();
  await expect(action(page, "Retry same request")).toHaveCount(0);
  await page.reload();
  await expect(
    panel(page).getByRole("heading", { name: "Pending closure request" }),
  ).toBeVisible();
  await expect(
    panel(page).getByText("We couldn’t confirm the request."),
  ).toHaveCount(0);
  await expect(
    panel(page).getByText("<sensitive-looking synthetic reason>"),
  ).toHaveCount(0);
  await action(page, "View details").click();
  await expect(
    panel(page).getByText("<sensitive-looking synthetic reason>"),
  ).toBeVisible();
  expect(writes(backend)).toHaveLength(1);
});

test("never reads closure state from the anonymous deep link", async ({
  page,
  backend,
}) => {
  backend.handlers.set("/api/v1/auth/refresh", (route) =>
    reject(route, 401, "INVALID_REFRESH_TOKEN"),
  );
  await page.goto(path());
  await expect(
    page.getByRole("heading", { name: "Customer sign in" }),
  ).toBeVisible();
  expect(
    backend.calls.filter(({ path }) => path.startsWith(closuresApiPath)),
  ).toEqual([]);
});

for (const method of ["POST", "DELETE"]) {
  for (const outcome of ["REJECTED", "APPROVED", "expired"]) {
    test(`reconciles lost ${method} feedback after the request becomes ${outcome.toLowerCase()}`, async ({
      page,
      backend,
    }) => {
      const bank = setup(backend);
      const result = panel(page).getByRole("group", {
        name: "Closure action result",
      });
      if (method === "POST") {
        backend.writes.set(closuresApiPath, (route) => {
          bank.add();
          return route.abort();
        });
      } else {
        const row = bank.add();
        backend.deletes.set(closuresApiPath + "/" + row.requestId, (route) =>
          route.abort(),
        );
      }
      await open(page);
      if (method === "POST") {
        await review(page);
        await submit(page);
      } else {
        const dialog = await cancelDialog(page);
        await dialog
          .getByRole("button", { name: "Cancel closure request", exact: true })
          .click();
      }
      await expect(
        result.getByText("We couldn’t confirm the request."),
      ).toBeVisible();
      await expect(
        panel(page).getByRole("heading", {
          name: "Pending closure request",
          exact: true,
        }),
      ).toBeVisible();
      if (method === "DELETE") {
        await result
          .getByRole("button", { name: "Check again" })
          .press("Enter");
        await expect(
          result.getByRole("button", { name: "Check again" }),
        ).toHaveAttribute("aria-disabled", "false");
      }
      await action(page, "View details").click();
      await expect(
        panel(page).getByText("Pending", { exact: true }),
      ).toBeVisible();
      if (outcome === "expired") {
        bank.now += 3_600_001;
      } else {
        bank.decide(bank.rows[0], outcome);
        if (outcome === "APPROVED")
          bank.account = {
            ...bank.account,
            status: "CLOSURE_COOLING",
            closureCoolingEndsAt: new Date(bank.now + 5_400_000).toISOString(),
          };
      }
      await page
        .getByRole("button", { name: "Refresh account details" })
        .click();
      if (outcome === "expired") {
        await expect(
          panel(page).getByText("This closure request is no longer available."),
        ).toBeVisible();
      } else {
        await expect(
          panel(page).getByText(
            outcome === "APPROVED" ? "Approved" : "Rejected",
            { exact: true },
          ),
        ).toBeVisible();
        await expect(
          panel(page).getByText("Manager’s fixture reason"),
        ).toBeVisible();
      }
      await expect(current(page)).toHaveText(
        outcome === "APPROVED" ? "Closure in progress" : "Active",
      );
      await expect(
        result.getByText("We couldn’t confirm the request."),
      ).toBeVisible();
      await expect(
        result.getByText(
          /the bank (?:shows a|still shows this request as) pending/i,
        ),
      ).toHaveCount(0);
      await expect(
        panel(page).getByText("Pending", { exact: true }),
      ).toHaveCount(0);
      await expect(action(page, "Withdraw pending request")).toHaveCount(0);
      await expect(action(page, "Retry same request")).toHaveCount(0);
      if (method === "DELETE" && outcome === "expired") {
        await expect(
          result.getByText(
            "The request is no longer available. Cancellation could not be confirmed.",
          ),
        ).toBeVisible();
      }
      expect(writes(backend).map(({ method }) => method)).toEqual([method]);
      if (outcome !== "APPROVED") {
        await result
          .getByRole("button", { name: "Dismiss result" })
          .press("Enter");
        await review(page);
        expect(writes(backend).map(({ method }) => method)).toEqual([method]);
      }
    });
  }
}

test("keeps an unconfirmed cancellation scoped when another request appears after a failed read", async ({
  page,
  backend,
}) => {
  const bank = setup(backend);
  const old = bank.add({ reason: "Original private reason" });
  backend.deletes.set(closuresApiPath + "/" + old.requestId, (route) =>
    route.abort(),
  );
  await open(page);
  const result = panel(page).getByRole("group", {
    name: "Closure action result",
  });
  const dialog = await cancelDialog(page);
  await dialog
    .getByRole("button", { name: "Cancel closure request", exact: true })
    .click();
  await expect(
    result.getByText("We couldn’t confirm the request."),
  ).toBeVisible();
  await action(page, "View details").click();
  await expect(panel(page).getByText(old.reason)).toBeVisible();

  backend.handlers.set(closuresApiPath, (route) =>
    reject(route, 500, "UNAVAILABLE"),
  );
  await result.getByRole("button", { name: "Check again" }).press("Enter");
  const warning = result.getByText(
    "Current information could not be verified. Check again to refresh it.",
  );
  await expect(warning).toBeVisible();
  await expect(action(page, "Withdraw pending request")).toHaveCount(0);
  await result
    .getByRole("button", { name: "Back to closure requests" })
    .press("Enter");
  await expect(result).toHaveCount(0);

  bank.decide(old, "REJECTED");
  const replacement = bank.add({ reason: "New pending request reason" });
  backend.handlers.set(closuresApiPath, bank.list);
  await page.getByRole("button", { name: "Refresh account details" }).click();
  await expect(
    panel(page).getByText("Rejected", { exact: true }),
  ).toBeVisible();
  await expect(
    panel(page).getByRole("heading", {
      name: "Pending closure request",
      exact: true,
    }),
  ).toBeVisible();
  await action(page, "View last closure action").press("Enter");
  await expect(
    result.getByText("We couldn’t confirm the request."),
  ).toBeVisible();
  await expect(warning).toHaveCount(0);
  await expect(result.getByText(/this request as pending/)).toHaveCount(0);
  const nextDialog = await cancelDialog(page);
  await nextDialog.getByRole("button", { name: "Keep request" }).press("Enter");
  await expect(
    result.getByText("We couldn’t confirm the request."),
  ).toBeVisible();
  await expect(result.getByText(/this request as pending/)).toHaveCount(0);
  expect(writes(backend).map(({ path }) => path)).toEqual([
    closuresApiPath + "/" + old.requestId,
  ]);

  await page
    .getByRole("link", { name: "Back to accounts", exact: true })
    .click();
  const accounts = page.getByRole("main");
  await accounts.locator(`a[href="${path(other)}"]`).click();
  await expect(page).toHaveURL(path(other));
  await expect(panel(page)).toBeVisible();
  await expect(result).toHaveCount(0);
  await expect(panel(page).getByText(old.reason)).toHaveCount(0);
  await page
    .getByRole("link", { name: "Back to accounts", exact: true })
    .click();
  await accounts.locator(`a[href="${path()}"]`).click();
  await expect(
    result.getByText("We couldn’t confirm the request."),
  ).toBeVisible();
  await action(page, "View details").press("Enter");
  await expect(panel(page).getByText(replacement.reason)).toBeVisible();
  await expect(panel(page).getByText(old.reason)).toHaveCount(0);
  backend.handlers.set(closuresApiPath + "/" + replacement.requestId, (route) =>
    reject(route, 403, "ACCESS_DENIED"),
  );
  await page.getByRole("button", { name: "Refresh account details" }).click();
  await expect(panel(page).getByRole("alert")).toContainText(
    "couldn’t provide closure information",
  );
  await expect(panel(page).getByText(replacement.reason)).toHaveCount(0);
  await expect(result).toHaveCount(0);
  await expect(current(page)).toHaveText("Active");
  expect(writes(backend).map(({ path }) => path)).toEqual([
    closuresApiPath + "/" + old.requestId,
  ]);
});

test("preserves the earlier refusal while allowing a new review after the pending request resolves", async ({
  page,
  backend,
}) => {
  const bank = setup(backend);
  backend.writes.set(closuresApiPath, (route) => {
    bank.add();
    return reject(route, 409, "ACTIVE_CLOSURE_REQUEST_EXISTS");
  });
  await open(page);
  await review(page);
  await submit(page);
  const result = panel(page).getByRole("group", {
    name: "Closure action result",
  });
  const refusal = result.getByText(
    "The bank declined this submission because a closure request was already pending.",
  );
  await expect(refusal).toBeVisible();
  await action(page, "View details").click();
  await expect(panel(page).getByText("Pending", { exact: true })).toBeVisible();
  bank.decide(bank.rows[0], "REJECTED");
  await page.getByRole("button", { name: "Refresh account details" }).click();
  await expect(
    panel(page).getByText("Rejected", { exact: true }),
  ).toBeVisible();
  await expect(refusal).toBeVisible();
  await expect(panel(page).getByText("Pending", { exact: true })).toHaveCount(
    0,
  );
  await expect(action(page, "Withdraw pending request")).toHaveCount(0);
  await result
    .getByRole("button", { name: "Back to closure requests" })
    .press("Enter");
  await review(page);
  expect(writes(backend).map(({ method }) => method)).toEqual(["POST"]);
});
