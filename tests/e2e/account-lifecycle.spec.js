import { expect } from "@playwright/test";
import {
  accountDetail,
  accountId,
  accountPage,
  accountsApiPath,
  dashboardApiPath,
  emptyDashboard,
  openingTypes,
  typesApiPath,
} from "../customer-data";
import {
  instant,
  otp,
  pendingCode,
  proofId,
  verifiedCode,
} from "../lifecycle-data";
import {
  accessibility,
  authHandlers,
  deferred,
  employeeRefresh,
  openSignOut,
  refresh,
  screenshot,
  test,
  theme,
  typeCode,
  verified,
} from "./bank-fixture";

test.use({ trace: "off", reducedMotion: "reduce" });

const accountPagePath = "/customer/accounts";
const accountRoute = (i = 1) => accountPagePath + "/" + accountId(i);
const detail = (i = 1) => accountsApiPath + "/" + accountId(i);
const start = (i = 1) => detail(i) + "/lifecycle-verification";
const verifyCode = (i = 1) => start(i) + "/" + proofId + "/verify";
const final = (operation = "suspend", i = 1) => detail(i) + "/" + operation;
const button = (page, name) => page.getByRole("button", { name, exact: true });
const controls = (page) =>
  page.getByRole("region", { name: "Account controls" });
const currentStatus = (page) =>
  page.getByRole("group", { name: "Current account status" });
const earlierResponse = (page) =>
  controls(page).getByRole("group", { name: "Earlier bank response" });
const step = (page, name) =>
  controls(page).getByRole("heading", { name, exact: true });
const entry = (page) =>
  page.getByRole("textbox", { name: "Email verification code" });
const writes = (backend) =>
  backend.calls.filter(
    ({ method, path }) => method === "POST" && path.startsWith(accountsApiPath),
  );
const reject = (route, status, code, headers) =>
  route.fulfill({
    status,
    headers,
    json: { code, message: "Internal diagnostic containing synthetic details" },
  });

function setup(
  backend,
  { now = Date.now(), initial, detailFailures, includeClosed = false } = {},
) {
  verified(backend, "CUSTOMER");
  let state = initial ?? accountDetail(1, { balance: "12345678901234567.89" });
  let bankNow = now;
  const other = accountDetail(2, { accountType: "CURRENT", balance: 17 });
  const closed = accountDetail(3, {
    status: "CLOSED",
    closedAt: instant(now - 1000),
  });
  backend.handlers.set(typesApiPath, (route) =>
    route.fulfill({ json: openingTypes(false, true) }),
  );
  backend.handlers.set(
    detail(),
    (route) =>
      detailFailures?.(route) ??
      route.fulfill({
        json: state,
        headers: { date: new Date(bankNow).toUTCString() },
      }),
  );
  backend.handlers.set(detail(2), (route) => route.fulfill({ json: other }));
  if (includeClosed)
    backend.handlers.set(detail(3), (route) => route.fulfill({ json: closed }));
  backend.handlers.set(accountsApiPath, (route) => {
    const { searchParams } = new URL(route.request().url());
    const status = searchParams.get("status");
    const type = searchParams.get("accountType");
    const rows = (
      includeClosed ? [state, other, closed] : [state, other]
    ).filter(
      (account) =>
        (!status || status === account.status) &&
        (!type || type === account.accountType),
    );
    return route.fulfill({
      json: accountPage(rows, Number(searchParams.get("page") ?? 0)),
    });
  });
  backend.handlers.set(dashboardApiPath, (route) => {
    const active = state.status === "ACTIVE";
    return route.fulfill({
      json: emptyDashboard({
        savings:
          state.status === "CLOSED"
            ? null
            : {
                accountId: state.accountId,
                accountType: "SAVINGS",
                primary: true,
                status: state.status,
                maskedAccountNumber: "****0001",
                balance: active ? state.balance : null,
              },
        current: {
          accountId: other.accountId,
          accountType: "CURRENT",
          primary: false,
          status: "ACTIVE",
          maskedAccountNumber: "****0002",
          balance: 17,
        },
        combinedActiveBalance: active ? state.balance : 17,
        activeAccountCount: active ? 2 : 1,
        upi: {
          defaultAccountId: state.accountId,
          defaultAvailable: active,
          availableCustomCount: 0,
        },
      }),
    });
  });
  backend.writes.set(start(), (route) =>
    route.fulfill({ json: pendingCode(bankNow) }),
  );
  backend.writes.set(verifyCode(), (route) => {
    expect(route.request().postDataJSON()).toEqual({ code: otp });
    return route.fulfill({ json: verifiedCode(bankNow) });
  });
  function status(next, fields) {
    state = accountDetail(1, {
      balance: state.balance,
      status: next,
      updatedAt: instant(bankNow),
      ...(next === "SUSPENDED" && {
        suspendedUntil: instant(bankNow + 72 * 3_600_000),
      }),
      ...(next === "CLOSED" && { closedAt: instant(bankNow) }),
      ...fields,
    });
    return {
      accountId: state.accountId,
      status: next,
      suspendedUntil: state.suspendedUntil ?? null,
    };
  }
  backend.writes.set(final(), (route) =>
    route.fulfill({ json: status("SUSPENDED") }),
  );
  backend.writes.set(final("reactivate"), (route) =>
    route.fulfill({ json: status("ACTIVE") }),
  );
  return {
    status,
    advance: (ms) => {
      bankNow += ms;
    },
    account: () => state,
  };
}

async function choose(page, duration = "72 hours") {
  await button(page, "Suspend account").click();
  await page.getByRole("radio", { name: duration, exact: true }).check();
  await button(page, "Review suspension").click();
  await expect(step(page, "Review account change")).toBeFocused();
}

async function enterOtp(page) {
  await button(page, "Send verification code").click();
  await expect(step(page, "Enter verification code")).toBeFocused();
  await expect(button(page, "Verify code")).toBeEnabled();
  await entry(page).fill(otp);
  await entry(page).press("Enter");
  await expect(step(page, "Confirm account change")).toBeFocused();
}

async function showDetail(page, i = 1) {
  await page.goto(accountRoute(i));
  await expect(
    page.getByRole("heading", { name: "Account details", level: 1 }),
  ).toBeVisible();
}

async function checkWidth(page) {
  const horizontalOverflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth >
      document.documentElement.clientWidth,
  );
  expect(horizontalOverflow).toBe(false);
}

test("suspends a primary account after keyboard review and explicit confirmation, then refreshes customer views", async ({
  page,
  backend,
  isMobile,
}, testInfo) => {
  setup(backend);
  const photoPath = "/api/v1/customer-profile-photos/view/" + "c".repeat(43);
  const jpeg = await page.evaluate(
    () =>
      document.createElement("canvas").toDataURL("image/jpeg").split(",")[1],
  );
  backend.handlers.set("/api/v1/customers/me", (route) =>
    route.fulfill({
      headers: { "cache-control": "no-store" },
      json: {
        nickname: "Fixture Customer",
        profilePhoto: { available: true, url: photoPath },
      },
    }),
  );
  backend.handlers.set(photoPath, (route) =>
    route.fulfill({
      headers: { "cache-control": "no-store" },
      contentType: "image/jpeg",
      body: Buffer.from(jpeg, "base64"),
    }),
  );
  await page.goto(accountPagePath);
  await page
    .getByRole("combobox", { name: "Status", exact: true })
    .selectOption("ACTIVE");
  await page
    .getByRole("link", { name: "View savings account ending in 0001" })
    .click();
  await expect(step(page, "Account controls")).toBeVisible();
  await theme(page, "Light");
  await expect(button(page, "Profile")).toBeFocused();
  const avatar = button(page, "Profile").locator("img");
  await expect(avatar).toHaveAttribute("src", /^blob:/);
  const avatarSrc = await avatar.getAttribute("src");
  await expect(page.getByText("Amount hidden", { exact: true })).toBeVisible();
  await expect(
    page.getByText("Primary for default phone UPI", { exact: true }),
  ).toBeVisible();
  await button(page, "Suspend account").press("Enter");
  await expect(step(page, "Choose suspension duration")).toBeFocused();
  await expect(page.getByRole("radio", { checked: true })).toHaveCount(0);
  await page.keyboard.press("Tab");
  await expect(
    page.getByRole("radio", { name: "24 hours", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(
    page.getByRole("radio", { name: "Custom", exact: true }),
  ).toBeChecked();
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Unit", { exact: true })).toBeFocused();
  await page.keyboard.press("d");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("textbox", { name: "Whole days" })).toBeFocused();
  await page.keyboard.type("3");
  await page.keyboard.press("Enter");
  await expect(step(page, "Review account change")).toBeFocused();
  await expect(controls(page).getByText("72 hours (3 days)")).toBeVisible();
  await expect(
    controls(page).getByText(
      /financial activity, including account-specific UPI/,
    ),
  ).toBeVisible();
  expect(writes(backend)).toHaveLength(0);
  await accessibility(page);
  await button(page, "Edit duration").press("Enter");
  await expect(page.getByRole("textbox", { name: "Whole days" })).toHaveValue(
    "3",
  );
  await button(page, "Cancel").press("Enter");
  await expect(button(page, "Suspend account")).toBeVisible();
  await button(page, "Suspend account").click();
  await page.getByRole("radio", { name: "Custom", exact: true }).check();
  await page.getByLabel("Whole hours").fill("1e3");
  await page.getByLabel("Whole hours").press("Enter");
  await expect(
    page.getByText("Enter a whole number from 1 to 2160."),
  ).toBeVisible();
  await page.getByLabel("Unit", { exact: true }).selectOption("days");
  await page.getByLabel("Whole days").fill("3");
  await page.getByLabel("Whole days").press("Enter");
  await button(page, "Send verification code").press("Enter");
  await expect(step(page, "Enter verification code")).toBeFocused();
  await accessibility(page);
  await screenshot(page, testInfo, isMobile ? "mobile-otp" : "desktop-otp");
  await entry(page).fill(otp);
  await expect(button(page, "Confirm suspension")).toHaveCount(0);
  await entry(page).press("Enter");
  await expect(step(page, "Confirm account change")).toBeFocused();
  expect(writes(backend)).toHaveLength(2);
  await accessibility(page);
  await theme(page, "Dark");
  await button(page, "Show balances").click();
  await expect(page.getByText(/12,34,56,78,90,12,34,567.89/)).toBeVisible();
  await button(page, "Confirm suspension").evaluate((element) => {
    element.click();
    element.click();
  });
  await expect(step(page, "Bank response received")).toBeVisible();
  await expect(
    page.getByText("Unavailable for spending", { exact: true }),
  ).toBeVisible();
  await expect(avatar).toHaveAttribute("src", avatarSrc);
  const [initiation, verification, commit] = writes(backend);
  expect(writes(backend)).toHaveLength(3);
  expect([initiation.path, verification.path, commit.path]).toEqual([
    start(),
    verifyCode(),
    final(),
  ]);
  expect(JSON.parse(initiation.body)).toEqual({
    operation: "SUSPEND",
    durationHours: 72,
  });
  expect(JSON.parse(commit.body)).toEqual({
    durationHours: 72,
    verificationChallengeId: proofId,
  });
  expect(initiation.headers["idempotency-key"]).toBe(
    commit.headers["idempotency-key"],
  );
  expect(verification.headers["idempotency-key"]).toBeUndefined();
  await expect(page).toHaveURL(accountRoute());
  expect(
    await page.evaluate(() =>
      JSON.stringify([
        history.state,
        { ...localStorage },
        { ...sessionStorage },
      ]),
    ),
  ).not.toContain(commit.headers["idempotency-key"]);
  expect(
    await page.evaluate(() =>
      JSON.stringify([
        history.state,
        { ...localStorage },
        { ...sessionStorage },
      ]),
    ),
  ).not.toContain(proofId);
  await screenshot(
    page,
    testInfo,
    isMobile ? "mobile-suspended-dark" : "desktop-suspended-dark",
  );
  await page.getByRole("link", { name: "Back to accounts" }).click();
  const statusFilter = page.getByRole("combobox", {
    name: "Status",
    exact: true,
  });
  await expect(statusFilter).toHaveValue("ACTIVE");
  await expect(page.getByText("1 account", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("link", { name: "View savings account ending in 0001" }),
  ).toHaveCount(0);
  await statusFilter.selectOption("SUSPENDED");
  await expect(
    page
      .getByRole("link", { name: "View savings account ending in 0001" })
      .getByText("Suspended", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("navigation", { name: /Workspace navigation/i })
    .getByRole("link", { name: "Home", exact: true })
    .click();
  await expect(
    page.getByText("Default phone UPI mapped but unavailable"),
  ).toBeVisible();
  expect(writes(backend)).toHaveLength(3);
});

test("reactivates an account early and explains stopping scheduled closure", async ({
  page,
  backend,
}) => {
  const now = Date.now();
  setup(backend, {
    now,
    initial: accountDetail(1, {
      status: "CLOSURE_COOLING",
      closureCoolingEndsAt: instant(now + 90 * 24 * 3_600_000),
    }),
  });
  await showDetail(page);
  await expect(
    controls(page).getByText(/Time remaining \(approximate\)/),
  ).toBeVisible();
  await expect(controls(page).getByText(/Closure cooling ends/)).toContainText(
    "IST",
  );
  await button(page, "Reactivate account").click();
  await expect(step(page, "Review account change")).toBeFocused();
  await expect(
    controls(page)
      .getByText(/stops the scheduled closure/)
      .last(),
  ).toBeVisible();
  await enterOtp(page);
  await button(page, "Confirm reactivation").click();
  await expect(step(page, "Bank response received")).toBeVisible();
  await expect(
    currentStatus(page).getByText("Active", { exact: true }),
  ).toBeVisible();
  await expect(earlierResponse(page)).toHaveCount(0);
  const [begin, , commit] = writes(backend);
  expect(JSON.parse(begin.body)).toEqual({ operation: "REACTIVATE" });
  expect(JSON.parse(commit.body)).toEqual({ verificationChallengeId: proofId });
  expect(commit.headers["idempotency-key"]).toBe(
    begin.headers["idempotency-key"],
  );
});

test("checks a suspended account on demand after expiry and supports early reactivation on a new suspension", async ({
  page,
  backend,
}) => {
  const now = Date.now();
  await page.clock.install({ time: now });
  const mock = setup(backend, {
    now,
    initial: accountDetail(1, {
      status: "SUSPENDED",
      suspendedUntil: instant(now + 10_000),
    }),
  });
  await showDetail(page);
  await expect(button(page, "Reactivate account")).toBeVisible();
  await expect(button(page, "Suspend account")).toHaveCount(0);
  const before = backend.calls.length;
  mock.status("ACTIVE");
  mock.advance(10_000);
  await page.clock.fastForward(10_000);
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await expect(controls(page).getByText(/Deadline reached/)).toBeVisible();
  await expect(button(page, "Reactivate account")).toHaveCount(0);
  expect(backend.calls).toHaveLength(before);
  await button(page, "Refresh account details").click();
  await expect(button(page, "Suspend account")).toBeVisible();
  expect(writes(backend)).toHaveLength(0);
  mock.status("SUSPENDED");
  await button(page, "Refresh account details").click();
  await button(page, "Reactivate account").click();
  await enterOtp(page);
  await button(page, "Confirm reactivation").click();
  await expect(step(page, "Bank response received")).toBeVisible();
  expect(writes(backend).map(({ path }) => path)).toEqual([
    start(),
    verifyCode(),
    final("reactivate"),
  ]);
});

for (const stage of ["review", "verification"]) {
  test(
    "blocks a cooling deadline during " +
      stage +
      " and preserves closed read access",
    async ({ page, backend }) => {
      const now = Date.now();
      await page.clock.install({ time: now });
      const mock = setup(backend, {
        now,
        initial: accountDetail(1, {
          status: "CLOSURE_COOLING",
          closureCoolingEndsAt: instant(now + 45_000),
        }),
        includeClosed: true,
      });
      const reached = deferred();
      const late = deferred();
      backend.writes.set(verifyCode(), async (route) => {
        reached.resolve();
        await late.promise;
        await route.fulfill({ json: verifiedCode(now) }).catch(() => {});
      });
      await showDetail(page);
      await button(page, "Reactivate account").click();
      if (stage === "verification") {
        await button(page, "Send verification code").click();
        await entry(page).fill(otp);
        await entry(page).press("Enter");
        await reached.promise;
      }
      const detailReads = () =>
        backend.calls.filter(
          ({ method, path }) => path === detail() && method === "GET",
        ).length;
      const beforeExpiry = detailReads();
      mock.advance(45_000);
      mock.status("CLOSED");
      await page.clock.fastForward(45_000);
      late.resolve();
      await expect(step(page, "Review the current account")).toBeVisible();
      await expect(controls(page).getByText(/Deadline reached/)).toBeVisible();
      await expect(currentStatus(page)).toHaveText("Closure in progress");
      await expect(button(page, "Confirm reactivation")).toHaveCount(0);
      await expect(button(page, "Send verification code")).toHaveCount(0);
      expect(detailReads()).toBe(beforeExpiry);
      await button(page, "Refresh account details").click();
      await expect(currentStatus(page)).toHaveText("Closed");
      expect(detailReads()).toBe(beforeExpiry + 1);
      expect(writes(backend)).toHaveLength(stage === "review" ? 0 : 2);
      await showDetail(page, 3);
      await expect(
        controls(page).getByText("Closed accounts remain available to view."),
      ).toBeVisible();
      await expect(button(page, "Reactivate account")).toHaveCount(0);
    },
  );
}

test("does not poll or post when an expired stored status persists", async ({
  page,
  backend,
}) => {
  const now = Date.now();
  await page.clock.install({ time: now });
  const mock = setup(backend, {
    now,
    initial: accountDetail(1, {
      status: "SUSPENDED",
      suspendedUntil: instant(now + 20_000),
    }),
  });
  await showDetail(page);
  await expect(button(page, "Reactivate account")).toBeVisible();
  const count = () =>
    backend.calls.filter(
      ({ method, path }) => path === detail() && method === "GET",
    ).length;
  const first = count();
  mock.advance(20_000);
  await page.clock.fastForward(20_000);
  await expect(controls(page).getByText(/Deadline reached/)).toBeVisible();
  expect(count()).toBe(first);
  mock.advance(60_000);
  await page.clock.fastForward(60_000);
  await expect(button(page, "Reactivate account")).toHaveCount(0);
  expect(count()).toBe(first);
  await button(page, "Refresh account details").click();
  await expect.poll(count).toBe(first + 1);
  expect(writes(backend)).toHaveLength(0);
});

test("updates the current account after a confirmed suspension expires", async ({
  page,
  backend,
}) => {
  const now = Date.now();
  const hour = 3_600_000;
  const until = instant(now + hour);
  await page.clock.install({ time: now });
  const mock = setup(backend, { now });
  backend.writes.set(final(), (route) => {
    expect(route.request().postDataJSON().durationHours).toBe(1);
    return route.fulfill({
      json: mock.status("SUSPENDED", { suspendedUntil: until }),
    });
  });
  const detailReadCount = () =>
    backend.calls.filter(
      ({ method, path }) => path === detail() && method === "GET",
    ).length;
  await showDetail(page);
  await button(page, "Suspend account").click();
  await page.getByRole("radio", { name: "Custom" }).check();
  await page.getByLabel("Whole hours").fill("1");
  await button(page, "Review suspension").click();
  await enterOtp(page);
  await button(page, "Confirm suspension").click();
  await expect(
    currentStatus(page).getByText("Suspended", { exact: true }),
  ).toBeVisible();
  await expect(button(page, "Return to account controls")).toBeEnabled();
  const beforeExpiry = detailReadCount();

  mock.advance(hour + 1000);
  mock.status("ACTIVE");
  await page.clock.fastForward(hour + 1000);
  await expect(controls(page).getByText(/Deadline reached/)).toBeVisible();
  expect(detailReadCount()).toBe(beforeExpiry);
  await button(page, "Refresh account details").click();
  await expect(
    currentStatus(page).getByText("Active", { exact: true }),
  ).toBeVisible();
  await expect(
    controls(page).getByText("The bank confirmed the current account status."),
  ).toHaveCount(0);
  const history = earlierResponse(page);
  await expect(history.locator("time")).toHaveAttribute("datetime", until);
  await expect(controls(page).locator("time")).toHaveCount(1);

  await page.clock.fastForward(60_000);
  expect(detailReadCount()).toBe(beforeExpiry + 1);
  expect(writes(backend).map(({ path }) => path)).toEqual([
    start(),
    verifyCode(),
    final(),
  ]);
  await accessibility(page);
  await button(page, "Return to account controls").press("Enter");
  await expect(controls(page).getByRole("heading", { level: 2 })).toBeFocused();
  await expect(button(page, "Suspend account")).toBeEnabled();
});

test("uses the new detail read when returning to a retained bank response", async ({
  page,
  backend,
}) => {
  const now = Date.now();
  const duration = 72 * 3_600_000;
  await page.clock.install({ time: now });
  const mock = setup(backend, { now });
  backend.writes.set(final(), (route) =>
    route.fulfill({
      json: mock.status("SUSPENDED", {
        suspendedUntil: instant(now + duration),
      }),
    }),
  );
  await showDetail(page);
  await choose(page);
  await enterOtp(page);
  await button(page, "Confirm suspension").click();
  await expect(button(page, "Return to account controls")).toBeEnabled();

  await page.getByRole("link", { name: "Back to accounts" }).click();
  await page
    .getByRole("link", { name: "View current account ending in 0002" })
    .click();
  await expect(button(page, "Suspend account")).toBeEnabled();
  await expect(step(page, "Bank response received")).toHaveCount(0);
  mock.advance(duration + 1000);
  mock.status("ACTIVE");
  await page.clock.fastForward(duration + 1000);
  await page.getByRole("link", { name: "Back to accounts" }).click();
  await page
    .getByRole("link", { name: "View savings account ending in 0001" })
    .click();
  await expect(currentStatus(page)).toHaveText("Active");
  await expect(step(page, "Bank response received")).toBeVisible();
  await expect(earlierResponse(page)).toContainText("Suspended.");
  expect(writes(backend).map(({ path }) => path)).toEqual([
    start(),
    verifyCode(),
    final(),
  ]);
});

test("keeps a changed deadline and later cooling or closure separate from the bank response", async ({
  page,
  backend,
}) => {
  const now = Date.now();
  await page.clock.install({ time: now });
  let delay;
  const mock = setup(backend, {
    now,
    detailFailures: (route) =>
      delay?.promise.then(() =>
        route.fulfill({
          json: mock.account(),
          headers: { date: new Date(now).toUTCString() },
        }),
      ),
  });
  await showDetail(page);
  await choose(page);
  await enterOtp(page);
  await button(page, "Confirm suspension").click();
  await expect(button(page, "Return to account controls")).toBeEnabled();
  const firstDeadline = mock.account().suspendedUntil;
  await expect(earlierResponse(page)).toHaveCount(0);

  const newDeadline = instant(now + 96 * 3_600_000);
  mock.advance(1000);
  mock.status("SUSPENDED", { suspendedUntil: newDeadline });
  delay = deferred();
  await button(page, "Refresh account details").click();
  await expect(
    page.getByRole("group", { name: "Last known account status" }),
  ).toContainText("Suspended");
  await expect(currentStatus(page)).toHaveCount(0);
  await expect(earlierResponse(page).locator("time")).toHaveAttribute(
    "datetime",
    firstDeadline,
  );
  delay.resolve();
  delay = undefined;
  await expect(currentStatus(page)).toHaveText("Suspended");
  await expect(
    controls(page).locator(".lifecycle-deadline time"),
  ).toHaveAttribute("datetime", newDeadline);
  await expect(earlierResponse(page).locator("time")).toHaveAttribute(
    "datetime",
    firstDeadline,
  );

  const coolingUntil = instant(now + 45_000);
  mock.advance(1000);
  mock.status("CLOSURE_COOLING", { closureCoolingEndsAt: coolingUntil });
  await button(page, "Refresh account details").click();
  await expect(currentStatus(page)).toHaveText("Closure in progress");
  await expect(
    controls(page).locator(".lifecycle-deadline time"),
  ).toHaveAttribute("datetime", coolingUntil);
  mock.advance(45_000);
  mock.status("CLOSED");
  await page.clock.fastForward(45_000);
  await expect(controls(page).getByText(/Deadline reached/)).toBeVisible();
  await expect(currentStatus(page)).toHaveText("Closure in progress");
  await button(page, "Refresh account details").click();
  await expect(currentStatus(page)).toHaveText("Closed");
  await expect(controls(page).locator(".lifecycle-deadline")).toHaveCount(0);
  await expect(earlierResponse(page).locator("time")).toHaveAttribute(
    "datetime",
    firstDeadline,
  );
  await button(page, "Return to account controls").press("Enter");
  await expect(controls(page).getByRole("heading", { level: 2 })).toBeFocused();
  await expect(button(page, "Reactivate account")).toHaveCount(0);
  await expect(button(page, "Suspend account")).toHaveCount(0);
  expect(writes(backend)).toHaveLength(3);
});

for (const status of [401, 403, 404]) {
  test(
    "hides the retained bank response after detail access returns " + status,
    async ({ page, backend }) => {
      let accessLost = false;
      setup(backend, {
        detailFailures: (route) =>
          accessLost ? reject(route, status, "ACCESS_UNAVAILABLE") : undefined,
      });
      await showDetail(page);
      await choose(page);
      await enterOtp(page);
      await button(page, "Confirm suspension").click();
      await expect(button(page, "Return to account controls")).toBeEnabled();
      accessLost = true;
      await button(page, "Refresh account details").click();
      const message =
        status === 404
          ? "Account unavailable"
          : status === 403
            ? "Access unavailable"
            : "Sign in again";
      await expect(
        page.getByRole("heading", { name: message, exact: true }),
      ).toBeVisible();
      await expect(page.locator(".detail-summary")).toHaveCount(0);
      await expect(controls(page)).toHaveCount(0);
      if (status === 404) {
        await expect(
          page.getByText(
            "Return to your accounts to choose a different account.",
          ),
        ).toBeVisible();
      } else {
        await expect(page.getByRole("alert")).toBeVisible();
      }
      expect(writes(backend)).toHaveLength(3);
    },
  );
}

test("retires a retry when a newer account read finds the requested status", async ({
  page,
  backend,
}) => {
  const mock = setup(backend);
  backend.writes.set(final(), (route) => route.abort("connectionreset"));
  await showDetail(page);
  await choose(page);
  await enterOtp(page);
  await button(page, "Confirm suspension").click();
  await expect(step(page, "Account change unconfirmed")).toBeVisible();
  await button(page, "Check account").click();
  await expect(button(page, "Retry same request")).toBeEnabled();
  await expect(currentStatus(page)).toHaveText("Active");

  mock.advance(1000);
  mock.status("SUSPENDED");
  await button(page, "Refresh account details").click();
  await expect(currentStatus(page)).toHaveText("Suspended");
  await expect(step(page, "Account checked")).toBeVisible();
  await expect(
    controls(page).getByText(/original request remains unconfirmed/),
  ).toBeVisible();
  await expect(button(page, "Retry same request")).toHaveCount(0);
  await expect(earlierResponse(page)).toHaveCount(0);
  expect(writes(backend)).toHaveLength(3);
});

test("recovers a lost final response with fresh reads and keeps the result on the original account", async ({
  page,
  backend,
}, testInfo) => {
  let readFails = false;
  const mock = setup(backend, {
    detailFailures: (route) =>
      readFails ? reject(route, 503, "SERVICE_UNAVAILABLE") : undefined,
  });
  const reached = deferred();
  const release = deferred();
  backend.writes.set(final(), async (route) => {
    reached.resolve();
    await release.promise;
    mock.status("SUSPENDED");
    readFails = true;
    return route.abort("connectionreset");
  });
  await showDetail(page);
  await choose(page);
  await enterOtp(page);
  await button(page, "Confirm suspension").click();
  await reached.promise;
  await expect(button(page, "Cancel")).toHaveCount(0);
  await page.getByRole("link", { name: "Back to accounts" }).click();
  await page
    .getByRole("link", { name: "View current account ending in 0002" })
    .click();
  release.resolve();
  await expect(button(page, "Suspend account")).toBeEnabled();
  await expect(controls(page).getByText(/result of your request/)).toHaveCount(
    0,
  );
  await page.getByRole("link", { name: "Back to accounts" }).click();
  await page
    .getByRole("link", { name: "View savings account ending in 0001" })
    .click();
  await expect(step(page, "Account change unconfirmed")).toBeVisible();
  await button(page, "Check account").click();
  await expect(
    controls(page).getByText(
      "The account could not be refreshed. Check the account again.",
    ),
  ).toBeVisible();
  await expect(button(page, "Retry same request")).toHaveCount(0);
  await accessibility(page);
  await screenshot(page, testInfo, "recovery");
  readFails = false;
  await button(page, "Check account").click();
  await expect(step(page, "Account checked")).toBeVisible();
  await expect(
    currentStatus(page).getByText("Suspended", { exact: true }),
  ).toBeVisible();
  expect(writes(backend)).toHaveLength(3);
});

test("retains a confirmed write when refresh fails and retries only reads", async ({
  page,
  backend,
}) => {
  let readFails = false;
  let invalidDetail = false;
  const mock = setup(backend, {
    detailFailures: (route) =>
      readFails
        ? reject(route, 503, "SERVICE_UNAVAILABLE")
        : invalidDetail
          ? route.fulfill({ json: accountDetail(2) })
          : undefined,
  });
  backend.writes.set(final(), (route) => {
    readFails = true;
    return route.fulfill({ json: mock.status("SUSPENDED") });
  });
  await showDetail(page);
  await choose(page);
  await enterOtp(page);
  await button(page, "Confirm suspension").click();
  await expect(step(page, "Bank response received")).toBeVisible();
  await expect(
    controls(page).getByText(
      "The account could not be refreshed. Check the account again.",
    ),
  ).toBeVisible();
  await expect(
    earlierResponse(page).getByText("Suspended.", { exact: true }),
  ).toBeVisible();
  readFails = false;
  await button(page, "Check account").click();
  await expect(button(page, "Return to account controls")).toBeEnabled();
  await expect(currentStatus(page)).toHaveText("Suspended");
  await expect(earlierResponse(page)).toHaveCount(0);

  invalidDetail = true;
  await button(page, "Refresh account details").click();
  await expect(
    page.getByRole("heading", { name: "Information unavailable" }),
  ).toBeVisible();
  await expect(currentStatus(page)).toHaveCount(0);
  await expect(step(page, "Bank response received")).toBeVisible();
  await expect(controls(page).locator("time")).toHaveCount(0);
  invalidDetail = false;
  await button(page, "Check account").click();
  await expect(currentStatus(page)).toHaveText("Suspended");
  expect(writes(backend)).toHaveLength(3);
});

test("handles rate limiting, business rejection, and a new reviewed intent", async ({
  page,
  backend,
}) => {
  const now = Date.now();
  await page.clock.install({ time: now });
  setup(backend, { now });
  backend.writes.set(start(), (route) =>
    reject(route, 429, "RATE_LIMITED", { "retry-after": "8" }),
  );
  await showDetail(page);
  await choose(page);
  await button(page, "Send verification code").click();
  await expect(button(page, "Send verification code")).toBeDisabled();
  await expect(
    controls(page).getByText("Wait before trying another account change."),
  ).toBeVisible();
  await page.clock.fastForward(8_500);
  await expect(button(page, "Send verification code")).toBeEnabled();
  backend.writes.set(start(), (route) =>
    reject(route, 409, "ACCOUNT_SUSPENSION_NOT_ALLOWED"),
  );
  await button(page, "Send verification code").click();
  await expect(
    controls(page).getByText(/upcoming payment or linked obligation/),
  ).toBeVisible();
  await button(page, "Return to account controls").click();
  await choose(page, "24 hours");
  backend.writes.set(start(), (route) =>
    route.fulfill({ json: pendingCode(now + 8500) }),
  );
  await enterOtp(page);
  backend.writes.set(final(), (route) =>
    reject(route, 409, "ACCOUNT_SUSPENSION_NOT_ALLOWED"),
  );
  await button(page, "Confirm suspension").click();
  await expect(step(page, "Review the current account")).toBeVisible();
  await expect(
    controls(page).getByText(/upcoming payment or linked obligation/),
  ).toBeVisible();
  const [first, same, changed] = writes(backend);
  expect(same.headers["idempotency-key"]).toBe(
    first.headers["idempotency-key"],
  );
  expect(changed.headers["idempotency-key"]).not.toBe(
    first.headers["idempotency-key"],
  );
  expect(await page.getByText(/Internal diagnostic/).count()).toBe(0);
  expect(writes(backend)).toHaveLength(5);
});

test("protects signed-out deep links, returns after sign-in and hides unavailable accounts", async ({
  page,
  backend,
}) => {
  setup(backend);
  backend.handlers.set(refresh, (route) =>
    reject(route, 401, "INVALID_REFRESH_TOKEN"),
  );
  authHandlers(backend);
  await page.goto(accountRoute());
  await expect(
    page.getByRole("heading", { name: /sign in/i, level: 1 }),
  ).toBeVisible();
  expect(backend.calls.filter(({ path }) => path === detail())).toHaveLength(0);

  // Sign-in with the shared synthetic fixture verifies the safe return path.
  await page.getByLabel("User ID").fill("sample-customer");
  await page
    .getByLabel("Password", { exact: true })
    .fill("Synthetic password only");
  await button(page, "Continue").click();
  await typeCode(page, otp);
  await expect(page).toHaveURL(accountRoute());
  await expect(button(page, "Suspend account")).toBeVisible();
  backend.handlers.set(detail(), (route) =>
    reject(route, 404, "ACCOUNT_NOT_FOUND"),
  );
  await button(page, "Refresh account details").click();
  await expect(
    page.getByRole("heading", { name: "Account unavailable" }),
  ).toBeVisible();
  await expect(button(page, "Suspend account")).toHaveCount(0);
  await openSignOut(page);
  expect(writes(backend)).toHaveLength(0);
});

test("does not mount customer account details for a verified manager", async ({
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
  }, accountRoute());
  await expect(
    page.getByRole("heading", { name: "Access forbidden" }),
  ).toBeVisible();
  expect(backend.calls.filter(({ path }) => path === detail())).toHaveLength(0);
});

test("renders controls and long values without horizontal overflow at target widths and zoom", async ({
  page,
  backend,
  isMobile,
}, testInfo) => {
  setup(backend);
  await showDetail(page);
  await button(page, "Show balances").click();
  await button(page, "Suspend account").click();
  await page.getByRole("radio", { name: "Custom" }).check();
  await page.getByLabel("Whole hours").fill("99999999999");
  await button(page, "Review suspension").click();
  for (const mode of ["Light", "Dark"]) {
    await theme(page, mode);
    for (const width of [320, 390, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await checkWidth(page);
      await expect(
        page.getByText("Enter a whole number from 1 to 2160."),
      ).toBeVisible();
    }
    await page.setViewportSize({ width: isMobile ? 390 : 1440, height: 900 });
    await page.evaluate(() => {
      document.documentElement.style.zoom = "2";
    });
    await checkWidth(page);
    await page.evaluate(() => {
      document.documentElement.style.zoom = "";
    });
    await accessibility(page);
    await screenshot(page, testInfo, "duration-" + mode.toLowerCase());
  }
});

test("editing after verification clears the proof and starts a fresh request", async ({
  page,
  backend,
}) => {
  setup(backend);
  await showDetail(page);
  await choose(page);
  await enterOtp(page);
  await button(page, "Edit duration").click();
  await expect(step(page, "Choose suspension duration")).toBeFocused();
  await expect(button(page, "Confirm suspension")).toHaveCount(0);
  await page.getByRole("radio", { name: "24 hours", exact: true }).check();
  await button(page, "Review suspension").press("Enter");
  expect(writes(backend).length).toBe(2);
  await button(page, "Send verification code").click();
  await expect(step(page, "Enter verification code")).toBeFocused();
  await expect(entry(page)).toHaveValue("");
  const [first, , next] = writes(backend);
  expect(next.headers["idempotency-key"]).not.toBe(
    first.headers["idempotency-key"],
  );
  expect(JSON.parse(next.body)).toEqual({
    operation: "SUSPEND",
    durationHours: 24,
  });
  await button(page, "Cancel").click();
  await expect(button(page, "Suspend account")).toBeEnabled();
  expect(writes(backend).length).toBe(3);
});

test("checks lost verification with the original intent and handles business access errors", async ({
  page,
  backend,
}) => {
  const now = Date.now();
  setup(backend, { now });
  backend.writes.set(verifyCode(), (route) => route.abort("connectionreset"));
  await showDetail(page);
  await choose(page);
  await button(page, "Send verification code").click();
  await expect(button(page, "Verify code")).toBeEnabled();
  await entry(page).fill(otp);
  await entry(page).press("Enter");
  await expect(
    controls(page).getByText(
      "Checking verification status may request another email code.",
    ),
  ).toBeVisible();
  await expect(entry(page)).toHaveCount(0);
  backend.writes.set(start(), (route) =>
    route.fulfill({ json: verifiedCode(now) }),
  );
  await button(page, "Check verification status").click();
  await expect(step(page, "Confirm account change")).toBeFocused();
  const [first, verify, check] = writes(backend);
  expect([first.path, verify.path, check.path]).toEqual([
    start(),
    verifyCode(),
    start(),
  ]);
  expect(first.body).toBe(check.body);
  expect(first.headers["idempotency-key"]).toBe(
    check.headers["idempotency-key"],
  );
  expect(writes(backend).length).toBe(3);
  backend.writes.set(final(), (route) =>
    reject(route, 403, "STRONG_AUTHENTICATION_REQUIRED"),
  );
  await button(page, "Confirm suspension").click();
  await expect(step(page, "Review the current account")).toBeVisible();
  await expect(
    controls(page).getByText(/bank requires current verification/),
  ).toBeVisible();
  await expect(page).toHaveURL(accountRoute());
  await button(page, "Return to account controls").click();
  await choose(page);
  backend.writes.set(start(), (route) =>
    reject(route, 404, "ACCOUNT_NOT_FOUND"),
  );
  await button(page, "Send verification code").click();
  await expect(
    controls(page).getByText("This account is unavailable."),
  ).toBeVisible();
  expect(await page.getByText(/Internal diagnostic/).count()).toBe(0);
  expect(writes(backend).length).toBe(5);
});
