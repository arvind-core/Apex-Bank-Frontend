import { expect } from "@playwright/test";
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
} from "../customer-data";
import {
  accessibility,
  authHandlers,
  deferred,
  fillForm,
  me,
  openSignOut,
  originalPassword,
  refresh,
  screenshot,
  syntheticId,
  test,
  theme,
  typeCode,
  verified,
} from "./bank-fixture";

test.use({ trace: "off" });

const openPath = "/customer/accounts/open";
const accountsPath = "/customer/accounts";
const dashboardPath = "/customer/dashboard";
const main = (page) => page.getByRole("main");
const button = (page, name) => page.getByRole("button", { name, exact: true });
const link = (page, name) => page.getByRole("link", { name, exact: true });
const heading = (page, name) =>
  page.getByRole("heading", { name, exact: true, level: 1 });
const nav = (page, name) =>
  page
    .getByRole("navigation", { name: /^(Mobile )?Workspace navigation$/i })
    .getByRole("link", { name, exact: true });
const posts = (backend) =>
  backend.calls.filter(
    ({ path, method }) => path === accountsApiPath && method === "POST",
  );
const branchReads = (backend) =>
  backend.calls.filter(({ path }) => path === branchesApiPath);
const detailPath = (index) => accountsApiPath + "/" + accountId(index);
const reject = (route, status, code, headers) =>
  route.fulfill({
    status,
    headers,
    json: { code, message: "Synthetic private diagnostics" },
  });

function setup(
  backend,
  { branches = openingBranches, types = openingTypes(), accounts = [] } = {},
) {
  verified(backend, "CUSTOMER");
  backend.handlers.set(typesApiPath, (route) =>
    route.fulfill({ json: typeof types === "function" ? types() : types }),
  );
  backend.handlers.set(branchesApiPath, (route) =>
    route.fulfill({
      json: { items: typeof branches === "function" ? branches() : branches },
    }),
  );
  backend.handlers.set(accountsApiPath, (route) =>
    route.fulfill({ json: accountPage(accounts) }),
  );
}

async function choose(
  page,
  { type = "Savings Account", branch = openingBranches[0] } = {},
) {
  await page.getByRole("radio", { name: new RegExp("^" + type) }).check();
  await page
    .getByRole("radio", { name: new RegExp("^" + branch.name) })
    .check();
}

async function review(page) {
  await button(page, "Review selection").press("Enter");
  await expect(heading(page, "Review account opening")).toBeFocused();
}

async function signIn(page) {
  await fillForm(page, { "User ID": syntheticId, Password: originalPassword });
  await button(page, "Continue").click();
  await typeCode(page);
}

test("opens a first account from the empty dashboard and fences an older snapshot during navigation", async ({
  page,
  backend,
}, testInfo) => {
  const committed = deferred();
  const postStarted = deferred();
  const dashboardStarted = deferred();
  const letOldDashboardReturn = deferred();
  const profilePath = "/api/v1/customers/me";
  const photoPath = "/api/v1/customer-profile-photos/view/" + "c".repeat(43);
  const jpeg = await page.evaluate(
    () =>
      document.createElement("canvas").toDataURL("image/jpeg").split(",")[1],
  );
  let opened = false;
  let dashboardReads = 0;
  const firstBranch = openingBranches[0];
  const historical = createdAccount(1, { branch: firstBranch });
  setup(backend, { types: () => openingTypes(!opened, true) });
  backend.handlers.set(profilePath, (route) =>
    route.fulfill({
      headers: { "cache-control": "no-store" },
      json: {
        nickname: "Fixture Customer",
        profilePhoto: { available: true, url: photoPath },
      },
    }),
  );
  backend.handlers.set(photoPath, (route) =>
    route.fulfill({
      headers: { "cache-control": "no-store" },
      contentType: "image/jpeg",
      body: Buffer.from(jpeg, "base64"),
    }),
  );
  backend.handlers.set(dashboardApiPath, async (route) => {
    dashboardReads += 1;
    if (dashboardReads === 2 && !opened) {
      dashboardStarted.resolve();
      await letOldDashboardReturn.promise;
      try {
        return await route.fulfill({
          json: emptyDashboard({ combinedActiveBalance: 77 }),
        });
      } catch (error) {
        if (!/abort|cancel|closed/i.test(error.message)) throw error;
        return;
      }
    }
    return route.fulfill({
      json: opened
        ? emptyDashboard({
            combinedActiveBalance: 453,
            activeAccountCount: 1,
            savings: {
              accountId: accountId(1),
              accountType: "SAVINGS",
              status: "ACTIVE",
              maskedAccountNumber: "****0001",
              primary: true,
              balance: 453,
            },
            upi: {
              defaultAccountId: accountId(1),
              defaultAvailable: true,
              availableCustomCount: 0,
            },
          })
        : emptyDashboard(),
    });
  });
  backend.handlers.set(detailPath(1), (route) =>
    route.fulfill({
      json: accountDetail(1, { balance: 453, branch: openingBranches[1] }),
    }),
  );
  backend.writes.set(accountsApiPath, async (route) => {
    expect(route.request().postDataJSON()).toEqual({
      accountType: "SAVINGS",
      branchId: firstBranch.branchId,
    });
    postStarted.resolve();
    await committed.promise;
    opened = true;
    return route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify(historical).replace(
        '"15.23"',
        "12345678901234567.89",
      ),
    });
  });

  await page.goto(dashboardPath);
  await expect(link(page, "View accounts")).toBeVisible();
  expect(branchReads(backend)).toHaveLength(0);
  const photo = button(page, "Profile").locator("img");
  await expect(photo).toHaveAttribute("src", /^blob:/);
  const avatar = await photo.getAttribute("src");
  await link(page, "Open account").click();
  await expect(heading(page, "Open account")).toBeFocused();
  await expect(page).toHaveTitle("Open account | Apex Bank");
  await expect(nav(page, "Accounts")).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("radio")).toHaveCount(4);
  expect(
    await page
      .getByRole("radio")
      .evaluateAll((inputs) => inputs.every((input) => !input.checked)),
  ).toBe(true);
  await accessibility(page);
  const search = page.getByRole("searchbox", { name: "Search branches" });
  await search.fill("Fixture Lane");
  await expect(
    page.getByRole("radio", { name: /^Sample East Branch/ }),
  ).toBeVisible();
  await search.press("Enter");
  await expect(heading(page, "Open account")).toBeVisible();
  expect(posts(backend)).toHaveLength(0);
  await button(page, "Clear search").click();
  await choose(page);
  await review(page);
  await expect(main(page).getByText(firstBranch.address)).toBeVisible();
  await expect(main(page).getByText(firstBranch.ifsc)).toBeVisible();
  await button(page, "Edit").click();
  await expect(heading(page, "Open account")).toBeFocused();
  await expect(
    page.getByRole("radio", { name: /^Savings Account/ }),
  ).toBeChecked();
  await expect(
    page.getByRole("radio", { name: /^Sample Central Branch/ }),
  ).toBeChecked();
  await review(page);
  await page.keyboard.press("Enter");
  expect(posts(backend)).toHaveLength(0);
  await accessibility(page);
  await button(page, "Open account").press("Enter");
  await postStarted.promise;
  await expect(heading(page, "Opening account")).toBeFocused();
  await page.keyboard.press("Enter");
  await link(page, "Back to accounts").click();
  await link(page, "Continue account opening").click();
  await expect(heading(page, "Opening account")).toBeFocused();
  expect(posts(backend)).toHaveLength(1);
  await nav(page, "Home").click();
  await dashboardStarted.promise;
  committed.resolve();
  await expect(
    page.getByRole("link", { name: /View savings account ending in 0001/i }),
  ).toBeVisible();
  letOldDashboardReturn.resolve();
  await expect(page).toHaveURL(dashboardPath);
  await expect(photo).toHaveAttribute("src", avatar);
  await page.goBack();
  await expect(heading(page, "Account opened")).toBeFocused();
  await expect(main(page).getByText("Ending in 0001")).toHaveCount(1);
  await expect(main(page).getByText("Amount hidden")).toHaveCount(1);
  expect(await main(page).innerHTML()).not.toContain(historical.accountNumber);
  await button(page, "Show balances").click();
  const amount = "₹12,34,56,78,90,12,34,567.89";
  await expect(main(page).getByText(amount)).toBeVisible();
  await expect(
    main(page).getByText("Default phone UPI at opening"),
  ).toBeVisible();
  await accessibility(page);
  await screenshot(page, testInfo, "account-opened");
  await link(page, "View account").click();
  await expect(heading(page, "Account details")).toBeVisible();
  await expect(main(page).getByText("₹453.00")).toBeVisible();
  await expect(main(page).getByText(openingBranches[1].name)).toBeVisible();
  await expect(main(page).getByText(amount)).toHaveCount(0);
  await nav(page, "Home").click();
  await expect(
    main(page).getByText("Default phone UPI available", { exact: true }),
  ).toBeVisible();
  await expect(main(page).getByText("₹77.00")).toHaveCount(0);
  expect(backend.calls.filter(({ path }) => path === profilePath)).toHaveLength(
    1,
  );
  expect(backend.calls.filter(({ path }) => path === photoPath)).toHaveLength(
    1,
  );
  expect(
    backend.calls.filter(({ path }) => path === accountsApiPath + "/open"),
  ).toHaveLength(0);
  expect(posts(backend)).toHaveLength(1);
});

test("opens a second account from a filtered paged list and keeps a failed current read separate from creation", async ({
  page,
  backend,
}) => {
  let opened = false;
  let detailsAvailable = false;
  const branch = openingBranches[1];
  const history = Array.from({ length: 21 }, (_, index) =>
    accountRow(index + 10, { status: "CLOSED" }),
  );
  const existing = accountRow(1, { balance: 551 });
  const created = createdAccount(2, {
    accountType: "CURRENT",
    branch,
    balance: "39.18",
  });
  setup(backend, { types: () => openingTypes(false, !opened) });
  backend.handlers.set(accountsApiPath, (route) => {
    const query = new URL(route.request().url()).searchParams;
    const page = Number(query.get("page"));
    const filtered = [
      ...(opened ? [created] : []),
      existing,
      ...history,
    ].filter(
      (item) =>
        (!query.has("status") || query.get("status") === item.status) &&
        (!query.has("accountType") ||
          query.get("accountType") === item.accountType),
    );
    return route.fulfill({
      json: accountPage(
        filtered.slice(page * 20, (page + 1) * 20),
        page,
        filtered.length,
      ),
    });
  });
  backend.handlers.set(detailPath(2), (route) =>
    detailsAvailable
      ? route.fulfill({ json: accountDetail(2, { ...created, balance: 61 }) })
      : reject(route, 503, "TEMPORARILY_UNAVAILABLE"),
  );
  backend.writes.set(accountsApiPath, (route) => {
    expect(route.request().postDataJSON()).toEqual({
      accountType: "CURRENT",
      branchId: branch.branchId,
    });
    opened = true;
    return route.fulfill({ status: 201, json: created });
  });
  backend.handlers.set(dashboardApiPath, (route) =>
    route.fulfill({
      json: emptyDashboard({
        activeAccountCount: opened ? 2 : 1,
        combinedActiveBalance: opened ? 612 : 551,
        savings: {
          accountId: existing.accountId,
          accountType: "SAVINGS",
          status: "ACTIVE",
          maskedAccountNumber: "****0001",
          primary: true,
          balance: 551,
        },
        current: opened
          ? {
              accountId: created.accountId,
              accountType: "CURRENT",
              status: "ACTIVE",
              maskedAccountNumber: "****0002",
              primary: false,
              balance: 61,
            }
          : null,
        upi: {
          defaultAccountId: existing.accountId,
          defaultAvailable: true,
          availableCustomCount: 0,
        },
      }),
    }),
  );

  await page.goto(accountsPath);
  await page.getByRole("combobox", { name: "Status" }).selectOption("CLOSED");
  await button(page, "Load more").click();
  await expect(
    page.getByRole("link", { name: /ending in 0030/ }),
  ).toBeVisible();
  expect(branchReads(backend)).toHaveLength(0);
  await link(page, "Open account").click();
  await expect(
    page.getByRole("radio", { name: /^Savings Account/ }),
  ).toBeDisabled();
  await expect(
    page.getByRole("radio", { name: /^Current Account/ }),
  ).not.toBeChecked();
  await choose(page, { type: "Current Account", branch });
  await review(page);
  await button(page, "Open account").click();
  await expect(heading(page, "Account opened")).toBeFocused();
  await expect(
    main(page).getByText("Not primary", { exact: true }),
  ).toBeVisible();
  await link(page, "Back to accounts").click();
  await expect(page.getByRole("combobox", { name: "Status" })).toHaveValue(
    "CLOSED",
  );
  await expect(
    main(page).getByText(
      "Your current filters exclude the newly opened account.",
    ),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: /ending in 0030/ })).toHaveCount(
    0,
  );
  await link(page, "View new account").click();
  await expect(main(page).getByText("Information unavailable")).toBeVisible();
  expect(posts(backend)).toHaveLength(1);
  await page.goBack();
  await page.goBack();
  await expect(heading(page, "Account opened")).toBeVisible();
  detailsAvailable = true;
  await link(page, "View account").click();
  await expect(main(page).getByText(branch.name)).toBeVisible();
  await nav(page, "Home").click();
  await expect(
    main(page).getByText("Primary for default phone UPI", { exact: true }),
  ).toHaveCount(1);
  await expect(main(page).getByText("2 active accounts")).toBeVisible();
});

test("keeps an interrupted opening private and retries the identical request after checks", async ({
  page,
  backend,
}, testInfo) => {
  let lost = false;
  setup(backend, {
    types: () => openingTypes(!lost, true),
    branches: () => (lost ? [openingBranches[1]] : openingBranches),
  });
  backend.writes.set(accountsApiPath, (route) => {
    if (!lost) {
      lost = true;
      return route.abort("connectionreset");
    }
    return route.fulfill({ status: 201, json: createdAccount() });
  });
  const consoleOutput = [];
  page.on("console", (message) => consoleOutput.push(message.text()));
  await page.goto(openPath);
  await choose(page);
  await review(page);
  await button(page, "Open account").click();
  await expect(heading(page, "Account opening unconfirmed")).toBeFocused();
  await expect(
    main(page).getByText("We couldn’t confirm whether your account opened."),
  ).toBeVisible();
  await accessibility(page);
  await screenshot(page, testInfo, "outcome-unknown");
  expect(posts(backend)).toHaveLength(1);
  await expect(button(page, "Retry same request")).toHaveCount(0);
  await button(page, "Check accounts").click();
  await expect(button(page, "Retry same request")).toBeEnabled();
  expect(posts(backend)).toHaveLength(1);
  await button(page, "Retry same request").click();
  await expect(heading(page, "Account opened")).toBeVisible();
  const [original, retry] = posts(backend);
  expect(posts(backend)).toHaveLength(2);
  expect(retry.body).toBe(original.body);
  expect(retry.headers["idempotency-key"]).toBe(
    original.headers["idempotency-key"],
  );
  const storage = await page.evaluate(() =>
    JSON.stringify([
      localStorage,
      sessionStorage,
      location.href,
      document.documentElement.outerHTML,
    ]),
  );
  for (const secret of [
    original.headers["idempotency-key"],
    createdAccount().accountNumber,
  ]) {
    expect(storage).not.toContain(secret);
    expect(consoleOutput.join("\n")).not.toContain(secret);
  }
});

test("opens at a different branch after a rejected retry and a fresh account check", async ({
  page,
  backend,
}) => {
  const [originalBranch, newBranch] = openingBranches;
  const receipt = createdAccount(1, { branch: newBranch });
  const confirmed = deferred();
  const creation = deferred();
  let attempts = 0;
  setup(backend, {
    branches: () => (attempts < 2 ? openingBranches : [newBranch]),
  });
  backend.writes.set(accountsApiPath, async (route) => {
    attempts += 1;
    if (attempts === 1) return route.abort("connectionreset");
    if (attempts === 2) return reject(route, 409, "BRANCH_NOT_AVAILABLE");
    confirmed.resolve();
    await creation.promise;
    return route.fulfill({ status: 201, json: receipt });
  });
  backend.handlers.set(detailPath(1), (route) =>
    route.fulfill({ json: accountDetail(1, receipt) }),
  );

  await page.goto(openPath);
  const search = page.getByRole("searchbox", { name: "Search branches" });
  await search.fill(originalBranch.name);
  await choose(page);
  await review(page);
  await button(page, "Open account").press("Enter");
  await expect(heading(page, "Account opening unconfirmed")).toBeFocused();
  await button(page, "Check accounts").press("Enter");
  await expect(button(page, "Retry same request")).toBeEnabled();
  await button(page, "Retry same request").press("Enter");
  await expect(heading(page, "Account opening unconfirmed")).toBeFocused();
  await expect(main(page).getByRole("alert")).toContainText(
    "The retry was rejected because the selected branch is no longer available.",
  );
  await expect(button(page, "Retry same request")).toHaveCount(0);
  await expect(button(page, "Return to selection")).toHaveCount(0);
  expect(posts(backend)).toHaveLength(2);

  await button(page, "Check accounts").press("Enter");
  await expect(button(page, "Return to selection")).toBeEnabled();
  await expect(button(page, "Retry same request")).toHaveCount(0);
  await button(page, "Return to selection").press("Enter");
  await expect(heading(page, "Open account")).toBeFocused();
  await expect(search).toHaveValue("");
  await expect(
    page.getByRole("radio", { name: originalBranch.name }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("radio", { name: newBranch.name }),
  ).not.toBeChecked();
  await expect(main(page).getByRole("alert")).toHaveCount(0);

  await choose(page, { branch: newBranch });
  await review(page);
  await page.keyboard.press("Enter");
  expect(posts(backend)).toHaveLength(2);
  await button(page, "Open account").press("Enter");
  await confirmed.promise;
  await expect(heading(page, "Opening account")).toBeFocused();
  await page.keyboard.press("Enter");
  creation.resolve();
  await expect(heading(page, "Account opened")).toBeFocused();
  await expect(main(page).getByText(newBranch.name)).toBeVisible();
  await link(page, "View account").press("Enter");
  await expect(heading(page, "Account details")).toBeVisible();
  await expect(main(page).getByText(newBranch.name)).toBeVisible();
  expect(posts(backend)).toHaveLength(3);
  const [first, repeated, replacement] = posts(backend);
  expect(first.body).toBe(
    JSON.stringify({
      accountType: "SAVINGS",
      branchId: originalBranch.branchId,
    }),
  );
  expect(repeated.body).toBe(first.body);
  expect(
    repeated.headers["idempotency-key"] === first.headers["idempotency-key"],
  ).toBe(true);
  expect(JSON.parse(replacement.body)).toEqual({
    accountType: "SAVINGS",
    branchId: newBranch.branchId,
  });
  expect(
    replacement.headers["idempotency-key"] === first.headers["idempotency-key"],
  ).toBe(false);
  expect(backend.calls.filter(({ path }) => path === refresh)).toHaveLength(1);
});

test("keeps a rejected type retry blocked across navigation and rate-limited checks", async ({
  page,
  backend,
}) => {
  let attempts = 0;
  let mode = "ready";
  const activeCheck = deferred();
  const finishCheck = deferred();
  setup(backend, { types: () => openingTypes(attempts < 2, attempts < 2) });
  backend.writes.set(accountsApiPath, (route) => {
    attempts += 1;
    return attempts === 1
      ? route.abort("connectionreset")
      : reject(route, 409, "ACCOUNT_TYPE_UNAVAILABLE");
  });
  backend.handlers.set(accountsApiPath, async (route) => {
    const query = new URL(route.request().url()).searchParams;
    if (mode === "limited" && query.get("status") === "CLOSURE_COOLING")
      return reject(route, 429, "RATE_LIMITED", { "retry-after": "15" });
    if (mode === "pending" && query.get("status") === "ACTIVE") {
      activeCheck.resolve();
      await finishCheck.promise;
    }
    return route.fulfill({ json: accountPage([]) });
  });
  await page.clock.install();
  await page.goto(openPath);
  await choose(page);
  await review(page);
  await button(page, "Open account").click();
  await button(page, "Check accounts").click();
  await button(page, "Retry same request").click();
  await expect(main(page).getByRole("alert")).toContainText(
    "The retry was rejected because the selected account type is no longer available.",
  );
  await link(page, "Back to accounts").click();
  await link(page, "Continue account opening").click();
  await expect(heading(page, "Account opening unconfirmed")).toBeFocused();
  await expect(button(page, "Return to selection")).toHaveCount(0);
  await expect(button(page, "Retry same request")).toHaveCount(0);

  mode = "limited";
  await button(page, "Check accounts").click();
  await expect(
    main(page).getByText(
      "The account check couldn’t finish. Try checking again.",
    ),
  ).toBeVisible();
  await expect(button(page, "Check accounts")).toBeDisabled();
  await expect(button(page, "Return to selection")).toHaveCount(0);
  mode = "pending";
  await page.clock.fastForward(15_000);
  await button(page, "Check accounts").press("Enter");
  await activeCheck.promise;
  await expect(button(page, "Check accounts")).toBeDisabled();
  await link(page, "Back to accounts").click();
  await link(page, "Continue account opening").click();
  await expect(button(page, "Return to selection")).toHaveCount(0);
  await expect(main(page).getByText("Checking your accounts…")).toBeVisible();
  finishCheck.resolve();
  await button(page, "Return to selection").press("Enter");
  await expect(heading(page, "Open account")).toBeFocused();
  await expect(
    main(page).getByText("No account types are currently available to open."),
  ).toBeVisible();
  await expect(link(page, "Back to accounts")).toBeVisible();
  await expect(main(page).getByRole("alert")).toHaveCount(0);
  expect(posts(backend)).toHaveLength(2);
  expect(backend.calls.filter(({ path }) => path === refresh)).toHaveLength(1);
});

test("returns from sign-in to selection, requires fresh review after reload, and cancels without writes", async ({
  page,
  backend,
}) => {
  setup(backend);
  backend.handlers.delete(refresh);
  backend.handlers.set(refresh, (route) =>
    reject(route, 401, "INVALID_REFRESH_TOKEN"),
  );
  authHandlers(backend);
  await page.goto(openPath);
  await expect(page).toHaveURL("/login");
  const banking = () =>
    backend.calls.filter(({ path }) =>
      [typesApiPath, branchesApiPath, accountsApiPath].includes(path),
    );
  expect(banking()).toEqual([]);
  await signIn(page);
  await expect(page).toHaveURL(openPath);
  await choose(page);
  await review(page);
  await link(page, "Cancel").click();
  await expect(page).toHaveURL(accountsPath);
  await expect(heading(page, "Accounts")).toBeVisible();
  await page.goBack();
  await expect(heading(page, "Open account")).toBeFocused();
  await choose(page);
  await review(page);
  verified(backend, "CUSTOMER");
  await page.reload();
  await expect(heading(page, "Open account")).toBeFocused();
  await expect(
    page.getByRole("radio", { name: /^Savings Account/ }),
  ).not.toBeChecked();
  expect(posts(backend)).toHaveLength(0);
  const firstBankingCall = backend.calls.findIndex(({ path }) =>
    [typesApiPath, branchesApiPath, accountsApiPath].includes(path),
  );
  expect(firstBankingCall).toBeGreaterThan(
    backend.calls.findIndex(({ path }) => path === me),
  );
});

test("rejects an employee identity on the customer deep link before account metadata is read", async ({
  page,
  backend,
}) => {
  verified(backend, "ADMIN");
  await page.goto(openPath);
  await expect(heading(page, "Customer sign in")).toBeVisible();
  expect(
    backend.calls.filter(({ path }) =>
      [typesApiPath, branchesApiPath, accountsApiPath].includes(path),
    ),
  ).toEqual([]);
});

test("handles availability failures, an empty branch list, search and a revoked selection", async ({
  page,
  backend,
}) => {
  let typesMode = "unavailable";
  let branchOptions = [];
  const entryStarted = deferred();
  const settleEntry = deferred();
  let typeReads = 0;
  setup(backend, { branches: () => branchOptions });
  backend.handlers.set(typesApiPath, async (route) => {
    typeReads++;
    if (typesMode === "unavailable") {
      if (typeReads === 2) {
        entryStarted.resolve();
        await settleEntry.promise;
      }
      return reject(route, 503, "SERVICE_UNAVAILABLE");
    }
    if (typesMode === "occupied")
      return route.fulfill({ json: openingTypes(false, false) });
    return route.fulfill({ json: openingTypes(true, false) });
  });
  await page.goto(accountsPath);
  await expect(main(page).getByText("No accounts yet")).toBeVisible();
  await link(page, "Check account availability").click();
  await entryStarted.promise;
  const entryFailure = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === typesApiPath &&
      response.status() === 503,
  );
  settleEntry.resolve();
  await entryFailure;
  await expect(main(page).getByText("Information unavailable")).toBeVisible();
  await expect(button(page, "Try again")).toHaveAttribute(
    "aria-disabled",
    "false",
  );
  expect(typeReads).toBe(2);
  expect(branchReads(backend)).toHaveLength(0);
  typesMode = "occupied";
  const retry = page.waitForRequest(
    (request) =>
      request.method() === "GET" &&
      new URL(request.url()).pathname === typesApiPath,
  );
  await button(page, "Try again").click();
  await retry;
  await expect(
    main(page).getByText("No account types are currently available to open."),
  ).toBeVisible();
  expect(typeReads).toBe(3);
  await expect(link(page, "Back to accounts")).toBeVisible();
  expect(branchReads(backend)).toHaveLength(0);
  typesMode = "available";
  await link(page, "Back to accounts").click();
  await page.goto(openPath);
  await expect(
    main(page).getByText(
      "No branches are currently available for account opening.",
    ),
  ).toBeVisible();
  branchOptions = openingBranches;
  await page.reload();
  const search = page.getByRole("searchbox", { name: "Search branches" });
  await search.fill("missing branch");
  await expect(
    main(page).getByText("No branches match your search."),
  ).toBeVisible();
  await button(page, "Clear search").click();
  await choose(page);
  await search.fill(openingBranches[1].ifsc);
  await expect(
    main(page).getByText("No branch selected", { exact: true }),
  ).toBeVisible();
  await button(page, "Clear search").click();
  await button(page, "Review selection").click();
  await expect(main(page).getByRole("alert")).toBeFocused();
  await expect(
    main(page).getByRole("link", { name: "Choose an available branch." }),
  ).toHaveAttribute("href", "#opening-branch");
  await choose(page);
  await review(page);
  branchOptions = [openingBranches[1]];
  await button(page, "Open account").click();
  await expect(heading(page, "Open account")).toBeFocused();
  await expect(main(page).getByRole("alert")).toContainText(
    "The selection has changed",
  );
  await expect(
    page.getByRole("radio", { name: /^Sample Central Branch/ }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("radio", { name: /^Sample East Branch/ }),
  ).not.toBeChecked();
  expect(posts(backend)).toHaveLength(0);
});

test("directs an unknown outcome to current details when a matching account is found and clears recovery on sign-out", async ({
  page,
  backend,
}) => {
  let first = true;
  setup(backend, { types: () => openingTypes(first, false) });
  authHandlers(backend);
  backend.handlers.set(accountsApiPath, (route) => {
    const params = new URL(route.request().url()).searchParams;
    return route.fulfill({
      json: accountPage(
        first || (params.has("status") && params.get("status") !== "ACTIVE")
          ? []
          : [accountRow(1)],
      ),
    });
  });
  backend.handlers.set(detailPath(1), (route) =>
    route.fulfill({ json: accountDetail(1) }),
  );
  backend.writes.set(accountsApiPath, (route) => {
    first = false;
    return route.abort("connectionreset");
  });
  await page.goto(openPath);
  await choose(page);
  await review(page);
  await button(page, "Open account").click();
  await expect(heading(page, "Account opening unconfirmed")).toBeVisible();
  await button(page, "Check accounts").click();
  await expect(
    main(page).getByText("An account of this type is on file."),
  ).toBeVisible();
  await expect(button(page, "Retry same request")).toHaveCount(0);
  await link(page, "View account").click();
  await expect(heading(page, "Account details")).toBeVisible();
  await openSignOut(page);
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Sign out" })
    .click();
  await expect(page).toHaveURL("/login");
  await signIn(page);
  await expect(page).toHaveURL(dashboardPath);
  await page.goto(openPath);
  await expect(heading(page, "Open account")).toBeVisible();
  await expect(
    main(page).getByText("No account types are currently available to open."),
  ).toBeVisible();
  expect(posts(backend)).toHaveLength(1);
});

test("requires a fresh account check and review after a reload loses the original opening request", async ({
  page,
  backend,
}) => {
  let lost = false;
  setup(backend, { types: () => openingTypes(!lost, true) });
  backend.handlers.set(accountsApiPath, (route) =>
    route.fulfill({ json: accountPage(lost ? [accountRow(1)] : []) }),
  );
  backend.writes.set(accountsApiPath, (route) => {
    lost = true;
    return route.abort("connectionreset");
  });
  await page.goto(openPath);
  await choose(page);
  await review(page);
  await button(page, "Open account").click();
  await expect(heading(page, "Account opening unconfirmed")).toBeFocused();
  const beforeReload = backend.calls.length;
  await page.reload();
  await expect(heading(page, "Open account")).toBeFocused();
  await expect(
    page.getByRole("radio", { name: /^Savings Account/ }),
  ).toBeDisabled();
  await expect(button(page, "Retry same request")).toHaveCount(0);
  await choose(page, { type: "Current Account" });
  await review(page);
  expect(
    backend.calls
      .slice(beforeReload)
      .filter(
        ({ path, method }) => path === accountsApiPath && method === "GET",
      ),
  ).toHaveLength(1);
  expect(posts(backend)).toHaveLength(1);
});

test("honors metadata retry timing and signs in again after an invalid bearer on opening", async ({
  page,
  backend,
}) => {
  let limited = true;
  setup(backend);
  authHandlers(backend);
  backend.handlers.set(typesApiPath, (route) =>
    limited
      ? reject(route, 429, "RATE_LIMITED", { "retry-after": "15" })
      : route.fulfill({ json: openingTypes() }),
  );
  backend.writes.set(accountsApiPath, (route) =>
    reject(route, 401, "AUTHENTICATION_REQUIRED", {
      "www-authenticate": 'Bearer error="invalid_token"',
    }),
  );
  await page.clock.install();
  await page.goto(openPath);
  await expect(button(page, "Try again")).toBeDisabled();
  expect(branchReads(backend)).toHaveLength(0);
  limited = false;
  await page.clock.fastForward(15_000);
  await expect(button(page, "Try again")).toBeEnabled();
  await button(page, "Try again").click();
  await choose(page);
  await review(page);
  await button(page, "Open account").click();
  await expect(page).toHaveURL("/login");
  await expect(page.getByRole("alert")).toContainText("check your accounts");
  expect(posts(backend)).toHaveLength(1);
  expect(backend.calls.filter(({ path }) => path === refresh)).toHaveLength(1);
  await signIn(page);
  await expect(page).toHaveURL(accountsPath);
  await expect(main(page).getByText("No accounts yet")).toBeVisible();
  expect(posts(backend)).toHaveLength(1);
});

test("reflows selection, review and confirmation in both themes with long branch content and large INR", async ({
  page,
  backend,
}, testInfo) => {
  const branch = {
    ...openingBranches[0],
    name: "Synthetic Long Branch Name ".repeat(5).trim(),
    address: "A long synthetic address near the test district "
      .repeat(5)
      .trim(),
  };
  setup(backend, { branches: [branch] });
  backend.writes.set(accountsApiPath, (route) =>
    route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify(createdAccount(1, { branch })).replace(
        '"15.23"',
        "12345678901234567.89",
      ),
    }),
  );
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(openPath);
  await choose(page, { branch });
  for (const screen of ["selection", "review", "confirmation"]) {
    if (screen === "review") await review(page);
    if (screen === "confirmation") {
      await button(page, "Open account").click();
      await expect(heading(page, "Account opened")).toBeFocused();
      await button(page, "Show balances").click();
      await expect(
        main(page).getByText("₹12,34,56,78,90,12,34,567.89"),
      ).toBeVisible();
      await button(page, "Hide balances").click();
      await expect(
        main(page).getByText("₹12,34,56,78,90,12,34,567.89"),
      ).toHaveCount(0);
      await button(page, "Show balances").click();
    }
    for (const mode of ["Dark", "Light"]) {
      await theme(page, mode);
      for (const width of [320, 390, 768, 1024, 1440]) {
        await page.setViewportSize({ width, height: 880 });
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - innerWidth,
        );
        expect(
          overflow,
          screen + " at " + width + " in " + mode,
        ).toBeLessThanOrEqual(0);
        if (width === 390) {
          const action = link(
            page,
            screen === "confirmation" ? "Back to accounts" : "Cancel",
          );
          const bottomNav = page.getByRole("navigation", {
            name: "Mobile workspace navigation",
          });
          await action.scrollIntoViewIfNeeded();
          await expect
            .poll(async () => {
              const bounds = await action.boundingBox();
              return (
                bounds.y + bounds.height - (await bottomNav.boundingBox()).y
              );
            })
            .toBeLessThanOrEqual(0);
        }
        if (
          [320, 1440].includes(width) &&
          testInfo.project.name === "desktop-chromium"
        )
          await screenshot(page, testInfo, `${screen}-${mode}-${width}`);
      }
    }
    await page.setViewportSize({ width: 768, height: 880 });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(768);
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "";
    });
    await page.setViewportSize({ width: 1440, height: 880 });
    await page.evaluate(() => {
      document.documentElement.style.zoom = "200%";
    });
    expect(
      await page.evaluate(() => ({
        zoom: getComputedStyle(document.documentElement).zoom,
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      })),
    ).toEqual({ zoom: "2", overflow: 0 });
    await page.evaluate(() => {
      document.documentElement.style.zoom = "";
    });
  }
});

test("keeps opening selection errors focused after deferred validation on each submission", async ({
  page,
  backend,
}) => {
  setup(backend);
  await page.goto(openPath);
  const branch = page.getByRole("radio", { name: /^Sample Central Branch/ });
  const savings = page.getByRole("radio", { name: /^Savings Account/ });
  await branch.check();
  await page.evaluate(() => {
    window.openingSelectionFocus = [];
    document.addEventListener("focusin", (event) => {
      window.openingSelectionFocus.push(
        event.target.getAttribute("role") ?? event.target.name,
      );
    });
  });

  async function assertStableFocus(field, message, activate) {
    await page.evaluate(() => {
      window.openingSelectionFocus.length = 0;
    });
    await activate();
    const alert = main(page).getByRole("alert");
    const errorLink = alert.getByRole("link", { name: message });
    await expect(errorLink).toHaveAttribute("href", "#" + field);
    const focus = await page.evaluate(async () => {
      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      );
      return {
        trace: window.openingSelectionFocus.filter(Boolean),
        active: document.activeElement.getAttribute("role"),
      };
    });
    expect(focus).toEqual({ trace: ["alert"], active: "alert" });
    await expect(alert).toBeFocused();
    await errorLink.press("Enter");
    await expect(page.locator("#" + field)).toBeFocused();
  }

  const reviewButton = button(page, "Review selection");
  await assertStableFocus(
    "opening-type",
    "Choose an available account type.",
    () => reviewButton.press("Enter"),
  );
  await assertStableFocus(
    "opening-type",
    "Choose an available account type.",
    () => reviewButton.click(),
  );
  await savings.check();
  const search = page.getByRole("searchbox", { name: "Search branches" });
  await search.fill(openingBranches[1].ifsc);
  await button(page, "Clear search").click();
  await assertStableFocus("opening-branch", "Choose an available branch.", () =>
    reviewButton.click(),
  );
  await assertStableFocus("opening-branch", "Choose an available branch.", () =>
    reviewButton.press("Enter"),
  );
  expect(posts(backend)).toHaveLength(0);
});
