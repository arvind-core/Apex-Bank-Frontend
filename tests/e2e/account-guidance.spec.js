import { expect } from "@playwright/test";
import {
  accountPage,
  accountRow,
  accountsApiPath,
  dashboardApiPath,
  emptyDashboard,
  openingTypes,
  typesApiPath,
} from "../customer-data";
import { page as loanPage } from "../loan-data";
import { accessibility, deferred, test, verified } from "./bank-fixture";

const link = (scope, name) => scope.getByRole("link", { name, exact: true });
const openPath = "/customer/accounts/open";
const empty = "You don’t have an active account yet";
const inactive = "You don’t have an active account";

function accountless(backend) {
  verified(backend, "CUSTOMER");
  backend.handlers.set(typesApiPath, (route) =>
    route.fulfill({ json: openingTypes(false, false) }),
  );
  backend.handlers.set(accountsApiPath, (route) => {
    const params = new URL(route.request().url()).searchParams;
    expect(Object.fromEntries(params)).toEqual({
      page: "0",
      pageSize: "20",
      ...(params.has("status") && { status: "ACTIVE" }),
    });
    return route.fulfill({ json: accountPage([]) });
  });
  backend.upis.set("GET /api/v1/upis/pin/status", (route) =>
    route.fulfill({
      json: { configured: false },
      headers: { "cache-control": "no-store, private" },
    }),
  );
  for (const path of [
    "transactions",
    "statements",
    "money-requests",
    "scheduled-payments",
    "beneficiaries",
    "credit-card-applications",
    "loan-applications",
    "loan-products",
    "debit-cards",
  ]) {
    backend.handlers.set("/api/v1/" + path, (route) => {
      const request = route.request();
      expect(request.method()).toBe("GET");
      expect(request.headers().authorization).toMatch(/^Bearer test-bearer-/);
      const params = new URL(request.url()).searchParams;
      const pageSize = Number(params.get("pageSize"));
      const json =
        path === "debit-cards"
          ? []
          : path.startsWith("loan-")
            ? loanPage([])
            : { ...accountPage([]), pageSize };
      return route.fulfill({ json, headers: { "cache-control": "no-store" } });
    });
  }
}

test("an accountless customer can follow the opening link from each banking section", async ({
  page,
  backend,
  isMobile,
}) => {
  accountless(backend);
  const main = page.getByRole("main");
  const navigate = async (name) => {
    const drawer = isMobile && ["Cards", "Loans & EMIs"].includes(name);
    if (drawer)
      await page.getByRole("button", { name: "More navigation" }).click();
    const nav = page.getByRole("navigation", {
      name: drawer
        ? "Drawer navigation"
        : isMobile
          ? "Mobile workspace navigation"
          : "Workspace navigation",
    });
    await link(nav, name).click();
  };
  // The URL can change while the previous page still shows the same link.
  const expectSection = async (path, heading) => {
    await expect(page).toHaveURL("/customer/" + path);
    await expect(
      main.getByRole("heading", {
        name: heading,
        exact: true,
        level: path === "loans/products" ? 2 : 1,
      }),
    ).toBeVisible();
  };
  const check = async (path, heading) => {
    await expectSection(path, heading);
    await expect(
      main.getByRole("heading", { name: empty, exact: true }),
    ).toHaveCount(1);
    const entry = link(main, "Open account");
    await expect(entry).toHaveAttribute("href", openPath);
    await entry.press("Enter");
    await expect(page).toHaveURL(openPath);
    await expect(
      main.getByRole("heading", { name: "Open account", level: 1 }),
    ).toBeFocused();
    await expect(
      main.getByText("No account types are currently available to open."),
    ).toBeVisible();
    await expect(
      main.getByRole("button", { name: "Review selection" }),
    ).toHaveCount(0);
    await page.goBack();
    await expectSection(path, heading);
  };
  await page.goto("/customer/dashboard");
  await check("dashboard", "Customer dashboard");
  await navigate("Accounts");
  await check("accounts", "Accounts");
  await link(main, "Manage UPI").click();
  await expect(
    main.getByRole("button", { name: "Setup UPI PIN" }),
  ).toBeEnabled();
  await check("upi", "UPI management");
  await navigate("History");
  await check("history", "Transaction history");
  await link(main, "Statements").click();
  await check("history/statements", "Statements");
  await navigate("Pay");
  await check("pay", "Pay & transfer");
  for (const [name, path] of [
    ["Manage beneficiaries", "beneficiaries"],
    ["Money requests", "money-requests"],
    ["Scheduled payments", "scheduled-payments"],
  ]) {
    await link(main, name).click();
    await check(path, path === "beneficiaries" ? "Beneficiaries" : name);
    await navigate("Pay");
    await expectSection("pay", "Pay & transfer");
  }
  await navigate("Cards");
  await check("cards", "Cards");
  await link(main, "Applications").click();
  await check("cards/applications", "Applications");
  await navigate("Loans & EMIs");
  await check("loans", "Loans & EMIs");
  await link(main, "Products").click();
  await check("loans/products", "Loan products");
  await accessibility(page);
  expect(
    backend.calls.filter(
      ({ method, path }) => method !== "GET" && path === accountsApiPath,
    ),
  ).toHaveLength(0);
});

test("keeps opening available while reads are pending and refreshes eligibility independently", async ({
  page,
  backend,
}) => {
  accountless(backend);
  await page.clock.install({ time: Date.now() });
  const gate = deferred();
  let available = false;
  backend.handlers.set(typesApiPath, async (route) => {
    await gate.promise;
    return route.fulfill({ json: openingTypes(available, false) });
  });
  await page.goto("/customer/accounts");
  const main = page.getByRole("main");
  await expect(link(main, "Open account")).toBeVisible();
  gate.resolve();
  await expect(main.getByRole("heading", { name: empty })).toBeVisible();
  await link(main, "Open account").click();
  await expect(
    main.getByText("No account types are currently available to open."),
  ).toBeVisible();
  available = true;
  backend.handlers.set("/api/v1/branches", (route) =>
    route.fulfill({ json: { items: [] } }),
  );
  await expect(
    page.getByRole("button", { name: "Notifications, 0 unread" }),
  ).toBeVisible();
  const initial = backend.calls.length;
  await page.evaluate(() => {
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(
      new PageTransitionEvent("pageshow", { persisted: true }),
    );
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.clock.runFor(1_000);
  expect(backend.calls).toHaveLength(initial);
  await expect(
    main.getByText("No account types are currently available to open."),
  ).toBeVisible();
  await main.getByRole("button", { name: "Refresh availability" }).click();
  await expect(
    main.getByText("No branches are currently available for account opening."),
  ).toBeVisible();
  await expect(
    main.getByRole("button", { name: "Review selection" }),
  ).toHaveCount(0);
  await link(main, "Back to accounts").click();
  await expect(link(main, "Open account")).toBeVisible();
});

test("distinguishes closed history and zero balances from empty or failed reads", async ({
  page,
  backend,
}) => {
  accountless(backend);
  let rows = [accountRow(1, { status: "CLOSED" })];
  backend.handlers.set(accountsApiPath, (route) =>
    route.fulfill({ json: accountPage(rows) }),
  );
  await page.goto("/customer/accounts");
  const main = page.getByRole("main");
  const heading = (name) => main.getByRole("heading", { name, exact: true });
  const results = main.getByRole("region", { name: "Account results" });
  await expect(heading(inactive)).toBeVisible();
  await expect(heading(empty)).toHaveCount(0);
  await expect(results.getByText("Closed", { exact: true })).toBeVisible();
  rows = [accountRow(1, { balance: 0 })];
  await main.getByRole("button", { name: "Refresh accounts" }).click();
  await expect(results.getByText("Active", { exact: true })).toBeVisible();
  await expect(heading(inactive)).toHaveCount(0);
  await expect(heading(empty)).toHaveCount(0);
  backend.handlers.set(accountsApiPath, (route) =>
    route.fulfill({ status: 503, json: { code: "SERVICE_UNAVAILABLE" } }),
  );
  await main.getByRole("button", { name: "Refresh accounts" }).click();
  await expect(heading("Information unavailable")).toBeVisible();
  await expect(heading(empty)).toHaveCount(0);
  await expect(link(main, "Open account")).toBeVisible();
});

test("checks effective availability when the first page contains only history", async ({
  page,
  backend,
}) => {
  accountless(backend);
  const rows = Array.from({ length: 20 }, (_, i) =>
    accountRow(i + 2, { status: "CLOSED" }),
  );
  backend.handlers.set(accountsApiPath, (route) =>
    route.fulfill({ json: accountPage(rows, 0, 21) }),
  );
  backend.handlers.set(dashboardApiPath, (route) =>
    route.fulfill({ json: emptyDashboard({ activeAccountCount: 1 }) }),
  );
  await page.goto("/customer/accounts");
  await expect
    .poll(
      () =>
        backend.calls.filter(({ path }) => path === dashboardApiPath).length,
    )
    .toBe(1);
  await expect(
    page.getByRole("heading", { name: /don’t have an active account/ }),
  ).toHaveCount(0);
  await expect(link(page, "Open account")).toBeVisible();
});
