import { expect } from "@playwright/test";
import {
  accessibility,
  api,
  employeeRefresh,
  observeIdleRequests,
  test,
  verified,
} from "./bank-fixture";
import {
  actorId,
  auditEvent,
  auditId,
  catalog,
  changedAt,
  csvBody,
  exportId,
  historicalBranch,
  patchReceipt,
  policyView,
  productId,
  productRecord,
  wireValues,
} from "../admin-operations-data";

const config = "/admin/configuration";
const settings = config + "/settings/";
const products = "/admin/loan-products";
const product = products + "/" + productId;
const audits = "/admin/audit-logs";
const audit = audits + "/" + auditId;
const job = audits + "/exports/" + exportId;
const initial = settings + "initialTrustScore";
const button = (page, name) => page.getByRole("button", { name, exact: true });
const heading = (page, name) =>
  page.getByRole("heading", { name, exact: true });
const link = (page, name) => page.getByRole("link", { name, exact: true });
const field = (page, name) => page.getByLabel(name, { exact: true });
const calls = (backend, path, method) =>
  backend.calls.filter(
    (call) => call.path === api + path && (!method || call.method === method),
  );
const fits = async (page) =>
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
const reply = (route, data, status = 200, extra = {}) =>
  route.fulfill({
    status,
    body: JSON.stringify(data),
    headers: {
      "cache-control": "no-store",
      "content-type": "application/json",
      ...extra,
    },
  });
const bind = (backend, path, handler) =>
  backend.handlers.set(api + path, handler);

function configuration(backend, expectedReason = "Synthetic policy change") {
  verified(backend, "ADMIN", employeeRefresh);
  const current = {
    ...wireValues,
    openingFundingPolicy: { savings: 2000, current: null },
  };
  const state = { version: 12, current, stale: false };
  const view = (key) =>
    policyView(key, {
      version: state.version,
      value: current[key],
      ...(key === "openingFundingPolicy" &&
        current[key].current === null && { state: "PARTIAL" }),
    });
  bind(backend, config + "/categories", (route) => reply(route, catalog));
  for (const { category } of catalog) {
    const keys = Object.keys(current).filter(
      (key) => policyView(key).category === category,
    );
    bind(backend, config + "/categories/" + category + "/settings", (route) =>
      reply(route, keys.map(view)),
    );
  }
  for (const key of Object.keys(current)) {
    bind(backend, settings + key, (route) => {
      const request = route.request();
      if (request.method() === "GET") return reply(route, view(key));
      expect(request.method()).toBe("PATCH");
      expect(request.headers().authorization).toMatch(/^Bearer test-bearer-/);
      const keyed = !["debitCardPolicy", "creditCardPolicy"].includes(key);
      expect(Boolean(request.headers()["idempotency-key"])).toBe(keyed);
      const { value, expectedVersion, reason } = request.postDataJSON();
      expect(Object.keys(request.postDataJSON()).sort()).toEqual([
        "expectedVersion",
        "reason",
        "value",
      ]);
      expect(reason).toBe(expectedReason);
      if (state.stale || expectedVersion !== state.version)
        return reply(route, { code: "CONFIGURATION_VERSION_CONFLICT" }, 409);
      current[key] = value;
      return reply(route, patchReceipt(key, value, ++state.version));
    });
  }
  return state;
}

test("discovers categories, renders partial policy and reviews a scalar on the global version", async ({
  page,
  backend,
}) => {
  const changeReason = "Set initial score " + "🚀".repeat(482);
  const state = configuration(backend, changeReason);
  await page.goto(config);
  await link(page, "Accounts").click();
  await link(page, "Account opening funding").click();
  await expect(page.getByText("Partial", { exact: true })).toBeVisible();
  await expect(page.getByText("Unconfigured", { exact: true })).toBeVisible();
  await link(page, "Policy catalog").click();
  await link(page, "Trust Score").click();
  await link(page, "Initial Trust Score").click();
  await field(page, "Initial Trust Score").fill("57");
  await field(page, "Change reason").fill(" Synthetic policy change ");
  await button(page, "Review policy change").click();
  await expect(heading(page, "Review before confirming")).toBeFocused();
  await expect(page.getByText("47 → 57", { exact: true })).toBeVisible();
  await accessibility(page);
  state.version++;
  await button(page, "Confirm").click();
  await expect(page.getByRole("alert")).toContainText(
    "bank record has changed",
  );
  expect(calls(backend, initial, "PATCH")).toHaveLength(0);
  await expect(
    page.getByText("Bank configuration version 13", { exact: true }),
  ).toBeVisible();
  await field(page, "Initial Trust Score").fill("57");
  await field(page, "Change reason").fill(changeReason);
  await button(page, "Review policy change").click();
  await expect(
    page.getByRole("region", { name: "Review before confirming" }),
  ).toContainText(changeReason);
  await fits(page);
  await button(page, "Confirm").click();
  const receipt = page.getByRole("region", { name: "Confirmed bank receipt" });
  await expect(
    receipt.getByText(
      "Initial Trust Score was committed at bank configuration version 14.",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(
    page.getByText("Bank configuration version 14", { exact: true }),
  ).toBeVisible();
  expect(calls(backend, initial, "PATCH")[0].body).toBe(
    JSON.stringify({ value: 57, expectedVersion: 13, reason: changeReason }),
  );
  await fits(page);
});

test("uses typed nested editors for transfer, card, Trust Score and customer OTP policies", async ({
  page,
  backend,
}) => {
  configuration(backend);
  await page.goto(settings + "transferPolicy");
  await expect(page.getByText("No count cap", { exact: true })).toBeVisible();
  const transfer = page.getByRole("group", { name: "UPI", exact: true });
  await field(transfer, "Maximum").fill("0.01");
  await field(page, "Change reason").fill("Synthetic policy change");
  await button(page, "Review policy change").click();
  await expect(
    page.getByText("This limit must be at least the global minimum."),
  ).toBeVisible();
  await field(transfer, "Maximum").fill("41000.01");
  await button(page, "Review policy change").click();
  await button(page, "Confirm").click();
  await expect(heading(page, "Confirmed bank receipt")).toBeVisible();
  expect(
    calls(backend, settings + "transferPolicy", "PATCH")[0].body,
  ).toContain('"dailyCount":null');
  expect(
    calls(backend, settings + "transferPolicy", "PATCH")[0].body,
  ).toContain('"upi":{"maximum":41000.01,"fee":0.00}');

  await page.goto(settings + "debitCardPolicy");
  await field(page, "Pin Length").fill("7");
  await field(page, "Change reason").fill("Synthetic policy change");
  await button(page, "Review policy change").click();
  await button(page, "Confirm").click();
  await expect(heading(page, "Confirmed bank receipt")).toBeVisible();
  expect(
    calls(backend, settings + "debitCardPolicy", "PATCH")[0].headers[
      "idempotency-key"
    ],
  ).toBeUndefined();

  await page.goto(settings + "creditCardPolicy");
  await button(page, "Add merchant category").click();
  const category = page.getByRole("group", { name: "Merchant category 2" });
  await field(category, "Category code").fill("GROCERY");
  await field(category, "Points per rupee").fill("0.0222");
  await field(page, "Change reason").fill("Synthetic policy change");
  await button(page, "Review policy change").click();
  await expect(
    page.getByText("Unconfigured → 0.0222 points/INR"),
  ).toBeVisible();
  await button(page, "Cancel review").click();
  await expect(field(category, "Category code")).toHaveValue("GROCERY");

  await page.goto(settings + "trustScorePolicy");
  await field(page, "Installment Missed").fill("-95");
  await field(page, "Change reason").fill("Synthetic policy change");
  await button(page, "Review policy change").click();
  await expect(page.getByText("-100 → -95")).toBeVisible();
  await page.goto(settings + "customerOtpPolicy");
  await field(page, "Resend Cooldown Seconds").fill("300");
  await field(page, "Change reason").fill("Synthetic policy change");
  await button(page, "Review policy change").click();
  await expect(
    page
      .getByRole("alert")
      .filter({ hasText: "Resend cooldown must be shorter than validity." }),
  ).toBeVisible();
  await fits(page);
});

test("filters configuration history and follows the exclusive older-version cursor", async ({
  page,
  backend,
}) => {
  configuration(backend);
  bind(backend, config + "/history", (route) => {
    const filters = new URL(route.request().url()).searchParams;
    const record = {
      settingKey: "initialTrustScore",
      actorId,
      previousValue: 46,
      value: 47,
      changedAt,
      reason: "A synthetic revision",
    };
    if (!filters.has("category")) return reply(route, []);
    expect(filters.get("category")).toBe("trust-score");
    expect(filters.get("from")).toBe("2026-12-29T13:30:00+05:30");
    return reply(
      route,
      filters.has("beforeVersion")
        ? [
            { ...record, version: 1, actorId: null, previousValue: null },
          ].filter(() => filters.get("beforeVersion") === "10")
        : Array.from({ length: 100 }, (_, i) => ({
            ...record,
            version: 109 - i,
          })),
    );
  });
  await page.goto(config);
  await link(page, "Configuration history").click();
  await expect(page).toHaveURL(config + "/history");
  await field(page, "Category").selectOption("trust-score");
  await field(page, "From (IST)").fill("2026-12-29T13:30");
  await button(page, "Apply filters").click();
  await button(page, "Load older").click();
  await expect(page.getByText("Bank migration")).toBeVisible();
  await expect(button(page, "Load older")).toHaveCount(0);
  await fits(page);
});

test("creates a product, preserves its code and confirms activation and deactivation", async ({
  page,
  backend,
}) => {
  configuration(backend);
  let current;
  bind(backend, products, (route) => {
    const request = route.request();
    if (request.method() === "GET")
      return reply(route, {
        content: current ? [current] : [],
        page: 0,
        pageSize: 20,
        hasNext: false,
      });
    expect(request.method()).toBe("POST");
    const { code, name, description, active, ...terms } =
      request.postDataJSON();
    expect({ code, name, description, active }).toEqual({
      code: "SIM-EDU",
      name: "Education loan",
      description: "",
      active: false,
    });
    expect(request.postData()).toContain('"annualInterestRate":7.1234');
    expect(request.headers()["idempotency-key"]).toBeTruthy();
    current = { ...productRecord, terms };
    return reply(route, current, 201, { location: api + product });
  });
  bind(backend, product, (route) => {
    const request = route.request();
    if (request.method() === "GET") return reply(route, current);
    const { expectedVersion, ...patch } = request.postDataJSON();
    expect(expectedVersion).toBe(current.version);
    expect(Object.keys(patch)).toEqual(
      expectedVersion === 1 ? ["name", "active"] : ["active"],
    );
    current = {
      ...current,
      ...patch,
      updatedAt: changedAt,
      version: expectedVersion + 1,
    };
    return reply(route, current);
  });
  await page.goto(config);
  await link(page, "Loan products").click();
  await expect(page).toHaveURL(products);
  await link(page, "Create loan product").click();
  for (const [label, value] of Object.entries({
    "Product code": " sim-edu ",
    Name: "Education loan",
    "Minimum amount": "2000.01",
    "Maximum amount": "150000",
    "Annual interest rate": "7.1234",
    "Minimum tenure": "2",
    "Maximum tenure": "48",
    "Minimum age": "18",
    "Maximum age": "70",
    "Minimum Trust Score": "30",
  }))
    await field(page, label).fill(value);
  await button(page, "Review loan product").click();
  await expect(heading(page, "Review before confirming")).toBeFocused();
  await button(page, "Confirm").click();
  await link(page, "Open current product").click();
  await expect(heading(page, "Education loan")).toBeVisible();
  await expect(field(page, "Product code")).toHaveCount(0);
  await field(page, "Name").fill("Education loan revised");
  await field(page, "Availability").selectOption("true");
  await button(page, "Review loan product").click();
  await button(page, "Confirm").click();
  await expect(page.getByText("SIM-EDU · Current version 2")).toBeVisible();
  await field(page, "Availability").selectOption("false");
  await button(page, "Review loan product").click();
  await expect(
    page.getByText("Deactivate this product", { exact: false }),
  ).toBeVisible();
  await button(page, "Confirm").click();
  await expect(page.getByText("SIM-EDU · Current version 3")).toBeVisible();
  await accessibility(page);
  await fits(page);
});

test("searches safe audit details, reviews a sealed export, refreshes and downloads the exact synthetic bytes", async ({
  page,
  backend,
}) => {
  verified(backend, "ADMIN", employeeRefresh);
  const expiry = new Date(Date.now() + 120000).toISOString();
  let available = false;
  bind(backend, audits, (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.has("entityId")) {
      expect(params.get("entityId")).toBe("Case-sensitive:1");
      expect(params.get("role")).toBe("SYSTEM");
      expect(params.get("branchId")).toBe(historicalBranch);
      expect(params.get("from")).toBe("2026-12-29T13:00:00+05:30");
    }
    return reply(route, {
      items: [auditEvent],
      page: 0,
      pageSize: 20,
      totalElements: 1,
      totalPages: 1,
    });
  });
  bind(backend, audit, (route) =>
    reply(route, {
      event: auditEvent,
      oldState: { status: "PENDING" },
      newState: { status: "COMPLETED" },
    }),
  );
  bind(backend, audits + "/export", (route) => {
    expect(route.request().postDataJSON()).toEqual({
      entityId: "Case-sensitive:1",
      role: "SYSTEM",
      branchId: historicalBranch,
      from: "2026-12-29T13:00:00+05:30",
      to: "2026-12-30T13:00:00+05:30",
      format: "CSV",
    });
    expect(route.request().headers()["idempotency-key"]).toBeTruthy();
    return reply(
      route,
      { exportId, status: "PENDING", statusPath: api + job },
      202,
      { location: api + job },
    );
  });
  bind(backend, job, (route) =>
    reply(
      route,
      {
        exportId,
        status: available ? "READY" : "PENDING",
        expiresAt: expiry,
        failureCode: null,
      },
      200,
      { date: new Date().toUTCString() },
    ),
  );
  bind(backend, job + "/download", (route) => {
    expect(route.request().headers().authorization).toMatch(
      /^Bearer test-bearer-/,
    );
    expect(route.request().headers().accept).toMatch(/^text\/csv/);
    return route.fulfill({
      status: 200,
      body: csvBody,
      headers: {
        "cache-control": "no-store",
        "content-type": "text/csv;charset=UTF-8",
        "content-disposition": 'attachment; filename="audit-logs.csv"',
        "x-content-type-options": "nosniff",
      },
    });
  });
  await page.goto(audits);
  await field(page, "Entity reference").fill("Case-sensitive:1");
  await field(page, "Actor role").selectOption("SYSTEM");
  await field(page, "Branch ID").fill(historicalBranch);
  await field(page, "From (IST)").fill("2026-12-29T13:00");
  await button(page, "Apply filters").click();
  await link(page, "Event action").click();
  await expect(heading(page, "Recorded status")).toBeVisible();
  await expect(page.getByText("Completed", { exact: true })).toBeVisible();
  await expect(link(page, "Case-sensitive:1")).toHaveCount(0);
  await link(page, "Back to audit search").click();
  await link(page, "Export this search as CSV").click();
  await expect(field(page, "Entity reference")).toHaveValue("Case-sensitive:1");
  await button(page, "Review CSV export").click();
  await expect(page.getByRole("alert")).toContainText(/string|date/i);
  await field(page, "To (IST)").fill("2026-12-30T13:00");
  await button(page, "Review CSV export").click();
  await expect(heading(page, "Review before confirming")).toBeFocused();
  await button(page, "Confirm").click();
  await link(page, "Open export status").click();
  await expect(
    page.getByText(/The bank is preparing the sealed selection/),
  ).toBeVisible();
  await expect(button(page, "Download audit CSV")).toHaveCount(0);
  available = true;
  const statusReads = calls(backend, job, "GET").length;
  await button(page, "Refresh export status").evaluate((control) => {
    control.click();
    control.click();
  });
  await expect(button(page, "Download audit CSV")).toBeEnabled();
  expect(calls(backend, job, "GET")).toHaveLength(statusReads + 1);
  expect(calls(backend, job + "/download")).toHaveLength(0);
  const downloading = page.waitForEvent("download");
  await button(page, "Download audit CSV").click();
  const file = await downloading;
  expect(file.suggestedFilename()).toBe("audit-logs.csv");
  const stream = await file.createReadStream();
  const parts = [];
  for await (const part of stream) parts.push(part);
  expect(Buffer.concat(parts).toString("utf8")).toBe(csvBody);
  expect(calls(backend, job + "/download")).toHaveLength(1);
  await accessibility(page);
  await fits(page);
});

test("idle request counts for pending audit export", async ({
  page,
  backend,
}, testInfo) => {
  verified(backend, "ADMIN", employeeRefresh);
  const checkIdle = await observeIdleRequests(page, backend, employeeRefresh);
  const now = new Date();
  const expiry = new Date(now.getTime() + 15 * 60 * 1000).toISOString();
  bind(backend, job, async (route) => {
    const bankTime = await page.evaluate(() => Date.now());
    const expired = bankTime >= Date.parse(expiry);
    return reply(
      route,
      {
        exportId,
        status: expired ? "EXPIRED" : "PENDING",
        expiresAt: expired ? null : expiry,
        failureCode: null,
      },
      200,
      { date: new Date(bankTime).toUTCString() },
    );
  });
  await page.goto(job);
  await expect(heading(page, "Current export status")).toBeVisible();
  await expect(page.getByText("Pending", { exact: true })).toBeVisible();
  await expect(button(page, "Refresh export status")).toBeEnabled();
  await checkIdle(`${testInfo.project.name} audit export`, api + job);
  await expect(page.getByText("Pending", { exact: true })).toBeVisible();
  await expect(button(page, "Refresh export status")).toBeEnabled();
  await expect(button(page, "Download audit CSV")).toHaveCount(0);
});

test("audit export expiry keeps the bank status and blocks a stale download click", async ({
  page,
  backend,
}) => {
  verified(backend, "ADMIN", employeeRefresh);
  const now = Math.floor(Date.now() / 1000) * 1000;
  const expiresAt = new Date(now + 10_000).toISOString();
  await page.clock.install({ time: now });
  bind(backend, job, (route) =>
    reply(
      route,
      {
        exportId,
        status: "READY",
        expiresAt,
        failureCode: null,
      },
      200,
      { date: new Date(now).toUTCString() },
    ),
  );
  await page.goto(job);
  const download = button(page, "Download audit CSV");
  await expect(download).toBeEnabled();
  await page.evaluate(() => {
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.clock.runFor(1_000);
  expect(calls(backend, job, "GET")).toHaveLength(1);
  await page.clock.setSystemTime(now + 11_000);
  await page.evaluate(() => {
    for (const control of document.querySelectorAll("button")) {
      if (control.textContent.trim() === "Download audit CSV") control.click();
    }
    window.dispatchEvent(
      new PageTransitionEvent("pageshow", { persisted: true }),
    );
  });
  await expect(
    page.getByText("The download access window has ended."),
  ).toBeVisible();
  await expect(page.getByText("Ready", { exact: true })).toBeVisible();
  await expect(download).toHaveCount(0);
  expect(calls(backend, job, "GET")).toHaveLength(1);
  expect(calls(backend, job + "/download")).toHaveLength(0);
});

test("audit export honors a retry wait across navigation without automatic retries", async ({
  page,
  backend,
}) => {
  verified(backend, "ADMIN", employeeRefresh);
  const now = Math.floor(Date.now() / 1000) * 1000;
  await page.clock.install({ time: now });
  let limited = false;
  bind(backend, audits, (route) =>
    reply(route, {
      items: [],
      page: 0,
      pageSize: 20,
      totalElements: 0,
      totalPages: 0,
    }),
  );
  bind(backend, job, (route) =>
    limited
      ? reply(route, { code: "SERVICE_UNAVAILABLE" }, 503, {
          "retry-after": "20",
        })
      : reply(
          route,
          {
            exportId,
            status: "PENDING",
            expiresAt: new Date(now + 120_000).toISOString(),
            failureCode: null,
          },
          200,
          { date: new Date(now).toUTCString() },
        ),
  );
  await page.goto(job);
  const refreshExport = button(page, "Refresh export status");
  await expect(heading(page, "Current export status")).toBeVisible();
  limited = true;
  await refreshExport.click();
  await expect(heading(page, "Export status unconfirmed")).toBeVisible();
  await expect(refreshExport).toBeDisabled();
  await link(page, "Back to audit search").click();
  await expect(page.getByText("No audit events match")).toBeVisible();
  await page.goBack();
  await expect(refreshExport).toBeDisabled();
  expect(calls(backend, job, "GET")).toHaveLength(2);
  limited = false;
  await page.clock.fastForward(21_000);
  await expect(refreshExport).toBeEnabled();
  expect(calls(backend, job, "GET")).toHaveLength(2);
  await refreshExport.click();
  await expect(heading(page, "Current export status")).toBeVisible();
  expect(calls(backend, job, "GET")).toHaveLength(3);
});

test("recovers the original export receipt and displays failed and cleaned-up expired status", async ({
  page,
  backend,
}) => {
  verified(backend, "ADMIN", employeeRefresh);
  let requestKey;
  let frozen;
  bind(backend, audits + "/export", (route) => {
    const request = route.request();
    if (!requestKey) {
      requestKey = request.headers()["idempotency-key"];
      frozen = request.postData();
      return route.abort("failed");
    }
    expect(request.headers()["idempotency-key"]).toBe(requestKey);
    expect(request.postData()).toBe(frozen);
    return reply(
      route,
      { exportId, status: "FAILED", statusPath: api + job },
      202,
      { location: api + job },
    );
  });
  let expired = false;
  const expiresAt = new Date(Date.now() + 120000).toISOString();
  bind(backend, job, (route) =>
    reply(
      route,
      expired
        ? { exportId, status: "EXPIRED", expiresAt: null, failureCode: null }
        : {
            exportId,
            status: "FAILED",
            expiresAt,
            failureCode: "CSV_LIMIT_EXCEEDED",
          },
    ),
  );
  await page.goto(audits + "/export");
  await field(page, "From (IST)").fill("2026-12-29T13:00");
  await field(page, "To (IST)").fill("2026-12-30T13:00");
  await button(page, "Review CSV export").click();
  await button(page, "Confirm").click();
  await expect(heading(page, "Outcome unconfirmed")).toBeVisible();
  expect(calls(backend, audits + "/export", "POST")).toHaveLength(1);
  await button(page, "Recover original request").click();
  await link(page, "Open export status").click();
  await expect(
    page.getByText("The selection exceeds a CSV limit.", { exact: false }),
  ).toBeVisible();
  await expect(button(page, "Download audit CSV")).toHaveCount(0);
  expired = true;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  expect(calls(backend, job, "GET")).toHaveLength(1);
  await button(page, "Refresh export status").click();
  await expect(
    page.getByText("Unavailable after expiry", { exact: true }),
  ).toBeVisible();
  await expect(button(page, "Download audit CSV")).toHaveCount(0);
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  expect(calls(backend, job, "GET")).toHaveLength(2);
  expect(calls(backend, job + "/download")).toHaveLength(0);
});

test("isolates configuration, product and audit routes from verified Manager and Customer sessions", async ({
  page,
  backend,
}) => {
  verified(backend, "MANAGER", employeeRefresh);
  await page.goto("/manager/dashboard");
  await page.goto(audits);
  await expect(
    page.getByRole("heading", { name: /sign in|access|unavailable/i }).first(),
  ).toBeVisible();
  expect(calls(backend, audits)).toHaveLength(0);
  verified(backend, "CUSTOMER");
  await page.goto("/customer/dashboard");
  await page.goto(config);
  await expect(
    page.getByRole("heading", { name: /sign in|access|unavailable/i }).first(),
  ).toBeVisible();
  expect(calls(backend, config + "/categories")).toHaveLength(0);
  expect(calls(backend, products)).toHaveLength(0);
});
