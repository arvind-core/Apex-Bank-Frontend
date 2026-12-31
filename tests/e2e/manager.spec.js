import { expect } from "@playwright/test";
import { managerSections } from "../../src/shared/navigation/manager-paths";
import {
  loanReview,
  loanDisbursed,
  loanOffer,
  cardApplication,
  creditLimit,
  debitLimit,
  limitApproval,
  fundingRequest,
  fundingApproved,
  notice,
} from "../manager-products";
import { applicationId } from "../loan-data";
import {
  accessibility,
  employeeRefresh,
  sessionToken,
  test,
  theme,
  verified,
} from "./bank-fixture";
import {
  accountRef,
  activeAccount,
  activity,
  assignedPath,
  branches,
  closureRef,
  closureRequest,
  counts,
  customerRef,
  customerRow,
  employeeRef,
  moneyPosition,
  movement,
  north,
  profileRef,
  profileRequest,
  queueRows,
  records,
  reviewedAt,
  scoped,
  snapshot,
  south,
  transferRef,
  transferRequest,
  ui,
} from "../manager-data";

const headers = { "cache-control": "no-store" };
const reply = (route, json, status = 200) =>
  route.fulfill({ status, headers, json });
const mounted = (backend, branch, section, body) =>
  backend.handlers.set(scoped(branch, section), (route) => reply(route, body));
const assertNarrow = async (page) => {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
};
const setup = (backend, assigned = branches) => {
  verified(backend, "MANAGER", employeeRefresh);
  backend.handlers.set(assignedPath, (route) =>
    reply(route, { branches: assigned }),
  );
};
const review = async (page, decision = "APPROVE", reason) => {
  await page
    .getByRole("combobox", { name: "Decision", exact: true })
    .selectOption(decision);
  if (reason) await page.getByLabel(/reason/).fill(reason);
  await page.getByRole("button", { name: "Review decision" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
};

test("selects and reloads a branch, opens the queue and filters committed financial movements", async ({
  page,
  backend,
  isMobile,
}) => {
  setup(backend);
  const later = {
    ...movement,
    transactionReference: "APEX-003-TEST",
    amount: 0.01,
    previousPosition: 150.25,
    resultingPosition: 150.26,
  };
  backend.handlers.set(scoped(north, "dashboard"), (route) =>
    route.fulfill({
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify(snapshot()).replace(
        "419080001.23",
        "9007199254740993.01",
      ),
    }),
  );
  mounted(backend, south, "dashboard", snapshot(south));
  mounted(backend, north, "financial-position", moneyPosition());
  backend.handlers.set(scoped(north, "financial-movements"), (route) => {
    const params = new URL(route.request().url()).searchParams;
    const index = Number(params.get("page"));
    const rows =
      params.has("from") || index > 0
        ? [later]
        : Array.from({ length: 20 }, (_, row) => ({
            ...movement,
            transactionReference: "APEX-MOVEMENT-" + (row + 1),
          }));
    return reply(route, records(rows, index, 20, params.has("from") ? 1 : 21));
  });
  const allCounts = { ...counts, LOAN_APPLICATION: 1 };
  const loan = {
    ...queueRows()[0],
    type: "LOAN_APPLICATION",
    status: "PENDING_REVIEW",
    detailPath: scoped(north, "loan-applications/" + closureRef),
  };
  backend.handlers.set(scoped(north, "work-queue"), (route) => {
    const filter = new URL(route.request().url()).searchParams.get("type");
    const rows = filter
      ? [loan]
      : [queueRows()[0], queueRows()[1], loan, queueRows()[2]];
    return reply(route, {
      ...records(rows),
      totalPending: 4,
      countsByType: allCounts,
    });
  });
  await page.goto("/manager/dashboard");
  await expect(
    page.getByRole("heading", { name: "Select a branch" }),
  ).toBeVisible();
  await page
    .getByRole("combobox", { name: "Branch", exact: true })
    .selectOption(north);
  await expect(page.getByRole("heading", { name: "Test North" })).toBeVisible();
  await expect(page.getByText("₹9,00,71,99,25,47,40,993.01")).toBeVisible();
  await expect(page.getByText("₹150.25").first()).toBeVisible();
  await accessibility(page);
  await theme(page, "Light");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await accessibility(page);
  await assertNarrow(page);
  if (isMobile) {
    const drawer = page.getByRole("button", { name: "Workspace navigation" });
    await drawer.click();
    await expect(
      page.getByRole("navigation", { name: "Drawer navigation" }),
    ).toBeVisible();
  }
  const nav = page.getByRole("navigation", {
    name: isMobile ? "Drawer navigation" : "Workspace navigation",
  });
  for (const [section, name] of Object.entries(managerSections)) {
    const item = nav.getByRole("link", { name, exact: true });
    await expect(item).toBeVisible();
    await expect(item).toHaveAttribute("href", ui(north, section));
  }
  if (isMobile) {
    const drawer = page.getByRole("button", { name: "Workspace navigation" });
    await page.keyboard.press("Escape");
    await expect(drawer).toBeFocused();
  }
  await page.getByRole("link", { name: "View work queue" }).click();
  await page
    .getByRole("combobox", { name: "Request type" })
    .selectOption("LOAN_APPLICATION");
  await expect(
    page.getByText("4 pending across the branch · 1 in this view"),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Review loan application" }),
  ).toHaveAttribute("href", ui(north, "loan-applications/" + closureRef));
  await page.goto(ui(north, "financial-movements"));
  await expect(page.getByText("Page 1 · 21 records")).toBeVisible();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByText("Page 2 · 21 records")).toBeVisible();
  await expect(page.getByText("APEX-003-TEST")).toBeVisible();

  await page.getByLabel("From (IST)").fill("2025-12-23");
  await page.getByLabel("Through (IST)").fill("2025-12-23");
  await page
    .getByRole("combobox", { name: "Movement type" })
    .selectOption("ACCOUNT_INITIAL_FUNDING");
  await page
    .getByRole("combobox", { name: "Order" })
    .selectOption("transactionAt,asc");
  await page.getByRole("button", { name: "Apply filters" }).click();
  await expect(page.getByText("APEX-003-TEST")).toBeVisible();
  await expect
    .poll(
      () =>
        backend.calls.find(({ search }) => search.includes("from=2025-12-23"))
          ?.search,
    )
    .toContain("until=2025-12-23");
  await assertNarrow(page);
  await page
    .getByRole("combobox", { name: "Branch", exact: true })
    .selectOption(south);
  await expect(page.getByRole("heading", { name: "Test South" })).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole("combobox", { name: "Branch", exact: true }),
  ).toHaveValue(south);
  await expect(page.getByRole("heading", { name: "Test South" })).toBeVisible();
  const scopedCalls = backend.calls.filter(({ path }) =>
    path.startsWith(assignedPath),
  );
  expect(
    scopedCalls.every(
      ({ headers: h }) =>
        h.authorization === "Bearer test-bearer-1" && !h["x-apexbank-session"],
    ),
  ).toBe(true);
});

test("searches local customers, suspends and reactivates an account and shows distinct posted effects", async ({
  page,
  backend,
}) => {
  setup(backend, [branches[0]]);
  let account = activeAccount;
  backend.handlers.set(scoped(north, "customers"), (route) => {
    const q = new URL(route.request().url()).searchParams.get("q");
    return reply(route, records(q === "%_!" ? [] : [customerRow]));
  });
  const customer = "customers/" + customerRef;
  backend.handlers.set(scoped(north, customer), (route) =>
    reply(route, {
      customer: {
        ...customerRow,
        activeAccountCount: account.status === "ACTIVE" ? 1 : 0,
      },
      accounts: [account],
      pendingRequests: [],
    }),
  );
  backend.handlers.set(scoped(north, customer + "/accounts"), (route) =>
    reply(route, { accounts: [account] }),
  );
  const suspendPath = scoped(north, "accounts/" + accountRef + "/suspension");
  backend.handlers.set(suspendPath, (route) => {
    expect(route.request().postDataJSON()).toEqual({
      duration: { value: 3, unit: "HOURS" },
      reason: "Operational review",
    });
    account = { ...activeAccount, status: "SUSPENDED" };
    return reply(route, {
      accountId: accountRef,
      status: account.status,
      suspendedUntil: new Date(Date.now() + 3 * 3600000).toISOString(),
    });
  });
  const reactivatePath = scoped(
    north,
    "accounts/" + accountRef + "/reactivation",
  );
  backend.handlers.set(reactivatePath, (route) => {
    expect(route.request().postData()).toBeNull();
    account = activeAccount;
    return reply(route, {
      accountId: accountRef,
      status: account.status,
      suspendedUntil: null,
    });
  });
  mounted(
    backend,
    north,
    "customer-activity",
    records([
      { ...activity, activityId: accountRef, direction: "DEBIT" },
      activity,
    ]),
  );
  await page.goto(ui(north, "customers"));
  const search = page.getByLabel("Display name or exact User ID");
  await search.fill(" %_! ");
  await page.getByRole("button", { name: "Search" }).click();
  await expect(
    page.getByRole("heading", { name: "No customers matched your search" }),
  ).toBeVisible();
  await search.fill("TEST_100");
  await page.getByRole("button", { name: "Search" }).click();
  await page.getByRole("link", { name: "Test Customer" }).click();
  await expect(page.getByText("Savings · ****7311")).toBeVisible();
  await page.getByLabel("Duration").fill("1.5");
  await page.getByLabel("Suspension reason").fill("Operational review");
  await page.getByRole("button", { name: "Review suspension" }).click();
  await expect(page.getByRole("alert")).toContainText("whole duration");
  await page.getByLabel("Duration").fill("3");
  const start = page.getByRole("button", { name: "Review suspension" });
  await start.click();
  await expect(page.getByRole("dialog")).toContainText("3 hours");
  await page.keyboard.press("Escape");
  await expect(start).toBeFocused();
  await start.click();
  expect(backend.calls.filter(({ path }) => path === suspendPath)).toHaveLength(
    0,
  );
  await page.getByRole("button", { name: "Confirm action" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Bank response confirmed" }),
  ).toBeVisible();
  await expect(page.getByText("Account state: Suspended")).toBeVisible();
  await page.getByRole("button", { name: "Review reactivation" }).click();
  await page.getByRole("button", { name: "Confirm action" }).click();
  await expect(page.getByText("Account state: Active")).toBeVisible();
  await page.getByRole("link", { name: "View account activity" }).click();
  await expect(page.getByText("APEX-002-TEST")).toHaveCount(2);
  await expect(page.getByLabel("Account reference")).toHaveValue(accountRef);
  await expect(page.getByText("₹20.25")).toHaveCount(2);
  await assertNarrow(page);
  const writes = backend.calls.filter(({ path }) =>
    [suspendPath, reactivatePath].includes(path),
  );
  expect(writes).toHaveLength(2);
  expect(
    writes.every(({ headers: h }) =>
      /^[a-f0-9-]{36}$/.test(h["idempotency-key"]),
    ),
  ).toBe(true);
});

test("rejects a profile proposal and recovers a lost reply with the original key", async ({
  page,
  backend,
}) => {
  setup(backend);
  let row = profileRequest;
  const section = "profile-change-requests";
  const detail = section + "/" + profileRef;
  const decision = scoped(north, detail + "/approval");
  const summary = Object.fromEntries(
    [
      "requestId",
      "customerId",
      "requestType",
      "status",
      "createdAt",
      "validTill",
    ].map((key) => [key, profileRequest[key]]),
  );
  backend.handlers.set(scoped(north, section), (route) =>
    reply(route, records([{ ...summary, status: row.status }])),
  );
  backend.handlers.set(scoped(north, detail), (route) => reply(route, row));
  backend.handlers.set(decision, (route) => {
    const body = route.request().postDataJSON();
    expect(body).toEqual({
      decision: "REJECT",
      reason: "Additional proof needed",
    });
    if (row.status === "PENDING") {
      row = {
        ...row,
        status: "REJECTED",
        decidedAt: reviewedAt,
        decisionReason: body.reason,
      };
      return reply(route, { code: "SERVICE_UNAVAILABLE" }, 503);
    }
    return reply(route, row);
  });
  await page.goto(ui(north, section));
  await page.getByRole("link", { name: profileRef }).click();
  await expect(page.getByText("Proposed Customer")).toBeVisible();
  await review(page, "REJECT", "Additional proof needed");
  await expect(page.getByRole("dialog")).toContainText("10 Synthetic Street");
  await page.getByRole("button", { name: "Confirm action" }).click();
  await expect(
    page.getByRole("heading", {
      name: "The bank response could not be confirmed",
    }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Check and recover original response" })
    .click();
  await expect(
    page.getByRole("heading", { name: "Bank response confirmed" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Rejected", exact: true }),
  ).toBeVisible();
  const writes = backend.calls.filter(({ path }) => path === decision);
  expect(writes).toHaveLength(2);
  expect(writes[0].headers["idempotency-key"]).toBe(
    writes[1].headers["idempotency-key"],
  );
  await assertNarrow(page);
});

test("approves closure cooling and preserves its receipt during a failed refresh", async ({
  page,
  backend,
}) => {
  setup(backend);
  const section = "account-closure-requests";
  const detail = section + "/" + closureRef;
  let confirmed = false;
  mounted(backend, north, section, records([closureRequest]));
  backend.handlers.set(scoped(north, detail), (route) =>
    confirmed
      ? reply(route, { code: "SERVICE_UNAVAILABLE" }, 503)
      : reply(route, closureRequest),
  );
  backend.handlers.set(scoped(north, detail + "/decision"), (route) => {
    expect(route.request().postDataJSON()).toEqual({ decision: "APPROVE" });
    confirmed = true;
    return reply(route, {
      ...closureRequest,
      status: "APPROVED",
      reviewedAt,
      reviewedBy: employeeRef,
    });
  });
  await page.goto(ui(north, section));
  await page.getByRole("link", { name: closureRef }).click();
  await review(page);
  await expect(page.getByRole("dialog")).toContainText(
    "Approval starts closure cooling",
  );
  await page.getByRole("button", { name: "Confirm action" }).click();
  await expect(
    page.getByText(
      "The bank approved the request and started closure cooling.",
    ),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Could not load branch records" }),
  ).toBeVisible();
  await assertNarrow(page);
});

test("routes source transfer approval, handles shared Manager conflict and renders a scheduled destination receipt", async ({
  page,
  backend,
}) => {
  setup(backend);
  const section = "branch-transfer-requests";
  const detail = section + "/" + transferRef;
  let row = transferRequest;
  let shared = true;
  for (const [branchId, pending] of [
    [north, "PENDING_CURRENT_BRANCH_APPROVAL"],
    [south, "PENDING_DESTINATION_BRANCH_APPROVAL"],
  ]) {
    backend.handlers.set(scoped(branchId, section), (route) =>
      reply(route, records(row.status === pending ? [row] : [])),
    );
    backend.handlers.set(scoped(branchId, detail), (route) =>
      row.status === pending
        ? reply(route, row)
        : reply(route, { code: "BRANCH_TRANSFER_NOT_FOUND" }, 404),
    );
    backend.handlers.set(scoped(branchId, detail + "/decision"), (route) => {
      expect(route.request().postDataJSON()).toEqual({ decision: "APPROVE" });
      if (branchId === south && shared)
        return reply(route, { code: "BRANCH_TRANSFER_SHARED_MANAGER" }, 409);
      row =
        branchId === north
          ? {
              ...row,
              status: "PENDING_DESTINATION_BRANCH_APPROVAL",
              sourceApprovedAt: reviewedAt,
            }
          : {
              ...row,
              status: "SCHEDULED",
              destinationApprovedAt: "2025-12-24T11:30:00Z",
              scheduledAt: "2025-12-24T20:30:00Z",
              cancellationAllowed: false,
            };
      return reply(route, row);
    });
  }
  await page.goto(ui(north, section));
  await page.getByRole("link", { name: transferRef }).click();
  await review(page);
  await expect(page.getByRole("dialog")).toContainText(
    "sends this request to the destination branch",
  );
  await page.getByRole("button", { name: "Confirm action" }).click();
  await expect(
    page.getByRole("heading", { name: "Bank response confirmed" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Record unavailable" }),
  ).toBeVisible();
  await page.goto(ui(south, detail));
  await expect(
    page.getByRole("heading", { name: "Destination branch review" }),
  ).toBeVisible();
  await review(page);
  await page.getByRole("button", { name: "Confirm action" }).click();
  await expect(page.getByRole("alert")).toContainText(
    "Destination approval requires a different Manager",
  );
  shared = false;
  await review(page);
  await page.getByRole("button", { name: "Confirm action" }).click();
  await expect(
    page.getByText("Migration is scheduled for the time shown."),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Completed" })).toHaveCount(0);
  await assertNarrow(page);
});

test("removes review controls when branch assignment is lost during confirmation", async ({
  page,
  backend,
}) => {
  setup(backend);
  const detail = "account-closure-requests/" + closureRef;
  mounted(backend, north, detail, closureRequest);
  mounted(backend, south, "dashboard", snapshot(south));
  await page.goto(ui(north, detail));
  await review(page, "REJECT");
  backend.handlers.set(assignedPath, (route) =>
    reply(route, { branches: [branches[1]] }),
  );
  await page.getByRole("button", { name: "Confirm action" }).click();
  await expect(
    page.getByRole("heading", { name: "Branch access denied" }),
  ).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText("No longer needed")).toHaveCount(0);
  expect(
    backend.calls.filter(
      ({ method, path }) => method === "POST" && path.startsWith(assignedPath),
    ),
  ).toHaveLength(0);
  await page
    .getByRole("combobox", { name: "Branch", exact: true })
    .selectOption(south);
  await expect(page.getByRole("heading", { name: "Test South" })).toBeVisible();
});

test("a Manager branch stays idle on restore and rechecks assignment after a denied deliberate read", async ({
  page,
  backend,
}) => {
  setup(backend);
  const dashboard = scoped(north, "dashboard");
  mounted(backend, north, "dashboard", snapshot(north));
  await page.clock.install();
  await page.goto(ui(north, "dashboard"));
  const refresh = page.getByRole("button", {
    name: "Refresh dashboard",
    exact: true,
  });
  await expect(refresh).toBeEnabled();
  await expect(
    page.getByRole("button", { name: "Notifications, 0 unread" }),
  ).toBeVisible();
  const count = (path) =>
    backend.calls.filter((call) => call.path === path).length;
  const initial = backend.calls.length;
  backend.handlers.set(assignedPath, (route) =>
    reply(route, { branches: [branches[1]] }),
  );
  backend.handlers.set(dashboard, (route) =>
    reply(route, { code: "ACCESS_DENIED" }, 403),
  );
  await page.evaluate(() => {
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(
      new PageTransitionEvent("pageshow", { persisted: true }),
    );
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.context().setOffline(true);
  await page.context().setOffline(false);
  await page.clock.runFor(1000);
  expect(backend.calls).toHaveLength(initial);
  await refresh.click();
  await expect(
    page.getByRole("heading", { name: "Branch access denied" }),
  ).toBeVisible();
  await expect.poll(() => count(assignedPath)).toBe(2);
  expect(count(dashboard)).toBe(2);
  await expect(refresh).toHaveCount(0);
});

test("keeps a closure decision locked across a branch switch and recovers its exact request by keyboard", async ({
  page,
  backend,
}) => {
  setup(backend);
  const detail = "account-closure-requests/" + closureRef;
  const decision = scoped(north, detail + "/decision");
  const receipt = {
    ...closureRequest,
    status: "APPROVED",
    reviewedAt,
    reviewedBy: employeeRef,
  };
  let writes = 0;
  mounted(backend, north, detail, closureRequest);
  mounted(backend, south, "dashboard", snapshot(south));
  backend.handlers.set(decision, (route) =>
    ++writes === 1
      ? reply(route, { code: "SERVICE_UNAVAILABLE" }, 503)
      : reply(route, receipt),
  );

  await page.goto(ui(north, detail));
  await review(page);
  await page.getByRole("button", { name: "Confirm action" }).click();
  const unconfirmed = page.getByRole("heading", {
    name: "The bank response could not be confirmed",
  });
  const recover = page.getByRole("button", {
    name: "Check and recover original response",
  });
  await expect(unconfirmed).toBeVisible();
  await page
    .getByRole("combobox", { name: "Branch", exact: true })
    .selectOption(south);
  await expect(page.getByRole("heading", { name: "Test South" })).toBeVisible();
  await expect(unconfirmed).toHaveCount(0);
  await page.goBack();
  await expect(unconfirmed).toBeVisible();
  await page.getByRole("button", { name: "Profile", exact: true }).click();
  await page.getByRole("menuitem", { name: "Security", exact: true }).click();
  await expect(page).toHaveURL("/manager/security");
  await expect(unconfirmed).toHaveCount(0);
  await page.goBack();
  await expect(unconfirmed).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Review decision" }),
  ).toHaveCount(0);
  expect(writes).toBe(1);
  await assertNarrow(page);
  await accessibility(page);

  await recover.focus();
  await expect(recover).toBeFocused();
  await page.keyboard.press("Enter");
  const confirmed = page.getByRole("heading", {
    name: "Bank response confirmed",
  });
  await expect(confirmed).toBeVisible();
  await expect(confirmed).toBeFocused();
  await expect(
    page.getByRole("heading", { name: "Pending", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Review decision" }),
  ).toHaveCount(0);
  const calls = backend.calls.filter(({ path }) => path === decision);
  expect(calls).toHaveLength(2);
  expect(
    calls.map(({ method, body, headers }) => [
      method,
      body,
      headers["idempotency-key"],
    ]),
  ).toEqual([
    [
      "POST",
      '{"decision":"APPROVE"}',
      expect.stringMatching(/^[a-f0-9-]{36}$/),
    ],
    ["POST", '{"decision":"APPROVE"}', calls[0].headers["idempotency-key"]],
  ]);
});

test("recovers a source transfer on its original branch after the detail moves and returns 404", async ({
  page,
  backend,
}) => {
  setup(backend);
  const section = "branch-transfer-requests";
  const detail = section + "/" + transferRef;
  const decision = scoped(north, detail + "/decision");
  let advanced = false;
  const destination = {
    ...transferRequest,
    status: "PENDING_DESTINATION_BRANCH_APPROVAL",
    sourceApprovedAt: reviewedAt,
  };
  backend.handlers.set(scoped(north, detail), (route) =>
    advanced
      ? reply(route, { code: "BRANCH_TRANSFER_NOT_FOUND" }, 404)
      : reply(route, transferRequest),
  );
  mounted(backend, south, "dashboard", snapshot(south));
  mounted(backend, south, detail, destination);
  backend.handlers.set(decision, (route) => {
    if (advanced) return reply(route, destination);
    advanced = true;
    return reply(route, {}, 503);
  });

  await page.goto(ui(north, detail));
  await review(page);
  await page.getByRole("button", { name: "Confirm action" }).click();
  const recover = page.getByRole("button", {
    name: "Check and recover original response",
  });
  await expect(recover).toBeVisible();
  await page
    .getByRole("combobox", { name: "Branch", exact: true })
    .selectOption(south);
  await page.getByRole("link", { name: "Review branch transfer" }).click();
  await expect(
    page.getByRole("heading", { name: "Destination branch review" }),
  ).toBeVisible();
  await expect(recover).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Review decision" }),
  ).toBeVisible();
  await page.goBack();
  await page.goBack();
  await expect(
    page.getByRole("heading", { name: "Record unavailable" }),
  ).toBeVisible();
  await expect(page.getByText(transferRequest.reason)).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Review decision" }),
  ).toHaveCount(0);
  await expect(recover).toBeVisible();
  await assertNarrow(page);
  await recover.click();
  await expect(
    page.getByRole("heading", { name: "Bank response confirmed" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Record unavailable" }),
  ).toBeVisible();
  const calls = backend.calls.filter(
    ({ method, path }) => method === "POST" && path.startsWith(assignedPath),
  );
  expect(calls).toHaveLength(2);
  expect(
    calls.map(({ path, body, headers }) => [
      path,
      body,
      headers["idempotency-key"],
    ]),
  ).toEqual([
    [
      decision,
      '{"decision":"APPROVE"}',
      expect.stringMatching(/^[a-f0-9-]{36}$/),
    ],
    [decision, '{"decision":"APPROVE"}', calls[0].headers["idempotency-key"]],
  ]);
});

test("shows generic account recovery when the bank temporarily hides the account", async ({
  page,
  backend,
}) => {
  setup(backend);
  const detail = "customers/" + customerRef;
  const suspension = scoped(north, "accounts/" + accountRef + "/suspension");
  let available = true;
  let account = activeAccount;
  let posts = 0;
  mounted(backend, north, detail, {
    customer: customerRow,
    accounts: [activeAccount],
    pendingRequests: [],
  });
  mounted(backend, south, "dashboard", snapshot(south));
  backend.handlers.set(scoped(north, detail + "/accounts"), (route) =>
    available
      ? reply(route, { accounts: [account] })
      : reply(route, { code: "CUSTOMER_NOT_FOUND" }, 404),
  );
  backend.handlers.set(suspension, (route) => {
    if (++posts === 1) {
      available = false;
      account = { ...activeAccount, status: "SUSPENDED" };
      return reply(route, {}, 503);
    }
    return reply(route, {
      accountId: accountRef,
      status: "SUSPENDED",
      suspendedUntil: new Date(Date.now() + 3 * 3600000).toISOString(),
    });
  });
  await page.goto(ui(north, detail));
  await page.getByLabel("Duration").fill("3");
  await page
    .getByLabel("Suspension reason")
    .fill("Reviewed by bank operations");
  await page.getByRole("button", { name: "Review suspension" }).click();
  await page.getByRole("button", { name: "Confirm action" }).click();
  const recovery = page.getByRole("button", {
    name: "Check and recover original response",
  });
  await expect(recovery).toBeVisible();
  await page
    .getByRole("combobox", { name: "Branch", exact: true })
    .selectOption(south);
  await expect(page.getByRole("heading", { name: "Test South" })).toBeVisible();
  await page.goBack();
  await expect(
    page.getByRole("heading", { name: "Record unavailable" }),
  ).toBeVisible();
  await expect(page.getByText("****7311", { exact: false })).toHaveCount(0);
  await expect(recovery).toBeVisible();
  await recovery.click();
  await expect(recovery).toBeEnabled();
  expect(posts).toBe(1);
  available = true;
  await recovery.click();
  await expect(
    page.getByRole("heading", { name: "Bank response confirmed" }),
  ).toBeVisible();
  const calls = backend.calls.filter(({ path }) => path === suspension);
  expect(calls).toHaveLength(2);
  expect(calls[1].body).toBe(calls[0].body);
  expect(calls[1].headers["idempotency-key"]).toBe(
    calls[0].headers["idempotency-key"],
  );
  await assertNarrow(page);
});

test("restores same-key closure recovery after a temporary employee session renewal failure", async ({
  page,
  backend,
}) => {
  setup(backend);
  const section = "account-closure-requests";
  const detail = section + "/" + closureRef;
  const decision = scoped(north, detail + "/decision");
  let refreshes = 0;
  let writes = 0;
  let expired = true;
  backend.handlers.set(employeeRefresh, (route) => {
    refreshes += 1;
    return refreshes === 2
      ? route.fulfill({
          status: 503,
          headers: { ...headers, "retry-after": "0" },
          json: { code: "SESSION_UNAVAILABLE" },
        })
      : reply(route, sessionToken(refreshes));
  });
  backend.handlers.set(scoped(north, section), (route) => {
    if (!expired) return reply(route, records([closureRequest]));
    expired = false;
    return route.fulfill({
      status: 401,
      headers: {
        ...headers,
        "www-authenticate": 'Bearer error="invalid_token"',
      },
      json: { code: "AUTHENTICATION_REQUIRED" },
    });
  });
  mounted(backend, north, detail, closureRequest);
  backend.handlers.set(decision, (route) =>
    ++writes === 1
      ? reply(route, { code: "SERVICE_UNAVAILABLE" }, 503)
      : reply(route, {
          ...closureRequest,
          status: "APPROVED",
          reviewedAt,
          reviewedBy: employeeRef,
        }),
  );

  await page.goto(ui(north, detail));
  await review(page);
  await page.getByRole("button", { name: "Confirm action" }).click();
  const recovery = page.getByRole("button", {
    name: "Check and recover original response",
  });
  await expect(recovery).toBeVisible();
  await page.getByRole("link", { name: "Back to request list" }).click();
  await expect(
    page.getByRole("heading", { name: "Session unavailable" }),
  ).toBeVisible();
  await expect(recovery).toHaveCount(0);
  await expect(page.getByText(closureRequest.reason)).toHaveCount(0);
  await page.getByRole("button", { name: "Try again" }).click();
  await page.getByRole("link", { name: closureRef }).click();
  await expect(recovery).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Review decision" }),
  ).toHaveCount(0);
  expect(writes).toBe(1);
  await recovery.click();
  await expect(
    page.getByRole("heading", { name: "Bank response confirmed" }),
  ).toBeVisible();
  const operations = backend.calls.filter(({ path }) => path === decision);
  expect(
    operations.map(({ method, body, headers }) => [
      method,
      body,
      headers["idempotency-key"],
      headers.authorization,
    ]),
  ).toEqual([
    [
      "POST",
      '{"decision":"APPROVE"}',
      expect.stringMatching(/^[a-f0-9-]{36}$/),
      "Bearer test-bearer-1",
    ],
    [
      "POST",
      '{"decision":"APPROVE"}',
      operations[0].headers["idempotency-key"],
      "Bearer test-bearer-3",
    ],
  ]);
  expect(refreshes).toBe(3);
  await assertNarrow(page);
});

for (const [section, id, initial, final, decision, amount] of [
  ["loan-applications", applicationId, loanReview(), loanDisbursed, "APPROVE"],
  [
    "loan-applications",
    applicationId,
    loanReview(),
    loanOffer,
    "APPROVE_WITH_DIFFERENT_AMOUNT",
    "600.00",
  ],
  [
    "credit-card-applications",
    profileRef,
    cardApplication,
    {
      ...cardApplication,
      reviewedAt,
      status: "REJECTED",
      reviewReason: "Eligibility",
    },
    "REJECT",
  ],
  [
    "debit-card-limit-requests",
    closureRef,
    debitLimit,
    {
      ...debitLimit,
      ...limitApproval,
      reviewedBy: employeeRef,
      reviewedBranchId: north,
    },
    "APPROVE",
    "7000.01",
  ],
  [
    "card-limit-requests",
    closureRef,
    creditLimit,
    { ...creditLimit, ...limitApproval },
    "APPROVE",
    "7000.01",
  ],
]) {
  test(
    "reviews " + section + " with " + decision,
    async ({ page, backend }) => {
      setup(backend);
      const detail = section + "/" + id;
      let row = initial;
      const loan = section === "loan-applications";
      backend.handlers.set(scoped(north, section), (route) =>
        reply(
          route,
          loan
            ? { content: [initial], page: 0, pageSize: 20, hasNext: false }
            : records([initial]),
        ),
      );
      backend.handlers.set(scoped(north, detail), (route) => reply(route, row));
      backend.handlers.set(scoped(north, detail + "/decision"), (route) => {
        row = final;
        return reply(route, final);
      });
      await page.goto(ui(north, section));
      await page.getByLabel("Customer reference").fill(customerRef);
      await page.getByLabel("Created from (IST)").fill("2023-12-01T09:00");
      await page.getByRole("button", { name: "Apply filters" }).click();
      await page.getByRole("link", { name: /View details/ }).click();
      await expect(page).toHaveURL(ui(north, detail));
      await page
        .getByRole("combobox", { name: "Decision", exact: true })
        .selectOption(decision);
      if (amount) await page.getByLabel(/\(INR\)/).fill(amount);
      if (decision !== "APPROVE" || amount)
        await page
          .getByRole("textbox", { name: /Reason/ })
          .fill(
            loan ? "Lower limit" : amount ? "Within policy" : "Eligibility",
          );
      const reviewButton = page.getByRole("button", {
        name: "Review decision",
      });
      await reviewButton.click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(reviewButton).toBeFocused();
      await reviewButton.click();
      await page.getByRole("button", { name: "Confirm action" }).click();
      await expect(page.getByText("Bank response confirmed")).toBeVisible();
      await expect(
        page.getByRole("heading", { name: "Decision history" }),
      ).toBeVisible();
      const calls = backend.calls.filter(
        (call) => call.path === scoped(north, detail + "/decision"),
      );
      expect(calls).toHaveLength(1);
      expect(calls[0].headers["idempotency-key"]).toMatch(/^[0-9a-f-]{36}$/);
      if (amount)
        expect(calls[0].body).toContain(
          (loan ? '"approvedAmount":' : '"approvedLimit":') + amount,
        );
      expect(
        backend.calls.some(
          (call) =>
            call.path === scoped(north, section) &&
            new URLSearchParams(call.search).get("from") ===
              "2023-12-01T09:00:00+05:30",
        ),
      ).toBe(true);
      await assertNarrow(page);
    },
  );
}
test("recovers funding creation with the original key and opens the approved amount", async ({
  page,
  backend,
  isMobile,
}) => {
  setup(backend);
  const section = "funding-requests";
  const path = scoped(north, section);
  let row;
  let first = true;
  mounted(backend, north, "financial-position", moneyPosition());
  backend.handlers.set(path, (route) => {
    if (route.request().method() === "POST") {
      row = fundingRequest;
      if (first) {
        first = false;
        return reply(route, {}, 503);
      }
      return reply(route, fundingRequest, 201);
    }
    const params = new URL(route.request().url()).searchParams;
    const items =
      row && (!params.has("status") || params.get("status") === row.status)
        ? [row]
        : [];
    return reply(
      route,
      records(items, 0, Number(params.get("pageSize") ?? 20)),
    );
  });
  backend.handlers.set(path + "/" + transferRef, (route) => reply(route, row));
  mounted(backend, north, "financial-movements", records([]));
  await page.goto(ui(north, "financial-movements"));
  if (isMobile)
    await page.getByRole("button", { name: "Workspace navigation" }).click();
  await page
    .getByRole("link", { name: "Funding requests", exact: true })
    .click();
  await page.getByLabel("Requested amount (INR)").fill("100000.01");
  await page.getByLabel("Reason (optional)").fill("  Lending  ");
  await page.getByRole("button", { name: "Review funding request" }).click();
  await page.getByRole("button", { name: "Confirm action" }).click();
  await expect(
    page.getByText("The bank response could not be confirmed"),
  ).toBeVisible();
  await page.getByRole("button", { name: "Refresh records" }).click();
  await expect(page.getByRole("link", { name: /View request/ })).toBeVisible();
  await page
    .getByRole("button", { name: "Check and recover original response" })
    .click();
  await expect(page.getByText("Bank response confirmed")).toBeVisible();
  const writes = backend.calls.filter(
    (call) => call.path === path && call.method === "POST",
  );
  expect(writes).toHaveLength(2);
  expect(writes[0].body).toBe(
    '{"requestedAmount":100000.01,"reason":"Lending"}',
  );
  expect(writes[1].body).toBe(writes[0].body);
  expect(writes[1].headers["idempotency-key"]).toBe(
    writes[0].headers["idempotency-key"],
  );
  row = fundingApproved;
  await page.getByRole("link", { name: "View current request" }).click();
  await expect(page.getByText("₹1,50,000.00")).toBeVisible();
  await expect(page.getByText("₹1,00,000.01")).toBeVisible();
  await assertNarrow(page);
});

test("Manager notification expiry hides the record until an explicit inbox refresh", async ({
  page,
  backend,
}) => {
  setup(backend, []);
  const now = Math.floor(Date.now() / 1000) * 1000;
  await page.clock.install({ time: now });
  const path = "/api/v1/notifications";
  const row = {
    ...notice,
    createdAt: new Date(now - 60_000).toISOString(),
    validUntil: new Date(now + 10_000).toISOString(),
  };
  let inbox = [row];
  backend.handlers.set(path, (route) =>
    route.fulfill({
      headers: { ...headers, date: new Date(now).toUTCString() },
      json: records(inbox),
    }),
  );
  await page.goto("/manager/notifications");
  const record = page.getByRole("link", { name: row.title, exact: true });
  await expect(record).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Notifications, 0 unread" }),
  ).toBeVisible();
  const initial = backend.calls.length;
  inbox = [];
  await page.clock.runFor(11_000);
  await expect(record).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Mark read", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByText(/Refresh notifications to check/)).toBeVisible();
  expect(backend.calls).toHaveLength(initial);
  await page.getByRole("button", { name: "Refresh notifications" }).click();
  await expect(page.getByText("No matching notifications.")).toBeVisible();
  expect(backend.calls.filter((call) => call.path === path)).toHaveLength(2);
});

test("opens a global Manager inbox without a branch and marks notifications read", async ({
  page,
  backend,
}) => {
  setup(backend, []);
  const path = "/api/v1/notifications";
  let row = notice;
  backend.handlers.set(path + "/unread-count", (route) =>
    reply(route, { count: row.read ? 0 : 1 }),
  );
  backend.handlers.set(path, (route) =>
    reply(
      route,
      records(
        [row],
        0,
        Number(
          new URL(route.request().url()).searchParams.get("pageSize") ?? 20,
        ),
      ),
    ),
  );
  backend.handlers.set(path + "/" + notice.id, (route) => reply(route, row));
  backend.handlers.set(path + "/" + notice.id + "/read", (route) => {
    row = { ...row, read: true };
    return reply(route, row);
  });
  backend.handlers.set(path + "/read-all", (route) =>
    reply(route, { updatedCount: 0 }),
  );
  await page.goto("/manager/dashboard");
  await page.getByRole("button", { name: "Notifications, 1 unread" }).click();
  await page.getByRole("link", { name: "View all notifications" }).click();
  await page.getByLabel("Priority").selectOption("NORMAL");
  await page.getByLabel("Read status").selectOption("false");
  await page
    .getByLabel("Notification type")
    .selectOption("FUNDING_REQUEST_RESOLVED");
  await page.getByLabel("From (IST)").fill("2025-12-23");
  await page.getByRole("button", { name: "Apply filters" }).click();
  await expect
    .poll(() =>
      backend.calls.some(
        (call) =>
          call.path === path &&
          new URLSearchParams(call.search).get("read") === "false" &&
          new URLSearchParams(call.search).get("from") ===
            "2025-12-22T18:30:00.000Z",
      ),
    )
    .toBe(true);
  await page.getByRole("link", { name: notice.title }).click();
  await expect(page.getByText(notice.message)).toBeVisible();
  await expect(
    page.getByRole("link", { name: "View related records" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Mark read", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Notifications, 0 unread" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Back to notifications" }).click();
  await page.getByRole("button", { name: "Mark all as read" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Mark all as read" })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(
    backend.calls.some(
      (call) => call.path === path + "/read-all" && call.method === "POST",
    ),
  ).toBe(true);
  await assertNarrow(page);
});
