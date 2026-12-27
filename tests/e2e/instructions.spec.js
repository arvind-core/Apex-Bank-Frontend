import { expect } from "@playwright/test";
import {
  test,
  verified,
  employeeRefresh,
  refresh,
  accessibility,
  theme,
  deferred,
  openSignOut,
  authHandlers,
  identity,
  me,
  sessionToken,
  fillForm,
  originalPassword,
  syntheticId,
  typeCode,
} from "./bank-fixture";
import {
  accountRow,
  accountDetail,
  accountId,
  accountPage,
  accountsApiPath,
  dashboardApiPath,
} from "../customer-data";

test.use({ trace: "off", timezoneId: "America/Los_Angeles" });
const requests = "/customer/money-requests";
const schedules = "/customer/scheduled-payments";
const money = "/api/v1/money-requests";
const scheduled = "/api/v1/scheduled-payments";
const id = accountId(10);
const source = accountId(1);
const quoteId = accountId(11);
const challengeId = accountId(12);
const pin = "000123";
const emailCode = "008742";
const phoneNumber = "9876543210";
const upiAddress = "other.user@bank-test";
const holder = "Example Holder";
const iso = (ms = 0) => new Date(Date.now() + ms).toISOString();
const button = (page, name) => page.getByRole("button", { name, exact: true });
const link = (page, name) => page.getByRole("link", { name, exact: true });
const heading = (page, name) =>
  page.getByRole("heading", { name, exact: true });
const field = (page, label) => page.getByLabel(label, { exact: true });
const ok = (route, json, status = 200, headers) =>
  route.fulfill({ status, json, headers });
const request = () => ({
  moneyRequestId: id,
  direction: "INCOMING",
  status: "PENDING",
  active: true,
  amount: 9.99,
  remark: "Lunch",
  createdAt: iso(-60000),
  validTill: iso(300000),
  payer: {
    customerId: accountId(7),
    displayName: "My Name",
    upiAddress: "my.id@bank-test",
  },
  receiver: { displayName: holder, upiAddress },
});
const schedule = (at = iso(600000)) => ({
  id,
  status: "SCHEDULED",
  createdAt: iso(-60000),
  scheduledAt: at,
  executionDeadline: new Date(Date.parse(at) + 600000).toISOString(),
  sourceAccountId: source,
  sourceUpiId: "my.id@bank-test",
  receiverUpiId: upiAddress,
  receiverAccountId: accountId(3),
  amount: 9.99,
  remark: null,
});
const custom = {
  upiId: accountId(5),
  upiAddress: "my.id@bank-test",
  type: "CUSTOM",
  isPrimary: false,
  status: "ACTIVE",
  accountId: source,
};
const primary = {
  ...custom,
  upiId: accountId(6),
  type: "DEFAULT_PHONE",
  upiAddress: "9500000101@bank-test",
};
const quote = () => ({
  principal: 9.99,
  fee: 0.01,
  totalDebit: 10,
  quoteId,
  recipientName: holder,
  expiresAt: iso(60000),
});
const paid = () => ({
  transactionId: "FT-" + accountId(17),
  processedAt: iso(),
  amount: 9.99,
  status: "PAID",
});
const otp = () => ({
  challengeId,
  status: "SECOND_FACTOR_REQUIRED",
  codeLength: 6,
  serverTime: iso(),
  expiresAt: iso(90000),
  resendAvailableAt: iso(30000),
});
const proof = () => {
  const expiresAt = iso(60000);
  return {
    challengeId,
    status: "VERIFIED",
    serverTime: iso(),
    expiresAt,
    consumptionExpiresAt: expiresAt,
  };
};
function wire(backend, path, method, body, reply, keyed = false) {
  const prior = backend.handlers.get(path);
  backend.privatePaths.add(path);
  backend.handlers.set(path, (route) => {
    const req = route.request();
    if (prior && method !== req.method()) return prior(route);
    expect(req.method()).toBe(method);
    const headers = req.headers();
    expect(headers.authorization).toMatch(/^Bearer test-bearer-/);
    expect(headers.cookie).toBeUndefined();
    expect(headers["x-apexbank-session"]).toBeUndefined();
    expect(headers["content-type"]).toEqual(
      body ? expect.stringMatching(/^application\/json/) : undefined,
    );
    expect(headers["idempotency-key"]).toEqual(
      keyed ? expect.stringMatching(/^[0-9a-f-]{36}$/) : undefined,
    );
    const url = new URL(req.url());
    if ((path !== money && path !== scheduled) || method !== "GET")
      expect(url.search).toBe("");
    if (body)
      expect(req.postDataJSON()).toEqual(
        typeof body === "function" ? body() : body,
      );
    else expect(req.postData()).toBeNull();
    return reply(
      route,
      headers["idempotency-key"],
      Object.fromEntries(url.searchParams),
    );
  });
}
function setup(backend, base = money, items = []) {
  verified(backend, "CUSTOMER");
  const state = {
    items,
    keys: [],
    reads: [],
    detail: items[0],
    upis: [custom, primary],
  };
  backend.handlers.set(accountsApiPath, (route) => {
    const params = Object.fromEntries(
      new URL(route.request().url()).searchParams,
    );
    expect(params).toEqual({
      page: "0",
      pageSize: "20",
      ...(params.status && { status: "ACTIVE" }),
    });
    return ok(
      route,
      accountPage([accountRow(1, { accountNumber: "001234560001" })]),
    );
  });
  backend.handlers.set(accountsApiPath + "/" + source, (route) =>
    ok(route, accountDetail(1, { accountNumber: "001234560001" })),
  );
  backend.upis.set("GET /api/v1/upis", (route) =>
    ok(route, { items: state.upis }),
  );
  wire(backend, base, "GET", null, (route, _key, params) => {
    state.reads.push(params);
    expect(params.pageSize).toBe("20");
    const page = Number(params.page);
    const items = state.items.filter(
      (row) => !params.direction || row.direction === params.direction,
    );
    return ok(
      route,
      accountPage(items.slice(page * 20, page * 20 + 20), page, items.length),
    );
  });
  wire(backend, base + "/" + id, "GET", null, (route) =>
    state.detail
      ? ok(route, state.detail)
      : ok(
          route,
          {
            code:
              base === money ? "MONEY_REQUEST_NOT_FOUND" : "SCHEDULE_NOT_FOUND",
          },
          404,
        ),
  );
  return state;
}
function verify(backend, phone = false) {
  const input = phone ? { phoneNumber } : { upiAddress };
  const transferMethod = phone ? "PHONE" : "UPI";
  wire(
    backend,
    "/api/v1/transfers/verify-recipient",
    "POST",
    { ...input, transferMethod },
    (route) =>
      ok(route, {
        transferMethod,
        verified: true,
        recipient: { ...input, accountHolderName: holder },
      }),
  );
}
async function recipient(page, kind, phone = false) {
  await button(
    page,
    kind === "request" ? "Request money" : "Create schedule",
  ).click();
  if (phone) await button(page, "Mobile number").click();
  await field(page, phone ? "Mobile number" : "UPI ID").fill(
    phone ? phoneNumber : " Other.User@Bank-Test ",
  );
  await button(
    page,
    kind === "request" ? "Verify payer" : "Verify recipient",
  ).click();
  await expect(page.getByText(holder)).toBeVisible();
}
async function accept(page) {
  await button(page, "View details").click();
  await button(page, "Accept and pay").click();
  await field(page, "Source account").selectOption(source);
  await button(page, "Review payment").click();
  await expect(heading(page, "Review payment")).toBeVisible();
}
async function submit(page, label = "Confirm payment") {
  await field(page, "Current UPI PIN").fill(pin);
  await button(page, label).click();
}
async function verifyOtp(page) {
  await field(page, "Email verification code").fill(emailCode);
  await button(page, "Verify email code").click();
  await expect(heading(page, "Email verified")).toBeVisible();
  await expect(field(page, "Current UPI PIN")).toHaveValue("");
}
test("Pay links, active navigation, both themes and responsive lists", async ({
  page,
  backend,
  isMobile,
}) => {
  setup(backend, money, [request()]);
  setup(backend, scheduled, [schedule()]);
  await page.goto("/customer/pay");
  await link(page, "Money requests").click();
  await expect(button(page, "Incoming")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  const nav = page.getByRole("navigation", {
    name: isMobile ? "Mobile workspace navigation" : "Workspace navigation",
  });
  await expect(link(nav, "Pay")).toHaveAttribute("aria-current", "page");
  await expect(page.getByText(holder)).toBeVisible();
  await accessibility(page);
  await link(page, "Back to Pay & transfer").click();
  await link(page, "Scheduled payments").click();
  await expect(link(nav, "Pay")).toHaveAttribute("aria-current", "page");
  await expect(page.getByText("Execution deadline")).toBeVisible();
  await theme(page, "Dark");
  await accessibility(page);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.goBack();
  await expect(heading(page, "Pay & transfer")).toBeVisible();
});
for (const role of ["ADMIN", "MANAGER", "anonymous"])
  test(
    role + " cannot load customer instructions",
    async ({ page, backend }) => {
      if (role === "anonymous")
        backend.handlers.set(refresh, (route) =>
          ok(route, { code: "AUTHENTICATION_REQUIRED" }, 401),
        );
      if (role !== "anonymous") {
        verified(backend, role, employeeRefresh);
        await page.goto("/" + role.toLowerCase() + "/dashboard");
        await expect(button(page, "Profile")).toBeVisible();
      }
      for (const path of [requests, schedules]) {
        if (role === "anonymous") {
          await page.goto(path);
          await expect(page).toHaveURL(/login/);
        } else {
          await page.evaluate((destination) => {
            history.pushState({}, "", destination);
            window.dispatchEvent(new PopStateEvent("popstate"));
          }, path);
          await expect(heading(page, "Access forbidden")).toBeVisible();
        }
        await expect(button(page, "Request money")).toHaveCount(0);
        await expect(button(page, "Create schedule")).toHaveCount(0);
      }
      expect(
        backend.calls.filter((call) => [money, scheduled].includes(call.path)),
      ).toHaveLength(0);
    },
  );
for (const phone of [false, true])
  test(
    "request by " +
      (phone ? "phone" : "UPI") +
      " uses the exact owned mapping and preserves the 201 on replay",
    async ({ page, backend }) => {
      const state = setup(backend);
      verify(backend, phone);
      const upi = phone ? primary : custom;
      const snapshot = {
        ...request(),
        direction: "OUTGOING",
        payer: {
          ...request().payer,
          displayName: holder,
          upiAddress: phone ? phoneNumber + "@demo-bank" : upiAddress,
        },
        receiver: {
          displayName: "Me",
          upiAddress: upi.upiAddress,
          accountNumber: "001234560001",
        },
      };
      wire(
        backend,
        money,
        "POST",
        {
          requesterUpiId: upi.upiId,
          amount: 9.99,
          remark: "Lunch",
          ...(phone
            ? { payerPhoneNumber: phoneNumber }
            : { payerUpiId: upiAddress }),
        },
        (route, key) => {
          state.keys.push(key);
          if (state.keys.length === 1)
            return phone
              ? route.abort()
              : ok(route, { ...snapshot, amount: 10 }, 201);
          return ok(route, snapshot, 201);
        },
        true,
      );
      await page.goto(requests);
      await recipient(page, "request", phone);
      await field(page, "Receiving UPI").selectOption(upi.upiId);
      await field(page, "Amount (₹)").fill("0009.99");
      await field(page, "Remark (optional)").fill(" Lunch ");
      await button(page, "Review request").click();
      await expect(heading(page, "Review request")).toBeVisible();
      await button(page, "Send request").evaluate((el) => {
        el.click();
        el.click();
      });
      await expect(heading(page, "Outcome unconfirmed")).toBeVisible();
      await link(page, "Back to Pay & transfer").click();
      await expect(link(page, "Return to money requests")).toBeVisible();
      await page.goBack();
      await button(page, "Check/retry same instruction").click();
      await expect(heading(page, "Request accepted by the bank")).toBeVisible();
      await expect(page.getByText("Valid till")).toBeVisible();
      await expect(page.getByText("001234560001")).toHaveCount(0);
      expect(state.keys).toEqual([state.keys[0], state.keys[0]]);
    },
  );
test("acceptance requires a quote, purpose-bound email verification and a fresh PIN on each submission", async ({
  page,
  backend,
}) => {
  const state = setup(backend, money, [request()]);
  const path = money + "/" + id + "/accept";
  wire(backend, path + "/quote", "POST", { sourceAccountId: source }, (route) =>
    ok(route, quote()),
  );
  wire(
    backend,
    money + "/challenges/" + challengeId + "/verify",
    "POST",
    { code: emailCode },
    (route) => ok(route, proof()),
  );
  wire(
    backend,
    path,
    "POST",
    () => ({
      sourceAccountId: source,
      quoteId,
      upiPin: pin,
      ...(state.keys.length && { verificationChallengeId: challengeId }),
    }),
    (route, key) => {
      state.keys.push(key);
      if (state.keys.length === 1) return ok(route, otp(), 202);
      state.items = [];
      state.detail = null;
      if (state.keys.length === 2) return route.abort();
      return ok(route, paid());
    },
    true,
  );
  await page.goto(requests);
  await accept(page);
  await expect(page.getByText("₹10.00")).toBeVisible();
  await submit(page);
  await verifyOtp(page);
  await submit(page);
  await expect(heading(page, "Outcome unconfirmed")).toBeVisible();
  await submit(page, "Check/retry same instruction");
  await expect(heading(page, "Payment successful")).toBeVisible();
  await expect(page.getByText(paid().transactionId)).toBeVisible();
  await expect(link(page, "View transaction details")).toHaveAttribute(
    "href",
    "/customer/history/transactions/" + paid().transactionId,
  );
  expect(state.keys).toHaveLength(3);
  expect(new Set(state.keys).size).toBe(1);
  expect(
    await page.evaluate(() =>
      JSON.stringify([localStorage, sessionStorage, location.href]),
    ),
  ).not.toMatch(/000123|008742|bank-test|aaaaaaaa/);
  await button(page, "Back to list").click();
  await expect(page.getByText(/No pending requests/)).toBeVisible();
});
test("failed receipt survives refresh failure and a new attempt uses a different key", async ({
  page,
  backend,
}) => {
  const state = setup(backend, money, [request()]);
  const path = money + "/" + id + "/accept";
  wire(backend, path + "/quote", "POST", { sourceAccountId: source }, (route) =>
    ok(route, quote()),
  );
  wire(
    backend,
    path,
    "POST",
    { sourceAccountId: source, quoteId, upiPin: pin },
    (route, key) => {
      state.keys.push(key);
      return state.keys.length === 1
        ? ok(
            route,
            {
              ...paid(),
              status: "FAILED",
              failureReason: "INSUFFICIENT_FUNDS",
            },
            409,
          )
        : ok(route, { code: "REQUESTER_ACCOUNT_UNAVAILABLE" }, 409);
    },
    true,
  );
  backend.handlers.set(dashboardApiPath, (route) =>
    ok(route, { code: "UNAVAILABLE" }, 503),
  );
  await page.goto(requests);
  await accept(page);
  await submit(page);
  await expect(heading(page, "Payment failed")).toBeVisible();
  await expect(page.getByText(/could not be refreshed/)).toBeVisible();
  await button(page, "Back to list").click();
  await accept(page);
  await submit(page);
  await expect(page.getByText(/temporarily unavailable/)).toBeVisible();
  expect(state.keys[0]).not.toBe(state.keys[1]);
});
test("lost decline replays an empty POST after removal, with no optimistic confirmation", async ({
  page,
  backend,
}) => {
  const state = setup(backend, money, [request()]);
  wire(
    backend,
    money + "/" + id + "/decline",
    "POST",
    null,
    (route, key) => {
      state.keys.push(key);
      state.detail = null;
      state.items = [];
      return state.keys.length === 1
        ? route.abort()
        : route.fulfill({ status: 204 });
    },
    true,
  );
  await page.goto(requests);
  await button(page, "View details").click();
  await button(page, "Decline request").click();
  await button(page, "Decline request").click();
  await expect(heading(page, "Outcome unconfirmed")).toBeVisible();
  await button(page, "Check/retry same instruction").click();
  await expect(heading(page, "Request declined")).toBeVisible();
  expect(state.keys).toEqual([state.keys[0], state.keys[0]]);
});
test("schedule with phone verification, IST time, bank OTP and same-key recovery", async ({
  page,
  backend,
}) => {
  const state = setup(backend, scheduled);
  verify(backend, true);
  const date = iso(86400000).slice(0, 10);
  const at = date + "T10:30:00+05:30";
  const body = {
    sourceAccountId: source,
    sourceUpiId: custom.upiAddress,
    recipient: { type: "PHONE_NUMBER", value: phoneNumber },
    amount: 9.99,
    scheduledAt: at,
  };
  wire(backend, scheduled + "/quote", "POST", body, (route) =>
    ok(route, quote()),
  );
  wire(
    backend,
    scheduled + "/challenges/" + challengeId + "/verify",
    "POST",
    { code: emailCode },
    (route) => ok(route, proof()),
  );
  wire(
    backend,
    scheduled,
    "POST",
    () => ({
      ...body,
      quoteId,
      upiPin: pin,
      ...(state.keys.length && { verificationChallengeId: challengeId }),
    }),
    (route, key) => {
      state.keys.push(key);
      const snapshot = {
        ...schedule(new Date(at).toISOString()),
        receiverUpiId: phoneNumber + "@demo-bank",
      };
      if (state.keys.length === 1) return ok(route, otp(), 202);
      if (state.keys.length === 2)
        return ok(route, { ...snapshot, sourceUpiId: primary.upiAddress }, 201);
      return ok(route, snapshot, 201);
    },
    true,
  );
  await page.goto(schedules);
  await recipient(page, "schedule", true);
  await field(page, "Source account").selectOption(source);
  await field(page, "Source UPI").selectOption(custom.upiId);
  await field(page, "Amount (₹)").fill("9.99");
  await field(page, "Date (IST)").fill(date);
  await field(page, "Time (IST)").fill("10:30");
  await button(page, "Review schedule").click();
  await expect(page.getByText(/No money or daily limit/)).toBeVisible();
  await submit(page, "Confirm schedule");
  await verifyOtp(page);
  await submit(page, "Confirm schedule");
  await expect(heading(page, "Outcome unconfirmed")).toBeVisible();
  await submit(page, "Check/retry same instruction");
  await expect(heading(page, "Schedule created")).toBeVisible();
  await expect(page.getByText(/No money was debited/)).toBeVisible();
  expect(state.keys).toHaveLength(3);
  expect(new Set(state.keys).size).toBe(1);
});
for (const outcome of ["removed", "unknown", "race"])
  test("grace-window cancellation " + outcome, async ({ page, backend }) => {
    const state = setup(backend, scheduled, [schedule(iso(-20000))]);
    let deletes = 0;
    wire(backend, scheduled + "/" + id, "DELETE", null, (route) => {
      deletes++;
      state.items = [];
      state.detail = null;
      return outcome === "removed"
        ? route.fulfill({ status: 204 })
        : route.abort();
    });
    await page.goto(schedules);
    await button(page, "View details").click();
    await button(page, "Cancel schedule").click();
    if (outcome === "race")
      state.detail = state.items[0] = { ...state.detail, status: "PROCESSING" };
    await button(page, "Cancel schedule").click();
    await expect(
      heading(
        page,
        outcome === "removed"
          ? "Schedule cancelled"
          : outcome === "unknown"
            ? "Cancellation unconfirmed"
            : "Review unavailable",
      ),
    ).toBeVisible();
    await button(page, "Back to list").click();
    await expect(
      outcome === "race"
        ? page.getByRole("article").getByText("Processing")
        : page.getByText(/No retained instructions/),
    ).toBeVisible();
    expect(deletes).toBe(outcome === "race" ? 0 : 1);
  });
test("a signed-out deep link restores only the list after authentication", async ({
  page,
  backend,
}) => {
  setup(backend);
  authHandlers(backend);
  backend.handlers.set(refresh, (route) =>
    ok(route, { code: "AUTHENTICATION_REQUIRED" }, 401),
  );
  await page.goto(requests);
  await expect(page).toHaveURL("/login");
  await fillForm(page, { "User ID": syntheticId, Password: originalPassword });
  await field(page, "Password").press("Enter");
  await typeCode(page);
  await expect(page).toHaveURL(requests);
  await expect(button(page, "Incoming")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByText(/No pending requests/)).toBeVisible();
});
test("late incoming page stays hidden, outgoing cancellation uses a keyed empty POST and All omits direction", async ({
  page,
  backend,
}) => {
  const incoming = request();
  const outgoing = {
    ...incoming,
    direction: "OUTGOING",
    payer: { ...incoming.payer, displayName: "Other payer" },
    receiver: { ...incoming.receiver, accountNumber: "001234560001" },
  };
  const state = setup(backend, money, [outgoing]);
  const gate = deferred();
  const list = backend.handlers.get(money);
  backend.handlers.set(money, async (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get("direction") === "INCOMING") {
      await gate.promise;
      return ok(route, accountPage([incoming]));
    }
    return list(route);
  });
  wire(
    backend,
    money + "/" + id + "/cancel",
    "POST",
    null,
    (route, key) => {
      state.keys.push(key);
      state.items = [];
      return route.fulfill({ status: 204 });
    },
    true,
  );
  await page.goto(requests);
  await expect
    .poll(() => backend.calls.some((call) => call.path === money))
    .toBe(true);
  await button(page, "Outgoing").click();
  await expect(page.getByText("Other payer")).toBeVisible();
  gate.resolve();
  await button(page, "All").click();
  await expect
    .poll(() => state.reads.at(-1))
    .toEqual({ page: "0", pageSize: "20" });
  await button(page, "View details").click();
  await expect(button(page, "Accept and pay")).toHaveCount(0);
  await expect(button(page, "Decline request")).toHaveCount(0);
  await button(page, "Cancel request").click();
  await button(page, "Cancel request").click();
  await expect(heading(page, "Request cancelled")).toBeVisible();
  expect(state.keys).toHaveLength(1);
});
test("server pagination and filters keep retained schedules in IST day order", async ({
  page,
  backend,
}) => {
  const rows = Array.from({ length: 21 }, (_, index) => ({
    ...schedule("2028-01-01T19:00:00Z"),
    id: accountId(100 + index),
    status: "FAILED",
  }));
  const state = setup(backend, scheduled, rows);
  await page.goto(schedules);
  await button(page, "Next").click();
  await expect(page.getByText("Page 2 of 2")).toBeVisible();
  await field(page, "Status").selectOption("FAILED");
  await field(page, "Source account").selectOption(source);
  await field(page, "From date (IST)").fill("2028-01-03");
  await field(page, "To date (IST)").fill("2028-01-02");
  await button(page, "Apply filters").click();
  await expect(page.getByText(/Choose valid dates/)).toBeVisible();
  await field(page, "From date (IST)").fill("2028-01-02");
  await button(page, "Apply filters").click();
  await expect(page.getByText("Page 1 of 2")).toBeVisible();
  expect(state.reads.at(-1)).toEqual({
    page: "0",
    pageSize: "20",
    sourceAccountId: source,
    status: "FAILED",
    fromDate: "2028-01-02",
    toDate: "2028-01-02",
  });
  expect(await page.getByRole("article").count()).toBe(20);
});
test("deadline reconciliation happens once and a late SCHEDULED row cannot be cancelled", async ({
  page,
  backend,
}) => {
  const state = setup(backend, scheduled, [
    { ...schedule(iso(-585000)), createdAt: iso(-700000) },
  ]);
  await page.clock.install({ time: Date.now() });
  await page.goto(schedules);
  await button(page, "View details").click();
  await button(page, "Cancel schedule").click();
  await page.clock.fastForward(20000);
  await expect(heading(page, "Review unavailable")).toBeVisible();
  await button(page, "Back to list").click();
  await expect(page.getByText(/Awaiting bank confirmation/)).toBeVisible();
  await page.clock.fastForward(10000);
  expect(state.reads.length).toBe(2);
  await button(page, "View details").click();
  await expect(heading(page, "Scheduled payment details")).toBeVisible();
  await expect(button(page, "Cancel schedule")).toHaveCount(0);
});
for (const status of [429, 503])
  test(
    "read cooldown " + status + " survives filter and route changes",
    async ({ page, backend }) => {
      const state = setup(backend);
      const list = backend.handlers.get(money);
      let attempts = 0;
      backend.handlers.set(money, (route) => {
        attempts++;
        if (attempts === 1)
          return ok(route, { code: "RATE_LIMIT_EXCEEDED" }, status, {
            "Retry-After":
              status === 429
                ? "60"
                : new Date(Date.now() + 60000).toUTCString(),
          });
        return list(route);
      });
      await page.clock.install({ time: Date.now() });
      await page.goto(requests);
      await expect(button(page, "Try again")).toHaveAttribute(
        "aria-disabled",
        "true",
      );
      await button(page, "Outgoing").click();
      await link(page, "Back to Pay & transfer").click();
      await link(page, "Money requests").click();
      await expect(button(page, "Try again")).toHaveAttribute(
        "aria-disabled",
        "true",
      );
      expect(attempts).toBe(1);
      await page.clock.fastForward(61000);
      await expect(button(page, "Try again")).toHaveAttribute(
        "aria-disabled",
        "false",
      );
      expect(attempts).toBe(1);
      await button(page, "Try again").click();
      await expect(page.getByText(/No pending requests/)).toBeVisible();
      expect(state.reads).toHaveLength(1);
    },
  );
test("changed UPI mapping stops a request before dispatch and reload clears private drafts", async ({
  page,
  backend,
}) => {
  const state = setup(backend);
  verify(backend);
  await page.goto(requests);
  await recipient(page, "request");
  await field(page, "Receiving UPI").selectOption(custom.upiId);
  await field(page, "Amount (₹)").fill("9.99");
  await button(page, "Review request").click();
  await expect(heading(page, "Review request")).toBeVisible();
  state.upis = [primary];
  await button(page, "Send request").click();
  await expect(page.getByText(/bank details changed/)).toBeVisible();
  await page.reload();
  await expect(button(page, "Request money")).toBeVisible();
  await expect(page.getByText(/Reloading or signing out/)).toBeVisible();
  await expect(page.getByText(holder)).toHaveCount(0);
  expect(
    backend.calls.filter(
      (call) => call.path === money && call.method === "POST",
    ),
  ).toHaveLength(0);
});
test("a bank wait on a lost acceptance survives Pay navigation and expired quote", async ({
  page,
  backend,
}) => {
  const state = setup(backend, money, [request()]);
  wire(backend, scheduled, "GET", null, (route) => ok(route, accountPage([])));
  const path = money + "/" + id + "/accept";
  wire(backend, path + "/quote", "POST", { sourceAccountId: source }, (route) =>
    ok(route, quote()),
  );
  wire(
    backend,
    path,
    "POST",
    { sourceAccountId: source, quoteId, upiPin: pin },
    (route, key) => {
      state.keys.push(key);
      state.items = [];
      state.detail = null;
      return state.keys.length === 1
        ? ok(route, { code: "UNAVAILABLE" }, 503, { "Retry-After": "90" })
        : ok(route, paid());
    },
    true,
  );
  await page.clock.install({ time: Date.now() });
  await page.goto(requests);
  await accept(page);
  await submit(page);
  await expect(heading(page, "Outcome unconfirmed")).toBeVisible();
  await link(page, "Back to Pay & transfer").click();
  await expect(heading(page, "Check your previous instruction")).toBeVisible();
  await link(page, "Scheduled payments").click();
  await expect(button(page, "Create schedule")).toBeDisabled();
  await link(page, "Return to Money requests").click();
  await expect(button(page, "Check/retry same instruction")).toBeDisabled();
  await page.clock.fastForward(91000);
  await expect(button(page, "Check/retry same instruction")).toBeEnabled();
  expect(state.keys).toHaveLength(1);
  await submit(page, "Check/retry same instruction");
  await expect(heading(page, "Payment successful")).toBeVisible();
  expect(state.keys).toEqual([state.keys[0], state.keys[0]]);
});
test("direct UPI schedule rejects a changed recipient and stops at the bank quote", async ({
  page,
  backend,
}) => {
  const state = setup(backend, scheduled);
  verify(backend);
  const date = iso(86400000).slice(0, 10);
  const body = {
    sourceAccountId: source,
    sourceUpiId: primary.upiAddress,
    recipient: { type: "UPI_ID", value: upiAddress },
    amount: 9.99,
    scheduledAt: date + "T10:30:00+05:30",
  };
  wire(backend, scheduled + "/quote", "POST", body, (route) =>
    ok(route, { ...quote(), recipientName: "Different name" }),
  );
  await page.goto(schedules);
  await recipient(page, "schedule");
  await field(page, "Source account").selectOption(source);
  await field(page, "Source UPI").selectOption(primary.upiId);
  await field(page, "Amount (₹)").fill("9.99");
  await field(page, "Date (IST)").fill(date);
  await field(page, "Time (IST)").fill("10:30");
  await button(page, "Review schedule").click();
  await expect(heading(page, "Review unavailable")).toBeVisible();
  await expect(field(page, "Current UPI PIN")).toHaveCount(0);
  expect(state.keys).toHaveLength(0);
});
test("offline final submission stays uncertain and reload restores a list with a warning", async ({
  page,
  backend,
  context,
}) => {
  setup(backend, money, [request()]);
  const path = money + "/" + id + "/decline";
  wire(
    backend,
    path,
    "POST",
    null,
    (route) => route.abort("internetdisconnected"),
    true,
  );
  await page.goto(requests);
  await button(page, "View details").click();
  await button(page, "Decline request").click();
  await button(page, "Decline request").click();
  await expect(heading(page, "Outcome unconfirmed")).toBeVisible();
  await context.setOffline(true);
  await context.setOffline(false);
  await page.reload();
  await expect(button(page, "Incoming")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByText(/Reloading or signing out/)).toBeVisible();
  await expect(button(page, "Check/retry same instruction")).toHaveCount(0);
  expect(backend.calls.filter((call) => call.path === path)).toHaveLength(1);
});
test("late response after logout cannot expose a receipt", async ({
  page,
  backend,
}) => {
  setup(backend, money, [request()]);
  const gate = deferred();
  wire(
    backend,
    money + "/" + id + "/decline",
    "POST",
    null,
    async (route) => {
      await gate.promise;
      return route.fulfill({ status: 204 });
    },
    true,
  );
  backend.handlers.set("/api/v1/auth/logout", (route) =>
    route.fulfill({ status: 204 }),
  );
  await page.goto(requests);
  await button(page, "View details").click();
  await button(page, "Decline request").click();
  await button(page, "Decline request").click();
  await expect(heading(page, "Waiting for the bank")).toBeVisible();
  await openSignOut(page);
  await button(page, "Sign out").click();
  await expect(page).toHaveURL(/login/);
  gate.resolve();
  await expect(heading(page, "Request declined")).toHaveCount(0);
});

async function declineIncoming(page, backend) {
  const state = setup(backend, money, [request()]);
  wire(
    backend,
    money + "/" + id + "/decline",
    "POST",
    null,
    (route, key) => {
      state.keys.push(key);
      state.items = [];
      state.detail = null;
      return route.fulfill({ status: 204 });
    },
    true,
  );
  await page.goto(requests);
  await button(page, "View details").click();
  await button(page, "Decline request").click();
  await button(page, "Decline request").click();
  await expect(heading(page, "Request declined")).toBeVisible();
  expect(state.keys).toHaveLength(1);
}

async function goThroughPay(page, target) {
  await link(page, "Back to Pay & transfer").click();
  await link(page, target).click();
  await expect(heading(page, target)).toBeVisible();
}

test("a decline receipt allows creating a schedule through Pay", async ({
  page,
  backend,
}) => {
  setup(backend, scheduled);
  await declineIncoming(page, backend);
  await goThroughPay(page, "Scheduled payments");
  await expect(page.getByText(/No retained instructions/)).toBeVisible();
  await button(page, "Create schedule").click();
  await expect(heading(page, "Choose a recipient")).toBeVisible();
  await expect(button(page, "Verify recipient")).toBeVisible();
});

test("a decline receipt allows opening a retained schedule", async ({
  page,
  backend,
}) => {
  setup(backend, scheduled, [schedule()]);
  await declineIncoming(page, backend);
  await goThroughPay(page, "Scheduled payments");
  await button(page, "View details").click();
  await expect(heading(page, "Scheduled payment details")).toBeVisible();
  await expect(button(page, "Cancel schedule")).toBeEnabled();
});

test("visiting the other list and going back preserves the original receipt until an explicit start", async ({
  page,
  backend,
}) => {
  setup(backend, scheduled);
  await declineIncoming(page, backend);
  await goThroughPay(page, "Scheduled payments");
  await expect(page.getByText(/No retained instructions/)).toBeVisible();
  await page.goBack();
  await page.goBack();
  await expect(heading(page, "Request declined")).toBeVisible();
  await goThroughPay(page, "Scheduled payments");
  await button(page, "Create schedule").click();
  await expect(heading(page, "Choose a recipient")).toBeVisible();
  await page.goBack();
  await page.goBack();
  await expect(page.getByText(/No pending requests/)).toBeVisible();
  await expect(heading(page, "Request declined")).toHaveCount(0);
});

async function createSchedule(page, backend, lost = false) {
  const state = setup(backend, scheduled);
  verify(backend);
  const date = iso(86400000).slice(0, 10);
  const at = date + "T10:30:00+05:30";
  const body = {
    sourceAccountId: source,
    sourceUpiId: custom.upiAddress,
    recipient: { type: "UPI_ID", value: upiAddress },
    amount: 9.99,
    scheduledAt: at,
  };
  wire(backend, scheduled + "/quote", "POST", body, (route) =>
    ok(route, quote()),
  );
  wire(
    backend,
    scheduled,
    "POST",
    { ...body, quoteId, upiPin: pin },
    (route, key) => {
      state.keys.push(key);
      const created = schedule(new Date(at).toISOString());
      state.items = [created];
      state.detail = created;
      if (lost && state.keys.length === 1) return route.abort();
      return ok(route, created, 201);
    },
    true,
  );
  await page.goto(schedules);
  await recipient(page, "schedule");
  await field(page, "Source account").selectOption(source);
  await field(page, "Source UPI").selectOption(custom.upiId);
  await field(page, "Amount (₹)").fill("9.99");
  await field(page, "Date (IST)").fill(date);
  await field(page, "Time (IST)").fill("10:30");
  await button(page, "Review schedule").click();
  await expect(heading(page, "Review schedule")).toBeVisible();
  await submit(page, "Confirm schedule");
  await expect(
    heading(page, lost ? "Outcome unconfirmed" : "Schedule created"),
  ).toBeVisible();
  expect(state.keys).toHaveLength(1);
  return state;
}

test("a created schedule allows starting a money request through Pay", async ({
  page,
  backend,
}) => {
  setup(backend);
  await createSchedule(page, backend);
  await goThroughPay(page, "Money requests");
  await expect(page.getByText(/No pending requests/)).toBeVisible();
  await button(page, "Request money").click();
  await expect(heading(page, "Choose a payer")).toBeVisible();
  await expect(button(page, "Verify payer")).toBeVisible();
});

async function cancelSchedule(page, backend, lost = false) {
  const state = setup(backend, scheduled, [schedule()]);
  wire(backend, scheduled + "/" + id, "DELETE", null, (route) => {
    if (lost) return route.abort();
    state.detail = null;
    state.items = [];
    return route.fulfill({ status: 204 });
  });
  await page.goto(schedules);
  await button(page, "View details").click();
  await button(page, "Cancel schedule").click();
  await button(page, "Cancel schedule").click();
  await expect(
    heading(page, lost ? "Cancellation unconfirmed" : "Schedule cancelled"),
  ).toBeVisible();
}

test("a cancelled schedule allows opening an incoming request", async ({
  page,
  backend,
}) => {
  setup(backend, money, [request()]);
  await cancelSchedule(page, backend);
  await goThroughPay(page, "Money requests");
  await button(page, "View details").click();
  await expect(heading(page, "Request details")).toBeVisible();
  await expect(button(page, "Accept and pay")).toBeEnabled();
});

test("a created money request allows starting a schedule", async ({
  page,
  backend,
}) => {
  setup(backend, scheduled);
  const state = setup(backend);
  verify(backend);
  const snapshot = {
    ...request(),
    direction: "OUTGOING",
    payer: { ...request().payer, displayName: holder, upiAddress },
    receiver: {
      displayName: "Me",
      upiAddress: custom.upiAddress,
      accountNumber: "001234560001",
    },
  };
  wire(
    backend,
    money,
    "POST",
    { requesterUpiId: custom.upiId, payerUpiId: upiAddress, amount: 9.99 },
    (route, key) => {
      state.keys.push(key);
      return ok(route, { ...snapshot, remark: null }, 201);
    },
    true,
  );
  await page.goto(requests);
  await recipient(page, "request");
  await field(page, "Receiving UPI").selectOption(custom.upiId);
  await field(page, "Amount (₹)").fill("9.99");
  await button(page, "Review request").click();
  await button(page, "Send request").click();
  await expect(heading(page, "Request accepted by the bank")).toBeVisible();
  await goThroughPay(page, "Scheduled payments");
  await button(page, "Create schedule").click();
  await expect(heading(page, "Choose a recipient")).toBeVisible();
  expect(state.keys).toHaveLength(1);
});

test("a paid request allows an unrelated schedule without another payment", async ({
  page,
  backend,
}) => {
  setup(backend, scheduled);
  const state = setup(backend, money, [request()]);
  const path = money + "/" + id + "/accept";
  wire(backend, path + "/quote", "POST", { sourceAccountId: source }, (route) =>
    ok(route, quote()),
  );
  wire(
    backend,
    path,
    "POST",
    { sourceAccountId: source, quoteId, upiPin: pin },
    (route, key) => {
      state.keys.push(key);
      state.items = [];
      state.detail = null;
      return ok(route, paid());
    },
    true,
  );
  await page.goto(requests);
  await accept(page);
  await submit(page);
  await expect(heading(page, "Payment successful")).toBeVisible();
  await goThroughPay(page, "Scheduled payments");
  await button(page, "Create schedule").click();
  await expect(heading(page, "Choose a recipient")).toBeVisible();
  await expect(page.getByText(paid().transactionId)).toHaveCount(0);
  expect(state.keys).toHaveLength(1);
});

test("a dispatched acceptance and its unknown outcome keep schedule actions locked", async ({
  page,
  backend,
}) => {
  setup(backend, scheduled, [schedule()]);
  const state = setup(backend, money, [request()]);
  const path = money + "/" + id + "/accept";
  const sent = deferred();
  const release = deferred();
  wire(backend, path + "/quote", "POST", { sourceAccountId: source }, (route) =>
    ok(route, quote()),
  );
  wire(
    backend,
    path,
    "POST",
    { sourceAccountId: source, quoteId, upiPin: pin },
    async (route, key) => {
      state.keys.push(key);
      sent.resolve();
      await release.promise;
      return route.abort();
    },
    true,
  );
  await page.goto(requests);
  await accept(page);
  await submit(page);
  await sent.promise;
  await goThroughPay(page, "Scheduled payments");
  await expect(button(page, "Create schedule")).toBeDisabled();
  await expect(button(page, "View details")).toBeDisabled();
  release.resolve();
  await link(page, "Return to Money requests").click();
  await expect(heading(page, "Outcome unconfirmed")).toBeVisible();
  await goThroughPay(page, "Scheduled payments");
  await expect(button(page, "Create schedule")).toBeDisabled();
  await expect(button(page, "View details")).toBeDisabled();
  await link(page, "Return to Money requests").click();
  await expect(button(page, "Check/retry same instruction")).toBeEnabled();
  backend.handlers.set("/api/v1/transactions", (route) =>
    ok(route, accountPage([])),
  );
  await link(page, "Check transaction history").click();
  await expect(page.getByText("No matching transactions")).toBeVisible();
  await page.goBack();
  await expect(button(page, "Check/retry same instruction")).toBeEnabled();
  expect(state.keys).toHaveLength(1);
});

test("an unknown schedule survives money request navigation and replays with the original key", async ({
  page,
  backend,
}) => {
  setup(backend, money, [request()]);
  const state = await createSchedule(page, backend, true);
  await goThroughPay(page, "Money requests");
  await expect(button(page, "Request money")).toBeDisabled();
  await expect(button(page, "View details")).toBeDisabled();
  await link(page, "Return to Scheduled payments").click();
  await expect(heading(page, "Outcome unconfirmed")).toBeVisible();
  await expect(field(page, "Current UPI PIN")).toHaveValue("");
  await submit(page, "Check/retry same instruction");
  await expect(heading(page, "Schedule created")).toBeVisible();
  expect(state.keys).toEqual([state.keys[0], state.keys[0]]);
  expect(
    backend.calls.filter((call) => call.path === scheduled + "/quote"),
  ).toHaveLength(1);
});

test("an unconfirmed cancellation links back to the schedule and allows a fresh read without another DELETE", async ({
  page,
  backend,
}) => {
  setup(backend, money, [request()]);
  await cancelSchedule(page, backend, true);
  await goThroughPay(page, "Money requests");
  await expect(
    page.getByText(/Check the unconfirmed schedule cancellation/),
  ).toBeVisible();
  await expect(button(page, "Request money")).toBeDisabled();
  await expect(button(page, "View details")).toBeDisabled();
  await link(page, "Return to Scheduled payments").click();
  await expect(heading(page, "Cancellation unconfirmed")).toBeVisible();
  await expect(heading(page, "Schedule cancelled")).toHaveCount(0);
  await button(page, "Back to list").click();
  await button(page, "View details").click();
  await expect(heading(page, "Scheduled payment details")).toBeVisible();
  await expect(button(page, "Cancel schedule")).toBeEnabled();
  expect(backend.calls.filter((call) => call.method === "DELETE")).toHaveLength(
    1,
  );
  await goThroughPay(page, "Money requests");
  await button(page, "Request money").click();
  await expect(heading(page, "Choose a payer")).toBeVisible();
});

for (const outcome of ["receipt", "instruction"])
  test(
    "a different customer cannot recover the previous " +
      outcome +
      " after sign-out",
    async ({ page, backend }) => {
      if (outcome === "receipt") await declineIncoming(page, backend);
      else await createSchedule(page, backend, true);
      authHandlers(backend);
      await openSignOut(page);
      await button(page, "Sign out").click();
      await expect(page).toHaveURL("/login");
      const next = {
        ...identity.CUSTOMER,
        userId: "44444444-4444-4444-8444-444444444444",
      };
      backend.handlers.set(me, (route) => ok(route, next));
      backend.handlers.set("/api/v1/auth/verify-second-factor", (route) =>
        ok(route, {
          ...sessionToken(5),
          status: "AUTHENTICATED",
          user: { userId: next.userId, role: next.role },
        }),
      );
      wire(backend, money, "GET", null, (route) => ok(route, accountPage([])));
      wire(backend, scheduled, "GET", null, (route) =>
        ok(route, accountPage([])),
      );
      await fillForm(page, {
        "User ID": syntheticId,
        Password: originalPassword,
      });
      await field(page, "Password").press("Enter");
      await typeCode(page);
      await expect(page).toHaveURL("/customer/dashboard");
      await link(page, "Money requests").click();
      await expect(page.getByText(/No pending requests/)).toBeVisible();
      await expect(button(page, "Request money")).toBeEnabled();
      await goThroughPay(page, "Scheduled payments");
      await expect(page.getByText(/No retained instructions/)).toBeVisible();
      await expect(button(page, "Create schedule")).toBeEnabled();
      await expect(heading(page, "Request declined")).toHaveCount(0);
      await expect(button(page, "Check/retry same instruction")).toHaveCount(0);
      await expect(page.getByText(holder)).toHaveCount(0);
    },
  );

test("a delayed refresh failure cannot overwrite a new schedule draft", async ({
  page,
  backend,
}) => {
  setup(backend, scheduled);
  const started = deferred();
  const release = deferred();
  backend.handlers.set(dashboardApiPath, async (route) => {
    started.resolve();
    await release.promise;
    return ok(route, { code: "UNAVAILABLE" }, 503);
  });
  await declineIncoming(page, backend);
  await started.promise;
  await goThroughPay(page, "Scheduled payments");
  await button(page, "Create schedule").click();
  await field(page, "UPI ID").fill(upiAddress);
  const response = page.waitForResponse((res) =>
    res.url().endsWith(dashboardApiPath),
  );
  release.resolve();
  expect((await response).status()).toBe(503);
  await expect(heading(page, "Choose a recipient")).toBeVisible();
  await expect(field(page, "UPI ID")).toHaveValue(upiAddress);
  await expect(page.getByText(/could not be refreshed/)).toHaveCount(0);
  await expect(heading(page, "Request declined")).toHaveCount(0);
});
