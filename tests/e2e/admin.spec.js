import { expect } from "@playwright/test";
import {
  accessibility,
  api,
  employeeRefresh,
  test,
  verified,
} from "./bank-fixture";
import {
  accepted,
  assignment,
  branch,
  branchIntent,
  branchSummary,
  candidate,
  challenge,
  creation,
  employee,
  initialAllocationWire,
  lead,
  manager,
  managerListRow,
  north,
  note,
  notice,
  operation,
  page as records,
  pending,
  proof,
  provisioned,
  reference,
  south,
  status,
  summary,
  time,
} from "../admin-data";

const branches = "/admin/branches";
const managers = "/admin/managers";
const branchPath = branches + "/" + north;
const personnel = "/admin/employees/new";
const invitations = "/admin/employees/invitations";
const managerPath = managers + "/" + lead;
const step = "/admin/employee-provisioning/step-up";
const decommission = branchPath + "/decommission";
const statusPath = decommission + "/" + operation;
const notifications = "/notifications";
const header = { "cache-control": "no-store" };
const reply = (route, json, status = 200, headers = {}) =>
  route.fulfill({
    status,
    headers: { ...header, ...headers },
    ...(status === 204 ? {} : { json }),
  });
const put = (backend, path, handler) =>
  backend.handlers.set(api + path, handler);
const method = (route) => route.request().method();
const params = (route) => new URL(route.request().url()).searchParams;
const admin = (backend) => verified(backend, "ADMIN", employeeRefresh);
const selected = (page, name) => page.getByRole("radio", { name });
const button = (page, name) => page.getByRole("button", { name, exact: true });
const heading = (page, name) =>
  page.getByRole("heading", { name, exact: true });
const writeCalls = (backend, path) =>
  backend.calls.filter(
    (call) => call.path === api + path && call.method !== "GET",
  );

async function fit(page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
}
function directoryBackend(backend, getNorth = () => branch()) {
  admin(backend);
  put(backend, "/admin/configuration/settings/initialBranchFunding", (route) =>
    route.fulfill({
      headers: { ...header, "content-type": "application/json" },
      body: initialAllocationWire(),
    }),
  );
  put(backend, branches, (route) => {
    const size = Number(params(route).get("pageSize") ?? 20);
    return reply(route, records([getNorth(), branch(south)], 0, size));
  });
  put(backend, branchPath, (route) => reply(route, getNorth()));
  put(backend, branches + "/" + south, (route) => reply(route, branch(south)));
  put(backend, branchPath + "/manager", (route) =>
    reply(route, { currentManager: getNorth().currentManager }),
  );
  put(backend, branches + "/" + south + "/manager", (route) =>
    reply(route, { currentManager: summary() }),
  );
  put(backend, managers, (route) => {
    const size = Number(params(route).get("pageSize") ?? 20);
    return reply(
      route,
      records([managerListRow(), managerListRow(candidate)], 0, size),
    );
  });
  put(backend, managerPath, (route) => reply(route, manager()));
  put(backend, managers + "/" + candidate, (route) =>
    reply(route, manager(candidate)),
  );
}

test("opens personnel and branch assignment history from the Admin workspace", async ({
  page,
  backend,
}) => {
  directoryBackend(backend);
  put(backend, managerPath + "/branches", (route) => {
    const request = route.request();
    expect(request.method()).toBe("GET");
    expect(request.headers().authorization).toBe("Bearer test-bearer-1");
    expect(request.postData()).toBeNull();
    return reply(
      route,
      records([
        {
          assignmentId: assignment,
          branch: branchSummary(),
          status: "ACTIVE",
          assignedAt: time,
          endedAt: null,
        },
      ]),
    );
  });
  await page.goto("/admin/dashboard");
  await page
    .getByRole("link", { name: "Branch directory", exact: true })
    .click();
  await page.getByRole("link", { name: "Personnel", exact: true }).click();
  await expect(page).toHaveURL(managers);
  await page
    .getByRole("table", { name: "Manager directory" })
    .getByRole("link", { name: /Asha Sen/ })
    .click();
  await page.getByRole("link", { name: "Branch assignment history" }).click();
  await expect(page).toHaveURL(managerPath + "/branches");
  const table = page.getByRole("table", { name: "Assignment history" });
  await expect(table).toContainText("Central Branch");
  await page.reload();
  await expect(table).toContainText(assignment);
  await page.goBack();
  await expect(heading(page, "Asha Sen")).toBeVisible();
});

test("lists and creates funded branches with exact amounts and an authorized Manager", async ({
  page,
  backend,
}) => {
  directoryBackend(backend);
  put(backend, branches, (route) => {
    if (method(route) === "POST") {
      expect(route.request().postDataJSON()).toEqual(branchIntent);
      return route.fulfill({
        status: 201,
        headers: { ...header, "content-type": "application/json" },
        body: JSON.stringify(creation).replace(
          "2500",
          "9.00719925474099301e15",
        ),
      });
    }
    const filters = params(route);
    const items =
      filters.get("status") === "CLOSED"
        ? [branch(north, { status: "CLOSED", currentManager: null })]
        : [branch(), branch(south)];
    return reply(route, records(items));
  });
  put(backend, branches + "/" + creation.branchId, (route) =>
    reply(
      route,
      branch(creation.branchId, {
        name: "East Branch today",
        branchCode: creation.branchCode,
        ifsc: creation.ifsc,
      }),
    ),
  );
  put(backend, branches + "/" + creation.branchId + "/manager", (route) =>
    reply(route, { currentManager: summary() }),
  );
  await page.goto(branches);
  await expect(
    page.getByRole("table", { name: "Branch directory" }),
  ).toBeVisible();
  await page.getByLabel("Branch status").selectOption("CLOSED");
  await page.getByLabel("Search branch code or name").fill("  BR001  ");
  await page.getByLabel("Sort by").selectOption("updatedAt,desc");
  await button(page, "Apply filters").click();
  await expect(page.getByText("No current Manager")).toBeVisible();
  const filtered = backend.calls.find(
    ({ path, search }) =>
      path === api + branches &&
      new URLSearchParams(search).get("status") === "CLOSED",
  );
  expect(Object.fromEntries(new URLSearchParams(filtered.search))).toEqual({
    page: "0",
    pageSize: "20",
    status: "CLOSED",
    q: "BR001",
    sort: "updatedAt,desc",
  });
  await page.getByRole("link", { name: "Create branch" }).click();
  await selected(page, /Asha Sen/).check();
  await page.getByLabel("Branch code", { exact: true }).fill(" br003 ");
  await page.getByLabel("Branch name", { exact: true }).fill(" East Branch ");
  await page.getByLabel("Address", { exact: true }).fill(" 10 Side Road ");
  await button(page, "Review branch creation").click();
  await expect(heading(page, "Review create branch")).toBeFocused();
  await expect(page.getByText(/Bank configuration version 12/)).toBeVisible();
  expect(writeCalls(backend, branches)).toHaveLength(0);
  await button(page, "Create branch").click();
  await expect(heading(page, "Create branch confirmed")).toBeVisible();
  await expect(page.getByText("₹9,00,71,99,25,47,40,993.01")).toBeVisible();
  await expect(page.getByText("₹0.00", { exact: true })).toBeVisible();
  expect(writeCalls(backend, branches)).toHaveLength(1);
  expect(writeCalls(backend, branches)[0].headers["idempotency-key"]).toMatch(
    /^[0-9a-f-]{36}$/,
  );
  await fit(page);
  await accessibility(page);
  await page.getByRole("link", { name: "View current branch details" }).click();
  await expect(heading(page, "East Branch today")).toBeVisible();
});

test("updates operational details, replaces a Manager and tracks consolidation through closure", async ({
  page,
  backend,
}) => {
  let current = branch();
  let operationState = status();
  directoryBackend(backend, () => current);
  put(backend, branchPath, (route) => {
    if (method(route) === "PATCH") {
      expect(route.request().postDataJSON()).toEqual({
        location: { address: "200 Main Road" },
      });
      expect(route.request().headers()["idempotency-key"]).toBeUndefined();
      current = { ...current, location: { address: "200 Main Road" } };
    }
    return reply(route, current);
  });
  put(backend, branchPath + "/manager", (route) => {
    if (method(route) !== "POST")
      return reply(route, { currentManager: current.currentManager });
    expect(route.request().postDataJSON()).toEqual({
      managerId: candidate,
      reason: "Staff rotation",
    });
    expect(route.request().headers()["idempotency-key"]).toBeUndefined();
    current = { ...current, currentManager: summary(candidate) };
    return reply(route, {
      branchId: north,
      managerId: candidate,
      assignmentId: assignment,
      assignedAt: time,
      changed: true,
    });
  });
  put(backend, branchPath + "/manager-assignments", (route) =>
    reply(
      route,
      records([
        {
          assignmentId: assignment,
          manager: summary(candidate),
          status: "ACTIVE",
          assignedAt: time,
          endedAt: null,
        },
      ]),
    ),
  );
  put(backend, decommission, (route) => {
    expect(route.request().postDataJSON()).toEqual({
      destinationBranchId: south,
      reason: "Consolidate servicing",
    });
    return reply(route, accepted, 202, { location: api + statusPath });
  });
  put(backend, statusPath, (route) => reply(route, operationState));

  await page.goto(branchPath);
  await expect(heading(page, "Central Branch")).toBeVisible();
  await button(page, "Edit details").click();
  await page.getByLabel("Address").fill(" 200 Main Road ");
  await button(page, "Review detail changes").click();
  await button(page, "Update branch details").click();
  await expect(heading(page, "Update branch details confirmed")).toBeVisible();

  await button(page, "Assign Manager").click();
  await selected(page, /Ravi Kumar/).check();
  await page.getByLabel("Reason").fill(" Staff rotation ");
  await button(page, "Review assignment").click();
  await page
    .getByRole("region", { name: "Review bank action" })
    .getByRole("button", { name: "Assign Manager", exact: true })
    .click();
  await expect(heading(page, "Assign Manager confirmed")).toBeVisible();
  await page.getByRole("link", { name: "Manager assignment history" }).click();
  await expect(
    page.getByRole("table", { name: "Assignment history" }),
  ).toContainText(assignment);
  await page.getByRole("link", { name: "Back to branch" }).click();

  await button(page, "Consolidate branch").click();
  await selected(page, /South Branch/).check();
  await page.getByLabel("Reason").fill("Consolidate servicing");
  await button(page, "Review consolidation").click();
  await expect(page.getByText(/next 02:00 IST window/)).toBeVisible();
  await button(page, "Schedule consolidation").click();
  await page.getByRole("link", { name: "Track consolidation status" }).click();
  await expect(page).toHaveURL(statusPath);
  await expect(page.getByText("Scheduled", { exact: true })).toBeVisible();
  operationState = status("COMPLETED", {
    attempts: 1,
    fundsReturnEventId: assignment,
  });
  current = { ...current, status: "CLOSED", currentManager: null };
  await button(page, "Refresh status").click();
  await expect(page.getByText("Completed", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "View current source branch" }).click();
  await expect(page.getByText("Closed", { exact: true })).toBeVisible();
  await expect(button(page, "Consolidate branch")).toHaveCount(0);
  await page.goto(statusPath);
  await expect(page.getByText("Completed", { exact: true })).toBeVisible();
  await fit(page);
});

async function authorize(page, resend = false) {
  await expect(page.getByLabel("Current Admin password")).toBeFocused();
  await page
    .getByLabel("Current Admin password")
    .fill(" Synthetic Admin password ");
  await page.getByLabel("Current Admin password").press("Enter");
  await expect(page.getByLabel("Verification code")).toBeFocused();
  if (resend) {
    await button(page, "Request another code").click();
    await expect(button(page, "Request another code")).toBeDisabled();
  }
  await page.getByLabel("Verification code").fill("314159");
  await button(page, "Verify code").click();
  await expect(
    page.getByText(
      "Email verification complete. Confirm to submit this reviewed request.",
    ),
  ).toBeVisible();
}

test("provisions a Manager, explicitly provisions a separate Admin, and reissues a known invitation", async ({
  page,
  backend,
}) => {
  admin(backend);
  let current;
  const starts = new Map();
  put(backend, step + "/" + challenge + "/resend", (route) => {
    const request = route.request();
    expect(request.method()).toBe("POST");
    expect(request.postData()).toBeNull();
    expect(request.headers()["idempotency-key"]).toBeUndefined();
    return reply(route, {
      ...pending(),
      resendOutcome: "REUSED",
      resendAvailableAt: "2026-07-03T12:01:00Z",
    });
  });
  put(backend, step, (route) => {
    const request = route.request();
    const body = request.postDataJSON();
    expect(body.currentPassword).toBe(" Synthetic Admin password ");
    delete body.currentPassword;
    current = body.operation;
    starts.set(current, request.headers()["idempotency-key"]);
    expect(body).toEqual(
      current === "REISSUE_INVITATION"
        ? { operation: current, employeeId: candidate }
        : { operation: current, ...employee },
    );
    return reply(route, pending(), 202);
  });
  put(backend, step + "/" + challenge + "/verify", (route) => {
    expect(route.request().postDataJSON()).toEqual({ code: "314159" });
    expect(route.request().headers()["idempotency-key"]).toBeUndefined();
    return reply(route, proof());
  });
  put(backend, managers, (route) => {
    expect(route.request().headers()["idempotency-key"]).toBe(
      starts.get("CREATE_MANAGER"),
    );
    expect(route.request().postDataJSON()).toEqual({
      ...employee,
      verificationChallengeId: challenge,
    });
    return reply(route, provisioned(), 201);
  });
  put(backend, "/admin/admins", (route) => {
    expect(route.request().headers()["idempotency-key"]).toBe(
      starts.get("CREATE_ADMIN"),
    );
    expect(route.request().postDataJSON()).toEqual({
      ...employee,
      verificationChallengeId: challenge,
    });
    return reply(route, provisioned("ADMIN", lead), 201);
  });
  put(
    backend,
    "/admin/employees/" + candidate + "/invitation/reissue",
    (route) => {
      expect(route.request().headers()["idempotency-key"]).toBe(
        starts.get("REISSUE_INVITATION"),
      );
      expect(route.request().postDataJSON()).toEqual({
        verificationChallengeId: challenge,
      });
      return reply(route, null, 204);
    },
  );
  await page.goto("/admin/dashboard");
  await page.getByRole("link", { name: "Provision employee" }).click();
  await expect(page).toHaveURL(personnel);
  for (const role of ["Manager", "Admin"]) {
    await button(
      page,
      role === "Manager" ? "New Manager" : "New additional Admin",
    ).click();
    await page.getByLabel("Public login ID").fill(employee.loginId);
    await page.getByLabel("Employee number").fill(employee.employeeNumber);
    await page.getByLabel("Full name").fill(employee.fullName);
    await page.getByLabel("Employee email").fill(employee.email.toUpperCase());
    await button(page, "Review " + role + " creation").click();
    await authorize(page, role === "Manager");
    const action =
      role === "Manager" ? "Create Manager" : "Create additional Admin";
    await button(page, action).click();
    await expect(heading(page, action + " confirmed")).toBeVisible();
  }
  await page
    .getByRole("link", { name: "Manage this employee’s invitation" })
    .first()
    .click();
  await expect(page).toHaveURL(invitations);
  await expect(page.getByLabel("Employee reference")).toHaveValue(candidate);
  await button(page, "Review invitation replacement").click();
  await authorize(page);
  await button(page, "Replace employee invitation").click();
  await expect(
    heading(page, "Replace employee invitation confirmed"),
  ).toBeVisible();
  expect(new Set(starts.values()).size).toBe(3);
  expect(writeCalls(backend, step + "/" + challenge + "/resend")).toHaveLength(
    1,
  );
  await fit(page);
  await accessibility(page);
});

test("schedules unassigned Manager deactivation and requests re-enrollment through step-up", async ({
  page,
  backend,
}) => {
  directoryBackend(backend);
  let model = manager(lead, { currentBranches: [], assignmentCount: 0 });
  const deadline = new Date(Date.now() + 30 * 86400000).toISOString();
  put(backend, managerPath, (route) => reply(route, model));
  put(backend, managerPath + "/deactivation", (route) => {
    expect(route.request().postDataJSON()).toEqual({
      action: "SCHEDULE",
      reason: "No active branch",
    });
    model = {
      ...model,
      employeeStatus: "DEACTIVATION_SCHEDULED",
      deactivationDeadline: deadline,
    };
    return reply(route, {
      managerId: lead,
      status: model.employeeStatus,
      deactivationDeadline: deadline,
    });
  });
  let key;
  put(backend, step, (route) => {
    key = route.request().headers()["idempotency-key"];
    expect(route.request().postDataJSON()).toEqual({
      operation: "REACTIVATE_MANAGER",
      employeeId: lead,
      reason: "Approved return",
      currentPassword: " Synthetic Admin password ",
    });
    return reply(route, pending(), 202);
  });
  put(backend, step + "/" + challenge + "/verify", (route) =>
    reply(route, proof()),
  );
  put(backend, managerPath + "/activation", (route) => {
    expect(route.request().headers()["idempotency-key"]).toBe(key);
    expect(route.request().postDataJSON()).toEqual({
      reason: "Approved return",
      verificationChallengeId: challenge,
    });
    return reply(route, provisioned("MANAGER", lead));
  });
  await page.goto(managerPath);
  await expect(heading(page, "Asha Sen")).toBeVisible();
  await button(page, "Schedule deactivation").click();
  await page.getByLabel("Reason").fill("No active branch");
  await button(page, "Review deactivation").click();
  await button(page, "Schedule Manager deactivation").click();
  await expect(
    heading(page, "Schedule Manager deactivation confirmed"),
  ).toBeVisible();
  model = {
    ...model,
    employeeStatus: "INACTIVE",
    accountStatus: "INACTIVE",
    deactivationDeadline: null,
  };
  await button(page, "Refresh Manager").click();
  await button(page, "Review re-enrollment eligibility").click();
  await page.getByLabel("Reason").fill("Approved return");
  await button(page, "Review re-enrollment").click();
  await authorize(page);
  await button(page, "Request Manager re-enrollment").click();
  await expect(
    page.getByText("Pending credentials", { exact: true }),
  ).toBeVisible();
  await expect(heading(page, "Asha Sen")).toBeVisible();
});

test("shows retained Admin funding notices and marks the entire inbox as read", async ({
  page,
  backend,
}) => {
  admin(backend);
  const bankDate = { date: "Sun, 05 Jul 2026 12:00:00 GMT" };
  let inbox = [
    notice,
    {
      ...notice,
      id: reference,
      title: "Another branch funding request",
      priority: "NORMAL",
      createdAt: "2026-07-03T11:59:00Z",
    },
  ];
  const unreadCount = () => inbox.filter((item) => !item.read).length;
  put(backend, notifications + "/unread-count", (route) =>
    reply(route, { count: unreadCount() }),
  );
  put(backend, notifications, (route) => {
    const filters = params(route);
    const read = filters.get("read");
    const priority = filters.get("priority");
    const items = inbox.filter(
      (item) =>
        (read === null || String(item.read) === read) &&
        (priority === null || item.priority === priority),
    );
    return reply(
      route,
      records(items, 0, Number(filters.get("pageSize") ?? 20)),
      200,
      bankDate,
    );
  });
  put(backend, notifications + "/" + note, (route) =>
    reply(route, inbox[0], 200, bankDate),
  );
  put(backend, notifications + "/" + note + "/read", (route) => {
    const marked = { ...inbox[0], read: true };
    inbox = [marked, inbox[1]];
    return reply(route, marked);
  });
  put(backend, notifications + "/read-all", (route) => {
    expect(route.request().postData()).toBeNull();
    const updatedCount = unreadCount();
    inbox = inbox.map((item) => ({ ...item, read: true }));
    return reply(route, { updatedCount });
  });
  await page.goto("/admin/dashboard");
  await button(page, "Notifications, 2 unread").click();
  await page.getByRole("link", { name: notice.title, exact: true }).click();
  await expect(page).toHaveURL("/admin/notifications/" + note);
  await expect(heading(page, notice.title)).toBeVisible();
  await expect(
    page.getByRole("link", { name: "View related records" }),
  ).toHaveCount(0);
  await button(page, "Mark read").click();
  await expect(button(page, "Notifications, 1 unread")).toBeVisible();
  expect(
    writeCalls(backend, notifications + "/" + note + "/read"),
  ).toHaveLength(1);
  await page.getByRole("link", { name: "Back to notifications" }).click();
  await page.getByLabel("Read status").selectOption("false");
  await page.getByLabel("Priority").selectOption("HIGH");
  await button(page, "Apply filters").click();
  await expect(page.getByText("No matching notifications.")).toBeVisible();
  await expect(button(page, "Notifications, 1 unread")).toBeVisible();
  await button(page, "Mark all as read").click();
  const dialog = page.getByRole("dialog", {
    name: "Mark all notifications as read?",
  });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Mark all as read" }).click();
  await expect(button(page, "Notifications, 0 unread")).toBeVisible();
  await expect(dialog).toBeHidden();
  expect(writeCalls(backend, notifications + "/read-all")).toHaveLength(1);
});

test("Admin notification expiry preserves bank-retained notices while ordinary notices expire locally", async ({
  page,
  backend,
}) => {
  admin(backend);
  const now = Math.floor(Date.now() / 1000) * 1000;
  await page.clock.install({ time: now });
  const retained = {
    ...notice,
    createdAt: new Date(now - 2 * 86_400_000).toISOString(),
    validUntil: new Date(now - 86_400_000).toISOString(),
  };
  const resolved = {
    ...notice,
    id: reference,
    title: "Earlier funding decision",
    type: "FUNDING_REQUEST_RESOLVED",
    createdAt: new Date(now - 3 * 86_400_000).toISOString(),
    validUntil: new Date(now + 10_000).toISOString(),
    deepLink: null,
  };
  let inbox = [retained, resolved];
  put(backend, notifications, (route) =>
    reply(route, records(inbox, 0, 20), 200, {
      date: new Date(now).toUTCString(),
    }),
  );
  await page.goto("/admin/notifications");
  const noticeLink = (item) =>
    page.getByRole("link", { name: item.title, exact: true });
  await expect(noticeLink(resolved)).toBeVisible();
  await expect(noticeLink(retained)).toBeVisible();
  await expect(button(page, "Notifications, 0 unread")).toBeVisible();
  const initial = backend.calls.length;
  inbox = [retained];
  await page.clock.fastForward(11_000);
  await page.evaluate(() => {
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(noticeLink(resolved)).toHaveCount(0);
  await expect(noticeLink(retained)).toBeVisible();
  expect(backend.calls).toHaveLength(initial);
  const reads = () =>
    backend.calls.filter((call) => call.path === api + notifications).length;
  const before = reads();
  await button(page, "Refresh notifications").click();
  await expect.poll(reads).toBe(before + 1);
  await expect(
    page.getByText(/Refresh notifications to check current records/),
  ).toHaveCount(0);
  await expect(noticeLink(retained)).toBeVisible();
  inbox = [];
  await button(page, "Refresh notifications").click();
  await expect(page.getByText("No matching notifications.")).toBeVisible();
  await expect(noticeLink(retained)).toHaveCount(0);
  expect(reads()).toBe(before + 2);
});

test("blocks private requests from malformed or foreign Admin routes", async ({
  page,
  backend,
}) => {
  admin(backend);
  await page.goto(branchPath + "?unsupported=1");
  await expect(heading(page, "Page not found")).toBeVisible();
  await page.goto(branches + "/malformed");
  await expect(heading(page, "Page not found")).toBeVisible();
  await page.goto("/manager/dashboard");
  await expect(heading(page, "Access forbidden")).toBeVisible();
  expect(
    backend.calls.filter(({ path }) =>
      ["/notifications", "/manager/", "/admin/"].some((prefix) =>
        path.startsWith(api + prefix),
      ),
    ),
  ).toEqual([]);
});
