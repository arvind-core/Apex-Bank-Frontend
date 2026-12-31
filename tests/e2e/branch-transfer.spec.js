import { expect } from "@playwright/test";
import {
  accountDetail,
  accountId,
  accountPage,
  accountsApiPath,
  branchesApiPath,
  emptyDashboard,
  dashboardApiPath,
  openingBranches,
} from "../customer-data";
import {
  accessibility,
  closuresApiPath,
  deferred,
  employeeRefresh,
  test,
  theme,
  transfersApiPath,
  verified,
} from "./bank-fixture";

const account = accountId(1);
const other = accountId(2);
const path = (id = account) => "/customer/accounts/" + id;
const requestId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const exact = transfersApiPath + "/" + requestId;
const submitted = "PENDING_CURRENT_BRANCH_APPROVAL";
const sourceApproved = "PENDING_DESTINATION_BRANCH_APPROVAL";
const openStages = [submitted, sourceApproved, "SCHEDULED", "PROCESSING"];
const region = (page) =>
  page.getByRole("region", { name: "Branch transfer", exact: true });
const button = (page, name) =>
  region(page).getByRole("button", { name, exact: true });
const writes = (backend) =>
  backend.calls.filter(
    ({ path, method }) => path.startsWith(transfersApiPath) && method !== "GET",
  );
const transferReads = (backend) =>
  backend.calls.filter(
    ({ path, method }) => path.startsWith(transfersApiPath) && method === "GET",
  );

function setup(backend) {
  verified(backend, "CUSTOMER");
  const now = Date.now();
  const iso = (offset) => new Date(now + offset).toISOString();
  const bank = {
    now,
    account: accountDetail(1, { balance: "42.25" }),
    row: null,
    branches: { items: openingBranches },
    next: 0,
  };
  const date = () => ({ date: new Date(bank.now).toUTCString() });
  bank.json = (route, json, status = 200) =>
    route.fulfill({ json, status, headers: date() });
  bank.reject = (route, status, code, headers) =>
    route.fulfill({
      status,
      json: { code, message: "Private diagnostics" },
      headers,
    });
  bank.make = (extra = {}) => {
    bank.next++;
    bank.row = {
      requestId,
      accountId: account,
      currentBranch: {
        branchId: openingBranches[0].branchId,
        branchCode: openingBranches[0].branchCode,
      },
      destinationBranch: {
        branchId: openingBranches[1].branchId,
        branchCode: openingBranches[1].branchCode,
      },
      status: submitted,
      createdAt: iso(0),
      validTill: iso(120_000),
      cancellationAllowed: true,
      ...extra,
    };
    return bank.row;
  };
  bank.stage = (status) => {
    bank.row.status = status;
    bank.row.cancellationAllowed = [submitted, sourceApproved].includes(status);
    if (status === sourceApproved) bank.row.sourceApprovedAt = iso(1);
    if (status === "SCHEDULED")
      Object.assign(bank.row, {
        destinationApprovedAt: iso(2),
        scheduledAt: iso(180_000),
      });
    if (["COMPLETED", "FAILED", "CANCELLED", "REJECTED"].includes(status))
      Object.assign(bank.row, {
        resolvedAt:
          status === "COMPLETED" || status === "FAILED" ? iso(180_001) : iso(3),
        outcome: {
          COMPLETED: "RELOCATED",
          FAILED: "INELIGIBLE",
          CANCELLED: "CANCELLED_BY_CUSTOMER",
          REJECTED: bank.row.sourceApprovedAt
            ? "DESTINATION_REJECTED"
            : "SOURCE_REJECTED",
        }[status],
      });
  };
  bank.visible = () =>
    bank.row &&
    (![submitted, sourceApproved].includes(bank.row.status) ||
      Date.parse(bank.row.validTill) > bank.now);
  bank.list = (route) => {
    const params = new URL(route.request().url()).searchParams;
    const { page, pageSize } = Object.fromEntries(params);
    const status = params.get("status");
    const items =
      bank.visible() &&
      params.get("accountId") === account &&
      (!status || status === bank.row.status)
        ? [bank.row]
        : [];
    return bank.json(route, {
      items: items.slice(
        Number(page) * Number(pageSize),
        (Number(page) + 1) * Number(pageSize),
      ),
      page: Number(page),
      pageSize: Number(pageSize),
      totalElements: items.length,
      totalPages: items.length,
    });
  };
  backend.handlers.set(transfersApiPath, bank.list);
  backend.handlers.set(exact, (route) =>
    bank.visible()
      ? bank.json(route, bank.row)
      : bank.reject(route, 404, "BRANCH_TRANSFER_NOT_FOUND"),
  );
  backend.handlers.set(accountsApiPath + "/" + account, (route) =>
    bank.json(route, bank.account),
  );
  backend.handlers.set(accountsApiPath + "/" + other, (route) =>
    bank.json(route, accountDetail(2)),
  );
  backend.handlers.set(accountsApiPath, (route) =>
    bank.json(route, accountPage([bank.account, accountDetail(2)])),
  );
  backend.handlers.set(branchesApiPath, (route) =>
    bank.json(route, bank.branches),
  );
  backend.handlers.set(dashboardApiPath, (route) => {
    const items =
      bank.visible() && openStages.includes(bank.row.status)
        ? [
            {
              requestId,
              requestType: "BRANCH_TRANSFER",
              status: bank.row.status,
              summary: "Account branch transfer",
              maskedHint: "****0001",
              validTill: bank.row.cancellationAllowed
                ? bank.row.validTill
                : null,
            },
          ]
        : [];
    return bank.json(
      route,
      emptyDashboard({
        pendingRequests: { items, totalElements: items.length },
      }),
    );
  });
  bank.post = (route) =>
    bank.json(
      route,
      bank.make({ reason: route.request().postDataJSON().reason }),
      201,
    );
  backend.writes.set(transfersApiPath, bank.post);
  backend.deletes.set(exact, (route) => {
    bank.stage("CANCELLED");
    return route.fulfill({ status: 204, headers: date() });
  });
  return bank;
}

async function open(page) {
  await page.goto(path());
  await button(page, "Check branch transfers").click();
}

async function select(page, reason) {
  await button(page, "Request branch transfer").press("Enter");
  const choice = region(page).getByRole("radio", {
    name: /Sample East Branch/,
  });
  await expect(choice).not.toBeChecked();
  await choice.focus();
  await choice.press("Space");
  if (reason !== undefined)
    await region(page).getByLabel("Reason (optional)").fill(reason);
  await expect(button(page, "Review transfer")).toBeEnabled();
  await button(page, "Review transfer").press("Enter");
  await expect(
    region(page).getByRole("heading", { name: "Review branch transfer" }),
  ).toBeFocused();
}

async function cancelDialog(page) {
  await button(page, "Cancel pending transfer").click();
  const dialog = page.getByRole("dialog", { name: "Cancel transfer request?" });
  await expect(
    dialog.getByRole("button", { name: "Keep request" }),
  ).toBeFocused();
  return dialog;
}

test("reviews one funded-account request, shows both approvals and refreshes routing only after migration", async ({
  page,
  backend,
}) => {
  const bank = setup(backend);
  const phase = deferred();
  backend.writes.set(transfersApiPath, async (route) => {
    await phase.promise;
    return bank.post(route);
  });
  await page.goto("/customer/dashboard");
  await expect(page.getByText("0 pending requests")).toBeVisible();
  await page.goto(path());
  await expect(button(page, "Check branch transfers")).toBeVisible();
  expect(transferReads(backend)).toHaveLength(0);
  await button(page, "Check branch transfers").click();
  await select(page, "  Moving   to the east  ");
  await expect(
    region(page).getByText("Moving   to the east", { exact: true }),
  ).toBeVisible();
  await button(page, "Edit").click();
  await expect(region(page).getByLabel("Reason (optional)")).toHaveValue(
    "Moving   to the east",
  );
  await expect(button(page, "Review transfer")).toBeEnabled();
  await button(page, "Review transfer").press("Enter");
  await expect(
    region(page).getByRole("heading", { name: "Review branch transfer" }),
  ).toBeFocused();
  await accessibility(page);
  await button(page, "Submit transfer request").press("Enter");
  await expect.poll(() => writes(backend).length).toBe(1);
  phase.resolve();
  await expect(region(page).getByText("Submission confirmed.")).toBeVisible();
  await expect(button(page, "Cancel pending transfer")).toBeEnabled();
  expect(writes(backend).map(({ body }) => JSON.parse(body))).toEqual([
    {
      accountId: account,
      destinationBranchId: openingBranches[1].branchId,
      reason: "Moving   to the east",
    },
  ]);
  await expect(
    page
      .locator("section")
      .filter({
        has: page.getByRole("heading", { name: "Branch information" }),
      })
      .getByText("APEX0000001"),
  ).toBeVisible();
  bank.stage(sourceApproved);
  await button(page, "Refresh branch transfers").click();
  await expect(
    region(page).getByText("Awaiting destination branch approval", {
      exact: true,
    }),
  ).toHaveCount(2);
  await expect(button(page, "Refresh branch transfers")).not.toBeDisabled();
  bank.stage("SCHEDULED");
  await button(page, "Refresh branch transfers").click();
  await expect(
    region(page).getByText("Scheduled", { exact: true }).first(),
  ).toBeVisible();
  await expect(button(page, "Cancel pending transfer")).toHaveCount(0);
  bank.now += 150_000;
  bank.stage("PROCESSING");
  await button(page, "Refresh branch transfers").click();
  await expect(
    region(page).getByText("Migration in progress", { exact: true }).first(),
  ).toBeVisible();
  bank.stage("COMPLETED");
  const priorRouting = bank.account;
  bank.account = { ...bank.account, branch: openingBranches[1] };
  let routingReads = 0;
  backend.handlers.set(accountsApiPath + "/" + account, (route) =>
    bank.json(route, routingReads++ === 0 ? priorRouting : bank.account),
  );
  await button(page, "Refresh branch transfers").click();
  await expect(
    page
      .locator("section")
      .filter({
        has: page.getByRole("heading", { name: "Branch information" }),
      })
      .getByText("APEX0000002"),
  ).toBeVisible();
  expect(routingReads).toBeGreaterThanOrEqual(2);
  await expect(
    page.getByText("Ending in 0001", { exact: true }).first(),
  ).toBeAttached();
  await button(page, "View latest transfer details").click();
  const dialog = page.getByRole("dialog", { name: "Transfer details" });
  await expect(dialog.getByText("DEMO-01", { exact: true })).toBeVisible();
  await expect(
    dialog.getByText("Moving   to the east", { exact: true }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(button(page, "View latest transfer details")).toBeFocused();
  expect(writes(backend)).toHaveLength(1);
});

test("requires new cancellation confirmation on a stage race and retains the cancelled row", async ({
  page,
  backend,
}) => {
  const bank = setup(backend);
  bank.make();
  await open(page);
  let dialog = await cancelDialog(page);
  bank.stage(sourceApproved);
  await dialog.getByRole("button", { name: "Cancel transfer request" }).click();
  await expect(
    region(page).getByText("Awaiting destination branch approval", {
      exact: true,
    }),
  ).toBeVisible();
  expect(writes(backend)).toHaveLength(0);
  dialog = await cancelDialog(page);
  await accessibility(page);
  await dialog.getByRole("button", { name: "Cancel transfer request" }).click();
  await expect(region(page).getByText("Cancellation confirmed.")).toBeVisible();
  await button(page, "Transfer history").click();
  await region(page)
    .getByRole("combobox", { name: "Filter transfers" })
    .selectOption("CANCELLED");
  await expect(region(page).getByText("Past transfer")).toBeVisible();
  expect(writes(backend).map(({ method, body }) => ({ method, body }))).toEqual(
    [{ method: "DELETE", body: null }],
  );
});

test("retains an interrupted submission across accounts and retries the identical reviewed body", async ({
  page,
  backend,
}) => {
  const bank = setup(backend);
  const original = deferred();
  backend.writes.set(transfersApiPath, async (route) => {
    if (writes(backend).length === 1) {
      await original.promise;
      return route.abort("failed");
    }
    return bank.post(route);
  });
  await open(page);
  await select(page, "Private <b>plain text</b>");
  await button(page, "Submit transfer request").click();
  await expect.poll(() => writes(backend).length).toBe(1);
  await page.getByRole("link", { name: "Back to accounts" }).click();
  await page.locator('a[href="' + path(other) + '"]').click();
  original.resolve();
  await expect(
    page.getByText("The response to this action was unconfirmed."),
  ).toHaveCount(0);
  await page.goBack();
  await page.locator('a[href="' + path() + '"]').click();
  await expect(
    region(page).getByText("The response to this action was unconfirmed."),
  ).toBeVisible();
  await button(page, "Check again").click();
  await button(page, "Review same request").click();
  await button(page, "Retry same request").click();
  await expect(region(page).getByText("Submission confirmed.")).toBeVisible();
  const [first, retry] = writes(backend);
  expect(writes(backend)).toHaveLength(2);
  expect(retry.body).toBe(first.body);
  expect(retry.headers["idempotency-key"]).toBe(
    first.headers["idempotency-key"],
  );
});

test("checks a lost POST with GETs and retires retry when a bank record appears", async ({
  page,
  backend,
}) => {
  const bank = setup(backend);
  backend.writes.set(transfersApiPath, (route) => route.abort("failed"));
  await open(page);
  await select(page);
  await button(page, "Submit transfer request").click();
  await expect(
    region(page).getByText("The response to this action was unconfirmed."),
  ).toBeVisible();
  await expect(button(page, "Review same request")).toBeEnabled();
  bank.make();
  bank.stage("CANCELLED");
  await button(page, "Check again").click();
  await expect(
    region(page).getByRole("heading", { name: "Latest transfer decision" }),
  ).toBeVisible();
  await expect(button(page, "Review same request")).toHaveCount(0);
  expect(writes(backend)).toHaveLength(1);
});

test("reselects after destination routing changes and recovers the shared directory after failure", async ({
  page,
  backend,
}) => {
  const bank = setup(backend);
  let failure = true;
  backend.handlers.set(branchesApiPath, (route) =>
    failure
      ? bank.reject(route, 503, "SERVICE_UNAVAILABLE")
      : bank.json(route, bank.branches),
  );
  await open(page);
  await button(page, "Request branch transfer").click();
  await expect(
    region(page).getByText("The branch directory is unavailable."),
  ).toBeVisible();
  failure = false;
  await button(page, "Check branches again").click();
  await region(page)
    .getByRole("radio", { name: /Sample East Branch/ })
    .check();
  await button(page, "Review transfer").click();
  bank.branches = {
    items: [openingBranches[0], { ...openingBranches[1], ifsc: "APEX0000009" }],
  };
  await button(page, "Submit transfer request").click();
  await expect(
    region(page).getByRole("heading", { name: "Select destination branch" }),
  ).toBeFocused();
  await expect(
    region(page).getByRole("radio", { name: /APEX0000009/ }),
  ).not.toBeChecked();
  expect(writes(backend)).toHaveLength(0);
});

test("blocks an intervening closure before submission", async ({
  page,
  backend,
}) => {
  const bank = setup(backend);
  await open(page);
  await select(page);
  backend.handlers.set(closuresApiPath, (route) =>
    bank.json(route, {
      items: [
        {
          requestId,
          accountId: account,
          customerId: accountId(9),
          status: "PENDING",
          createdAt: new Date(bank.now).toISOString(),
          validTill: new Date(bank.now + 60_000).toISOString(),
        },
      ],
      page: 0,
      pageSize: 1,
      totalElements: 1,
      totalPages: 1,
    }),
  );
  await button(page, "Submit transfer request").click();
  await expect(
    region(page).getByText(
      "A pending closure request prevents a new transfer.",
    ),
  ).toBeVisible();
  expect(writes(backend)).toHaveLength(0);
});

test("disallows a Manager deep link before any transfer traffic", async ({
  page,
  backend,
}) => {
  verified(backend, "MANAGER", employeeRefresh);
  await page.goto("/manager/dashboard");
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
  expect(transferReads(backend)).toHaveLength(0);
});

test("shows a safe refusal at narrow widths and in both themes", async ({
  page,
  backend,
}) => {
  const bank = setup(backend);
  backend.writes.set(transfersApiPath, (route) =>
    bank.reject(route, 409, "BRANCH_TRANSFER_SHARED_MANAGER"),
  );
  await page.setViewportSize({ width: 320, height: 720 });
  await open(page);
  await select(page, "<b>" + "x".repeat(490) + "</b>");
  await theme(page, "Dark");
  await accessibility(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    320,
  );
  await button(page, "Submit transfer request").click();
  await expect(
    region(page).getByText(/requires different Managers/),
  ).toBeVisible();
  await expect(page.getByText("Private diagnostics")).toHaveCount(0);
  await theme(page, "Light");
  await accessibility(page);
  await page.setViewportSize({ width: 720, height: 800 });
  await page.evaluate(() => {
    document.documentElement.style.zoom = "2";
  });
  expect(
    await page.evaluate(() => ({
      zoom: getComputedStyle(document.documentElement).zoom,
      overflow: document.documentElement.scrollWidth - window.innerWidth,
    })),
  ).toEqual({ zoom: "2", overflow: 0 });
  expect(writes(backend)).toHaveLength(1);
});

test("withholds cancellation at the approval deadline and checks the bank on demand", async ({
  page,
  backend,
}) => {
  const bank = setup(backend);
  bank.now -= 3_600_000;
  const deadline = new Date(bank.now + 30_000).toISOString();
  bank.make({
    createdAt: new Date(bank.now).toISOString(),
    validTill: deadline,
  });
  await page.clock.install({ time: new Date() });
  await open(page);
  const dialog = await cancelDialog(page);
  const counts = () =>
    transferReads(backend).filter(
      ({ search }) => new URLSearchParams(search).get("pageSize") === "1",
    ).length;
  const initial = counts();
  await page.clock.fastForward(30_000);
  await expect(
    dialog.getByRole("button", { name: "Cancel transfer request" }),
  ).toBeDisabled();
  expect(counts()).toBe(initial);
  await page.evaluate(() => {
    window.dispatchEvent(new Event("pageshow"));
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await dialog.getByRole("button", { name: "Keep request" }).press("Enter");
  await expect(button(page, "Cancel pending transfer")).toHaveCount(0);
  expect(counts()).toBe(initial);
  bank.now = Date.parse(deadline);
  await button(page, "Refresh branch transfers").click();
  await expect(button(page, "Request branch transfer")).toBeEnabled();
  expect(counts()).toBe(initial + 4);
  expect(writes(backend)).toHaveLength(0);
});

test("follows a slipped migration slot and retains a failed decision beyond the approval deadline", async ({
  page,
  backend,
}) => {
  const bank = setup(backend);
  bank.make();
  bank.stage(sourceApproved);
  bank.stage("SCHEDULED");
  bank.row.scheduledAt = new Date(bank.now + 30_000).toISOString();
  bank.row.validTill = new Date(bank.now + 15_000).toISOString();
  await page.clock.install();
  await open(page);
  await expect(
    region(page).getByText("Scheduled", { exact: true }),
  ).toBeVisible();
  const initial = transferReads(backend).length;
  await page.clock.fastForward(20_000);
  expect(transferReads(backend)).toHaveLength(initial);
  bank.row.scheduledAt = new Date(bank.now + 65_000).toISOString();
  const firstSlot = region(page).locator("time[datetime]").last();
  const oldDate = await firstSlot.getAttribute("datetime");
  bank.now += 30_000;
  await page.clock.fastForward(10_000);
  await expect(
    region(page).getByText(/The displayed time has passed/),
  ).toBeVisible();
  expect(transferReads(backend)).toHaveLength(initial);
  await button(page, "Refresh branch transfers").click();
  await expect.poll(() => transferReads(backend).length).toBe(initial + 5);
  await expect(firstSlot).not.toHaveAttribute("datetime", oldDate);
  const afterUpdate = transferReads(backend).length;
  await page.clock.fastForward(5000);
  expect(transferReads(backend)).toHaveLength(afterUpdate);
  bank.now += 35_000;
  bank.stage("FAILED");
  await page.clock.fastForward(30_000);
  await expect(
    region(page).getByText(/The displayed time has passed/),
  ).toBeVisible();
  expect(transferReads(backend)).toHaveLength(afterUpdate);
  await button(page, "Refresh branch transfers").click();
  await expect(
    region(page).getByText("The transfer did not complete.", { exact: false }),
  ).toBeVisible();
  expect(writes(backend)).toHaveLength(0);
});

test("blocks an empty filtered history from changing eligibility and retries a failed next page", async ({
  page,
  backend,
}) => {
  const bank = setup(backend);
  const rows = Array.from({ length: 21 }, (_, index) => ({
    ...bank.make(),
    requestId: accountId(400 + index),
    status: "CANCELLED",
    cancellationAllowed: false,
    createdAt: new Date(bank.now - 1000 - index).toISOString(),
    resolvedAt: new Date(bank.now).toISOString(),
    outcome: "CANCELLED_BY_CUSTOMER",
  }));
  bank.make();
  let failPage = true;
  backend.handlers.set(transfersApiPath, (route) => {
    const { status, page, pageSize } = Object.fromEntries(
      new URL(route.request().url()).searchParams,
    );
    if (status !== "CANCELLED") return bank.list(route);
    if (Number(page) === 1 && failPage)
      return bank.reject(route, 503, "SERVICE_UNAVAILABLE");
    return bank.json(route, {
      items: Number(page) === 0 ? rows.slice(0, 20) : rows.slice(19, 20),
      totalElements: 21,
      totalPages: 2,
      page: Number(page),
      pageSize: Number(pageSize),
    });
  });
  await open(page);
  await button(page, "Transfer history").click();
  const filter = region(page).getByRole("combobox", {
    name: "Filter transfers",
  });
  await filter.selectOption("FAILED");
  await expect(
    region(page).getByText("No transfers match this filter."),
  ).toBeVisible();
  await expect(button(page, "Request branch transfer")).toHaveCount(0);
  await filter.selectOption("CANCELLED");
  await button(page, "Load more transfers").click();
  await expect(button(page, "View transfer details")).toHaveCount(20);
  failPage = false;
  await button(page, "Retry loading more transfers").click();
  await expect(button(page, "Load more transfers")).toHaveCount(0);
  await expect(button(page, "View transfer details")).toHaveCount(20);
  expect(writes(backend)).toHaveLength(0);
});

test("refreshes the dashboard preview and presents the bank's rejection reason as plain text", async ({
  page,
  backend,
}) => {
  const bank = setup(backend);
  await page.goto("/customer/dashboard");
  await expect(page.getByText("0 pending requests")).toBeVisible();
  await page.evaluate((destination) => {
    history.pushState({}, "", destination);
    window.dispatchEvent(new PopStateEvent("popstate"));
  }, path());
  await button(page, "Check branch transfers").click();
  await select(page);
  await button(page, "Submit transfer request").click();
  await expect(button(page, "Cancel pending transfer")).toBeEnabled();
  await page.getByRole("link", { name: "Home", exact: true }).click();
  await expect(page.getByText("1 pending request")).toBeVisible();
  await expect(
    page.getByText("Awaiting current branch approval"),
  ).toBeVisible();
  bank.stage("REJECTED");
  bank.row.rejectionReason = "<img src=unexpected> Policy fixture";
  await page.goBack();
  await expect(
    region(page).getByRole("heading", { name: "Latest transfer decision" }),
  ).toBeVisible();
  await button(page, "View latest transfer details").click();
  const dialog = page.getByRole("dialog", { name: "Transfer details" });
  await expect(
    dialog.getByText("<img src=unexpected> Policy fixture", { exact: true }),
  ).toBeVisible();
  await expect(dialog.locator("img")).toHaveCount(0);
  expect(writes(backend)).toHaveLength(1);
});

test("distinguishes no other branch from search misses and clears a hidden selection", async ({
  page,
  backend,
}) => {
  const bank = setup(backend);
  bank.branches = { items: [openingBranches[0]] };
  await open(page);
  await button(page, "Request branch transfer").click();
  await expect(
    region(page).getByText("No other active branch is available."),
  ).toBeVisible();
  bank.branches = { items: openingBranches };
  await button(page, "Cancel selection").click();
  await button(page, "Request branch transfer").click();
  const destination = region(page).getByRole("radio", {
    name: /Sample East Branch/,
  });
  await destination.check();
  const search = region(page).getByRole("searchbox", {
    name: "Search branches",
  });
  await search.fill("unknown branch");
  await expect(
    region(page).getByText("No branches match this search."),
  ).toBeVisible();
  await expect(region(page).getByText(/Selection cleared/)).toBeVisible();
  await button(page, "Clear search").click();
  await expect(destination).not.toBeChecked();
  await search.fill("Fixture Lane");
  await destination.check();
  const reason = region(page).getByLabel("Reason (optional)");
  await reason.fill("first line\nsecond line");
  await button(page, "Review transfer").click();
  await expect(reason).toBeFocused();
  await expect(reason).toHaveAttribute("aria-invalid", "true");
  await reason.fill("Move to Test District");
  await button(page, "Review transfer").click();
  await button(page, "Cancel review").click();
  await expect(
    region(page).getByRole("heading", { name: "Branch transfer", exact: true }),
  ).toBeFocused();
  expect(writes(backend)).toHaveLength(0);
});

test("keeps a lost cancellation visible when the bank retains Cancelled and forbids a second automatic DELETE", async ({
  page,
  backend,
}) => {
  const bank = setup(backend);
  bank.make();
  backend.deletes.set(exact, (route) => {
    bank.stage("CANCELLED");
    return route.abort("failed");
  });
  await open(page);
  const dialog = await cancelDialog(page);
  await dialog.getByRole("button", { name: "Cancel transfer request" }).click();
  const outcome = region(page).getByRole("region", {
    name: "Last transfer action",
  });
  await expect(
    outcome.getByText("The response to this action was unconfirmed."),
  ).toBeVisible();
  await expect(
    outcome.getByText("The bank shows Cancelled for this request."),
  ).toBeVisible();
  await button(page, "Hide branch transfers").click();
  await expect(
    outcome.getByText("The bank shows Cancelled for this request."),
  ).toBeVisible();
  await outcome.getByRole("button", { name: "Check again" }).click();
  await expect(
    outcome.getByText("The bank shows Cancelled for this request."),
  ).toBeVisible();
  expect(writes(backend).map(({ method }) => method)).toEqual(["DELETE"]);
});

test("preserves account routing without a branch UUID and keeps closure usable", async ({
  page,
  backend,
}) => {
  const bank = setup(backend);
  bank.account = {
    ...bank.account,
    balance: "0.00",
    branch: { ...bank.account.branch, branchId: undefined },
  };
  backend.handlers.set(transfersApiPath, (route) =>
    bank.reject(route, 503, "SERVICE_UNAVAILABLE"),
  );
  await open(page);
  await expect(
    region(page).getByText(
      "Current branch details could not be verified for a transfer.",
    ),
  ).toBeVisible();
  await expect(page.getByText("APEX0000001", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Request account closure" }),
  ).toBeEnabled();
  await expect(button(page, "Request branch transfer")).toHaveCount(0);
  expect(writes(backend)).toHaveLength(0);
});
