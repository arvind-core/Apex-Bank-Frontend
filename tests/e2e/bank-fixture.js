import AxeBuilder from "@axe-core/playwright";
import { expect, test as base } from "@playwright/test";
import {
  accountsApiPath,
  branchesApiPath,
  dashboardApiPath,
  emptyDashboard,
  typesApiPath,
} from "../customer-data";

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

function verified(backend, role, path = refresh) {
  backend.handlers.set(path, (route) =>
    route.fulfill({ json: sessionToken(1) }),
  );
  backend.handlers.set(me, (route) => route.fulfill({ json: identity[role] }));
}

const test = base.extend({
  backend: async ({ context }, runTest) => {
    const calls = [];
    const problems = [];
    const writes = new Map();
    const handlers = new Map([
      [
        "/api/v1/customers/me",
        (route) =>
          route.fulfill({ json: { profilePhoto: { available: false } } }),
      ],
      [dashboardApiPath, (route) => route.fulfill({ json: emptyDashboard() })],
      [typesApiPath, (route) => route.fulfill({ json: { items: [] } })],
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
      const handler = (post ? writes : handlers).get(pathname);
      if (requestOrigin === origin && handler) {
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
          else if (pathname !== accountsApiPath) expect(search).toBe("");
        }
        calls.push({
          path: pathname,
          search,
          method: request.method(),
          headers: await request.allHeaders(),
          body: request.postData(),
        });
        return handler(route);
      }
      problems.push(
        `Unexpected ${request.method()} ${requestOrigin}${pathname}`,
      );
      return route.abort();
    });
    await runTest({ calls, handlers, writes });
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
  deferred,
  digits,
  employeeRefresh,
  fillForm,
  health,
  identity,
  login,
  logout,
  me,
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
