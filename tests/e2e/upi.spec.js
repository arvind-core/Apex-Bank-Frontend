import { expect } from "@playwright/test";
import {
  accountDetail,
  accountId,
  accountPage,
  accountRow,
  accountsApiPath,
  dashboardApiPath,
  emptyDashboard,
} from "../customer-data";
import {
  accessibility,
  challengeId,
  defaultUpiApiPath,
  deferred,
  employeeRefresh,
  fillForm,
  test,
  theme,
  upisApiPath,
  verified,
} from "./bank-fixture";

test.use({ trace: "off" });

const upiPage = "/customer/upi";
const pinStatusPath = upisApiPath + "/pin/status";
const id = accountId(1);
const other = accountId(2);
const phone = (accountId = id) => ({
  upiId: "a1111111-1111-4111-8111-111111111111",
  type: "DEFAULT_PHONE",
  upiAddress: "9500000142@bank-demo",
  accountId,
  status: accountId ? "ACTIVE" : "RESERVED",
  isPrimary: false,
});
const custom = (number, fields) => ({
  upiId: accountId(200 + number),
  type: "CUSTOM",
  upiAddress: number === 1 ? "old@bank-demo" : "second@bank-demo",
  accountId: id,
  status: "ACTIVE",
  isPrimary: false,
  ...fields,
});
const button = (page, name) => page.getByRole("button", { name, exact: true });
const ok = (route, json, status = 200) => route.fulfill({ json, status });

function ledger(
  backend,
  { rows = [1, 2], items = [phone()], status = {} } = {},
) {
  verified(backend, "CUSTOMER");
  const state = { items, rows, status, upiStatus: 200, configured: false };
  backend.upis.set("GET " + pinStatusPath, (route) =>
    route.fulfill({
      json: { configured: state.configured },
      headers: { "cache-control": "no-store, private" },
    }),
  );
  const fields = (n) => ({
    status: state.status[n] ?? "ACTIVE",
    accountType: n === 1 ? "SAVINGS" : "CURRENT",
    isPrimaryForDefaultPhoneUpi:
      state.items.find(({ type }) => type === "DEFAULT_PHONE")?.accountId ===
      accountId(n),
    ...(state.status[n] === "SUSPENDED" && {
      suspendedUntil: "2030-01-01T00:00:00Z",
    }),
    ...(state.status[n] === "CLOSURE_COOLING" && {
      closureCoolingEndsAt: "2030-01-01T00:00:00Z",
    }),
  });
  backend.upis.set("GET " + upisApiPath, (route) =>
    state.upiStatus === 200
      ? ok(route, { items: state.items })
      : ok(route, { code: "FORBIDDEN" }, state.upiStatus),
  );
  backend.handlers.set(accountsApiPath, (route) => {
    const params = new URL(route.request().url()).searchParams;
    const page = Number(params.get("page"));
    const filtered = state.rows
      .map((n) => accountRow(n, fields(n)))
      .filter(
        (row) =>
          (!params.has("status") || params.get("status") === row.status) &&
          (!params.has("accountType") ||
            params.get("accountType") === row.accountType),
      );
    return ok(
      route,
      accountPage(
        filtered.slice(page * 20, page * 20 + 20),
        page,
        filtered.length,
      ),
    );
  });
  for (const n of rows)
    backend.handlers.set(accountsApiPath + "/" + accountId(n), (route) =>
      ok(route, accountDetail(n, fields(n))),
    );
  backend.handlers.set(dashboardApiPath, (route) => {
    const dest =
      state.items.find(({ type }) => type === "DEFAULT_PHONE")?.accountId ??
      null;
    return ok(
      route,
      emptyDashboard({
        upi: {
          defaultAccountId: dest,
          defaultAvailable:
            dest !== null &&
            state.rows.some(
              (n) => dest === accountId(n) && fields(n).status === "ACTIVE",
            ),
          availableCustomCount: state.items.filter(
            (item) =>
              item.type === "CUSTOM" &&
              state.rows.some(
                (n) =>
                  accountId(n) === item.accountId &&
                  fields(n).status === "ACTIVE",
              ),
          ).length,
          detailPath: "/api/v1/upis",
        },
      }),
    );
  });
  return state;
}

function pinChallenge(status, extra) {
  const now = Date.now();
  const expiresAt = new Date(now + 180_000).toISOString();
  return {
    status,
    challengeId,
    expiresAt,
    serverTime: new Date(now).toISOString(),
    ...(status === "VERIFIED"
      ? { consumptionExpiresAt: expiresAt }
      : {
          codeLength: 6,
          resendAvailableAt: new Date(now + 30_000).toISOString(),
        }),
    ...extra,
  };
}

test("reviews creation, custom primary and schedule-aware removal using stable IDs", async ({
  page,
  backend,
}) => {
  const first = custom(1, { isPrimary: true });
  const state = ledger(backend, {
    items: [phone(), first, custom(8, { accountId: other, isPrimary: true })],
  });
  const created = custom(2, { upiAddress: "mixed.name@new-configured-bank" });
  const createPath = accountsApiPath + "/" + id + "/upis";
  backend.upis.set("POST " + createPath, async (route) => {
    expect(route.request().postDataJSON()).toEqual({ prefix: "mixed.name" });
    state.items.push(created);
    return ok(route, created, 201);
  });
  backend.upis.set(
    "POST " + upisApiPath + "/" + created.upiId + "/set-primary",
    (route) => {
      state.items = state.items.map((row) =>
        row.upiId === first.upiId
          ? { ...row, isPrimary: false }
          : row.upiId === created.upiId
            ? { ...row, isPrimary: true }
            : row,
      );
      return ok(route, { ...created, isPrimary: true });
    },
  );
  let deletionReads = 0;
  backend.upis.set("DELETE " + upisApiPath + "/" + created.upiId, (route) => {
    const confirmed = new URL(route.request().url()).search;
    deletionReads += 1;
    if (!confirmed)
      return ok(
        route,
        {
          code: "SCHEDULED_PAYMENT_DELETION_CONFIRMATION_REQUIRED",
          details: { affectedScheduledPaymentCount: 2 },
        },
        409,
      );
    expect(deletionReads).toBe(3);
    state.items = state.items.filter((row) => row.upiId !== created.upiId);
    return route.fulfill({ status: 204 });
  });
  await page.goto("/customer/dashboard");
  await page.getByRole("link", { name: "Manage UPI" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "UPI management",
  );
  await accessibility(page);
  const savings = page.getByRole("region", { name: /Savings account/ });
  await button(savings, "Add custom UPI").click();
  await page.getByLabel("Custom UPI prefix", { exact: true }).fill("ABC\n");
  await button(page, "Review custom UPI").click();
  await expect(page.getByRole("alert")).toContainText("reserved");
  await page.getByLabel("Custom UPI prefix", { exact: true }).fill("12345678");
  await button(page, "Review custom UPI").click();
  await expect(page.getByRole("alert")).toContainText("reserved");
  expect(
    backend.calls.filter(
      ({ method, path }) => method === "POST" && path === createPath,
    ),
  ).toHaveLength(0);
  await page
    .getByLabel("Custom UPI prefix", { exact: true })
    .fill("MiXeD.NaMe");
  await expect(page.getByText("mixed.name", { exact: true })).toBeVisible();
  await button(page, "Review custom UPI").click();
  await expect(button(page, "Cancel")).toBeFocused();
  await button(page, "Edit prefix").click();
  await expect(
    page.getByLabel("Custom UPI prefix", { exact: true }),
  ).toHaveValue("mixed.name");
  await button(page, "Review custom UPI").click();
  await button(page, "Create custom UPI").click();
  const row = savings
    .getByRole("listitem")
    .filter({ hasText: created.upiAddress });
  await expect(row).toBeVisible();
  await button(row, "Set custom primary").click();
  await expect(page.getByRole("dialog")).toContainText(first.upiAddress);
  await button(page, "Set as custom primary").click();
  await expect(row.getByText("Custom primary")).toBeVisible();
  await expect(
    page
      .getByRole("region", { name: /Current account/ })
      .getByText("Custom primary"),
  ).toBeVisible();
  await button(row, "Remove UPI").click();
  await expect(button(page, "Cancel")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(button(row, "Remove UPI")).toBeFocused();
  expect(deletionReads).toBe(0);
  await button(row, "Remove UPI").click();
  await button(page.getByRole("dialog"), "Remove custom UPI").click();
  await expect(page.getByRole("dialog")).toContainText(
    "Outgoing schedules observed",
  );
  await expect(button(page, "Cancel")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(deletionReads).toBe(1);
  await button(row, "Remove UPI").click();
  await button(page.getByRole("dialog"), "Remove custom UPI").click();
  await button(page, "Remove UPI and affected schedules").click();
  await expect(
    page.getByText("The bank confirmed the custom UPI removal."),
  ).toBeVisible();
  await expect(row).toHaveCount(0);
  await expect(
    savings.getByText("Custom primary", { exact: true }),
  ).toHaveCount(0);
  expect(
    backend.calls
      .filter(({ method }) => method === "DELETE")
      .map(({ search }) => search),
  ).toEqual(["", "", "?confirmScheduledPaymentDeletion=true"]);
});

test("remaps an unavailable destination to an account reached on a later page", async ({
  page,
  backend,
}) => {
  const available = 21;
  const selected = accountId(available);
  const state = ledger(backend, {
    rows: Array.from({ length: available }, (_, i) => i + 1),
    items: [phone(), custom(1)],
    status: Object.fromEntries(
      Array.from({ length: 20 }, (_, i) => [
        i + 1,
        i === 0 ? "SUSPENDED" : "CLOSED",
      ]),
    ),
  });
  backend.upis.set("PATCH " + defaultUpiApiPath, (route) => {
    expect(route.request().postDataJSON()).toEqual({ accountId: selected });
    state.items = [phone(selected), custom(1)];
    return ok(route, { accountId: selected, upiAddress: phone().upiAddress });
  });
  await page.goto(upiPage);
  await expect(
    page.getByText("Mapped but unavailable for phone payments"),
  ).toBeVisible();
  const group = page.getByRole("region", { name: /Savings account/ });
  await expect(group.getByText("Unavailable for payments")).toBeVisible();
  await expect(button(group, "Remove UPI")).toBeEnabled();
  await expect(button(group, "Set custom primary")).toBeDisabled();
  await button(page, "Load more accounts").click();
  await page.getByLabel("New default destination").selectOption(selected);
  await button(page, "Review default destination").click();
  await expect(page.getByRole("dialog")).toContainText("Current destination");
  await button(page, "Change default destination").click();
  await expect(
    page.getByText("Available for phone payments", { exact: true }),
  ).toBeVisible();
  expect(
    backend.calls.filter(
      ({ method, path }) => method === "PATCH" && path === defaultUpiApiPath,
    ),
  ).toHaveLength(1);
  for (const account of [id, selected])
    expect(
      backend.calls.filter(
        ({ method, path }) =>
          method === "GET" && path === accountsApiPath + "/" + account,
      ).length,
    ).toBeGreaterThanOrEqual(2);
});

test("reserved phone UPI has no account requirement for three-stage PIN setup", async ({
  page,
  backend,
}) => {
  const consoleLines = [];
  page.on("console", (message) => consoleLines.push(message.text()));
  const state = ledger(backend, { rows: [], items: [phone(null)] });
  const actionPath = upisApiPath + "/pin/setup";
  const codePath = upisApiPath + "/pin/challenges/" + challengeId + "/verify";
  const firstPin = "012345";
  const code = "001291";
  let completed = 0;
  backend.upis.set("POST " + actionPath, (route) => {
    const body = route.request().postDataJSON();
    if (!body.verificationChallengeId) {
      expect(body).toEqual({ newPin: firstPin });
      return ok(route, pinChallenge("SECOND_FACTOR_REQUIRED"), 202);
    }
    expect(body).toEqual({
      newPin: firstPin,
      verificationChallengeId: challengeId,
    });
    completed += 1;
    state.configured = true;
    return route.fulfill({ status: 204 });
  });
  backend.upis.set("POST " + codePath, (route) => {
    expect(route.request().postDataJSON()).toEqual({ code });
    return ok(route, pinChallenge("VERIFIED"));
  });
  await page.goto(upiPage);
  await expect(page.getByText("Reserved without a destination")).toBeVisible();
  await expect(page.getByRole("link", { name: "Open account" })).toBeVisible();
  await theme(page, "Dark");
  await accessibility(page);
  await expect(button(page, "Change UPI PIN")).toHaveCount(0);
  await expect(button(page, "Reset UPI PIN")).toHaveCount(0);
  await button(page, "Setup UPI PIN").click();
  await expect(
    page.getByRole("heading", { name: "Setup UPI PIN" }),
  ).toBeFocused();
  await fillForm(page, {
    "New UPI PIN": firstPin,
    "Confirm new UPI PIN": "123456",
  });
  await button(page, "Request email code").click();
  await expect(page.getByRole("alert")).toContainText("must match");
  await page.getByLabel("Confirm new UPI PIN", { exact: true }).fill(firstPin);
  await button(page, "Request email code").click();
  await expect(
    page.getByRole("heading", { name: "Verify your email code" }),
  ).toBeFocused();
  await expect(button(page, "Request email code again")).toBeDisabled();
  await fillForm(page, { "Email verification code": code });
  await page.getByLabel("Email verification code").press("Enter");
  await expect(
    page.getByRole("heading", { name: "Confirm the PIN update" }),
  ).toBeFocused();
  expect(completed).toBe(0);
  await accessibility(page);
  await button(page, "Confirm UPI PIN update").click();
  await expect(
    page.getByText("The bank confirmed the UPI PIN update."),
  ).toBeVisible();
  expect(completed).toBe(1);
  await expect(button(page, "Change UPI PIN")).toBeEnabled();
  await expect(button(page, "Reset UPI PIN")).toBeEnabled();
  await expect(button(page, "Setup UPI PIN")).toHaveCount(0);
  expect(
    backend.calls.filter(({ path }) => path === pinStatusPath),
  ).toHaveLength(2);
  const visible = await page.locator("body").innerText();
  for (const secret of [firstPin, code, challengeId])
    expect(visible).not.toContain(secret);
  const stored = await page.evaluate(() =>
    JSON.stringify([history.state, { ...localStorage }, { ...sessionStorage }]),
  );
  for (const secret of [firstPin, code, challengeId])
    expect(stored).not.toContain(secret);
  for (const secret of [firstPin, code, challengeId]) {
    expect(consoleLines.join("\n")).not.toContain(secret);
    expect(page.url()).not.toContain(secret);
  }
});

test("withholds PIN actions until a valid status arrives and respects server retry waits", async ({
  page,
  backend,
}) => {
  ledger(backend);
  const gate = deferred();
  let response = { configured: "false" };
  let reads = 0;
  backend.upis.set("GET " + pinStatusPath, async (route) => {
    reads++;
    await gate.promise;
    return route.fulfill({
      status: response.status ?? 200,
      json: response,
      headers: {
        "cache-control": "no-store, private",
        ...(response.status && { "retry-after": "10" }),
      },
    });
  });
  await page.clock.install();
  await page.goto(upiPage);
  const panel = page.getByRole("region", { name: "UPI PIN", exact: true });
  const choices = panel
    .locator("button")
    .filter({ hasText: /^(Setup|Change|Reset) UPI PIN$/ });
  await expect(panel.getByText("Checking UPI PIN status…")).toBeVisible();
  await expect(choices).toHaveCount(0);
  gate.resolve();
  await expect(panel.getByRole("alert")).toContainText("unexpected response");
  await expect(choices).toHaveCount(0);
  const retry = button(panel, "Try again");
  for (const status of [429, 503]) {
    response = { status };
    await retry.click();
    await expect(retry).toBeDisabled();
    await expect(choices).toHaveCount(0);
    const before = reads;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.clock.runFor(100);
    expect(reads).toBe(before);
    await page.clock.fastForward(10_000);
    await expect(retry).toBeEnabled();
  }
  response = { configured: true };
  await retry.click();
  await expect(button(panel, "Change UPI PIN")).toBeEnabled();
  await expect(button(panel, "Reset UPI PIN")).toBeEnabled();
  await expect(button(panel, "Setup UPI PIN")).toHaveCount(0);
  response = { status: 403 };
  await button(panel, "Refresh PIN status").click();
  await expect(
    panel.getByRole("heading", { name: "Access unavailable" }),
  ).toBeVisible();
  await expect(choices).toHaveCount(0);
});

for (const action of ["change", "reset"]) {
  test(
    "reconciles " + action + " without exposing setup or replaying completion",
    async ({ page, backend }) => {
      ledger(backend).configured = true;
      const path = upisApiPath + "/pin/" + action;
      const fields = {
        "New UPI PIN": "012345",
        "Confirm new UPI PIN": "012345",
        ...(action === "change" && { "Current UPI PIN": "654321" }),
      };
      backend.upis.set("POST " + path, (route) =>
        route.request().postDataJSON().verificationChallengeId
          ? route.fulfill({ status: 204 })
          : ok(route, pinChallenge("VERIFIED"), 202),
      );
      await page.goto(upiPage);
      await expect(button(page, "Setup UPI PIN")).toHaveCount(0);
      await button(
        page,
        action === "change" ? "Change UPI PIN" : "Reset UPI PIN",
      ).click();
      await fillForm(page, fields);
      await button(page, "Request email code").click();
      await button(page, "Confirm UPI PIN update").click();
      await expect(
        page.getByText("The bank confirmed the UPI PIN update."),
      ).toBeVisible();
      await expect(button(page, "Change UPI PIN")).toBeEnabled();
      await expect(button(page, "Reset UPI PIN")).toBeEnabled();
      await expect(button(page, "Setup UPI PIN")).toHaveCount(0);
      expect(
        backend.calls.filter((call) => call.path === pinStatusPath),
      ).toHaveLength(2);
      await page.reload();
      await expect(button(page, "Change UPI PIN")).toBeEnabled();
      expect(backend.calls.filter((call) => call.path === path)).toHaveLength(
        2,
      );
    },
  );
}

test("rechecks conflicting PIN actions and keeps change blocked during the bank wait", async ({
  page,
  backend,
}) => {
  const state = ledger(backend);
  const setup = upisApiPath + "/pin/setup";
  const change = upisApiPath + "/pin/change";
  backend.upis.set("POST " + setup, (route) => {
    state.configured = true;
    return ok(route, { code: "UPI_PIN_ALREADY_SET" }, 409);
  });
  let blocked = true;
  backend.upis.set("POST " + change, (route) => {
    if (blocked)
      return route.fulfill({
        status: 429,
        json: { code: "UPI_PIN_TEMPORARILY_BLOCKED" },
        headers: { "retry-after": "15" },
      });
    state.configured = false;
    return ok(route, { code: "UPI_PIN_NOT_SET" }, 409);
  });
  await page.clock.install();
  await page.goto(upiPage);
  const enter = async (name) => {
    await button(page, name).click();
    await fillForm(page, {
      "New UPI PIN": "012345",
      "Confirm new UPI PIN": "012345",
      ...(name === "Change UPI PIN" && { "Current UPI PIN": "654321" }),
    });
    await button(page, "Request email code").click();
  };
  await enter("Setup UPI PIN");
  await expect(button(page, "Change UPI PIN")).toBeEnabled();
  await expect(button(page, "Setup UPI PIN")).toHaveCount(0);
  await enter("Change UPI PIN");
  await expect(button(page, "Change UPI PIN")).toBeDisabled();
  await expect(button(page, "Reset UPI PIN")).toBeEnabled();
  await expect(button(page, "Setup UPI PIN")).toHaveCount(0);
  blocked = false;
  await page.clock.fastForward(15_000);
  await enter("Change UPI PIN");
  await expect(button(page, "Setup UPI PIN")).toBeEnabled();
  await expect(button(page, "Change UPI PIN")).toHaveCount(0);
  await expect(button(page, "Reset UPI PIN")).toHaveCount(0);
  expect(backend.calls.filter(({ path }) => path === change)).toHaveLength(2);
});

test("a dispatched PIN final request remains unconfirmed after navigation and never replays", async ({
  page,
  backend,
}) => {
  ledger(backend).configured = true;
  const final = deferred();
  let completed = 0;
  const pin = "054321";
  const path = upisApiPath + "/pin/reset";
  backend.upis.set("POST " + path, async (route) => {
    const body = route.request().postDataJSON();
    if (!body.verificationChallengeId)
      return ok(route, pinChallenge("VERIFIED"), 202);
    expect(body).toEqual({ newPin: pin, verificationChallengeId: challengeId });
    completed += 1;
    await final.promise;
    return route.abort("failed");
  });
  await page.goto(upiPage);
  await button(page, "Reset UPI PIN").click();
  await fillForm(page, { "New UPI PIN": pin, "Confirm new UPI PIN": pin });
  await button(page, "Request email code").click();
  await expect(
    page.getByRole("heading", { name: "Confirm the PIN update" }),
  ).toBeFocused();
  expect(completed).toBe(0);
  await button(page, "Confirm UPI PIN update").click();
  await expect.poll(() => completed).toBe(1);
  await page
    .getByRole("link", { name: "Accounts", exact: true })
    .last()
    .click();
  final.resolve();
  await page.getByRole("link", { name: "Manage UPI" }).click();
  await expect(
    page.getByText(/PIN update outcome is unconfirmed/),
  ).toBeVisible();
  await expect(page.getByLabel("New UPI PIN", { exact: true })).toHaveCount(0);
  expect(completed).toBe(1);
});

test("a hard UPI read denial clears cached addresses and controls", async ({
  page,
  backend,
}) => {
  const state = ledger(backend, { items: [phone(), custom(1)] });
  await page.goto(upiPage);
  await expect(
    page.getByText(custom(1).upiAddress, { exact: true }),
  ).toBeVisible();
  state.upiStatus = 403;
  await button(page, "Check again").click();
  await expect(
    page.getByRole("heading", { name: "Access unavailable" }),
  ).toBeVisible();
  await expect(
    page.getByText(custom(1).upiAddress, { exact: true }),
  ).toHaveCount(0);
  await expect(button(page, "Remove UPI")).toHaveCount(0);
  await expect(button(page, "Setup UPI PIN")).toBeEnabled();
});

test("wraps a long address and copies only on request at a narrow width", async ({
  page,
  backend,
}) => {
  const longAddress = "a".repeat(30) + "@" + "b".repeat(63);
  ledger(backend, { items: [phone(), custom(1, { upiAddress: longAddress })] });
  await page.setViewportSize({ width: 320, height: 750 });
  await page.addInitScript(() => {
    window.copiedUpi = [];
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (text) => {
          window.copiedUpi.push(text);
        },
      },
    });
  });
  await page.goto("/customer/accounts/" + id);
  const address = page.getByText(longAddress, { exact: true });
  await expect(address).toBeVisible();
  expect(await page.evaluate(() => window.copiedUpi)).toEqual([]);
  await button(page, "Copy UPI address " + longAddress).click();
  await expect(page.getByText("UPI address copied.")).toBeVisible();
  expect(await page.evaluate(() => window.copiedUpi)).toEqual([longAddress]);
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => {
      throw new DOMException("Clipboard unavailable", "NotAllowedError");
    };
  });
  await button(page, "Copy UPI address " + longAddress).click();
  await expect(page.getByText(/Could not copy the UPI address/)).toBeVisible();
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "125%";
  });
  await expect(address).toBeVisible();
  const overflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
  await accessibility(page);
});

test("keeps a change receipt after refresh fails and recovers with GET only", async ({
  page,
  backend,
}) => {
  const target = custom(1);
  const state = ledger(backend, { items: [phone(), target] });
  const path = upisApiPath + "/" + target.upiId + "/set-primary";
  backend.upis.set("POST " + path, (route) => {
    state.items[1] = { ...target, isPrimary: true };
    state.upiStatus = 503;
    return ok(route, state.items[1]);
  });
  await page.goto(upiPage);
  await button(page, "Set custom primary").click();
  await button(page, "Set as custom primary").click();
  await expect(
    page.getByText("The bank confirmed the custom primary selection."),
  ).toBeVisible();
  await expect(
    page.getByText(
      "The latest bank records could not be refreshed. Use Check again.",
    ),
  ).toBeVisible();
  await expect(button(page, "Set custom primary")).toBeDisabled();
  state.upiStatus = 200;
  await button(page, "Check again").click();
  await expect(page.getByText("Custom primary", { exact: true })).toBeVisible();
  await expect(
    page.getByText(
      "The latest bank records could not be refreshed. Use Check again.",
    ),
  ).toHaveCount(0);
  expect(
    backend.calls.filter(
      (call) => call.method === "POST" && call.path === path,
    ),
  ).toHaveLength(1);
});

for (const role of ["MANAGER", "ADMIN"]) {
  test("blocks UPI deep links for " + role, async ({ page, backend }) => {
    verified(backend, role, employeeRefresh);
    await page.goto("/" + role.toLowerCase() + "/dashboard");
    await expect(button(page, "Profile")).toBeVisible();
    await page.evaluate((destination) => {
      history.pushState({}, "", destination);
      window.dispatchEvent(new PopStateEvent("popstate"));
    }, upiPage);
    await expect(
      page.getByRole("heading", { name: "Access forbidden" }),
    ).toBeVisible();
    expect(
      backend.calls.filter(({ path }) => path.startsWith(upisApiPath)),
    ).toHaveLength(0);
  });
}

test("reflects external cooling, reactivation and final closure from bank data", async ({
  page,
  backend,
}) => {
  const target = custom(1);
  const state = ledger(backend, {
    items: [phone(), target],
    status: { 1: "CLOSURE_COOLING" },
  });
  await page.goto(upiPage);
  await expect(
    page.getByText("Mapped but unavailable for phone payments"),
  ).toBeVisible();
  await expect(
    page.getByText(target.upiAddress, { exact: true }),
  ).toBeVisible();
  state.status[1] = "ACTIVE";
  await button(page, "Check again").click();
  await expect(
    page.getByText("Available for phone payments", { exact: true }),
  ).toBeVisible();
  state.status[1] = "CLOSED";
  state.items = [phone(null)];
  await button(page, "Check again").click();
  await expect(page.getByText("Reserved without a destination")).toBeVisible();
  await expect(page.getByText(target.upiAddress, { exact: true })).toHaveCount(
    0,
  );
  expect(
    backend.calls.filter(
      ({ path, method }) => path.startsWith(upisApiPath) && method !== "GET",
    ),
  ).toHaveLength(0);
});

test("reconciles a lost removal without attributing it to this browser", async ({
  page,
  backend,
}) => {
  const target = custom(1);
  const state = ledger(backend, { items: [phone(), target] });
  const path = upisApiPath + "/" + target.upiId;
  backend.upis.set("DELETE " + path, (route) => {
    state.items[1] = custom(2, { upiAddress: target.upiAddress });
    return route.abort("failed");
  });
  await page.goto(upiPage);
  await button(page, "Remove UPI").click();
  await button(page, "Remove custom UPI").click();
  await expect(page.getByText(/bank outcome is unconfirmed/)).toBeVisible();
  await expect(
    page.getByText("The reviewed UPI is no longer in the bank’s list."),
  ).toBeVisible();
  await expect(
    page.getByText(target.upiAddress, { exact: true }),
  ).toBeVisible();
  await button(page, "Check again").click();
  await expect(
    page.getByText("The reviewed UPI is no longer in the bank’s list."),
  ).toBeVisible();
  expect(
    backend.calls
      .filter(({ method }) => method === "DELETE")
      .map(({ path, search }) => [path, search]),
  ).toEqual([[path, ""]]);
});

const readsOf = (backend, path) =>
  backend.calls.filter((call) => call.method === "GET" && call.path === path);

test("quarantines a non-default custom UPI at its closure deadline and reconciles on demand", async ({
  page,
  backend,
}) => {
  const now = Math.floor(Date.now() / 1000) * 1000;
  await page.clock.install({ time: now });
  const deadline = new Date(now + 10_000).toISOString();
  const target = custom(1, { accountId: other });
  const state = ledger(backend, {
    items: [phone(), target],
    status: { 2: "CLOSURE_COOLING" },
  });
  const detailPath = accountsApiPath + "/" + other;
  backend.handlers.set(detailPath, (route) =>
    ok(
      route,
      accountDetail(2, {
        status: state.status[2],
        accountType: "CURRENT",
        ...(state.status[2] === "CLOSURE_COOLING"
          ? { closureCoolingEndsAt: deadline }
          : { closedAt: deadline }),
      }),
    ),
  );
  await page.goto(upiPage);
  const address = page.getByText(target.upiAddress, { exact: true });
  const group = page.getByRole("region", { name: /Current account/ });
  await expect(address).toBeVisible();
  await expect(group.getByText("Unavailable for payments")).toBeVisible();
  const detailReads = readsOf(backend, detailPath).length;
  expect(readsOf(backend, upisApiPath)).toHaveLength(1);

  state.status[2] = "CLOSED";
  state.items = [phone()];
  await page.clock.fastForward(15_000);
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await expect(group.getByText(/Account deadline reached/)).toBeVisible();
  await expect(
    button(group, "Copy UPI address " + target.upiAddress),
  ).toBeDisabled();
  expect(readsOf(backend, detailPath)).toHaveLength(detailReads);
  expect(readsOf(backend, upisApiPath)).toHaveLength(1);
  await button(page, "Check again").click();
  await expect(address).toHaveCount(0);
  expect(detailReads).toBe(1);
  await expect.poll(() => readsOf(backend, detailPath).length).toBe(2);
  await expect.poll(() => readsOf(backend, accountsApiPath).length).toBe(2);
  expect(readsOf(backend, upisApiPath)).toHaveLength(2);
  const mapped = page.getByRole("region", { name: "Default phone UPI" });
  await expect(
    mapped.getByText("Available for phone payments", { exact: true }),
  ).toBeVisible();
  await expect(mapped).toContainText("Savings account");
  expect(
    backend.calls.filter(
      ({ method, path }) =>
        method !== "GET" && !path.startsWith("/api/v1/auth/"),
    ),
  ).toEqual([]);
});

test("honors a UPI list wait after the unused query is evicted", async ({
  page,
  backend,
}) => {
  const now = Math.floor(Date.now() / 1000) * 1000;
  await page.clock.install({ time: now });
  ledger(backend);
  let rateLimited = true;
  backend.upis.set("GET " + upisApiPath, (route) =>
    rateLimited
      ? route.fulfill({
          status: 429,
          json: { code: "RATE_LIMIT_EXCEEDED" },
          headers: { "Retry-After": "180" },
        })
      : ok(route, { items: [phone()] }),
  );

  await page.goto(upiPage);
  await expect(page.getByText(/Too many requests/)).toBeVisible();
  expect(readsOf(backend, upisApiPath)).toHaveLength(1);
  await page
    .getByRole("link", { name: "Accounts", exact: true })
    .last()
    .click();
  await expect(
    page.getByRole("heading", { name: "Accounts", exact: true }),
  ).toBeVisible();
  await expect.poll(() => readsOf(backend, accountsApiPath).length).toBe(2);
  await page.clock.runFor(100);
  await page.clock.fastForward(70_000);
  await page.getByRole("link", { name: "Manage UPI" }).click();
  await expect(page.getByText(/Too many requests/)).toBeVisible();
  expect(readsOf(backend, upisApiPath)).toHaveLength(1);

  await expect(button(page, "Check again")).toBeDisabled();
  await page.clock.fastForward(111_000);
  await expect(button(page, "Check again")).toBeEnabled();
  expect(readsOf(backend, upisApiPath)).toHaveLength(1);
  rateLimited = false;
  await button(page, "Check again").click();
  await expect(
    page.getByText(phone().upiAddress, { exact: true }),
  ).toBeVisible();
  expect(readsOf(backend, upisApiPath)).toHaveLength(2);
});

test("quarantines an elapsed custom address through a delayed and failed bank refresh", async ({
  page,
  backend,
}) => {
  const now = Math.floor(Date.now() / 1000) * 1000;
  await page.clock.install({ time: now });
  const endTime = now + 20_000;
  const end = new Date(endTime).toISOString();
  const target = custom(1, { accountId: other });
  const state = ledger(backend, {
    items: [phone(), target],
    status: { 2: "CLOSURE_COOLING" },
  });
  const path = accountsApiPath + "/" + other;
  backend.handlers.set(path, (route) =>
    route.fulfill({
      headers: { Date: new Date(now).toUTCString() },
      json: accountDetail(2, {
        status: state.status[2],
        accountType: "CURRENT",
        ...(state.status[2] === "CLOSED"
          ? { closedAt: end }
          : { closureCoolingEndsAt: end }),
      }),
    }),
  );
  const refresh = deferred();
  let upiRequest = 0;
  backend.upis.set("GET " + upisApiPath, async (route) => {
    upiRequest += 1;
    if (upiRequest === 2) {
      await refresh.promise;
      return ok(route, { code: "UNAVAILABLE" }, 503);
    }
    return ok(route, { items: state.items });
  });

  await page.goto(upiPage);
  const copy = button(page, "Copy UPI address " + target.upiAddress);
  const group = page.getByRole("region", { name: /Current account/ });
  await expect(copy).toBeEnabled();
  await expect(button(group, "Remove UPI")).toBeEnabled();
  await page.clock.pauseAt(endTime - 5);
  await copy.focus();
  await expect(copy).toBeFocused();
  expect(readsOf(backend, upisApiPath)).toHaveLength(1);

  await page.clock.runFor(1000);
  await expect(copy).toBeDisabled();
  await expect(button(group, "Remove UPI")).toBeDisabled();
  await expect(group.getByText("Last known UPI address")).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "UPI management" }),
  ).toBeFocused();
  await page.clock.runFor(100);
  expect(upiRequest).toBe(1);
  expect(readsOf(backend, path)).toHaveLength(1);
  await button(page, "Check again").click();
  await expect.poll(() => upiRequest).toBe(2);
  await page.clock.resume();
  refresh.resolve();
  await expect(
    page.getByRole("heading", { name: "Information unavailable" }),
  ).toBeVisible();
  await expect(copy).toBeDisabled();

  for (const event of ["pageshow", "focus", "visibilitychange"]) {
    await page.evaluate((name) => {
      const target = name === "visibilitychange" ? document : window;
      target.dispatchEvent(new Event(name));
    }, event);
  }
  await page.clock.runFor(1000);
  expect(upiRequest).toBe(2);
  expect(readsOf(backend, path)).toHaveLength(2);
  await expect(group.getByText(/Account deadline reached/)).toBeVisible();

  state.status[2] = "CLOSED";
  await button(page, "Check again").click();
  await expect.poll(() => readsOf(backend, path).length).toBe(3);
  await expect(copy).toBeDisabled();
  await expect(group.getByText("Last known UPI address")).toBeVisible();
  state.items = [phone()];
  await button(page, "Check again").click();
  await expect(copy).toHaveCount(0);
  expect(upiRequest).toBe(4);

  const reissued = custom(2, { upiAddress: target.upiAddress });
  state.items.push(reissued);
  await button(page, "Check again").click();
  const savings = page.getByRole("region", { name: /Savings account/ });
  await expect(
    button(savings, "Copy UPI address " + reissued.upiAddress),
  ).toBeEnabled();
  await expect(group).toHaveCount(0);
  expect(upiRequest).toBe(5);
  expect(
    backend.calls.filter(
      ({ method, path }) =>
        method !== "GET" && !path.startsWith("/api/v1/auth/"),
    ),
  ).toEqual([]);
});

test("reconciles suspension after a related group is loaded on a later page", async ({
  page,
  backend,
}) => {
  const now = Math.floor(Date.now() / 1000) * 1000;
  await page.clock.install({ time: now });
  const n = 21;
  const account = accountId(n);
  const detail = accountsApiPath + "/" + account;
  const target = custom(1, { accountId: account });
  const state = ledger(backend, {
    rows: Array.from({ length: n }, (_, i) => i + 1),
    items: [phone(), target],
    status: {
      ...Object.fromEntries(
        Array.from({ length: 19 }, (_, i) => [i + 2, "CLOSED"]),
      ),
      [n]: "SUSPENDED",
    },
  });
  let windowEnd = now + 15_000;
  let bankTime = now;
  backend.handlers.set(detail, (route) =>
    route.fulfill({
      headers: { Date: new Date(bankTime).toUTCString() },
      json: accountDetail(n, {
        status: state.status[n],
        accountType: "CURRENT",
        ...(state.status[n] === "SUSPENDED" && {
          suspendedUntil: new Date(windowEnd).toISOString(),
        }),
      }),
    }),
  );
  const pages = () =>
    readsOf(backend, accountsApiPath).map(({ search }) =>
      new URLSearchParams(search).get("page"),
    );
  await page.goto(upiPage);
  const group = page.getByRole("region", { name: /Current account/ });
  const copy = button(group, "Copy UPI address " + target.upiAddress);
  await expect(copy).toBeEnabled();
  await expect(group.getByText("Unavailable for payments")).toBeVisible();
  expect(readsOf(backend, detail)).toHaveLength(1);
  await button(page, "Load more accounts").click();
  await expect(button(page, "Load more accounts")).toHaveCount(0);
  await expect(
    page.getByLabel("New default destination").locator("option"),
  ).toHaveCount(2);
  await expect(copy).toBeEnabled();
  expect(readsOf(backend, detail)).toHaveLength(1);
  expect(pages()).toEqual(["0", "1"]);

  bankTime = windowEnd;
  windowEnd += 15_000;
  await page.clock.fastForward(15_000);
  await expect(copy).toBeDisabled();
  expect(pages()).toEqual(["0", "1"]);
  expect(readsOf(backend, detail)).toHaveLength(1);
  await button(page, "Check again").click();
  await expect.poll(pages).toEqual(["0", "1", "0", "1"]);
  await expect(group.getByText("Unavailable for payments")).toBeVisible();
  await expect(copy).toBeEnabled();
  expect(readsOf(backend, detail)).toHaveLength(2);

  bankTime = windowEnd;
  state.status[n] = "ACTIVE";
  await page.clock.fastForward(15_000);
  await expect(copy).toBeDisabled();
  expect(readsOf(backend, detail)).toHaveLength(2);
  await button(page, "Check again").click();
  await expect(
    group.getByText("Available for payments", { exact: true }),
  ).toBeVisible();
  await expect(button(group, "Add custom UPI")).toBeEnabled();
  await expect(button(group, "Set custom primary")).toBeEnabled();
  await expect(
    page.getByLabel("New default destination").locator("option"),
  ).toHaveCount(3);
  expect(pages()).toEqual(["0", "1", "0", "1", "0", "1"]);
  expect(readsOf(backend, upisApiPath)).toHaveLength(3);
  expect(readsOf(backend, detail)).toHaveLength(3);
});

test("keeps the default phone address reserved after its mapped account closes", async ({
  page,
  backend,
}) => {
  const now = Math.floor(Date.now() / 1000) * 1000;
  const end = new Date(now + 10_000).toISOString();
  await page.clock.install({ time: now });
  const target = custom(1);
  const state = ledger(backend, {
    items: [phone(), target],
    status: { 1: "CLOSURE_COOLING" },
  });
  const detail = accountsApiPath + "/" + id;
  backend.handlers.set(detail, (route) =>
    ok(
      route,
      accountDetail(1, {
        status: state.status[1],
        isPrimaryForDefaultPhoneUpi: state.status[1] !== "CLOSED",
        ...(state.status[1] === "CLOSED"
          ? { closedAt: end }
          : { closureCoolingEndsAt: end }),
      }),
    ),
  );
  await page.goto(upiPage);
  await expect(
    page.getByText("Mapped but unavailable for phone payments"),
  ).toBeVisible();
  await expect(
    button(page, "Copy UPI address " + target.upiAddress),
  ).toBeEnabled();
  expect(readsOf(backend, detail)).toHaveLength(1);
  state.items = [phone(null)];
  state.status[1] = "CLOSED";
  await page.clock.fastForward(11_000);
  await expect(
    button(page, "Copy UPI address " + target.upiAddress),
  ).toBeDisabled();
  expect(readsOf(backend, detail)).toHaveLength(1);
  expect(readsOf(backend, upisApiPath)).toHaveLength(1);
  await button(page, "Check again").click();
  await expect(page.getByText("Reserved without a destination")).toBeVisible();
  await expect(
    button(page, "Copy UPI address " + phone().upiAddress),
  ).toBeEnabled();
  await expect(
    button(page, "Copy UPI address " + target.upiAddress),
  ).toHaveCount(0);
  expect(readsOf(backend, detail)).toHaveLength(2);
  expect(readsOf(backend, upisApiPath)).toHaveLength(2);
});

test("preserves a 503 HTTP-date wait through detail entry and repeated invalidations", async ({
  page,
  backend,
}) => {
  const now = Math.floor(Date.now() / 1000) * 1000;
  const deadline = now + 180_000;
  await page.clock.install({ time: now });
  ledger(backend);
  let limited = true;
  backend.upis.set("GET " + upisApiPath, (route) =>
    limited
      ? route.fulfill({
          status: 503,
          json: { code: "UNAVAILABLE" },
          headers: { "Retry-After": new Date(deadline).toUTCString() },
        })
      : ok(route, { items: [phone()] }),
  );
  await page.goto(upiPage);
  await expect(button(page, "Check again")).toBeDisabled();
  await expect(page.getByText(/Retry becomes available/)).toBeVisible();
  await page
    .getByRole("link", { name: "Accounts", exact: true })
    .last()
    .click();
  await expect.poll(() => readsOf(backend, accountsApiPath).length).toBe(2);
  await page.clock.runFor(100);
  await page.clock.fastForward(70_000);
  await page.getByRole("link", { name: /View savings account/ }).click();
  const panel = page.getByRole("region", { name: "UPI", exact: true });
  await expect(panel.getByText(/Retry becomes available/)).toBeVisible();
  const detail = accountsApiPath + "/" + id;
  for (let index = 0; index < 2; index += 1) {
    const count = readsOf(backend, detail).length;
    await button(page, "Refresh account details").click();
    await expect.poll(() => readsOf(backend, detail).length).toBe(count + 1);
    await expect(button(page, "Refresh account details")).toBeEnabled();
  }
  await expect(button(panel, "Check again")).toBeDisabled();
  expect(readsOf(backend, upisApiPath)).toHaveLength(1);

  await page.getByRole("link", { name: "Manage UPI" }).click();
  await expect(page.getByText(/Retry becomes available/)).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "UPI management" }),
  ).toBeVisible();
  await expect
    .poll(
      () =>
        readsOf(backend, accountsApiPath).filter(
          ({ search }) => new URLSearchParams(search).get("page") === "0",
        ).length,
    )
    .toBeGreaterThanOrEqual(3);
  await page.clock.runFor(250);
  await expect(button(page, "Check again")).toBeDisabled();
  expect(readsOf(backend, upisApiPath)).toHaveLength(1);
  limited = false;
  await page.clock.fastForward(111_000);
  await expect(button(page, "Check again")).toBeEnabled();
  expect(readsOf(backend, upisApiPath)).toHaveLength(1);
  await button(page, "Check again").click();
  await expect(
    page.getByText(phone().upiAddress, { exact: true }),
  ).toBeVisible();
  expect(readsOf(backend, upisApiPath)).toHaveLength(2);
});

for (const header of [undefined, "2035-01-01"]) {
  test(
    "offers an explicit retry when Retry-After is " +
      (header ? "malformed" : "absent"),
    async ({ page, backend }) => {
      ledger(backend);
      let limited = true;
      backend.upis.set("GET " + upisApiPath, (route) =>
        limited
          ? route.fulfill({
              status: 429,
              json: { code: "RATE_LIMIT_EXCEEDED" },
              ...(header && { headers: { "Retry-After": header } }),
            })
          : ok(route, { items: [phone()] }),
      );
      await page.goto(upiPage);
      await expect(page.getByText(/Too many requests/)).toBeVisible();
      await expect(page.getByText(/Retry becomes available/)).toHaveCount(0);
      await expect(button(page, "Check again")).toBeEnabled();
      expect(readsOf(backend, upisApiPath)).toHaveLength(1);
      limited = false;
      await button(page, "Check again").click();
      await expect(
        page.getByText(phone().upiAddress, { exact: true }),
      ).toBeVisible();
      expect(readsOf(backend, upisApiPath)).toHaveLength(2);
    },
  );
}

test("account detail and UPI controls share a deliberate closure reconciliation", async ({
  page,
  backend,
}) => {
  const now = Math.floor(Date.now() / 1000) * 1000;
  const end = new Date(now + 10_000).toISOString();
  await page.clock.install({ time: now });
  const target = custom(1, { accountId: other });
  const state = ledger(backend, {
    items: [phone(), target],
    status: { 2: "CLOSURE_COOLING" },
  });
  const path = accountsApiPath + "/" + other;
  backend.handlers.set(path, (route) =>
    ok(
      route,
      accountDetail(2, {
        status: state.status[2],
        accountType: "CURRENT",
        ...(state.status[2] === "CLOSED"
          ? { closedAt: end }
          : { closureCoolingEndsAt: end }),
      }),
    ),
  );
  await page.goto("/customer/accounts/" + other);
  const panel = page.getByRole("region", { name: "UPI", exact: true });
  await expect(
    button(panel, "Copy UPI address " + target.upiAddress),
  ).toBeEnabled();
  expect(readsOf(backend, path)).toHaveLength(1);
  state.status[2] = "CLOSED";
  state.items = [phone()];
  await page.clock.fastForward(11_000);
  await expect(
    button(panel, "Copy UPI address " + target.upiAddress),
  ).toBeDisabled();
  expect(readsOf(backend, path)).toHaveLength(1);
  expect(readsOf(backend, upisApiPath)).toHaveLength(1);
  await button(page, "Refresh account details").click();
  await expect(panel.getByText(target.upiAddress, { exact: true })).toHaveCount(
    0,
  );
  await expect.poll(() => readsOf(backend, path).length).toBe(2);
  expect(readsOf(backend, upisApiPath)).toHaveLength(2);
  await page.clock.fastForward(20_000);
  expect(readsOf(backend, upisApiPath)).toHaveLength(2);
  expect(
    backend.calls.filter(
      ({ method, path }) =>
        method !== "GET" && !path.startsWith("/api/v1/auth/"),
    ),
  ).toEqual([]);
});
