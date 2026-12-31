import { bank } from "../admin-finance-data";
import AxeBuilder from "@axe-core/playwright";
import { expect, test as base } from "@playwright/test";
import {
  accountsApiPath,
  accountPage,
  branchesApiPath,
  dashboardApiPath,
  emptyDashboard,
  typesApiPath,
} from "../customer-data";

const transfersApiPath = "/api/v1/branch-transfer-requests";
const closuresApiPath = "/api/v1/account-closure-requests";
const upisApiPath = "/api/v1/upis";
const defaultUpiApiPath = "/api/v1/customers/me/default-upi";
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const origin = "http://127.0.0.1:4173";
const health = "/actuator/health/liveness";
const refresh = "/api/v1/auth/refresh";
const employeeRefresh = "/api/v1/auth/employee/refresh";
const logout = "/api/v1/auth/logout";
const me = "/api/v1/auth/me";
const identity = {
  CUSTOMER: {
    userId: "11111111-1111-4111-8111-111111111111",
    role: "CUSTOMER",
    status: "ACTIVE",
  },
  MANAGER: {
    userId: "22222222-2222-4222-8222-222222222222",
    role: "MANAGER",
    status: "ACTIVE",
  },
  ADMIN: {
    userId: "33333333-3333-4333-8333-333333333333",
    role: "ADMIN",
    status: "ACTIVE",
  },
};
const branch = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function sessionToken(number) {
  return {
    accessToken: `test-bearer-${number}`,
    tokenType: "Bearer",
    expiresAt: new Date(Date.now() + 300_000).toISOString(),
  };
}

function staffDashboard(backend, role) {
  if (role === "ADMIN")
    backend.handlers.set("/api/v1/admin/dashboard/financial-summary", (route) =>
      route.fulfill({ json: bank, headers: { "cache-control": "no-store" } }),
    );
  if (role === "MANAGER") managerAssignments(backend, role);
}

function managerAssignments(backend, role) {
  if (role !== "MANAGER") return;
  backend.handlers.set("/api/v1/manager/branches", (route) => {
    const request = route.request();
    expect(request.method()).toBe("GET");
    expect(new URL(request.url()).search).toBe("");
    expect(request.headers().authorization).toMatch(/^Bearer test-bearer-/);
    return route.fulfill({
      json: { branches: [] },
      headers: { "cache-control": "no-store" },
    });
  });
}

function verified(backend, role, path = refresh) {
  backend.handlers.set(path, (route) =>
    route.fulfill({ json: sessionToken(1) }),
  );
  backend.handlers.set(me, (route) => route.fulfill({ json: identity[role] }));
  staffDashboard(backend, role);
}

async function observeIdleRequests(page, backend, authPath = refresh) {
  const now = Date.now();
  await page.clock.install({ time: now });
  backend.handlers.set(authPath, async (route) => {
    await route.fulfill({
      json: {
        ...sessionToken(1),
        expiresAt: new Date(now + 12 * 60 * 60 * 1000).toISOString(),
      },
    });
  });

  const phases = {};
  const attempts = [];
  const pending = new Map();
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (!pathname.startsWith("/api/")) return;
    attempts.push(`${request.method()} ${pathname}`);
    pending.set(request, deferred());
  });
  const done = (request) => {
    pending.get(request)?.resolve();
    pending.delete(request);
  };
  page.on("requestfinished", done);
  page.on("requestfailed", done);

  let cursor = 0;
  const settle = async () => {
    await page.clock.runFor(20);
    await Promise.all([...pending.values()].map(({ promise }) => promise));
  };
  async function record(name) {
    await settle();
    const current = attempts.slice(cursor);
    phases[name] = {
      total: current.length,
      endpoints: Object.fromEntries(
        [...new Set(current)]
          .sort()
          .map((key) => [
            key,
            current.filter((attempt) => attempt === key).length,
          ]),
      ),
    };
    cursor = attempts.length;
  }

  return async (label, statusPath) => {
    await record("entry");
    for (const event of ["focus", "visibilitychange", "pageshow", "bfcache"]) {
      await page.evaluate((name) => {
        if (name === "visibilitychange") {
          document.dispatchEvent(new Event(name));
        } else if (name === "pageshow" || name === "bfcache") {
          window.dispatchEvent(
            new PageTransitionEvent("pageshow", {
              persisted: name === "bfcache",
            }),
          );
        } else window.dispatchEvent(new Event(name));
      }, event);
      await record(event);
    }
    await page.context().setOffline(true);
    await record("offline");
    await page.context().setOffline(false);
    await record("online");

    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", {
        value: true,
        configurable: true,
      });
      Object.defineProperty(document, "visibilityState", {
        value: "hidden",
        configurable: true,
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.clock.runFor(60_000);
    await record("hidden");
    await page.evaluate(() => {
      Reflect.deleteProperty(document, "hidden");
      Reflect.deleteProperty(document, "visibilityState");
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await record("visible");
    const other = await page.context().newPage();
    try {
      await other.bringToFront();
      await page.bringToFront();
      await record("tabSwitch");
    } finally {
      await other.close();
    }

    // Yield to intercepted transport between slices shorter than its timeout.
    for (let elapsed = 0; elapsed < 30 * 60_000; elapsed += 4_000) {
      await page.clock.runFor(4_000);
      await settle();
    }
    await record("visible30m");
    for (let step = 0; step < 16; step++) {
      await page.clock.fastForward(30 * 60 * 1000);
      await settle();
    }
    await record("overnight");

    console.log(`${label} ${JSON.stringify(phases)}`);
    const status = `GET ${statusPath}`;
    expect(phases.entry.endpoints[status]).toBeGreaterThan(0);
    for (const [phase, counts] of Object.entries(phases)) {
      if (phase !== "entry") expect(counts.total, phase).toBe(0);
    }
  };
}

const test = base.extend({
  backend: async ({ context }, runTest) => {
    const deletes = new Map();
    const calls = [];
    const problems = [];
    const privatePaths = new Set();
    const writes = new Map();
    const upis = new Map();
    const handlers = new Map([
      [
        "/api/v1/notifications/unread-count",
        (route) =>
          route.fulfill({
            json: { count: 0 },
            headers: { "cache-control": "no-store" },
          }),
      ],
      [
        "/api/v1/credit-cards",
        (route) =>
          route.fulfill({ json: [], headers: { "cache-control": "no-store" } }),
      ],
      [
        "/api/v1/customers/me",
        (route) =>
          route.fulfill({ json: { profilePhoto: { available: false } } }),
      ],
      [dashboardApiPath, (route) => route.fulfill({ json: emptyDashboard() })],
      [
        accountsApiPath,
        (route) => {
          expect(new URL(route.request().url()).search).toBe(
            "?page=0&pageSize=20",
          );
          return route.fulfill({ json: accountPage([]) });
        },
      ],
      [typesApiPath, (route) => route.fulfill({ json: { items: [] } })],
      [
        closuresApiPath,
        (route) => {
          const { searchParams } = new URL(route.request().url());
          expect(Object.fromEntries(searchParams)).toEqual({
            accountId: expect.stringMatching(uuid),
            status: "PENDING",
            page: "0",
            pageSize: "1",
          });
          return route.fulfill({
            json: {
              items: [],
              page: 0,
              pageSize: 1,
              totalElements: 0,
              totalPages: 0,
            },
          });
        },
      ],
      [health, (route) => route.fulfill({ json: { status: "UP" } })],
    ]);
    context.on("weberror", (error) => problems.push(error.error().message));
    await context.route("**/*", async (route) => {
      const request = route.request();
      const {
        pathname,
        search,
        origin: requestOrigin,
      } = new URL(request.url());
      if (
        requestOrigin === origin &&
        (request.resourceType() === "document" ||
          /^\/assets\/[\w.-]+\.(?:js|css|woff2?)$/.test(pathname) ||
          pathname === "/peak.svg")
      )
        return route.continue();
      const post =
        request.method() === "POST" &&
        (pathname === accountsApiPath ||
          pathname.startsWith(accountsApiPath + "/"));
      const closure =
        pathname === closuresApiPath ||
        pathname.startsWith(closuresApiPath + "/");
      const transfer =
        pathname === transfersApiPath ||
        pathname.startsWith(transfersApiPath + "/");
      const workflowPath = transfer
        ? transfersApiPath
        : closure
          ? closuresApiPath
          : null;
      const method = request.method();
      const upiPath =
        pathname === upisApiPath ||
        pathname.startsWith(upisApiPath + "/") ||
        pathname === defaultUpiApiPath ||
        /^\/api\/v1\/accounts\/[^/]+\/upis$/.test(pathname);
      if (requestOrigin === origin && upiPath) {
        const handler = upis.get(method + " " + pathname);
        if (handler || (method === "GET" && pathname === upisApiPath)) {
          const headers = await request.allHeaders();
          expect(headers.authorization).toMatch(/^Bearer test-bearer-/);
          expect(headers["x-apexbank-session"]).toBeUndefined();
          expect(headers.cookie).toBeUndefined();
          const create = pathname.endsWith("/upis") && pathname !== upisApiPath;
          const pin =
            method === "POST" && pathname.startsWith(upisApiPath + "/pin/");
          if (method === "DELETE") {
            expect(pathname.slice(upisApiPath.length + 1)).toMatch(uuid);
            expect(["", "?confirmScheduledPaymentDeletion=true"]).toContain(
              search,
            );
          } else expect(search).toBe("");
          if (create || pin || method === "PATCH") {
            expect(headers["content-type"]).toBe("application/json");
            expect(headers.origin).toBe(origin);
            const body = request.postDataJSON();
            if (create) {
              expect(method).toBe("POST");
              expect(pathname.split("/")[4]).toMatch(uuid);
              expect(Object.keys(body)).toEqual(["prefix"]);
              expect(body.prefix).toMatch(/^[a-z0-9][a-z0-9._-]{2,29}$/);
              expect(body.prefix).not.toMatch(/^[0-9]{8,12}$/);
            } else if (method === "PATCH") {
              expect(pathname).toBe(defaultUpiApiPath);
              expect(Object.keys(body)).toEqual(["accountId"]);
              expect(body.accountId).toMatch(uuid);
            } else {
              expect(method).toBe("POST");
              if (pathname.endsWith("/verify")) {
                expect(pathname.split("/").at(-2)).toMatch(uuid);
                expect(Object.keys(body)).toEqual(["code"]);
                expect(body.code).toMatch(/^[0-9]{1,12}$/);
              } else {
                const action = pathname.split("/").at(-1);
                expect(["setup", "change", "reset"]).toContain(action);
                expect(Object.keys(body).sort()).toEqual([
                  ...(action === "change" ? ["currentPin"] : []),
                  "newPin",
                  ...(body.verificationChallengeId === undefined
                    ? []
                    : ["verificationChallengeId"]),
                ]);
                expect(body.newPin).toMatch(/^[0-9]{6}$/);
                if (action === "change")
                  expect(body.currentPin).toMatch(/^[0-9]{6}$/);
                if (body.verificationChallengeId !== undefined)
                  expect(body.verificationChallengeId).toMatch(uuid);
              }
            }
          } else {
            expect(request.postData()).toBeNull();
            expect(headers["content-type"]).toBeUndefined();
            if (method === "POST") {
              expect(pathname.split("/").at(-2)).toMatch(uuid);
              expect(pathname.split("/").at(-1)).toBe("set-primary");
            }
          }
          if (create) expect(headers["idempotency-key"]).toMatch(uuid);
          else expect(headers["idempotency-key"]).toBeUndefined();
          calls.push({
            path: pathname,
            search,
            method,
            headers,
            // PIN payloads are asserted in the route handler and left out of accumulated traces.
            body: pin ? null : request.postData(),
          });
          return handler
            ? handler(route)
            : route.fulfill({ json: { items: [] } });
        }
        problems.push("Unexpected UPI request " + method + " " + pathname);
        return route.abort();
      }
      const handler = (
        workflowPath && method === "DELETE"
          ? deletes
          : post || (workflowPath && method === "POST")
            ? writes
            : handlers
      ).get(pathname);
      if (requestOrigin === origin && handler) {
        if (workflowPath) {
          const headers = await request.headersArray();
          const values = (name) =>
            headers
              .filter((header) => header.name.toLowerCase() === name)
              .map(({ value }) => value);
          expect(values("authorization")).toEqual([
            expect.stringMatching(/^Bearer test-bearer-/),
          ]);
          expect(values("x-apexbank-session")).toEqual([]);
          expect(values("cookie")).toEqual([]);
          if (transfer && ["POST", "DELETE"].includes(method))
            expect(values("origin")).toEqual([origin]);
          if (pathname !== workflowPath) {
            expect(pathname.slice(workflowPath.length + 1)).toMatch(uuid);
            expect(search).toBe("");
            expect(["GET", "DELETE"]).toContain(method);
          } else if (method === "GET") {
            const params = new URLSearchParams(search);
            expect(new Set(params.keys()).size).toBe(params.size);
            expect(
              [...params.keys()].every((key) =>
                [
                  "accountId",
                  "status",
                  "page",
                  "pageSize",
                  ...(transfer ? ["sort"] : []),
                ].includes(key),
              ),
            ).toBe(true);
            expect(params.get("accountId")).toMatch(uuid);
            expect(params.get("page")).toMatch(/^\d+$/);
            expect(["1", "20"]).toContain(params.get("pageSize"));
            const transferOpen = [
              "PENDING_CURRENT_BRANCH_APPROVAL",
              "PENDING_DESTINATION_BRANCH_APPROVAL",
              "SCHEDULED",
              "PROCESSING",
            ];
            if (transfer) {
              expect(params.get("sort")).toBe("createdAt,desc");
              expect(Number(params.get("page"))).toBeLessThanOrEqual(10_000);
            }
            if (params.has("status"))
              expect(
                transfer
                  ? [
                      ...transferOpen,
                      "REJECTED",
                      "CANCELLED",
                      "COMPLETED",
                      "FAILED",
                    ]
                  : ["PENDING", "APPROVED", "REJECTED"],
              ).toContain(params.get("status"));
            if (params.get("pageSize") === "1") {
              expect(params.get("page")).toBe("0");
              expect(transfer ? transferOpen : ["PENDING"]).toContain(
                params.get("status"),
              );
            }
          } else {
            expect(method).toBe("POST");
          }
          if (method === "POST") {
            expect(search).toBe("");
            expect(values("idempotency-key")).toEqual([
              expect.stringMatching(uuid),
            ]);
            expect(values("content-type")).toEqual([
              expect.stringMatching(/^application\/json/),
            ]);
            const body = request.postDataJSON();
            expect(body.accountId).toMatch(uuid);
            if (transfer) expect(body.destinationBranchId).toMatch(uuid);
            expect(Object.keys(body).sort()).toEqual([
              "accountId",
              ...(transfer ? ["destinationBranchId"] : []),
              ...(body.reason === undefined ? [] : ["reason"]),
            ]);
          } else {
            expect(values("idempotency-key")).toEqual([]);
            expect(values("content-type")).toEqual([]);
            expect(request.postData()).toBeNull();
          }
        }
        if (
          pathname === dashboardApiPath ||
          pathname === accountsApiPath ||
          pathname.startsWith(accountsApiPath + "/") ||
          pathname === typesApiPath ||
          pathname === branchesApiPath
        ) {
          if (post) {
            expect(search).toBe("");
            expect(request.headers()["content-type"]).toMatch(
              /^application\/json/,
            );
            const keys = (await request.headersArray()).filter(
              ({ name }) => name.toLowerCase() === "idempotency-key",
            );
            expect(keys.map(({ value }) => value)).toEqual(
              pathname.endsWith("/verify")
                ? []
                : [
                    expect.stringMatching(
                      /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/,
                    ),
                  ],
            );
            if (pathname === accountsApiPath)
              expect(Object.keys(request.postDataJSON()).sort()).toEqual([
                "accountType",
                "branchId",
              ]);
            expect(Buffer.byteLength(request.postData())).toBeLessThanOrEqual(
              4096,
            );
          } else {
            expect(request.method()).toBe("GET");
            expect(request.postData()).toBeNull();
            expect(request.headers()["idempotency-key"]).toBeUndefined();
          }
          expect(request.headers().authorization).toMatch(
            /^Bearer test-bearer-/,
          );
          if (pathname === branchesApiPath)
            expect(search).toBe("?status=ACTIVE");
          else if (
            pathname !== accountsApiPath &&
            !pathname.endsWith("/transactions")
          )
            expect(search).toBe("");
        }
        const privateCardWrite =
          method !== "GET" &&
          /^\/api\/v1\/(?:debit-cards|credit-cards|credit-card-applications)\b/.test(
            pathname,
          );
        const privatePayment =
          privatePaths.has(pathname) ||
          /^\/api\/v1\/(?:transfers|beneficiaries)\b/.test(pathname);
        calls.push({
          path:
            privatePayment || privateCardWrite
              ? pathname
                  .replace(
                    /\/challenges\/(?:[A-Z_]+\/)?[^/]+\//,
                    "/challenges/…/",
                  )
                  .replace(/\/view\/[^/]+$/, "/view/…")
              : pathname,
          search,
          method: request.method(),
          headers:
            privatePayment || privateCardWrite
              ? {}
              : await request.allHeaders(),
          body: privatePayment || privateCardWrite ? null : request.postData(),
        });
        return handler(route);
      }
      problems.push(
        `Unexpected ${request.method()} ${requestOrigin}${pathname}`,
      );
      return route.abort();
    });
    await runTest({ calls, handlers, writes, deletes, upis, privatePaths });
    expect(problems).toEqual([]);
  },
});

async function accessibility(page) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(
    violations.map(({ id, nodes }) => ({
      id,
      nodes: nodes.map(({ target, failureSummary }) => ({
        target,
        failureSummary,
      })),
    })),
  ).toEqual([]);
}

async function screenshot(page, testInfo, name) {
  await page.screenshot({
    path: testInfo.outputPath(name + ".png"),
    fullPage: true,
    animations: "disabled",
  });
}

async function openSignOut(page) {
  await page.getByRole("button", { name: "Profile", exact: true }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
}

async function theme(page, mode) {
  const profile = page.getByRole("button", { name: "Profile", exact: true });
  if (await profile.isVisible()) {
    await profile.click();
    await page.getByRole("menuitem", { name: "Theme" }).press("ArrowRight");
  } else await page.getByRole("button", { name: /^Theme:/ }).click();
  await page.getByRole("menuitemradio", { name: mode }).click();
}

function cookieCall(call) {
  expect(call.method).toBe("POST");
  expect(call.body).toBeNull();
  expect(call.headers["x-apexbank-session"]).toBe("1");
  expect(call.headers.authorization).toBeUndefined();
  expect(call.headers.origin).toBe(origin);
}

const api = "/api/v1";
const challengeId = "55555555-5555-4555-8555-555555555555";
const digits = "001234";
const syntheticId = "sample-customer";
const originalPassword = "Synthetic password only";
const changedPassword = "Another synthetic password";

function pending(status, codeLength = digits.length) {
  const now = Date.now();
  return {
    status,
    challengeId,
    codeLength,
    expiresAt: new Date(now + 300_000).toISOString(),
    serverTime: new Date(now).toISOString(),
    resendAvailableAt: new Date(now).toISOString(),
  };
}

function proof(purpose) {
  return { ...pending("VERIFIED"), purpose };
}

function authHandlers(backend, role = "CUSTOMER") {
  const root = role === "CUSTOMER" ? "/auth" : "/auth/employee";
  const { userId } = identity[role];
  backend.handlers.set(api + root + "/login", (route) =>
    route.fulfill({ json: pending("SECOND_FACTOR_REQUIRED") }),
  );
  backend.handlers.set(api + root + "/verify-second-factor", (route) =>
    route.fulfill({
      json: {
        ...sessionToken(5),
        status: "AUTHENTICATED",
        user: { userId, role },
      },
    }),
  );
  backend.handlers.set(me, (route) => route.fulfill({ json: identity[role] }));
  staffDashboard(backend, role);
  backend.handlers.set(api + root + "/logout", (route) =>
    route.fulfill({ status: 204 }),
  );
}

async function fillForm(page, values) {
  for (const [label, value] of Object.entries(values)) {
    const input = page.getByLabel(label, { exact: true });
    await input.fill(value);
    await expect(input).toHaveValue(value);
  }
}

async function typeCode(page, code = digits) {
  await page.getByLabel("Verification code", { exact: true }).fill(code);
  await page.getByRole("button", { name: "Verify code" }).click();
}

async function login(page, audience = "customer") {
  const prefix = audience === "employee" ? "/employee" : "";
  await page.goto(prefix + "/login");
  await fillForm(page, { "User ID": syntheticId, Password: originalPassword });
  await page.getByLabel("Password", { exact: true }).press("Enter");
  await expect(
    page.getByRole("heading", { name: "Verify your email code" }),
  ).toBeFocused();
}

export {
  accessibility,
  api,
  authHandlers,
  branch,
  cookieCall,
  closuresApiPath,
  transfersApiPath,
  defaultUpiApiPath,
  upisApiPath,
  deferred,
  digits,
  employeeRefresh,
  fillForm,
  health,
  identity,
  login,
  logout,
  me,
  observeIdleRequests,
  openSignOut,
  origin,
  originalPassword,
  pending,
  proof,
  refresh,
  screenshot,
  sessionToken,
  syntheticId,
  test,
  theme,
  typeCode,
  verified,
  challengeId,
  changedPassword,
};
