import { expect } from "@playwright/test";
import {
  test,
  api,
  authHandlers,
  verified,
  employeeRefresh,
  identity,
  login,
  typeCode,
  accessibility,
  openSignOut,
} from "./bank-fixture";
import {
  branch,
  manager,
  summary,
  north,
  south,
  lead,
  candidate,
  reference,
  operation,
  notice,
  note,
  page as records,
} from "../admin-data";
import {
  bank,
  report,
  period,
  position,
  policy,
  ledger,
  event,
  events,
  noticeLink,
  funding,
  decision,
} from "../admin-finance-data";

const summaryPath = "/admin/dashboard/financial-summary";
const branchPath = "/admin/dashboard/branches/" + south + "/financial";
const activity = "/admin/dashboard/financial-activity";
const central = "/admin/ledger/central";
const injections = central + "/injections";
const fundingPath = "/admin/funding-requests";
const detail = fundingPath + "/" + reference;
const decisionPath = detail + "/decision";
const policyPath = "/admin/configuration/settings/branchFundingPolicy";
const ledgerPath = "/admin/finance/central-ledger";
const injectPath = ledgerPath + "/inject";
const reply = (route, data, status = 200, headers = {}) =>
  route.fulfill({
    status,
    headers: {
      "cache-control": "no-store",
      "content-type": "application/json",
      ...headers,
    },
    body: JSON.stringify(data),
  });
const bind = (backend, path, handler) =>
  backend.handlers.set(api + path, handler);
const calls = (backend, path) =>
  backend.calls.filter((call) => call.path === api + path);
const button = (page, name) => page.getByRole("button", { name, exact: true });
const link = (page, name) => page.getByRole("link", { name, exact: true });
const heading = (page, name) =>
  page.getByRole("heading", { name, exact: true });
const field = (page, name) => page.getByLabel(name, { exact: true });
const fit = async (page) =>
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
const checkWrite = (route, body) => {
  const request = route.request();
  expect(request.method()).toBe("POST");
  expect(request.postData()).toBe(body);
  expect(new URL(request.url()).search).toBe("");
  expect(request.headers()["content-type"]).toBe("application/json");
  expect(request.headers().authorization).toMatch(/^Bearer test-bearer-/);
  const key = request.headers()["idempotency-key"];
  expect(key).toMatch(/^[0-9a-f-]{36}$/);
  return key;
};
function setup(backend) {
  verified(backend, "ADMIN", employeeRefresh);
  const state = {
    current: funding,
    position,
    policy,
    branch: branch(north, { currentManager: summary(candidate) }),
  };
  const closed = branch(south, {
    status: "CLOSED",
    currentManager: null,
    branchFunds: 0,
    customerDepositPosition: 0,
  });
  bind(backend, summaryPath, (route) => reply(route, bank));
  bind(backend, "/admin/branches", (route) =>
    reply(route, records([state.branch, closed], 0, 100)),
  );
  bind(backend, "/admin/branches/" + north, (route) =>
    reply(route, state.branch),
  );
  bind(backend, "/admin/branches/" + south, (route) => reply(route, closed));
  bind(backend, "/admin/branches/" + south + "/manager", (route) =>
    reply(route, { currentManager: null }),
  );
  bind(backend, "/admin/managers/" + lead, (route) =>
    reply(
      route,
      manager(lead, {
        employeeStatus: "INACTIVE",
        accountStatus: "INACTIVE",
        assignmentCount: 0,
        currentBranches: [],
      }),
    ),
  );
  bind(backend, branchPath, (route) => reply(route, report));
  bind(backend, central + "/position", (route) =>
    state.position
      ? reply(route, state.position)
      : reply(route, { code: "FINANCIAL_OPERATION_FAILED" }, 503),
  );
  bind(backend, central + "/movements", (route) =>
    reply(route, records([ledger])),
  );
  bind(backend, policyPath, (route) => reply(route, state.policy));
  bind(backend, detail, (route) => reply(route, state.current));
  bind(backend, fundingPath, (route) => reply(route, records([state.current])));
  return state;
}

async function reviewGrant(page) {
  const limits = page.getByText(
    "Current approval limits ₹1.00 to ₹1,000.00 · Bank configuration version 12",
    { exact: true },
  );
  await expect(limits).toBeVisible();
  await field(page, "Approved amount (INR)").fill("200.000");
  await button(page, "Review approval").click();
  await expect(heading(page, "Review approval")).toBeFocused();
  await expect(limits).toBeVisible();
  await fit(page);
}

test("signs in and follows finance navigation, reporting periods and original branch links", async ({
  page,
  backend,
  isMobile,
}) => {
  setup(backend);
  authHandlers(backend, "ADMIN");
  const window = { from: "2026-07-01", until: "2026-07-03" };
  bind(backend, summaryPath, (route) => {
    const params = new URL(route.request().url()).searchParams;
    return reply(route, {
      ...bank,
      window: params.has("from") ? window : period,
      branchTotals: {
        ...bank.branchTotals,
        branchFunds: JSON.rawJSON("100000000000000000.01"),
      },
    });
  });
  bind(backend, branchPath, (route) => reply(route, { ...report, window }));
  await login(page, "employee");
  await typeCode(page);
  await expect(heading(page, "Admin dashboard")).toBeVisible();
  await expect(page.getByText("₹1,00,00,00,00,00,00,00,000.01")).toBeVisible();
  await fit(page);
  if (isMobile) await button(page, "Workspace navigation").click();
  await link(page, "Finance").click();
  await expect(heading(page, "Financial overview")).toBeVisible();
  await field(page, "From").fill(window.from);
  await button(page, "Apply period").click();
  await expect(page.getByRole("alert")).toContainText("Choose both dates");
  await field(page, "Through").fill(window.until);
  await button(page, "Apply period").click();
  await expect(page.getByText(/Reporting period 1 Jul/)).toBeVisible();
  await page
    .getByRole("combobox", { name: "Branch", exact: true })
    .selectOption(south);
  await link(page, "View branch report").click();
  await expect(heading(page, "Branch financial report")).toBeVisible();
  await expect(page.getByText("Closed", { exact: true })).toBeVisible();
  expect(
    Object.fromEntries(
      new URLSearchParams(calls(backend, branchPath)[0].search),
    ),
  ).toEqual(window);
  await accessibility(page);
  await fit(page);
  await link(page, "Branch details").click();
  await link(page, "Financial report").click();
  await expect(heading(page, "Branch financial report")).toBeVisible();
  await link(page, "Financial overview").click();
  await button(page, "Reset period").click();
  await expect(page.getByText(/Reporting period 4 Jun/)).toBeVisible();
  await expect(field(page, "From")).toHaveValue("");
});

test("filters posted and attempted activity by branch, using only verified related links", async ({
  page,
  backend,
}) => {
  setup(backend);
  const { fundingRequestId, ...other } = event;
  const returned = {
    ...other,
    transactionReference: "FT-" + north,
    transactionType: "BRANCH_FUNDS_RETURN",
    decommissionSourceBranchId: north,
    decommissionOperationId: operation,
  };
  bind(backend, activity, (route) => {
    const params = new URL(route.request().url()).searchParams;
    expect(params.get("page")).toBe("0");
    return reply(
      route,
      events(
        params.get("status") === "FAILED"
          ? [{ ...event, status: "FAILED" }]
          : params.has("branchId")
            ? []
            : [{ ...event, fundingRequestId }, returned],
      ),
    );
  });
  await page.goto("/admin/finance");
  await link(
    page.getByRole("navigation", { name: "Finance sections" }),
    "Financial activity",
  ).click();
  await expect(page).toHaveURL("/admin/finance/activity");
  await expect(link(page, "Funding request")).toHaveAttribute("href", detail);
  await expect(link(page, "Consolidation status")).toHaveAttribute(
    "href",
    "/admin/branches/" + north + "/decommission/" + operation,
  );
  await page
    .getByRole("combobox", { name: "Status", exact: true })
    .selectOption("FAILED");
  await page
    .getByRole("combobox", { name: "Branch", exact: true })
    .selectOption(north);
  await button(page, "Apply filters").click();
  await expect(page.getByText("Attempted")).toBeVisible();
  await expect(link(page, "Central Ledger history")).toHaveCount(0);
  await fit(page);
  await link(page, "Funding request").click();
  await expect(heading(page, "Original requesting Manager")).toBeVisible();
  await expect(page.getByText(/Asha Sen/)).toBeVisible();
  await expect(page.getByText(/Ravi Kumar/)).toHaveCount(0);
  await expect(link(page, "Financial report")).toHaveAttribute(
    "href",
    "/admin/finance/branches/" + north,
  );
  await expect(field(page, "Approved amount (INR)")).toBeEnabled();
  await accessibility(page);
});

test("reviews an exact injection and keeps the posting receipt during a failed refresh", async ({
  page,
  backend,
}) => {
  const state = setup(backend);
  const amount = "9007199254740993.01";
  bind(backend, injections, (route) => {
    checkWrite(route, '{"amount":' + amount + ',"reason":"New capital 🙂"}');
    state.position = null;
    return reply(
      route,
      {
        transactionReference: "FT-" + operation,
        amount: JSON.rawJSON(amount),
        resultingBalance: JSON.rawJSON("9007199255740993.01"),
        transactionAt: position.positionAt,
      },
      201,
    );
  });
  await page.goto(ledgerPath);
  await expect(
    page.getByRole("cell", { name: "Branch funds return" }),
  ).toBeVisible();
  await page
    .getByRole("combobox", { name: "Movement type", exact: true })
    .selectOption("BRANCH_FUNDS_RETURN");
  await field(page, "Through").fill(period.until);
  await button(page, "Apply filters").click();
  await expect
    .poll(() => calls(backend, central + "/movements").at(-1).search)
    .toContain("to=" + period.until);
  await link(page, "Inject capital").click();
  await field(page, "Injection amount (INR)").fill("1e5");
  await field(page, "Injection reason").fill("  New capital 🙂  ");
  await button(page, "Review injection").click();
  await expect(page.getByRole("alert")).toContainText("positive INR");
  await field(page, "Injection amount (INR)").fill(amount + "00");
  await field(page, "Injection reason").press("Tab");
  await page.keyboard.press("Enter");
  await expect(heading(page, "Review injection")).toBeFocused();
  await fit(page);
  await accessibility(page);
  await button(page, "Confirm injection").click();
  await expect(heading(page, "Capital injection confirmed")).toBeFocused();
  await expect(
    heading(page, "Central Ledger position unavailable"),
  ).toBeVisible();
  await expect(page.getByText("₹9,00,71,99,25,57,40,993.01")).toBeVisible();
  await expect(page.getByText("FT-" + operation)).toBeVisible();
  expect(calls(backend, injections)).toHaveLength(1);
  await fit(page);
});

test("locks ambiguous injection across navigation and checks history without retrying", async ({
  page,
  backend,
}) => {
  setup(backend);
  bind(backend, injections, (route) => route.abort());
  await page.goto(injectPath);
  await field(page, "Injection amount (INR)").fill("200");
  await field(page, "Injection reason").fill("Capital");
  await button(page, "Review injection").click();
  await button(page, "Confirm injection").click();
  await expect(heading(page, "Outcome unconfirmed")).toBeVisible();
  await link(page, "Check Central Ledger history").click();
  await link(page, "Inject capital").click();
  await expect(heading(page, "Outcome unconfirmed")).toBeVisible();
  await expect(button(page, "Review injection")).toHaveCount(0);
  await expect(button(page, "Recover original decision")).toHaveCount(0);
  expect(calls(backend, injections)).toHaveLength(1);
  await fit(page);
});

test("opens retained funding notice, handles a committed shortfall and reviews a new larger grant", async ({
  page,
  backend,
}) => {
  const state = setup(backend);
  const keys = [];
  bind(backend, "/notifications/" + note, (route) =>
    reply(route, { ...notice, deepLink: noticeLink }, 200, {
      date: "Sun, 05 Jul 2026 12:00:00 GMT",
    }),
  );
  bind(backend, decisionPath, (route) => {
    keys.push(
      checkWrite(route, '{"decision":"APPROVE","approvedAmount":200.00}'),
    );
    if (keys.length === 1)
      return reply(route, { code: "INSUFFICIENT_CENTRAL_LEDGER_FUNDS" }, 409);
    state.current = decision(identity.ADMIN.userId, {
      decision: "APPROVE",
      approvedAmount: 200,
    });
    return reply(route, state.current);
  });
  await page.goto("/admin/notifications/" + note);
  await link(page, "View related records").click();
  await expect(heading(page, "Funding requests")).toBeVisible();
  await expect(
    page.getByRole("combobox", { name: "Status", exact: true }),
  ).toHaveValue("PENDING");
  await link(page, "₹100.00").click();
  await reviewGrant(page);
  await button(page, "Confirm approval").click();
  await expect(
    page.getByText(
      "Insufficient Central Ledger funds; request remains pending.",
    ),
  ).toBeVisible();
  await expect(field(page, "Approved amount (INR)")).toBeEnabled();
  expect(calls(backend, detail).length).toBeGreaterThanOrEqual(4);
  await reviewGrant(page);
  await button(page, "Confirm approval").click();
  await expect(heading(page, "Funding approved")).toBeFocused();
  const receipt = heading(page, "Funding approved").locator("..");
  await expect(
    receipt.getByText("Decision policy version", { exact: true }),
  ).toBeVisible();
  await expect(receipt.getByText("7", { exact: true })).toBeVisible();
  await expect(receipt.getByText(identity.ADMIN.userId)).toBeVisible();
  await expect(page.getByText("Approved", { exact: true })).toBeVisible();
  expect(keys).toHaveLength(2);
  expect(keys[0]).not.toBe(keys[1]);
  await fit(page);
});

test("replays a lost rejection with the exact original key after the bank has resolved the request", async ({
  page,
  backend,
}) => {
  const state = setup(backend);
  state.policy = { ...policy, state: "UNCONFIGURED", value: null };
  const keys = [];
  bind(backend, decisionPath, (route) => {
    keys.push(
      checkWrite(route, '{"decision":"REJECT","reason":"Review forecast"}'),
    );
    state.current = decision(identity.ADMIN.userId, {
      decision: "REJECT",
      reason: "Review forecast",
    });
    return keys.length === 1 ? route.abort() : reply(route, state.current);
  });
  await page.goto(detail);
  await expect(
    page.getByText(
      "Funding policy unavailable. Approval requires configured limits.",
    ),
  ).toBeVisible();
  await expect(button(page, "Review approval")).toBeDisabled();
  await expect(button(page, "Review rejection")).toBeEnabled();
  await field(page, "Rejection reason").fill(" Review forecast ");
  await button(page, "Review rejection").click();
  await button(page, "Confirm rejection").click();
  await expect(heading(page, "Outcome unconfirmed")).toBeVisible();
  await link(page, "Back to funding requests").click();
  await page.goBack();
  await expect(page.getByText("Rejected", { exact: true })).toBeVisible();
  await expect(button(page, "Review approval")).toHaveCount(0);
  await button(page, "Recover original decision").click();
  await expect(heading(page, "Funding rejected")).toBeFocused();
  expect(keys).toHaveLength(2);
  expect(keys[1]).toBe(keys[0]);
  await fit(page);
});

test("shows empty and failed bank reads and clears privileged access on sign-out", async ({
  page,
  backend,
}) => {
  setup(backend);
  authHandlers(backend, "ADMIN");
  bind(backend, fundingPath, (route) => reply(route, records([])));
  bind(backend, summaryPath, (route) =>
    reply(route, { code: "FINANCIAL_OPERATION_FAILED" }, 503),
  );
  await page.goto(fundingPath);
  await expect(heading(page, "No matching funding requests")).toBeVisible();
  await page
    .getByRole("link", { name: "Admin workspace", exact: true })
    .click();
  await expect(heading(page, "Financial report unavailable")).toBeVisible();
  await expect(page.getByText("₹0.00")).toHaveCount(0);
  await openSignOut(page);
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Sign out" })
    .click();
  await expect(page).toHaveURL("/employee/login");
  authHandlers(backend, "MANAGER");
  await login(page, "employee");
  await typeCode(page);
  await expect(page).toHaveURL("/manager/dashboard");
  await page.goto(detail);
  await expect(heading(page, "Access forbidden")).toBeVisible();
  expect(calls(backend, detail)).toHaveLength(0);
});
