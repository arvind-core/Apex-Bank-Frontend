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

async function theme(page, mode) {
  await page.getByRole("button", { name: /^Theme:/ }).click();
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
  await expect(page.getByRole("textbox")).toHaveCount(0);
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
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("dialog", { name: "Sign out?" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Sign out" })).toBeFocused();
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
  await page.getByRole("button", { name: "Sign out" }).click();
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
  await page.getByRole("button", { name: "Sign out" }).click();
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
  await page.getByRole("button", { name: "Sign out" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Sign out" })
    .click();
  await expect(page.getByText("Signed out", { exact: true })).toBeVisible();
  await expect(
    other.getByRole("heading", { name: "Customer sign in" }),
  ).toBeVisible();
});
