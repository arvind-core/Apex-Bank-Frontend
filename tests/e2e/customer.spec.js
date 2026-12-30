import { expect } from "@playwright/test";
import {
  accountDetail,
  accountId,
  accountPage,
  accountRow,
  accountsApiPath,
  dashboardApiPath,
  emptyDashboard,
  fullDashboard,
  snapshotTime,
} from "../customer-data";

import {
  accessibility,
  authHandlers,
  deferred,
  fillForm,
  identity,
  me,
  openSignOut,
  originalPassword,
  refresh,
  screenshot,
  sessionToken,
  syntheticId,
  test,
  theme,
  typeCode,
  verified,
} from "./bank-fixture";

test.use({ trace: "off", timezoneId: "America/Los_Angeles" });

test.describe("customer account reads", () => {
  const customerAccounts = "/customer/accounts";
  const readDetail = (index) => accountsApiPath + "/" + accountId(index);
  const detailLink = (page, index) =>
    page.getByRole("link", {
      name: new RegExp("ending in " + String(index).padStart(4, "0") + "$"),
    });
  const controls = (page, name) =>
    page.getByRole("button", { name, exact: true });
  const allRows = [
    accountRow(1, { status: "SUSPENDED" }),
    accountRow(2, { accountType: "CURRENT" }),
    accountRow(3, { status: "CLOSURE_COOLING" }),
    accountRow(4, { status: "CLOSED" }),
  ];
  const privateRead = ({ path }) =>
    path === dashboardApiPath || path.startsWith(accountsApiPath);
  const invalidBearer = (route) =>
    route.fulfill({
      status: 401,
      headers: { "WWW-Authenticate": 'Bearer error="invalid_token"' },
      json: { code: "AUTHENTICATION_REQUIRED" },
    });

  test("shows a coherent snapshot and carries privacy through list, detail, back and reload", async ({
    page,
    backend,
    isMobile,
  }, testInfo) => {
    verified(backend, "CUSTOMER");
    await page.clock.setFixedTime(new Date("2026-12-24T20:00:01Z"));
    const huge = "₹12,34,56,78,90,12,34,567.89";
    const data = fullDashboard();
    data.savings.detailPath = "https://example.test/unsafe";
    backend.handlers.set(dashboardApiPath, (route) =>
      route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(data).replace(
          '"outstandingPrincipal":3000',
          '"outstandingPrincipal":12345678901234567.89',
        ),
      }),
    );
    backend.handlers.set("/api/v1/customers/me", (route) =>
      route.fulfill({
        headers: { "cache-control": "no-store" },
        json: {
          nickname: "Synthetic " + "LongName".repeat(14),
          profilePhoto: { available: false },
        },
      }),
    );
    backend.handlers.set(accountsApiPath, (route) =>
      route.fulfill({ json: accountPage(allRows) }),
    );
    backend.handlers.set(readDetail(1), (route) =>
      route.fulfill({
        json: accountDetail(1, {
          status: "SUSPENDED",
          suspendedUntil: "2026-12-25T20:00:00.123456Z",
        }),
      }),
    );
    await page.goto("/customer/dashboard");
    const main = page.getByRole("main");
    await expect(
      main.getByText("Good morning, Synthetic", { exact: false }),
    ).toBeVisible();
    await expect(main.getByText("Balance unavailable")).toBeVisible();
    await expect(main.getByText("Due today").first()).toBeVisible();
    await expect(main.getByText("Overdue", { exact: true })).toBeVisible();
    await expect(main.getByText("4 pending requests")).toBeVisible();
    await expect(
      main.getByText("Account transfer", { exact: true }),
    ).toHaveCount(5);
    await expect(main.getByText("No unpaid bill")).toBeVisible();
    await expect(main.getByText("No upcoming instalment")).toBeVisible();
    await expect(
      main.getByText("Default phone UPI mapped but unavailable"),
    ).toBeVisible();
    await expect(main.getByText(huge)).toHaveCount(0);
    await expect(main.getByText("₹13.37")).toHaveCount(0);
    expect(await main.ariaSnapshot()).not.toMatch(
      /13\.37|915\.75|751204310001/,
    );
    expect(await detailLink(page, 1).getAttribute("href")).toBe(
      customerAccounts + "/" + accountId(1),
    );
    if (isMobile) {
      await controls(page, "Next account").focus();
      await controls(page, "Next account").press("Enter");
      await expect(controls(page, "Previous account")).toHaveAttribute(
        "aria-disabled",
        "false",
      );
      await controls(page, "Previous account").press("Enter");
      await expect(controls(page, "Next account")).toHaveAttribute(
        "aria-disabled",
        "false",
      );
    }
    await controls(page, "Show balances").press("Enter");
    await expect(main.getByText(huge)).toBeVisible();
    await expect(main.getByText("₹0.00").first()).toBeVisible();
    await expect(main.getByText("₹13.37")).toHaveCount(5);
    await expect(main.getByText("₹915.75").first()).toBeVisible();
    await accessibility(page);
    await screenshot(page, testInfo, "populated-dashboard-dark");
    await theme(page, "Light");
    await accessibility(page);
    await screenshot(page, testInfo, "populated-dashboard-light");

    await page.getByRole("link", { name: "View all accounts" }).click();
    await expect(page).toHaveTitle("Accounts | Apex Bank");
    await expect(main.getByText("4 accounts", { exact: true })).toBeVisible();
    for (const status of [
      "Active",
      "Suspended",
      "Closure in progress",
      "Closed",
    ])
      await expect(
        main
          .getByRole("region", { name: "Account results" })
          .getByText(status, { exact: true }),
      ).toBeVisible();
    const navigation = page.getByRole("navigation", {
      name: isMobile ? "Mobile workspace navigation" : "Workspace navigation",
    });
    await expect(
      navigation.getByRole("link", { name: "Accounts" }),
    ).toHaveAttribute("aria-current", "page");
    await expect(
      navigation.getByRole("link", { name: "Home" }),
    ).not.toHaveAttribute("aria-current");
    await expect(controls(page, "Hide balances")).toBeVisible();
    await expect(main).not.toContainText("751204310001");
    await accessibility(page);
    await screenshot(page, testInfo, "populated-accounts-light");

    await detailLink(page, 1).press("Enter");
    await expect(page).toHaveTitle("Account details | Apex Bank");
    await expect(
      navigation.getByRole("link", { name: "Accounts" }),
    ).toHaveAttribute("aria-current", "page");
    await expect(main.getByText("Suspended until")).toBeVisible();
    await expect(main.getByText("Closed", { exact: true })).toHaveCount(0);
    await expect(main.getByText("Unavailable for spending")).toBeVisible();
    await expect(main.getByText("APEX0000001")).toBeVisible();
    await expect(main.getByText("₹0.00")).toBeVisible();
    expect(await main.ariaSnapshot()).not.toContain("751204310001");
    await accessibility(page);
    await screenshot(page, testInfo, "populated-account-details-light");
    await controls(page, "Hide balances").click();
    await expect(main.getByText("₹0.00")).toHaveCount(0);
    await controls(page, "Show balances").click();
    await page.getByRole("link", { name: "Back to accounts" }).click();
    await expect(detailLink(page, 1)).toBeVisible();
    expect(
      backend.calls
        .filter(privateRead)
        .map(({ path, search }) => [path, search]),
    ).toEqual([
      [dashboardApiPath, ""],
      [accountsApiPath, "?page=0&pageSize=20"],
      [readDetail(1), ""],
      [accountsApiPath, "?page=0&pageSize=20"],
      [accountsApiPath, "?page=0&pageSize=20"],
    ]);
    expect(
      backend.calls.filter(({ path }) => path === "/api/v1/customers/me"),
    ).toHaveLength(1);
    await page.reload();
    await expect(detailLink(page, 1)).toBeVisible();
    await expect(controls(page, "Show balances")).toBeVisible();
  });

  test("keeps filters, discards delayed selections, retries a failed page and refreshes from zero", async ({
    page,
    backend,
  }) => {
    verified(backend, "CUSTOMER");
    const release = deferred();
    const filtering = deferred();
    const pageSent = deferred();
    const releasePage = deferred();
    const firstPage = Array.from({ length: 20 }, (_, index) =>
      accountRow(25 - index, { status: "CLOSED" }),
    );
    let closedFirst = 0;
    let closedSecond = 0;
    backend.handlers.set(accountsApiPath, async (route) => {
      const params = new URL(route.request().url()).searchParams;
      const filter = params.get("status");
      const type = params.get("accountType");
      const page = Number(params.get("page"));
      expect([...params.keys()]).toEqual([
        "page",
        "pageSize",
        ...(filter ? ["status"] : []),
        ...(type ? ["accountType"] : []),
      ]);
      expect(params.get("pageSize")).toBe("20");
      if (type) {
        expect(type).toBe("SAVINGS");
        expect(page).toBe(0);
        return route.fulfill({ json: accountPage([]) });
      }
      if (filter === "ACTIVE") {
        filtering.resolve();
        await release.promise;
        return route.fulfill({ json: accountPage([accountRow(1)]) });
      }
      if (filter === "CLOSED" && page === 0) {
        return route.fulfill({
          json:
            ++closedFirst === 1
              ? accountPage(firstPage, 0, 22)
              : accountPage([firstPage[0]]),
        });
      }
      if (filter === "CLOSED" && page === 1) {
        if (++closedSecond === 1) {
          pageSent.resolve();
          await releasePage.promise;
          return route.fulfill({
            status: 503,
            json: { message: "private-error-message" },
          });
        }
        return route.fulfill({
          json: accountPage(
            [firstPage[19], accountRow(5, { status: "CLOSED" })],
            1,
            22,
          ),
        });
      }
      expect(filter).toBeNull();
      expect(page).toBe(0);
      return route.fulfill({ json: accountPage(allRows) });
    });
    backend.handlers.set(readDetail(5), (route) =>
      route.fulfill({
        json: accountDetail(5, { status: "CLOSED", closedAt: snapshotTime }),
      }),
    );
    await page.goto(customerAccounts);
    const status = page.getByRole("combobox", { name: "Status", exact: true });
    const type = page.getByRole("combobox", {
      name: "Account type",
      exact: true,
    });
    await expect(detailLink(page, 1)).toBeVisible();
    await type.selectOption("SAVINGS");
    await expect(page.getByText("No matching accounts")).toBeVisible();
    await controls(page, "Clear filters").click();
    await expect(detailLink(page, 1)).toBeVisible();
    await status.selectOption("ACTIVE");
    await filtering.promise;
    await status.selectOption("CLOSED");
    await expect(detailLink(page, 25)).toBeVisible();
    const delayed = page.waitForResponse((response) =>
      response.url().includes("status=ACTIVE"),
    );
    release.resolve();
    await delayed;
    await expect(detailLink(page, 1)).toHaveCount(0);
    await controls(page, "Load more").press("Enter");
    await pageSent.promise;
    const loading = controls(page, "Loading more accounts…");
    await expect(loading).toHaveAttribute("aria-disabled", "true");
    await page.keyboard.press("Enter");
    releasePage.resolve();
    await expect(page.getByText("Couldn’t load more accounts")).toBeVisible();
    await expect(page.getByText("private-error-message")).toHaveCount(0);
    expect(closedSecond).toBe(1);
    await expect(detailLink(page, 25)).toBeVisible();
    await controls(page, "Retry loading more").click();
    await expect(detailLink(page, 5)).toBeVisible();
    await expect(detailLink(page, 6)).toHaveCount(1);
    await expect(controls(page, "Load more")).toHaveCount(0);
    await detailLink(page, 5).click();
    await expect(
      page.getByText("Closed", { exact: true }).first(),
    ).toBeVisible();
    await page.goBack();
    await expect(detailLink(page, 5)).toBeVisible();
    await expect(status).toHaveValue("CLOSED");
    expect([closedFirst, closedSecond]).toEqual([1, 2]);
    await controls(page, "Refresh accounts").click();
    await expect(page.getByText("1 account", { exact: true })).toBeVisible();
    await expect(detailLink(page, 5)).toHaveCount(0);
    expect([closedFirst, closedSecond]).toEqual([2, 2]);
    await controls(page, "Clear filters").click();
    await expect(detailLink(page, 1)).toBeVisible();
    await expect(type).toHaveValue("");
    await expect(status).toHaveValue("");
  });

  test("returns to an exact signed-out detail deep link and rejects malformed paths before reading", async ({
    page,
    backend,
  }) => {
    authHandlers(backend);
    backend.handlers.set(refresh, (route) =>
      route.fulfill({ status: 401, json: { code: "INVALID_REFRESH_TOKEN" } }),
    );
    backend.handlers.set(readDetail(2), (route) =>
      route.fulfill({ json: accountDetail(2) }),
    );
    const destination = customerAccounts + "/" + accountId(2);
    await page.goto(destination);
    await expect(page).toHaveURL("/login");
    expect(backend.calls.filter(privateRead)).toEqual([]);
    await fillForm(page, {
      "User ID": syntheticId,
      Password: originalPassword,
    });
    await controls(page, "Continue").click();
    await typeCode(page);
    await expect(page).toHaveURL(destination);
    await expect(page.getByText("Branch information")).toBeVisible();
    await page.goto(customerAccounts + "/invalid");
    // Direct requests restore independently of this tab's prior in-memory bearer.
    await expect(page).toHaveURL("/login");
    backend.handlers.set(refresh, (route) =>
      route.fulfill({ json: sessionToken(1) }),
    );
    await fillForm(page, {
      "User ID": syntheticId,
      Password: originalPassword,
    });
    await controls(page, "Continue").click();
    await typeCode(page);
    await expect(page).toHaveURL("/customer/dashboard");
    await page.goto(customerAccounts + "/invalid");
    await expect(page.getByText("Account unavailable")).toBeVisible();
    expect(
      backend.calls.filter(({ path }) => path.startsWith(accountsApiPath)),
    ).toHaveLength(1);
  });

  test("keeps only the current detail visible after delayed results and discards hard failures", async ({
    page,
    backend,
  }) => {
    verified(backend, "CUSTOMER");
    const inFlight = deferred();
    const release = deferred();
    backend.handlers.set(accountsApiPath, (route) =>
      route.fulfill({ json: accountPage(allRows) }),
    );
    backend.handlers.set(readDetail(1), async (route) => {
      inFlight.resolve();
      await release.promise;
      return route.fulfill({
        json: accountDetail(1, {
          branch: { ...allRows[0].branch, name: "Delayed branch" },
        }),
      });
    });
    backend.handlers.set(readDetail(2), (route) =>
      route.fulfill({ json: accountDetail(2) }),
    );
    await page.goto(customerAccounts);
    await detailLink(page, 1).click();
    await inFlight.promise;
    await page.getByRole("link", { name: "Back to accounts" }).click();
    await detailLink(page, 2).click();
    await expect(page).toHaveURL(customerAccounts + "/" + accountId(2));
    await expect(
      page.getByRole("definition").filter({ hasText: "Sample Central Branch" }),
    ).toBeVisible();
    const returned = page.waitForResponse((response) =>
      response.url().endsWith(readDetail(1)),
    );
    release.resolve();
    await returned;
    await expect(page.getByText("Delayed branch")).toHaveCount(0);

    backend.handlers.set(readDetail(2), (route) =>
      route.fulfill({ status: 503, json: { code: "SYNTHETIC" } }),
    );
    await controls(page, "Refresh account details").click();
    await expect(page.getByRole("alert")).toContainText("previously loaded");
    await expect(
      page.getByRole("definition").filter({ hasText: "Sample Central Branch" }),
    ).toBeVisible();
    backend.handlers.set(readDetail(2), (route) =>
      route.fulfill({
        status: 404,
        json: { code: "ACCOUNT_NOT_FOUND", message: "Private ownership" },
      }),
    );
    await controls(page, "Try again").click();
    await expect(page.getByText("Account unavailable")).toBeVisible();
    await expect(
      page.getByText(/Private ownership|Sample Central Branch/),
    ).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: "Back to accounts" }),
    ).toBeVisible();
    expect(backend.calls.filter(({ path }) => path === refresh)).toHaveLength(
      1,
    );
  });

  test("clears data on a 403 and resets a rejected account filter", async ({
    page,
    backend,
  }) => {
    verified(backend, "CUSTOMER");
    let denied = false;
    backend.handlers.set(accountsApiPath, (route) => {
      const filter = new URL(route.request().url()).searchParams.get("status");
      if (filter)
        return route.fulfill({
          status: 400,
          json: { code: "VALIDATION_FAILED" },
        });
      if (denied)
        return route.fulfill({ status: 403, json: { code: "ACCESS_DENIED" } });
      return route.fulfill({ json: accountPage(allRows) });
    });
    await page.goto(customerAccounts);
    await expect(detailLink(page, 1)).toBeVisible();
    await page
      .getByRole("combobox", { name: "Status", exact: true })
      .selectOption("ACTIVE");
    await expect(page.getByRole("alert")).toContainText("Check the request");
    await expect(detailLink(page, 1)).toHaveCount(0);
    await controls(page, "Reset filters").press("Enter");
    await expect(detailLink(page, 1)).toBeVisible();
    denied = true;
    await controls(page, "Refresh accounts").press("Enter");
    await expect(
      page.getByRole("heading", { name: "Access unavailable" }),
    ).toBeVisible();
    await expect(detailLink(page, 1)).toHaveCount(0);
    expect(backend.calls.filter(({ path }) => path === refresh)).toHaveLength(
      1,
    );
    denied = false;
    await controls(page, "Refresh accounts").press("Enter");
    await expect(detailLink(page, 1)).toBeVisible();
  });

  test("replays protected reads with one signed-in renewal and preserves visibility", async ({
    page,
    backend,
  }) => {
    let rotations = 0;
    const started = Date.now();
    await page.clock.install({ time: started });
    backend.handlers.set(refresh, (route) =>
      route.fulfill({
        json: {
          ...sessionToken(++rotations),
          expiresAt: new Date(started + 300_000 * rotations).toISOString(),
        },
      }),
    );
    backend.handlers.set(me, (route) =>
      route.fulfill({ json: identity.CUSTOMER }),
    );
    backend.handlers.set(dashboardApiPath, (route) =>
      route.fulfill({ json: fullDashboard() }),
    );
    backend.handlers.set(accountsApiPath, (route) =>
      route.request().headers().authorization === "Bearer test-bearer-1"
        ? invalidBearer(route)
        : route.fulfill({ json: accountPage(allRows) }),
    );
    backend.handlers.set(readDetail(2), invalidBearer);
    await page.goto("/customer/dashboard");
    await controls(page, "Show balances").click();
    await page.clock.fastForward(300_000);
    await expect(controls(page, "Hide balances")).toBeVisible();
    expect(rotations).toBe(1);
    expect(backend.calls.filter(privateRead)).toHaveLength(1);
    await page.getByRole("link", { name: "View all accounts" }).click();
    await expect(
      page.getByRole("heading", { name: "Accounts", exact: true }),
    ).toBeVisible();
    await expect(detailLink(page, 2)).toBeVisible();
    expect(
      backend.calls
        .filter(({ path }) => path === accountsApiPath)
        .map(({ headers }) => headers.authorization),
    ).toEqual(["Bearer test-bearer-1", "Bearer test-bearer-2"]);
    await expect(controls(page, "Hide balances")).toBeVisible();
    await detailLink(page, 2).click();
    await expect(page.getByRole("alert")).toContainText(
      "Your session could not be verified",
    );
    await expect(controls(page, "Return to sign in")).toBeVisible();
    expect(rotations).toBe(3);
    expect(backend.calls.filter(({ path }) => path === me)).toHaveLength(3);
    expect(
      backend.calls.filter(({ path }) => path === readDetail(2)),
    ).toHaveLength(2);
    expect(
      backend.calls.filter(({ path }) => path === "/api/v1/customers/me"),
    ).toHaveLength(1);
  });

  test("shows no spendable zero for closed-account history and allows rate-limited recovery", async ({
    page,
    backend,
  }) => {
    verified(backend, "CUSTOMER");
    const history = fullDashboard().recentActivity.slice(0, 1);
    let reads = 0;
    backend.handlers.set(dashboardApiPath, (route) => {
      switch (++reads) {
        case 1:
          return route.fulfill({
            json: emptyDashboard({ recentActivity: history }),
          });
        case 2:
          return route.fulfill({
            status: 429,
            headers: { "Retry-After": "60" },
            json: { message: "untrusted timing" },
          });
        case 3:
          return route.fulfill({
            contentType: "application/json",
            body: "invalid JSON",
          });
        case 4:
          return route.abort("failed");
        default:
          return route.fulfill({ json: emptyDashboard() });
      }
    });
    backend.handlers.set(accountsApiPath, (route) =>
      route.fulfill({
        json: accountPage([accountRow(4, { status: "CLOSED" })]),
      }),
    );
    await page.clock.install();
    await page.goto("/customer/dashboard");
    await expect(page.getByText("No active accounts")).toBeVisible();
    await expect(page.getByText("No accounts to show here")).toBeVisible();
    await expect(
      page.getByText("Account transfer", { exact: true }),
    ).toHaveCount(1);
    await controls(page, "Show balances").click();
    const overview = page.getByRole("region", {
      name: "Combined active balance",
    });
    await expect(overview.getByText("₹0.00")).toHaveCount(0);
    await controls(page, "Refresh dashboard").click();
    await expect(page.getByRole("alert")).toContainText("Last successful read");
    await expect(page.getByRole("alert")).not.toContainText("untrusted timing");
    const retry = controls(page, "Try again");
    await expect(retry).toHaveAttribute("aria-disabled", "true");
    await retry.press("Enter");
    expect(reads).toBe(2);
    await page.clock.fastForward(60_000);
    await expect(retry).toHaveAttribute("aria-disabled", "false");
    await retry.click();
    await expect(page.getByRole("alert")).toContainText("unexpected response");
    await expect(overview).toHaveCount(0);
    await retry.click();
    await expect(page.getByRole("alert")).toContainText("could not be reached");
    await expect(
      page.getByText("Account transfer", { exact: true }),
    ).toHaveCount(0);
    await retry.click();
    await expect(page.getByText("No recent activity")).toBeVisible();
    await page
      .getByRole("link", { name: "View accounts", exact: true })
      .click();
    await expect(
      detailLink(page, 4).getByText("Closed", { exact: true }),
    ).toBeVisible();
    expect(backend.calls.filter(({ path }) => path === refresh)).toHaveLength(
      1,
    );
  });

  test("clears revealed data, photo and filters across a second customer while a read is pending", async ({
    page,
    context,
    backend,
  }) => {
    verified(backend, "CUSTOMER");
    authHandlers(backend);
    const photoPath = "/api/v1/customer-profile-photos/view/" + "b".repeat(43);
    const jpeg = await page.evaluate(
      () =>
        document.createElement("canvas").toDataURL("image/jpeg").split(",")[1],
    );
    backend.handlers.set(photoPath, (route) =>
      route.fulfill({
        headers: { "cache-control": "no-store" },
        contentType: "image/jpeg",
        body: Buffer.from(jpeg, "base64"),
      }),
    );
    let secondCustomer = false;
    const secondId = "66666666-6666-4666-8666-666666666666";
    backend.handlers.set(me, (route) =>
      route.fulfill({
        json: secondCustomer
          ? { ...identity.CUSTOMER, userId: secondId }
          : identity.CUSTOMER,
      }),
    );
    backend.handlers.set("/api/v1/auth/verify-second-factor", (route) =>
      route.fulfill({
        json: {
          ...sessionToken(5),
          status: "AUTHENTICATED",
          user: { userId: secondId, role: "CUSTOMER" },
        },
      }),
    );
    backend.handlers.set("/api/v1/customers/me", (route) =>
      route.fulfill({
        headers: { "cache-control": "no-store" },
        json: secondCustomer
          ? {
              nickname: "sample@example.test",
              email: "sample@example.test",
              fullName: "New Customer",
              profilePhoto: { available: false },
            }
          : {
              nickname: "Old Customer",
              profilePhoto: { available: true, url: photoPath },
            },
      }),
    );
    backend.handlers.set(dashboardApiPath, (route) =>
      route.fulfill({
        json: secondCustomer ? emptyDashboard() : fullDashboard(),
      }),
    );
    backend.handlers.set(accountsApiPath, (route) =>
      route.fulfill({
        json: secondCustomer ? accountPage([]) : accountPage([allRows[3]]),
      }),
    );
    const blockedRequest = deferred();
    const letReturn = deferred();
    backend.handlers.set(readDetail(4), async (route) => {
      blockedRequest.resolve();
      await letReturn.promise;
      try {
        await route.fulfill({
          json: accountDetail(4, { balance: 955, status: "CLOSED" }),
        });
      } catch (error) {
        if (!/aborted|cancel|closed/i.test(error.message)) throw error;
      }
    });
    const other = await context.newPage();
    await other.goto("/customer/dashboard");
    await expect(
      other.getByText("Old Customer", { exact: false }),
    ).toBeVisible();
    await page.goto("/customer/dashboard");
    await controls(page, "Show balances").click();
    const photo = page.getByRole("button", { name: "Profile" }).locator("img");
    await expect(photo).toHaveAttribute("src", /^blob:/);
    await page.getByRole("link", { name: "View all accounts" }).click();
    await page
      .getByRole("combobox", { name: "Status", exact: true })
      .selectOption("CLOSED");
    await detailLink(page, 4).click();
    await blockedRequest.promise;
    await openSignOut(other);
    await other
      .getByRole("dialog")
      .getByRole("button", { name: "Sign out" })
      .click();
    await expect(page).toHaveURL("/login");
    await expect(photo).toHaveCount(0);
    letReturn.resolve();
    secondCustomer = true;
    await fillForm(page, {
      "User ID": syntheticId,
      Password: originalPassword,
    });
    await controls(page, "Continue").click();
    await typeCode(page);
    await expect(page).toHaveURL("/customer/dashboard");
    await expect(
      page.getByText("New Customer", { exact: false }),
    ).toBeVisible();
    await expect(
      page.getByText(/sample@example.test|Old Customer|₹955\.00/),
    ).toHaveCount(0);
    await expect(controls(page, "Show balances")).toBeVisible();
    await page
      .getByRole("link", { name: "View accounts", exact: true })
      .click();
    await expect(page.getByText("No accounts yet")).toBeVisible();
    await expect(
      page.getByRole("combobox", { name: "Status", exact: true }),
    ).toHaveValue("");
  });

  test("reflows populated customer pages in both themes at narrow and wide sizes", async ({
    page,
    backend,
  }, testInfo) => {
    verified(backend, "CUSTOMER");
    const snapshot = fullDashboard();
    backend.handlers.set(dashboardApiPath, (route) =>
      route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(snapshot)
          .replace(
            '"combinedActiveBalance":0',
            '"combinedActiveBalance":12345678901234567.89',
          )
          .replace(
            '"accountType":"CURRENT","status":"ACTIVE","maskedAccountNumber":"****0002","primary":false,"balance":0',
            '"accountType":"CURRENT","status":"ACTIVE","maskedAccountNumber":"****0002","primary":false,"balance":12345678901234567.89',
          ),
      }),
    );
    const longBranch = {
      ...allRows[1].branch,
      name: "Sample Very Long Branch Name ".repeat(4).trim(),
    };
    backend.handlers.set(accountsApiPath, (route) =>
      route.fulfill({
        json: accountPage([{ ...allRows[1], branch: longBranch }]),
      }),
    );
    backend.handlers.set(readDetail(2), (route) =>
      route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(
          accountDetail(2, { accountType: "CURRENT", branch: longBranch }),
        ).replace('"balance":0', '"balance":12345678901234567.89'),
      }),
    );
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/customer/dashboard");
    await controls(page, "Show balances").click();
    for (const [screen, link, heading] of [
      ["dashboard", null, "Customer dashboard"],
      [
        "accounts",
        page.getByRole("link", { name: "View all accounts" }),
        "Accounts",
      ],
      ["details", detailLink(page, 2), "Account details"],
    ]) {
      if (link) await link.click();
      await expect(
        page.getByRole("heading", { name: heading, exact: true }),
      ).toBeVisible();
      for (const mode of ["Dark", "Light"]) {
        await theme(page, mode);
        for (const width of [320, 375, 390, 768, 1024, 1440]) {
          await page.setViewportSize({ width, height: 880 });
          const overflow = await page.evaluate(
            () => document.documentElement.scrollWidth - window.innerWidth,
          );
          expect(
            overflow,
            screen + " at " + width + " in " + mode,
          ).toBeLessThanOrEqual(0);
          if (
            [320, 1440].includes(width) &&
            testInfo.project.name === "desktop-chromium"
          ) {
            await page.screenshot({
              path: testInfo.outputPath(`${screen}-${mode}-${width}.png`),
              animations: "disabled",
            });
          }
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
    }
  });
});
