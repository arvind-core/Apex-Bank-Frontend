import AxeBuilder from "@axe-core/playwright";
import { expect, test as base } from "@playwright/test";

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
    const handlers = new Map([
      [
        "/api/v1/customers/me",
        (route) =>
          route.fulfill({ json: { profilePhoto: { available: false } } }),
      ],
      [health, (route) => route.fulfill({ json: { status: "UP" } })],
    ]);
    context.on("weberror", (error) => problems.push(error.error().message));
    await context.route("**/*", async (route) => {
      const request = route.request();
      const { pathname, origin: requestOrigin } = new URL(request.url());
      if (
        requestOrigin === origin &&
        (request.resourceType() === "document" ||
          /^\/assets\/[\w.-]+\.(?:js|css|woff2?)$/.test(pathname) ||
          pathname === "/peak.svg")
      )
        return route.continue();
      if (requestOrigin === origin && handlers.has(pathname)) {
        calls.push({
          path: pathname,
          method: request.method(),
          headers: await request.allHeaders(),
          body: request.postData(),
        });
        return handlers.get(pathname)(route);
      }
      problems.push(
        `Unexpected ${request.method()} ${requestOrigin}${pathname}`,
      );
      return route.abort();
    });
    await runTest({ calls, handlers });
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

test("public navigation, keyboard focus, reload, and liveness failure isolation", async ({
  page,
  backend,
  isMobile,
}, testInfo) => {
  backend.handlers.set(health, (route) =>
    route.fulfill({ status: 503, json: { status: "DOWN" } }),
  );
  const probe = page.waitForResponse(
    (response) => new URL(response.url()).pathname === health,
  );
  await page.goto("/");
  await probe;
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Banking for every day.",
  );
  await page.keyboard.press("Tab");
  await expect(
    page.getByRole("link", { name: "Skip to main content" }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("main")).toBeFocused();
  await screenshot(page, testInfo, "public-dark");
  await page.getByRole("link", { name: "Explore accounts" }).click();
  await expect(page.locator("#accounts")).toBeFocused();
  if (isMobile) {
    const nav = page.getByRole("button", { name: "Main navigation" });
    await nav.click();
    await page.keyboard.press("Escape");
    await expect(nav).toBeFocused();

    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("menuitem", { name: "Accounts" }),
    ).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("menuitem", { name: "Cards" })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("menuitem", { name: "Loans" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("menu", { name: "Main navigation" }),
    ).toBeHidden();
    await expect(page).toHaveURL("/#loans");
    await expect(page.locator("#loans")).toBeFocused();

    await nav.tap();
    await page.getByRole("menuitem", { name: "Cards" }).tap();
    await expect(
      page.getByRole("menu", { name: "Main navigation" }),
    ).toBeHidden();
  } else {
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("link", { name: "Cards" })
      .click();
  }
  await expect(page).toHaveURL("/#cards");
  await expect(page.locator("#cards")).toBeFocused();
  await page.reload();
  await expect(page.locator("#cards")).toBeFocused();
  await page.getByRole("link", { name: "Employee entry" }).click();
  await expect(
    page.getByRole("heading", { name: "Employee sign in" }),
  ).toBeVisible();
  await expect(page.getByRole("main")).toBeFocused();
  await page.getByRole("link", { name: "Customer sign in" }).click();
  await expect(page).toHaveTitle("Customer sign in | Apex Bank");
  await expect(page.getByRole("textbox", { name: "User ID" })).toHaveAttribute(
    "autocomplete",
    "username",
  );
  await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute(
    "autocomplete",
    "current-password",
  );
  await expect(page.getByRole("link", { name: "Register" })).toHaveAttribute(
    "href",
    "/register",
  );
  await page.goto("/missing-page");
  await expect(
    page.getByRole("heading", { name: "Page not found" }),
  ).toBeVisible();
  expect(backend.calls.map(({ path }) => path)).toEqual([health]);
  expect(backend.calls[0]).toMatchObject({ method: "GET", body: null });
  expect(backend.calls[0].headers).not.toHaveProperty("cookie");
  expect(backend.calls[0].headers).not.toHaveProperty("authorization");
  expect(backend.calls[0].headers).not.toHaveProperty("x-apexbank-session");
});

test("theme applies before startup and follows OS changes only in System mode", async ({
  page,
  context,
  backend,
}, testInfo) => {
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await context.addCookies([
    { name: "test-liveness-cookie", value: "synthetic", url: origin },
  ]);
  const probe = page.waitForResponse(
    (response) => new URL(response.url()).pathname === health,
  );
  await page.goto("/");
  await probe;
  expect(backend.calls[0].headers.cookie).toBeUndefined();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.getByRole("link", { name: "Explore accounts" })).toHaveCSS(
    "transition-duration",
    "0s",
  );
  await accessibility(page);
  await theme(page, "Light");
  await accessibility(page);
  await screenshot(page, testInfo, "public-light");
  const bundleRequested = deferred();
  const unblockBundle = deferred();
  await page.route(
    /\/assets\/index-[\w-]+\.js$/,
    async (route) => {
      bundleRequested.resolve();
      await unblockBundle.promise;
      await route.continue();
    },
    { times: 1 },
  );
  const navigation = page.reload({ waitUntil: "commit" });
  await bundleRequested.promise;
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  expect(await page.getByRole("heading", { level: 1 }).count()).toBe(0);
  unblockBundle.resolve();
  await navigation;
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await theme(page, "System");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await theme(page, "Dark");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});

test("recovers from malformed theme and blocked storage", async ({
  page,
  backend,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem("apex-theme", "malformed");
    Object.defineProperty(window, "sessionStorage", {
      get() {
        throw new DOMException("Blocked", "SecurityError");
      },
    });
  });
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.addInitScript(() => {
    Object.defineProperty(Storage.prototype, "getItem", {
      value() {
        throw new DOMException("Blocked", "SecurityError");
      },
    });
  });
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await theme(page, "Light");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  expect(backend.calls.every(({ path }) => path === health)).toBe(true);
});

test("protected entry waits for one renewal and redirects signed-out visitors without private URL state", async ({
  page,
  backend,
}) => {
  const started = deferred();
  const release = deferred();
  backend.handlers.set(employeeRefresh, async (route) => {
    started.resolve();
    await release.promise;
    await route.fulfill({
      status: 401,
      json: { code: "INVALID_REFRESH_TOKEN" },
    });
  });
  await page.goto("/admin/dashboard?transient=omit-me");
  await started.promise;
  await expect(page.getByText("Checking your session…")).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Admin dashboard" }),
  ).toHaveCount(0);
  release.resolve();
  await expect(page).toHaveURL("/employee/login");
  await expect(
    page.getByRole("heading", { name: "Employee sign in" }),
  ).toBeVisible();
  expect(
    backend.calls.filter(({ path }) => path !== health).map(({ path }) => path),
  ).toEqual([employeeRefresh]);
  cookieCall(backend.calls.find(({ path }) => path === employeeRefresh));
});

test("verified customer navigation, both themes, dialog and inaccessible destinations", async ({
  page,
  backend,
  isMobile,
}, testInfo) => {
  verified(backend, "CUSTOMER");
  await page.goto("/customer/dashboard");
  await expect(
    page.getByRole("heading", { name: "Customer dashboard" }),
  ).toBeVisible();
  await expect(page.getByRole("main")).toBeFocused();
  const nav = page.getByRole("navigation", {
    name: isMobile ? "Mobile workspace navigation" : "Workspace navigation",
  });
  await expect(nav.getByRole("link", { name: "Home" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(nav.getByRole("link", { name: "Pay" })).toHaveCount(0);
  if (isMobile) {
    await page.getByRole("button", { name: "More navigation" }).click();
    await expect(page.getByRole("dialog", { name: "More" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("button", { name: "More navigation" }),
    ).toBeFocused();
  } else {
    await page.getByRole("button", { name: "Collapse sidebar" }).click();
    await expect(
      page.getByRole("button", { name: "Expand sidebar" }),
    ).toHaveAttribute("aria-expanded", "false");
    await page.getByRole("button", { name: "Expand sidebar" }).click();
  }
  await accessibility(page);
  await screenshot(page, testInfo, "customer-dark");
  await theme(page, "Light");
  await accessibility(page);
  await screenshot(page, testInfo, "customer-light");
  await openSignOut(page);
  await expect(page.getByRole("dialog", { name: "Sign out?" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "Profile", exact: true }),
  ).toBeFocused();
  expect(backend.calls.find(({ path }) => path === me)).toMatchObject({
    method: "GET",
    body: null,
    headers: { authorization: "Bearer test-bearer-1" },
  });
  expect(
    backend.calls.find(({ path }) => path === me).headers["x-apexbank-session"],
  ).toBeUndefined();
  expect(backend.calls.filter(({ path }) => path === logout)).toHaveLength(0);
});

test("wrong role is forbidden before mounting and verified users can reach their own workspace", async ({
  page,
  backend,
}, testInfo) => {
  verified(backend, "ADMIN", employeeRefresh);
  await page.goto("/manager/dashboard");
  await expect(
    page.getByRole("heading", { name: "Access forbidden" }),
  ).toBeVisible();
  await expect(page.locator(".workspace")).toHaveCount(0);
  await page.getByRole("link", { name: "Return to your workspace" }).click();
  await expect(
    page.getByRole("heading", { name: "Admin dashboard" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Central finance" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Branch finance" }),
  ).toBeVisible();
  await accessibility(page);
  await screenshot(page, testInfo, "admin-dark");
  expect(
    backend.calls.filter(({ path }) => path !== health).map(({ path }) => path),
  ).toEqual([employeeRefresh, me]);
});

test("direct Manager branch entry requires a verified assignment", async ({
  page,
  backend,
}, testInfo) => {
  verified(backend, "MANAGER", employeeRefresh);
  await page.goto(`/manager/branches/${branch}/work-queue`);
  await expect(
    page.getByRole("heading", { name: "Branch work queue" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "No verified branch assignments" }),
  ).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Branch" })).toBeDisabled();
  await expect(page.getByRole("option")).toHaveCount(1);
  await accessibility(page);
  await screenshot(page, testInfo, "manager-dark");
});

test("a 503 is recoverable and a preview HTML response fails closed", async ({
  page,
  backend,
}) => {
  backend.handlers.set(refresh, (route) =>
    route.fulfill({ status: 503, json: { code: "SESSION_UNAVAILABLE" } }),
  );
  await page.goto("/customer/dashboard");
  await expect(
    page.getByRole("heading", { name: "Session unavailable" }),
  ).toBeVisible();
  backend.handlers.set(refresh, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<h1>Unexpected SPA markup</h1>",
    }),
  );
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(
    page.getByText("Your session could not be confirmed.", { exact: false }),
  ).toBeVisible();
  await expect(page.getByText("Unexpected SPA markup")).toHaveCount(0);
  expect(backend.calls.filter(({ path }) => path === refresh)).toHaveLength(2);
});

test("two tabs serialize rotation and logout and discard the late credential", async ({
  page,
  context,
  backend,
}) => {
  const rotationStarted = deferred();
  const allowRotation = deferred();
  const logoutStarted = deferred();
  let rotations = 0;
  let activeRotation = false;
  let overlap = false;
  backend.handlers.set(refresh, async (route) => {
    rotations += 1;
    if (rotations === 1) return route.fulfill({ json: sessionToken(1) });
    activeRotation = true;
    rotationStarted.resolve();
    await allowRotation.promise;
    activeRotation = false;
    return route.fulfill({ json: sessionToken(2) });
  });
  backend.handlers.set(me, (route) =>
    route.fulfill({ json: identity.CUSTOMER }),
  );
  backend.handlers.set(logout, (route) => {
    overlap = activeRotation;
    logoutStarted.resolve();
    return route.fulfill({ status: 204 });
  });
  await page.goto("/customer/dashboard");
  await expect(
    page.getByRole("heading", { name: "Customer dashboard" }),
  ).toBeVisible();
  expect(await page.evaluate(() => Boolean(navigator.locks))).toBe(true);
  const other = await context.newPage();
  await other.goto("/customer/dashboard");
  await rotationStarted.promise;
  await openSignOut(page);
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Sign out" })
    .click();
  await expect(page).toHaveURL("/login");
  await expect(other).toHaveURL("/login");
  await expect(page.getByText("Signing out on the server…")).toBeVisible();
  expect(backend.calls.filter(({ path }) => path === logout)).toHaveLength(0);
  allowRotation.resolve();
  await logoutStarted.promise;
  await expect(page.getByText("Signed out", { exact: true })).toBeVisible();
  await expect(
    other.getByRole("heading", { name: "Customer sign in" }),
  ).toBeVisible();
  expect(overlap).toBe(false);
  expect(backend.calls.filter(({ path }) => path === me)).toHaveLength(1);
  cookieCall(backend.calls.find(({ path }) => path === logout));
  await other.goto("/customer/dashboard");
  await expect(other).toHaveURL("/login");
  expect(backend.calls.filter(({ path }) => path === refresh)).toHaveLength(2);
});

test("failed logout stays visible until a deliberate retry returns 204", async ({
  page,
  backend,
}) => {
  verified(backend, "CUSTOMER");
  backend.handlers.set(logout, (route) =>
    route.fulfill({ status: 503, json: { code: "SESSION_UNAVAILABLE" } }),
  );
  await page.goto("/customer/dashboard");
  await openSignOut(page);
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Sign out" })
    .click();
  await expect(page.getByRole("alert")).toContainText(
    "Server sign-out is unconfirmed.",
  );
  await expect(
    page.getByRole("heading", { name: "Customer dashboard" }),
  ).toHaveCount(0);
  backend.handlers.set(logout, (route) => route.fulfill({ status: 204 }));
  await page.getByRole("button", { name: "Retry server sign-out" }).click();
  await expect(page.getByText("Signed out", { exact: true })).toBeVisible();
  expect(backend.calls.filter(({ path }) => path === logout)).toHaveLength(2);
});

test("fits narrow, tablet, landscape and reflow layouts", async ({
  page,
  backend,
}, testInfo) => {
  verified(backend, "CUSTOMER");
  await page.goto("/");
  for (const [width, height] of [
    [320, 800],
    [768, 1024],
    [800, 360],
    [720, 450],
  ]) {
    await page.setViewportSize({ width, height });
    await expect(
      page.getByRole("link", { name: "Explore accounts" }),
    ).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
    await screenshot(page, testInfo, `public-${width}x${height}`);
  }
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto("/customer/dashboard");
  await expect(
    page.getByRole("heading", { name: "Customer dashboard" }),
  ).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "Mobile workspace navigation" }),
  ).toBeInViewport();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(320);
});

test("an uncertain renewal requires deliberate recovery across reloads", async ({
  page,
  backend,
}) => {
  backend.handlers.set(refresh, (route) => route.abort("failed"));
  await page.goto("/customer/dashboard");
  await expect(
    page.getByRole("heading", { name: "Session unavailable" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Session unavailable" }),
  ).toBeVisible();
  expect(backend.calls.filter(({ path }) => path === refresh)).toHaveLength(1);
});

test("logout invalidates another tab through storage when BroadcastChannel is unavailable", async ({
  page,
  context,
  backend,
}) => {
  await context.addInitScript(() => {
    Object.defineProperty(window, "BroadcastChannel", { value: undefined });
  });
  verified(backend, "CUSTOMER");
  backend.handlers.set(logout, (route) => route.fulfill({ status: 204 }));
  const other = await context.newPage();
  await page.goto("/customer/dashboard");
  await expect(
    page.getByRole("heading", { name: "Customer dashboard" }),
  ).toBeVisible();
  await other.goto("/customer/dashboard");
  await expect(
    other.getByRole("heading", { name: "Customer dashboard" }),
  ).toBeVisible();
  await openSignOut(page);
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Sign out" })
    .click();
  await expect(page.getByText("Signed out", { exact: true })).toBeVisible();
  await expect(
    other.getByRole("heading", { name: "Customer sign in" }),
  ).toBeVisible();
});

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

test("registers with a retryable completion, signs in, changes password and signs out", async ({
  page,
  backend,
}) => {
  authHandlers(backend);
  let registrations = 0;
  const verifiedProof = api + "/auth/challenges/" + challengeId + "/verify";
  const registerPath = api + "/auth/register";
  const finishPath = api + "/auth/verify-registration";
  const change = api + "/auth/change-password";
  const startReceived = deferred();
  const proceed = deferred();
  backend.handlers.set(registerPath, async (route) => {
    startReceived.resolve();
    await proceed.promise;
    return route.fulfill({
      status: 202,
      json: pending("VERIFICATION_REQUIRED"),
    });
  });
  backend.handlers.set(verifiedProof, (route) =>
    route.fulfill({
      json: proof(
        route.request().headers().authorization
          ? "CHANGE_PASSWORD"
          : "REGISTER_CUSTOMER",
      ),
    }),
  );
  backend.handlers.set(finishPath, (route) =>
    ++registrations === 1
      ? route.abort("failed")
      : route.fulfill({ status: 201, json: { status: "REGISTERED" } }),
  );
  backend.handlers.set(change, (route) =>
    route.request().postDataJSON().verificationChallengeId
      ? route.fulfill({ status: 204 })
      : route.fulfill({ status: 202, json: pending("SECOND_FACTOR_REQUIRED") }),
  );
  await page.goto("/register");
  await accessibility(page);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByText("Enter your full name.")).toBeVisible();
  await fillForm(page, {
    "Full name": "Sample Customer",
    "Date of birth": "2000-02-29",
    "Email address": "example@example.test",
    "Mobile number": "6123456789",
  });
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await fillForm(page, {
    "Address line 1": "1 Example Road",
    City: "Pune",
    "State or region": "Maharashtra",
    "Postal code": "012-345",
  });
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await fillForm(page, {
    "User ID": syntheticId,
    "New password": originalPassword,
    "Confirm new password": originalPassword,
  });
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Review your details" }),
  ).toBeFocused();
  await expect(page.getByText(originalPassword, { exact: true })).toHaveCount(
    0,
  );
  await page
    .getByRole("button", { name: "Continue to email verification" })
    .click();
  await startReceived.promise;
  await expect(
    page.getByRole("button", { name: "Please wait…" }),
  ).toBeDisabled();
  await page.keyboard.press("Enter");
  proceed.resolve();
  await expect(
    page.getByRole("heading", { name: "Verify your email code" }),
  ).toBeFocused();
  await theme(page, "Light");
  await accessibility(page);
  await typeCode(page);
  await page.getByRole("button", { name: "Complete registration" }).click();
  await expect(page.getByRole("alert")).toContainText(
    "result could not be confirmed",
  );
  await page.getByRole("button", { name: "Complete registration" }).click();
  await expect(
    page.getByRole("heading", { name: "Registration complete" }),
  ).toBeVisible();
  const registrationsSent = backend.calls.filter(
    ({ path }) => path === registerPath,
  );
  expect(registrationsSent).toHaveLength(1);
  expect(JSON.parse(registrationsSent[0].body)).toEqual({
    fullName: "Sample Customer",
    dateOfBirth: "2000-02-29",
    email: "example@example.test",
    phoneNumber: "6123456789",
    loginId: syntheticId,
    password: originalPassword,
    address: {
      line1: "1 Example Road",
      city: "Pune",
      state: "Maharashtra",
      postalCode: "012-345",
      country: "IN",
    },
  });
  const finishes = backend.calls.filter(({ path }) => path === finishPath);
  expect(finishes).toHaveLength(2);
  expect(finishes[0].headers["idempotency-key"]).toMatch(/^[a-f0-9-]{36}$/);
  expect(finishes[0].headers["idempotency-key"]).toBe(
    finishes[1].headers["idempotency-key"],
  );
  expect(finishes.map(({ body }) => JSON.parse(body))).toEqual(
    Array(2).fill({ verificationChallengeId: challengeId }),
  );
  await page.getByRole("link", { name: "Go to customer sign in" }).click();
  await accessibility(page);
  await fillForm(page, { "User ID": syntheticId, Password: originalPassword });
  await page.getByRole("button", { name: "Continue" }).click();
  await typeCode(page);
  await expect(page).toHaveURL("/customer/dashboard");
  await page.getByRole("button", { name: "Profile", exact: true }).click();
  await page.getByRole("menuitem", { name: "Security" }).click();
  await expect(page).toHaveURL("/customer/security");
  await fillForm(page, {
    "Current password": originalPassword,
    "New password": changedPassword,
    "Confirm new password": changedPassword,
  });
  await page
    .getByRole("button", { name: "Continue to email verification" })
    .click();
  await typeCode(page);
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page).toHaveURL("/login");
  await expect(page.getByRole("status")).toContainText("Password changed");
  for (const call of backend.calls.filter(({ path }) => path === change)) {
    expect(call.headers.authorization).toBe("Bearer test-bearer-5");
    expect(JSON.parse(call.body)).toMatchObject({
      currentPassword: originalPassword,
      newPassword: changedPassword,
    });
  }
  await fillForm(page, { "User ID": syntheticId, Password: changedPassword });
  await page.getByRole("button", { name: "Continue" }).click();
  await typeCode(page);
  await expect(page).toHaveURL("/customer/dashboard");
  await openSignOut(page);
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Sign out" })
    .click();
  await expect(page).toHaveURL("/login");
  await expect
    .poll(() => backend.calls.filter(({ path }) => path === logout).length)
    .toBe(1);
  cookieCall(backend.calls.find(({ path }) => path === logout));
});

for (const role of ["MANAGER", "ADMIN"]) {
  test(`signs an employee into their verified ${role} workspace after an incorrect code`, async ({
    page,
    backend,
  }) => {
    authHandlers(backend, role);
    const verifyPath = api + "/auth/employee/verify-second-factor";
    const verify = backend.handlers.get(verifyPath);
    backend.handlers.set(verifyPath, (route) =>
      route.request().postDataJSON().code === digits
        ? verify(route)
        : route.fulfill({ status: 400, json: { code: "INVALID_OTP" } }),
    );
    const resendPath =
      api + "/auth/employee/challenges/" + challengeId + "/resend";
    backend.handlers.set(resendPath, (route) =>
      route.fulfill({
        json: { ...pending("SECOND_FACTOR_REQUIRED"), resendOutcome: "REUSED" },
      }),
    );
    await login(page, "employee");
    await accessibility(page);
    await page.getByRole("button", { name: "Request another code" }).click();
    await expect(page.getByRole("status")).toContainText(
      "still use your current code",
    );
    await typeCode(page, "009999");
    await expect(page.getByRole("alert")).toContainText("did not match");
    await expect(page.getByLabel("Verification code")).toHaveValue("");
    await typeCode(page);
    await expect(page).toHaveURL(`/${role.toLowerCase()}/dashboard`);
    const calls = backend.calls.filter(({ path }) => path === verifyPath);
    expect(calls.map(({ body }) => JSON.parse(body))).toEqual([
      { challengeId, code: "009999" },
      { challengeId, code: digits },
    ]);
    expect(calls.every(({ headers }) => !headers.authorization)).toBe(true);
    const resend = backend.calls.find(({ path }) => path === resendPath);
    expect(resend.body).toBeNull();
    expect(resend.headers["content-type"]).toBeUndefined();
  });
}

test("accepts a manual employee invitation and completes employee and customer recovery", async ({
  page,
  backend,
}) => {
  const invitation = api + "/auth/employee/accept-invitation";
  const recoveryVerify = api + "/auth/employee/recovery/verify";
  backend.handlers.set(invitation, (route) => route.fulfill({ status: 204 }));
  backend.handlers.set(api + "/auth/employee/forgot-password", (route) =>
    route.fulfill({ json: pending("VERIFICATION_REQUIRED", 8) }),
  );
  backend.handlers.set(recoveryVerify, (route) =>
    route.fulfill({ status: 204 }),
  );
  backend.handlers.set(api + "/auth/employee/reset-password", (route) =>
    route.fulfill({ status: 204 }),
  );
  backend.handlers.set(api + "/auth/forgot-user-id", (route) =>
    route.fulfill({ status: 202, json: pending("VERIFICATION_REQUIRED") }),
  );
  backend.handlers.set(
    api + "/auth/challenges/" + challengeId + "/verify",
    (route) =>
      route.fulfill({
        json: { ...proof("FORGOT_USER_ID"), loginId: "unrendered-sentinel" },
      }),
  );
  await page.goto("/employee/accept-invitation");
  await fillForm(page, {
    "Invitation reference": challengeId,
    "Invitation secret": " Synthetic Exact Secret ",
    "New password": originalPassword,
    "Confirm new password": originalPassword,
  });
  await page.getByRole("button", { name: "Accept invitation" }).click();
  await expect(
    page.getByRole("heading", { name: "Invitation accepted" }),
  ).toBeVisible();
  expect(
    JSON.parse(backend.calls.find(({ path }) => path === invitation).body),
  ).toEqual({
    invitationReference: challengeId,
    invitationSecret: " Synthetic Exact Secret ",
    newPassword: originalPassword,
  });
  await page.getByRole("link", { name: "Go to employee sign in" }).click();
  await page.getByRole("link", { name: "Forgot password?" }).click();
  await expect(
    page.getByRole("heading", { name: "Reset your password", exact: true }),
  ).toBeVisible();
  await fillForm(page, { "User ID": syntheticId });
  await page
    .getByRole("button", { name: "Continue to email verification" })
    .click();
  await typeCode(page, "00012345");
  await expect(
    page.getByRole("heading", { name: "Choose a new password" }),
  ).toBeFocused();
  await fillForm(page, {
    "New password": changedPassword,
    "Confirm new password": changedPassword,
  });
  await page
    .getByRole("button", { name: "Reset password", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Password reset" }),
  ).toBeVisible();
  await page.goto("/forgot-user-id");
  await fillForm(page, { "Email address": "unknown@example.test" });
  await page
    .getByRole("button", { name: "Continue to email verification" })
    .click();
  await typeCode(page);
  await expect(
    page.getByRole("heading", { name: "Verification complete" }),
  ).toBeVisible();
  await expect(page.getByText("unrendered-sentinel")).toHaveCount(0);
  expect(
    backend.calls.some(({ path }) =>
      [refresh, employeeRefresh, me].includes(path),
    ),
  ).toBe(false);
});

test("keeps a customer avatar through navigation, reloads it with the restored identity and clears it on another tab's logout", async ({
  page,
  context,
  backend,
}) => {
  verified(backend, "CUSTOMER");
  const path = api + "/customer-profile-photos/view/" + "a".repeat(43);
  const data = await page.evaluate(
    () =>
      document.createElement("canvas").toDataURL("image/jpeg").split(",")[1],
  );
  backend.handlers.set(api + "/customers/me", (route) =>
    route.fulfill({
      json: {
        nickname: "Sample",
        profilePhoto: { available: true, url: path },
      },
    }),
  );
  backend.handlers.set(path, (route) =>
    route.fulfill({
      contentType: "image/jpeg",
      body: Buffer.from(data, "base64"),
    }),
  );
  backend.handlers.set(logout, (route) => route.fulfill({ status: 204 }));
  await page.goto("/customer/dashboard");
  const profile = page.getByRole("button", { name: "Profile", exact: true });
  const photo = profile.locator("img");
  await expect(photo).toHaveAttribute("src", /^blob:/);
  const url = await photo.getAttribute("src");
  await profile.click();
  await page.getByRole("menuitem", { name: "Security" }).click();
  await expect(page).toHaveURL("/customer/security");
  await theme(page, "Light");
  await expect(photo).toHaveAttribute("src", url);
  expect(backend.calls.filter((entry) => entry.path === path)).toHaveLength(1);
  await page.reload();
  await expect(photo).toHaveAttribute("src", /^blob:/);
  await expect(photo).not.toHaveAttribute("src", url);
  const other = await context.newPage();
  await other.goto("/customer/dashboard");
  await openSignOut(other);
  await other
    .getByRole("dialog")
    .getByRole("button", { name: "Sign out" })
    .click();
  await expect(page).toHaveURL("/login");
  await expect(photo).toHaveCount(0);
  expect(
    backend.calls
      .filter((entry) => entry.path === path)
      .every(
        ({ headers }) =>
          headers.accept === "image/jpeg" &&
          headers.authorization === "Bearer test-bearer-1",
      ),
  ).toBe(true);
});

test("recovers the guarded employee Security destination and changes the employee password with a verified bearer", async ({
  page,
  backend,
}) => {
  authHandlers(backend, "MANAGER");
  backend.handlers.set(employeeRefresh, (route) =>
    route.fulfill({ status: 401, json: { code: "INVALID_REFRESH_TOKEN" } }),
  );
  const change = api + "/auth/employee/change-password";
  const verify = change + "/" + challengeId + "/verify";
  backend.handlers.set(change, (route) =>
    route.request().postDataJSON().verificationChallengeId
      ? route.fulfill({ status: 204 })
      : route.fulfill({ status: 202, json: pending("SECOND_FACTOR_REQUIRED") }),
  );
  backend.handlers.set(verify, (route) => route.fulfill({ json: proof() }));
  await page.goto("/manager/security");
  await expect(
    page.getByRole("heading", { name: "Employee sign in" }),
  ).toBeVisible();
  expect(await page.evaluate(() => history.state?.usr)).toBeFalsy();
  await fillForm(page, { "User ID": syntheticId, Password: originalPassword });
  await page.getByRole("button", { name: "Continue" }).click();
  await typeCode(page);
  await expect(page).toHaveURL("/manager/security");
  await fillForm(page, {
    "Current password": originalPassword,
    "New password": changedPassword,
    "Confirm new password": changedPassword,
  });
  await page
    .getByRole("button", { name: "Continue to email verification" })
    .click();
  await page.getByRole("button", { name: "Request another code" }).click();
  await expect(page.getByRole("status")).toContainText(
    "Code request processed",
  );
  await typeCode(page);
  await page
    .getByRole("button", { name: "Change password", exact: true })
    .click();
  await expect(page).toHaveURL("/employee/login");
  const operations = backend.calls.filter(({ path }) =>
    [change, verify].includes(path),
  );
  const passwords = {
    currentPassword: originalPassword,
    newPassword: changedPassword,
  };
  expect(operations.map(({ body }) => JSON.parse(body))).toEqual([
    passwords,
    passwords,
    { code: digits },
    { ...passwords, verificationChallengeId: challengeId },
  ]);
  expect(
    operations.every(
      ({ headers }) => headers.authorization === "Bearer test-bearer-5",
    ),
  ).toBe(true);
  expect(backend.calls.some(({ path }) => path === api + "/customers/me")).toBe(
    false,
  );
});

test("clears an unfinished public challenge on navigation, reload and a superseding tab sign-in", async ({
  page,
  backend,
  context,
}) => {
  authHandlers(backend);
  await login(page);
  await page.reload();
  await expect(page.getByLabel("User ID")).toHaveValue("");
  await expect(page.getByLabel("Verification code")).toHaveCount(0);
  expect(
    backend.calls.some(({ path }) => path === refresh || path === me),
  ).toBe(false);
  await login(page);
  const sidebar = await context.newPage();
  await login(sidebar);
  await typeCode(sidebar);
  await expect(sidebar).toHaveURL("/customer/dashboard");
  await expect(page.getByLabel("User ID")).toHaveValue("");
  await expect(page.getByLabel("Verification code")).toHaveCount(0);
  expect(
    backend.calls.filter(
      ({ path }) => path === api + "/auth/verify-second-factor",
    ),
  ).toHaveLength(1);
});

test("clears a rotated code and requires a fresh sign-in after a lost second-factor result", async ({
  page,
  backend,
}) => {
  authHandlers(backend);
  const resendPath = api + "/auth/challenges/" + challengeId + "/resend";
  const verifyPath = api + "/auth/verify-second-factor";
  let resends = 0;
  backend.handlers.set(resendPath, (route) =>
    ++resends === 1
      ? route.fulfill({ status: 429, json: { code: "RATE_LIMIT_EXCEEDED" } })
      : route.fulfill({
          json: { ...pending("RESENT", 8), resendOutcome: "REQUESTED" },
        }),
  );
  backend.handlers.set(verifyPath, (route) => route.abort("failed"));
  await login(page);
  const input = page.getByLabel("Verification code");
  await input.fill(digits);
  await page.getByRole("button", { name: "Request another code" }).click();
  await expect(page.getByRole("alert")).toContainText("Too many attempts");
  await expect(input).toHaveValue(digits);
  await page.getByRole("button", { name: "Request another code" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Code request processed." }),
  ).toBeVisible();
  await expect(input).toHaveValue("");
  await typeCode(page, "00012345");
  await expect(page.getByRole("alert")).toContainText(
    "result could not be confirmed",
  );
  await expect(page.getByRole("button", { name: "Verify code" })).toHaveCount(
    0,
  );
  await page.getByRole("button", { name: "Start again" }).click();
  await expect(page.getByLabel("Password", { exact: true })).toHaveValue("");
  expect(backend.calls.filter(({ path }) => path === verifyPath)).toHaveLength(
    1,
  );
  expect(
    backend.calls.some(({ path }) =>
      [refresh, employeeRefresh, me].includes(path),
    ),
  ).toBe(false);
});

test("resumes an already verified Admin password change and renews expired credentials before confirmation", async ({
  page,
  backend,
}) => {
  const change = api + "/auth/employee/change-password";
  const confirmHeading = page.getByRole("heading", {
    name: "Confirm password change",
  });
  const fields = {
    "Current password": originalPassword,
    "New password": changedPassword,
    "Confirm new password": changedPassword,
  };
  let time = Date.now();
  let rotations = 0;
  const advance = async () => {
    time += 300_000;
    await page.clock.setFixedTime(time);
  };
  await page.clock.setFixedTime(time);
  backend.handlers.set(employeeRefresh, (route) =>
    route.fulfill({
      json: {
        ...sessionToken(++rotations),
        expiresAt: new Date(time + 300_000).toISOString(),
      },
    }),
  );
  backend.handlers.set(me, (route) => route.fulfill({ json: identity.ADMIN }));
  let submissions = 0;
  backend.handlers.set(change, (route) => {
    if (route.request().postDataJSON().verificationChallengeId)
      return route.fulfill({ status: 204 });
    return route.fulfill({
      status: 202,
      json:
        ++submissions === 1
          ? pending("SECOND_FACTOR_REQUIRED")
          : {
              ...proof(),
              consumptionExpiresAt: new Date(Date.now() + 60_000).toISOString(),
            },
    });
  });
  backend.handlers.set(change + "/" + challengeId + "/verify", (route) =>
    route.fulfill({ json: proof() }),
  );

  await page.goto("/admin/security");
  await expect(page.getByRole("heading", { name: "Security" })).toBeVisible();
  await advance();
  await fillForm(page, fields);
  await page
    .getByRole("button", { name: "Continue to email verification" })
    .click();
  await typeCode(page);
  await expect(confirmHeading).toBeVisible();
  await page.getByRole("button", { name: "Start again" }).click();
  await expect(
    page.getByLabel("Current password", { exact: true }),
  ).toHaveValue("");
  await fillForm(page, fields);
  await page
    .getByRole("button", { name: "Continue to email verification" })
    .click();
  await expect(confirmHeading).toBeFocused();
  await expect(
    page.getByRole("heading", { name: "Verify your email code" }),
  ).toHaveCount(0);

  const completions = () =>
    backend.calls.filter(
      ({ path, body }) =>
        path === change && JSON.parse(body).verificationChallengeId,
    );
  expect(completions()).toHaveLength(0);
  await advance();
  await page
    .getByRole("button", { name: "Change password", exact: true })
    .click();
  await expect(page).toHaveURL("/employee/login");
  await expect(
    page.getByRole("heading", { name: "Employee sign in" }),
  ).toBeVisible();
  await expect(
    page.getByRole("status").filter({
      hasText: "Password changed. Sign in with your new password.",
    }),
  ).toBeVisible();
  expect(completions()).toHaveLength(1);
  expect(completions()[0].headers.authorization).toBe("Bearer test-bearer-3");
  const ordered = backend.calls.filter(({ path }) =>
    [
      employeeRefresh,
      me,
      change,
      change + "/" + challengeId + "/verify",
    ].includes(path),
  );
  expect(
    ordered.map(({ path, headers }) => [path, headers.authorization]),
  ).toEqual([
    [employeeRefresh, undefined],
    [me, "Bearer test-bearer-1"],
    [employeeRefresh, undefined],
    [me, "Bearer test-bearer-2"],
    [change, "Bearer test-bearer-2"],
    [change + "/" + challengeId + "/verify", "Bearer test-bearer-2"],
    [change, "Bearer test-bearer-2"],
    [employeeRefresh, undefined],
    [me, "Bearer test-bearer-3"],
    [change, "Bearer test-bearer-3"],
  ]);
  ordered.filter(({ path }) => path === employeeRefresh).forEach(cookieCall);
  expect(
    ordered
      .filter(({ path }) => path === me)
      .every(({ body }) => body === null),
  ).toBe(true);
});

test("an explicit invalid bearer on a customer password-change POST requires sign-in without replay", async ({
  page,
  backend,
}) => {
  verified(backend, "CUSTOMER");
  const change = api + "/auth/change-password";
  backend.handlers.set(change, (route) =>
    route.fulfill({
      status: 401,
      headers: { "WWW-Authenticate": 'Bearer error="invalid_token"' },
      json: { code: "AUTHENTICATION_REQUIRED" },
    }),
  );
  await page.goto("/customer/security");
  await fillForm(page, {
    "Current password": originalPassword,
    "New password": changedPassword,
    "Confirm new password": changedPassword,
  });
  await page
    .getByRole("button", { name: "Continue to email verification" })
    .click();
  await expect(page).toHaveURL("/login");
  await expect(page.getByRole("alert")).toContainText("Your session expired");
  await expect(page.getByLabel("Password", { exact: true })).toHaveValue("");
  expect(backend.calls.filter(({ path }) => path === change)).toHaveLength(1);
  expect(backend.calls.filter(({ path }) => path === refresh)).toHaveLength(1);
});
