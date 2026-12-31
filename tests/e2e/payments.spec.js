import { expect } from "@playwright/test";
import {
  accountRow,
  accountDetail,
  accountId,
  accountPage,
  accountsApiPath,
  dashboardApiPath,
} from "../customer-data";
import {
  test,
  verified,
  employeeRefresh,
  accessibility,
  theme,
  deferred,
  openSignOut,
  refresh,
} from "./bank-fixture";

test.use({ trace: "off" });
const pay = "/customer/pay";
const saved = "/customer/beneficiaries";
const base = "/api/v1/transfers/";
const list = "/api/v1/beneficiaries";
const id = accountId(1);
const other = accountId(2);
const beneficiaryId = accountId(11);
const quoteId = accountId(12);
const challengeId = accountId(13);
const reference = "FT-" + accountId(21);
const holder = "Sample Recipient";
const pin = "002167";
const code = "002814";
const recipient = {
  accountHolderName: holder,
  accountNumber: "001234567890",
  ifsc: "APEX0000111",
};
const item = {
  beneficiaryId,
  status: "USABLE",
  recipient,
  usableAt: "2025-01-01T00:00:00Z",
};
const button = (page, name) => page.getByRole("button", { name, exact: true });
const link = (page, name) => page.getByRole("link", { name, exact: true });
const ok = (route, json, status = 200, headers) =>
  route.fulfill({ status, json, headers });
const iso = (offset = 0) => new Date(Date.now() + offset).toISOString();
const otp = () => ({
  status: "SECOND_FACTOR_REQUIRED",
  challengeId,
  serverTime: iso(),
  codeLength: 6,
  expiresAt: iso(120000),
  resendAvailableAt: iso(60000),
});
const proof = () => {
  const expiresAt = iso(120000);
  return {
    status: "VERIFIED",
    challengeId,
    serverTime: iso(),
    expiresAt,
    consumptionExpiresAt: expiresAt,
  };
};
const methods = {
  ACCOUNT_IFSC: {
    label: "Account + IFSC",
    route: "account-ifsc",
    verify: { accountNumber: recipient.accountNumber, ifsc: recipient.ifsc },
    destination: {
      destinationAccountNumber: recipient.accountNumber,
      destinationIfsc: recipient.ifsc,
    },
  },
  UPI: {
    label: "UPI ID",
    route: "upi",
    verify: { upiAddress: "demo.user@bank-test" },
    destination: { destinationUpiAddress: "demo.user@bank-test" },
  },
  PHONE: {
    label: "Mobile number",
    route: "phone",
    verify: { phoneNumber: "9500000101" },
    destination: { destinationPhoneNumber: "9500000101" },
  },
  OWN_ACCOUNT: {
    label: "Own accounts",
    route: "own-account",
    destination: { destinationAccountId: other },
  },
};

function wire(backend, path, method, body, handler, final = false) {
  const previous = backend.handlers.get(path);
  backend.handlers.set(path, (route) => {
    const request = route.request();
    if (request.method() !== method && previous) return previous(route);
    const headers = request.headers();
    expect(headers.authorization).toMatch(/^Bearer test-bearer-/);
    expect(headers["x-apexbank-session"]).toBeUndefined();
    expect(headers.cookie).toBeUndefined();
    expect(request.method()).toBe(method);
    expect(new URL(request.url()).search).toBe("");
    expect(headers["content-type"]).toEqual(
      body ? expect.stringMatching(/^application\/json/) : undefined,
    );
    expect(headers["idempotency-key"]).toEqual(
      final ? expect.stringMatching(/^[0-9a-f-]{36}$/) : undefined,
    );
    if (body)
      expect(request.postDataJSON()).toEqual(
        typeof body === "function" ? body() : body,
      );
    else expect(request.postData()).toBeNull();
    return handler(route, headers["idempotency-key"]);
  });
}

function ledger(backend, rows = [1, 2]) {
  verified(backend, "CUSTOMER");
  const state = { items: [], rows, details: {}, reads: 0 };
  backend.handlers.set(accountsApiPath, (route) => {
    const params = new URL(route.request().url()).searchParams;
    const page = Number(params.get("page"));
    expect(Object.fromEntries(params)).toEqual({
      page: String(page),
      pageSize: "20",
      ...(params.has("status") && { status: "ACTIVE" }),
    });
    return ok(
      route,
      accountPage(
        state.rows
          .slice(page * 20, page * 20 + 20)
          .map((n) => accountRow(n, { balance: 500 })),
        page,
        state.rows.length,
      ),
    );
  });
  for (const n of rows)
    backend.handlers.set(accountsApiPath + "/" + accountId(n), (route) =>
      ok(route, accountDetail(n, { balance: 500, ...state.details[n] })),
    );
  backend.handlers.set(list, (route) => {
    const request = route.request();
    expect(request.headers().authorization).toMatch(/^Bearer test-bearer-/);
    expect(request.method()).toBe("GET");
    const params = new URL(request.url()).searchParams;
    const page = Number(params.get("page"));
    expect(Object.fromEntries(params)).toEqual({
      page: String(page),
      pageSize: "20",
    });
    state.reads++;
    return state.denied
      ? ok(route, { code: "FORBIDDEN" }, 403)
      : ok(
          route,
          accountPage(
            state.items.slice(page * 20, page * 20 + 20),
            page,
            state.items.length,
          ),
        );
  });
  wire(backend, list + "/" + beneficiaryId, "GET", null, (route) =>
    state.items[0]
      ? ok(route, state.items[0])
      : ok(route, { code: "BENEFICIARY_NOT_FOUND" }, 404),
  );
  return state;
}

function transfer(backend, method, options = {}) {
  const { verify, route, destination } = methods[method];
  const upi = ["PHONE", "UPI"].includes(method);
  const path = base + route;
  const body = {
    sourceAccountId: id,
    ...(options.saved ? { beneficiaryId } : destination),
    amount: 15.25,
    remark: "Test",
  };
  const state = {
    keys: [],
    verified: false,
    quote: {
      quoteId,
      principal: 15.25,
      fee: 1.2,
      totalDebit: 16.45,
      recipientName: holder,
      expiresAt: iso(240000),
    },
    receipt: {
      transactionReference: reference,
      status: "SUCCESS",
      sourceAccountId: id,
      transferMethod: upi ? "UPI" : method,
      amount: 15.25,
      fees: 1.2,
      remark: "Test",
      transactionAt: iso(),
      accountHolderName: holder,
      ...(!upi &&
        (method === "OWN_ACCOUNT"
          ? {
              destinationAccountId: other,
              destinationAccountNumber: accountRow(2).accountNumber,
              destinationIfsc: accountRow(2).branch.ifsc,
            }
          : destination)),
    },
  };
  if (verify && !options.saved)
    wire(
      backend,
      base + "verify-recipient",
      "POST",
      { transferMethod: method, ...verify },
      (route) =>
        ok(route, {
          transferMethod: method,
          verified: true,
          recipient: {
            ...verify,
            accountHolderName: holder,
            ...(method === "PHONE" && {
              profilePhoto: state.photo ?? { available: false },
            }),
          },
        }),
    );
  wire(backend, path + "/quote", "POST", body, (route) =>
    ok(route, state.quote),
  );
  wire(
    backend,
    path,
    "POST",
    () => ({
      ...body,
      quoteId: state.quote.quoteId,
      ...(upi && { upiPin: state.pin ?? pin }),
      ...(state.verified && { verificationChallengeId: challengeId }),
    }),
    (route, key) => {
      state.keys.push(key);
      if (state.handler) return state.handler(route);
      if (options.otp && !state.verified) {
        state.challenge ??= otp();
        return ok(route, state.challenge, 202);
      }
      return ok(route, state.receipt, 201);
    },
    true,
  );
  if (options.otp)
    wire(
      backend,
      base + "challenges/" + challengeId + "/verify",
      "POST",
      { code },
      (route) => {
        if (state.otpError) return ok(route, { code: "INVALID_OTP" }, 400);
        state.verified = true;
        return ok(route, proof());
      },
    );
  return state;
}

async function review(page, method, fromSaved = false) {
  await fillPayment(page, method, fromSaved);
  await expect(
    page.getByRole("heading", { name: "Review payment" }),
  ).toBeVisible();
}

async function selectRecipient(page, method) {
  await button(page, methods[method].label).click();
  if (method === "ACCOUNT_IFSC") {
    await page.getByLabel("Account number").fill(recipient.accountNumber);
    await page.getByLabel("IFSC").fill(recipient.ifsc.toLowerCase());
  } else if (method === "OWN_ACCOUNT")
    await page.getByLabel("Destination account").selectOption(other);
  else
    await page
      .getByLabel(methods[method].label)
      .fill(Object.values(methods[method].verify)[0].toUpperCase());
  await button(page, "Verify recipient").click();
}

async function fillPayment(page, method, fromSaved = false) {
  if (!fromSaved) {
    await page.goto(pay);
    await selectRecipient(page, method);
  }
  await page.getByLabel("Source account").selectOption(id);
  await page.getByLabel("Amount (₹)").fill("15.25");
  await page.getByLabel("Remark (optional)").fill(" Test ");
  await button(page, "Review payment").click();
}

async function confirm(page, method, secret = pin) {
  if (["UPI", "PHONE"].includes(method))
    await page.getByLabel("Current UPI PIN").fill(secret);
  await button(page, "Confirm payment").click();
}

for (const method of Object.keys(methods)) {
  test(
    method + " finalizes the reviewed quote and refreshes account reads",
    async ({ page, backend }) => {
      ledger(backend);
      const state = transfer(backend, method);
      if (method === "UPI")
        Object.assign(state.quote, { fee: 0, totalDebit: 15.25 });
      state.receipt.fees = state.quote.fee;
      await review(page, method);
      await expect(
        page.getByText(state.quote.fee ? "₹16.45" : "₹15.25").first(),
      ).toBeVisible();
      await expect(
        page.getByText(state.quote.fee ? "₹1.20" : "₹0.00"),
      ).toBeVisible();
      await expect(page.getByText(holder)).toBeVisible();
      await confirm(page, method);
      await expect(page.getByText(reference)).toBeVisible();
      await expect(page.getByText("Payment successful")).toBeVisible();
      expect(state.keys).toHaveLength(1);
      await expect
        .poll(
          () =>
            backend.calls.filter((call) => call.path === dashboardApiPath)
              .length,
        )
        .toBe(1);
      if (method === "OWN_ACCOUNT")
        await expect
          .poll(
            () =>
              backend.calls.filter(
                (call) => call.path === accountsApiPath + "/" + other,
              ).length,
          )
          .toBe(3);
      if (["UPI", "PHONE"].includes(method)) {
        await expect(page.getByText("UPI", { exact: true })).toBeVisible();
        await expect(page.getByText(/APEX|001234567890/)).toHaveCount(0);
      }
      await button(page, "Make another payment").click();
      await expect(page.getByText(reference)).toHaveCount(0);
    },
  );
  test(
    method + " requires explicit confirmation after bank-directed OTP",
    async ({ page, backend }) => {
      ledger(backend);
      const state = transfer(backend, method, { otp: true });
      await review(page, method);
      await confirm(page, method);
      await expect(page.getByLabel("Email verification code")).toBeVisible();
      await expect(page.getByText(reference)).toHaveCount(0);
      await expect(page.getByLabel("Current UPI PIN")).toHaveCount(0);
      state.otpError = true;
      await page.getByLabel("Email verification code").fill(code);
      await button(page, "Verify email code").click();
      await expect(page.getByText(/Incorrect email code/)).toBeVisible();
      await expect(page.getByLabel("Email verification code")).toHaveValue("");
      state.otpError = false;
      await page.getByLabel("Email verification code").fill(code);
      await button(page, "Verify email code").click();
      await expect(
        page.getByText("Email verified", { exact: true }),
      ).toBeVisible();
      expect(state.keys).toHaveLength(1);
      if (["UPI", "PHONE"].includes(method))
        await expect(page.getByLabel("Current UPI PIN")).toHaveValue("");
      await confirm(page, method);
      await expect(page.getByText(reference)).toBeVisible();
      expect(state.keys).toHaveLength(2);
      expect(new Set(state.keys).size).toBe(1);
    },
  );
}

test("lost response locks editing and requires an explicit same-key replay with a new PIN after navigation", async ({
  page,
  backend,
}) => {
  ledger(backend);
  const state = transfer(backend, "PHONE");
  state.handler = (route) => route.abort("failed");
  await review(page, "PHONE");
  await confirm(page, "PHONE");
  await expect(
    page.getByText("We couldn’t confirm whether this payment completed."),
  ).toBeVisible();
  await expect(page.getByLabel("Current UPI PIN")).toHaveValue("");
  backend.handlers.set("/api/v1/transactions", (route) =>
    ok(route, accountPage([])),
  );
  const paymentAccounts = backend.handlers.get(accountsApiPath);
  backend.handlers.set(accountsApiPath, (route) => {
    const params = Object.fromEntries(
      new URL(route.request().url()).searchParams,
    );
    if (params.status) return paymentAccounts(route);
    expect(params).toEqual({ page: "0", pageSize: "20" });
    return ok(route, accountPage([accountRow(1), accountRow(2)]));
  });
  await link(page, "Check transaction history").click();
  await expect(page.getByText("No matching transactions")).toBeVisible();
  await page.goBack();
  await expect(button(page, "Check/retry same payment")).toBeVisible();
  await link(page, "Manage beneficiaries").click();
  await link(page, "Pay & transfer").click();
  await expect(button(page, "Check/retry same payment")).toBeVisible();
  expect(state.keys).toHaveLength(1);
  state.handler = null;
  state.pin = "004021";
  await page.getByLabel("Current UPI PIN").fill(state.pin);
  await button(page, "Check/retry same payment").click();
  await expect(page.getByText(reference)).toBeVisible();
  expect(state.keys).toHaveLength(2);
  expect(new Set(state.keys).size).toBe(1);
});

test("finalized insufficient funds records zero fee and survives refresh failure", async ({
  page,
  backend,
}) => {
  ledger(backend);
  const state = transfer(backend, "ACCOUNT_IFSC");
  state.handler = (route) =>
    ok(
      route,
      {
        ...state.receipt,
        status: "FAILED",
        fees: 0,
        failureReason: "INSUFFICIENT_FUNDS",
      },
      409,
    );
  backend.handlers.set(dashboardApiPath, (route) =>
    ok(route, { code: "UNAVAILABLE" }, 503),
  );
  await review(page, "ACCOUNT_IFSC");
  await confirm(page, "ACCOUNT_IFSC");
  await expect(page.getByText("Payment failed")).toBeVisible();
  await expect(page.getByText(reference)).toBeVisible();
  await expect(page.getByText("₹0.00")).toBeVisible();
  await expect(page.getByText(/could not be refreshed/)).toBeVisible();
  backend.handlers.set("/api/v1/transactions/" + reference, (route) =>
    ok(route, {
      transactionReference: reference,
      transactionType: "ACCOUNT_TRANSFER",
      status: "FAILED",
      amount: 15.25,
      fees: 0,
      transactionAt: iso(),
      transferMethod: "ACCOUNT_IFSC",
      failureReason: "INSUFFICIENT_FUNDS",
      sourceAccount: { accountId: id },
      destination: recipient,
      accountEffects: [],
    }),
  );
  await link(page, "View transaction details").click();
  await expect(page.getByText("Requested amount")).toBeVisible();
  await expect(
    page.getByText("Insufficient funds", { exact: true }),
  ).toBeVisible();
  expect(state.keys).toHaveLength(1);
});

test("a quote change needs a new verification, review and key", async ({
  page,
  backend,
}) => {
  ledger(backend);
  const state = transfer(backend, "ACCOUNT_IFSC");
  state.handler = (route) =>
    ok(
      route,
      { code: "PAYMENT_QUOTE_REVIEW_REQUIRED", message: "Never display" },
      409,
    );
  await review(page, "ACCOUNT_IFSC");
  await confirm(page, "ACCOUNT_IFSC");
  await expect(page.getByText(/requires a new quote/)).toBeVisible();
  await expect(page.getByText("Never display")).toHaveCount(0);
  state.handler = null;
  state.quote.quoteId = accountId(51);
  await review(page, "ACCOUNT_IFSC");
  expect(state.keys).toHaveLength(1);
  await confirm(page, "ACCOUNT_IFSC");
  await expect(page.getByText(reference)).toBeVisible();
  expect(new Set(state.keys).size).toBe(2);
});

test("beneficiary creation binds the email proof, then waits for bank-confirmed availability", async ({
  page,
  backend,
}) => {
  const state = ledger(backend);
  wire(
    backend,
    list + "/verify-recipient",
    "POST",
    { accountNumber: recipient.accountNumber, ifsc: recipient.ifsc },
    (route) =>
      ok(route, {
        ...otp(),
        ...recipient,
        status: "VERIFIED",
        verificationId: challengeId,
      }),
  );
  wire(
    backend,
    list + "/challenges/" + challengeId + "/verify",
    "POST",
    { code },
    (route) => ok(route, proof()),
  );
  wire(
    backend,
    list,
    "POST",
    { verificationId: challengeId, verificationChallengeId: challengeId },
    (route) => {
      state.items = [{ ...item, status: "COOLING", usableAt: iso(30000) }];
      return ok(route, state.items[0], 201);
    },
  );
  await page.goto(saved);
  await button(page, "Add beneficiary").click();
  await page.getByLabel("Account number").fill(recipient.accountNumber);
  await page.getByLabel("IFSC").fill(recipient.ifsc);
  await button(page, "Verify recipient and send code").click();
  await page.getByLabel("Email verification code").fill(code);
  await button(page, "Verify email code").click();
  await button(page, "Confirm and add beneficiary").click();
  await expect(page.getByText("Beneficiary added.")).toBeVisible();
  await expect(button(page, "Pay")).toBeDisabled();
  await expect(button(page, "Edit nickname")).toBeDisabled();
  await expect(page.getByText(recipient.accountNumber)).toHaveCount(0);
  state.items = [item];
  await button(page, "Refresh beneficiaries").click();
  await expect(button(page, "Pay")).toBeEnabled();
});

test("beneficiary details, nickname, removal and saved payment each use fresh owned records", async ({
  page,
  backend,
}) => {
  const state = ledger(backend);
  state.items = [item];
  const payment = transfer(backend, "ACCOUNT_IFSC", { saved: true });
  await page.goto(saved);
  await button(page, "View details").click();
  await expect(
    page.getByRole("dialog").getByText(recipient.accountNumber),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(button(page, "View details")).toBeFocused();
  for (const nickname of ["Family", null]) {
    wire(
      backend,
      list + "/" + beneficiaryId,
      "PATCH",
      { nickname },
      (route) => {
        state.items = [{ ...item, nickname }];
        return ok(route, state.items[0]);
      },
    );
    await button(page, "Edit nickname").click();
    if (nickname) {
      await page.getByLabel("Nickname", { exact: true }).fill(" Family ");
      await button(page, "Save nickname").click();
      await expect(page.getByText("Nickname Family")).toBeVisible();
    } else {
      await button(page, "Clear nickname").click();
      await expect(page.getByText("Nickname Family")).toHaveCount(0);
    }
  }
  await button(page, "Pay").click();
  await review(page, "ACCOUNT_IFSC", true);
  await confirm(page, "ACCOUNT_IFSC");
  await expect(page.getByText(reference)).toBeVisible();
  expect(payment.keys).toHaveLength(1);
  await link(page, "Manage beneficiaries").click();
  wire(backend, list + "/" + beneficiaryId, "DELETE", null, (route) => {
    state.items = [];
    return route.fulfill({ status: 204 });
  });
  await button(page, "Remove").click();
  await expect(page.getByRole("dialog")).toContainText("financial history");
  await button(page, "Remove beneficiary").click();
  await expect(page.getByText("Beneficiary removed.")).toBeVisible();
  await expect(page.getByText("No saved beneficiaries yet.")).toBeVisible();
});

test("Pay stays selected on direct beneficiary entry and through browser navigation", async ({
  page,
  backend,
  isMobile,
}) => {
  ledger(backend);
  backend.handlers.set(accountsApiPath, (route) => ok(route, accountPage([])));
  const nav = page.getByRole("navigation", {
    name: isMobile ? "Mobile workspace navigation" : "Workspace navigation",
  });
  const payLink = link(nav, "Pay");
  const expectSelected = async (path) => {
    await expect(page).toHaveURL(path);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      path === saved ? "Beneficiaries" : "Pay & transfer",
    );
    await expect(payLink).toHaveAttribute("href", pay);
    await expect(payLink).toHaveAttribute("aria-current", "page");
    await expect(payLink).not.toHaveCSS(
      "color",
      await link(nav, "Home").evaluate((el) => getComputedStyle(el).color),
    );
    if (!isMobile) await expect(payLink).not.toHaveCSS("box-shadow", "none");
  };
  await page.goto(saved);
  await expectSelected(saved);
  await payLink.click();
  await expectSelected(pay);
  await link(page, "Manage beneficiaries").click();
  await expectSelected(saved);
  await page.goBack();
  await expectSelected(pay);
  await page.goForward();
  await expectSelected(saved);
  if (isMobile) {
    await button(page, "More navigation").click();
    const drawer = page.getByRole("dialog", { name: "More" });
    await expect(link(drawer, "Pay")).toHaveAttribute("aria-current", "page");
    await link(drawer, "Pay").press("Enter");
    await expect(drawer).toBeHidden();
    await expectSelected(pay);
  }
  await link(nav, "Home").click();
  await expect(link(nav, "Home")).toHaveAttribute("aria-current", "page");
  await expect(payLink).not.toHaveAttribute("aria-current");
  await link(nav, "Accounts").click();
  await expect(link(nav, "Accounts")).toHaveAttribute("aria-current", "page");
  await expect(payLink).not.toHaveAttribute("aria-current");
});

test("navigation, back, pagination, cooling and hard denial", async ({
  page,
  backend,
  isMobile,
}) => {
  const state = ledger(backend);
  state.items = Array.from({ length: 21 }, (_, index) => ({
    ...item,
    beneficiaryId: accountId(100 + index),
    recipient: { ...recipient, accountHolderName: "Person " + index },
  }));
  state.items[20] = { ...item, status: "COOLING", usableAt: iso(-1000) };
  await page.goto(pay);
  await link(page, "Manage beneficiaries").click();
  const nav = page.getByRole("navigation", {
    name: isMobile ? "Mobile workspace navigation" : "Workspace navigation",
  });
  await expect(link(nav, "Pay")).toHaveAttribute("aria-current", "page");
  await button(page, "Next").click();
  await expect(page.getByText(/Awaiting bank confirmation/)).toBeVisible();
  await expect(button(page, "Pay")).toBeDisabled();
  expect(state.reads).toBe(2);
  state.items[20] = item;
  await button(page, "Refresh beneficiaries").click();
  await expect(button(page, "Pay")).toBeEnabled();
  expect(state.reads).toBe(3);
  state.denied = true;
  await button(page, "Refresh beneficiaries").click();
  await expect(page.getByText("Access unavailable")).toBeVisible();
  await expect(page.getByText(holder)).toHaveCount(0);
  await page.goBack();
  await expect(
    page.getByText("Pay & transfer", { exact: true }).last(),
  ).toBeVisible();
});

test("a delayed verification cannot cross logout", async ({
  page,
  backend,
}) => {
  ledger(backend);
  const pending = deferred();
  wire(
    backend,
    base + "verify-recipient",
    "POST",
    { transferMethod: "PHONE", ...methods.PHONE.verify },
    async (route) => {
      await pending.promise;
      await ok(route, {
        transferMethod: "PHONE",
        verified: true,
        recipient: { ...methods.PHONE.verify, accountHolderName: holder },
      });
    },
  );
  await page.goto(pay);
  await button(page, "Mobile number").click();
  await page.getByLabel("Mobile number").fill(methods.PHONE.verify.phoneNumber);
  await button(page, "Verify recipient").click();
  await expect(page.getByText("Verifying recipient…")).toBeVisible();
  await openSignOut(page);
  pending.resolve();
  await expect(page.getByText(holder)).toHaveCount(0);
});

for (const role of ["ADMIN", "MANAGER"]) {
  test(
    role + " cannot open customer payment routes",
    async ({ page, backend }) => {
      verified(backend, role, employeeRefresh);
      await page.goto("/" + role.toLowerCase() + "/dashboard");
      await expect(button(page, "Profile")).toBeVisible();
      await page.evaluate((destination) => {
        history.pushState({}, "", destination);
        window.dispatchEvent(new PopStateEvent("popstate"));
      }, saved);
      await expect(
        page.getByRole("heading", { name: "Access forbidden" }),
      ).toBeVisible();
      expect(backend.calls.some((call) => call.path.startsWith(list))).toBe(
        false,
      );
    },
  );
}

test("keyboard, themes and narrow layout", async ({ page, backend }) => {
  ledger(backend);
  transfer(backend, "UPI");
  await review(page, "UPI");
  await expect(
    page.getByRole("heading", { name: "Review payment" }),
  ).toBeFocused();
  await accessibility(page);
  await theme(page, "Dark");
  await accessibility(page);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.getByLabel("Current UPI PIN").fill(pin);
  await page.getByLabel("Current UPI PIN").press("Enter");
  await expect(page.getByText(reference)).toBeVisible();
});

test("anonymous access makes no payment reads", async ({ page, backend }) => {
  backend.handlers.set(refresh, (route) =>
    ok(route, { code: "AUTHENTICATION_REQUIRED" }, 401),
  );
  await page.goto(saved);
  await expect(page).toHaveURL("/login");
  expect(backend.calls.some((call) => call.path.startsWith(list))).toBe(false);
});

test("inactive details prevent a quote and an empty list explains eligibility", async ({
  page,
  backend,
}) => {
  const state = ledger(backend);
  transfer(backend, "ACCOUNT_IFSC");
  state.details[1] = { status: "SUSPENDED", suspendedUntil: iso(90000) };
  await fillPayment(page, "ACCOUNT_IFSC");
  await expect(
    page.getByText(/could not confirm an active account/),
  ).toBeVisible();
  expect(backend.calls.some((call) => call.path.endsWith("/quote"))).toBe(
    false,
  );
  state.rows = [];
  await page.goto(pay);
  await button(page, "Own accounts").click();
  await expect(page.getByText(/need two active accounts/)).toBeVisible();
  await expect(button(page, "Verify recipient")).toBeDisabled();
});

test("own destination selection loads later pages and excludes the same account", async ({
  page,
  backend,
}) => {
  ledger(
    backend,
    Array.from({ length: 21 }, (_, i) => i + 1),
  );
  await page.goto(pay);
  await button(page, "Own accounts").click();
  await button(page, "Load more accounts").click();
  await page.getByLabel("Destination account").selectOption(accountId(21));
  await button(page, "Verify recipient").click();
  const source = page.getByLabel("Source account");
  await expect(source.locator("option")).toHaveCount(21);
  await expect(
    source.locator("option[value='" + accountId(21) + "']"),
  ).toHaveCount(0);
});

test("quote with an unexpected holder is rejected", async ({
  page,
  backend,
}) => {
  ledger(backend);
  const state = transfer(backend, "UPI");
  state.quote.recipientName = "Different Name";
  await fillPayment(page, "UPI");
  await expect(page.getByText(/quote could not be verified/)).toBeVisible();
  await expect(page.getByText("Different Name")).toHaveCount(0);
  expect(state.keys).toHaveLength(0);
});

test("quote expiry on resume destroys the pending PIN and disables submission", async ({
  page,
  backend,
}) => {
  ledger(backend);
  const state = transfer(backend, "UPI");
  await page.clock.install({ time: Date.now() });
  await review(page, "UPI");
  await page.getByLabel("Current UPI PIN").fill(pin);
  await page.clock.fastForward(245000);
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await expect(page.getByText(/review expired/)).toBeVisible();
  await expect(page.getByLabel("Current UPI PIN")).toHaveCount(0);
  expect(state.keys).toHaveLength(0);
});

test("an incorrect PIN clears the input and a missing PIN links to setup", async ({
  page,
  backend,
}) => {
  ledger(backend);
  const state = transfer(backend, "UPI");
  state.handler = (route) => ok(route, { code: "INVALID_UPI_PIN" }, 403);
  await review(page, "UPI");
  await confirm(page, "UPI");
  await expect(page.getByText(/Incorrect UPI PIN/)).toBeVisible();
  await expect(page.getByLabel("Current UPI PIN")).toHaveValue("");
  state.handler = (route) => ok(route, { code: "UPI_PIN_NOT_SET" }, 409);
  await confirm(page, "UPI");
  await expect(page.getByText(/Set up a UPI PIN/)).toBeVisible();
  await expect(link(page, "Manage UPI and PIN")).toHaveAttribute(
    "href",
    "/customer/upi",
  );
  expect(new Set(state.keys).size).toBe(1);
});

test("malformed completion and retry window survive navigation without another write", async ({
  page,
  backend,
}) => {
  ledger(backend);
  const state = transfer(backend, "ACCOUNT_IFSC");
  await page.clock.install({ time: Date.now() });
  state.handler = (route) =>
    ok(route, { code: "UNAVAILABLE" }, 503, { "Retry-After": "60" });
  await review(page, "ACCOUNT_IFSC");
  await confirm(page, "ACCOUNT_IFSC");
  await expect(button(page, "Check/retry same payment")).toBeDisabled();
  await link(page, "Manage beneficiaries").click();
  await link(page, "Pay & transfer").click();
  await expect(button(page, "Check/retry same payment")).toBeDisabled();
  await page.clock.fastForward(61000);
  state.handler = (route) =>
    ok(route, { ...state.receipt, sourceAccountId: other }, 201);
  await button(page, "Check/retry same payment").click();
  await expect(page.getByText(/couldn’t confirm/)).toBeVisible();
  await expect(page.getByText(reference)).toHaveCount(0);
  expect(state.keys).toHaveLength(2);
  expect(new Set(state.keys).size).toBe(1);
});

test("late quote cannot restore a cancelled review", async ({
  page,
  backend,
}) => {
  ledger(backend);
  const state = transfer(backend, "PHONE");
  const gate = deferred();
  const original = backend.handlers.get(base + "phone/quote");
  backend.handlers.set(base + "phone/quote", async (route) => {
    await gate.promise;
    return original(route);
  });
  await fillPayment(page, "PHONE");
  await expect(button(page, "Checking fee…")).toBeVisible();
  await button(page, "Change recipient").click();
  gate.resolve();
  await button(page, "UPI ID").click();
  await expect(page.getByLabel("UPI ID")).toBeVisible();
  await expect(page.getByText(holder)).toHaveCount(0);
  expect(state.keys).toHaveLength(0);
});

test("phone photo grants are used only for an authorized JPEG and cleared on leaving", async ({
  page,
  backend,
}) => {
  ledger(backend);
  const state = transfer(backend, "PHONE");
  await page.goto(pay);
  await expect(button(page, "Mobile number")).toBeVisible();
  const reviewPhone = async () => {
    await selectRecipient(page, "PHONE");
    await review(page, "PHONE", true);
  };
  const path = "/api/v1/customer-profile-photos/view/" + "c".repeat(43);
  backend.privatePaths.add(path);
  const jpeg = await page.evaluate(
    () =>
      document.createElement("canvas").toDataURL("image/jpeg").split(",")[1],
  );
  state.photo = {
    available: true,
    url: path,
    updatedAt: iso(-20000),
    expiresAt: iso(90000),
  };
  wire(backend, path, "GET", null, (route) =>
    route.fulfill({
      headers: { "cache-control": "no-store" },
      contentType: "image/jpeg",
      body: Buffer.from(jpeg, "base64"),
    }),
  );
  await reviewPhone();
  const avatar = page.locator("main img");
  await expect(avatar).toHaveAttribute("src", /^blob:/);
  const blob = await avatar.getAttribute("src");
  await link(page, "Manage beneficiaries").click();
  await expect(page).toHaveURL(saved);
  await expect(avatar).toHaveCount(0);
  expect(
    await page.evaluate(
      (url) =>
        fetch(url).then(
          () => false,
          () => true,
        ),
      blob,
    ),
  ).toBe(true);
  await page.goBack();
  await expect(button(page, "Mobile number")).toBeVisible();
  state.photo = { ...state.photo, url: "https://untrusted.invalid/grant" };
  await reviewPhone();
  await expect(avatar).toHaveCount(0);
  await button(page, "Start again").click();
  state.photo = { ...state.photo, url: path };
  wire(backend, path, "GET", null, (route) =>
    route.fulfill({
      headers: { "cache-control": "no-store" },
      contentType: "image/jpeg",
      body: "invalid",
    }),
  );
  await reviewPhone();
  await expect(avatar).toHaveCount(0);
  await confirm(page, "PHONE");
  await expect(page.getByText(reference)).toBeVisible();
  expect(backend.calls.filter((call) => call.path === refresh)).toHaveLength(1);
  expect(
    backend.calls.filter((call) => call.path.endsWith("/view/…")),
  ).toHaveLength(2);
  expect(
    await page.evaluate(
      (grant) =>
        [
          location.href,
          ...Object.values(localStorage),
          ...Object.values(sessionStorage),
        ].some((value) => value.includes(grant)),
      path.split("/").at(-1),
    ),
  ).toBe(false);
});

test("uncertain deletion asks for a current list before another change", async ({
  page,
  backend,
}) => {
  const state = ledger(backend);
  state.items = [item];
  wire(backend, list + "/" + beneficiaryId, "DELETE", null, (route) => {
    state.items = [];
    return route.abort("failed");
  });
  await page.goto(saved);
  await button(page, "Remove").click();
  await button(page, "Remove beneficiary").click();
  await expect(page.getByText(/response is unconfirmed/)).toBeVisible();
  await expect(button(page, "Add beneficiary")).toBeDisabled();
  await expect(page.getByText("No saved beneficiaries yet.")).toBeVisible();
  await button(page, "I’ve checked the current list").click();
  await expect(button(page, "Add beneficiary")).toBeEnabled();
  expect(backend.calls.filter((call) => call.method === "DELETE")).toHaveLength(
    1,
  );
});

test("a changed beneficiary cannot be used from a stale list", async ({
  page,
  backend,
}) => {
  const state = ledger(backend);
  state.items = [item];
  await page.goto(saved);
  await expect(button(page, "Remove")).toBeEnabled();
  state.items = [{ ...item, recipient: { ...recipient, ifsc: "APEX0000421" } }];
  await button(page, "Remove").click();
  await expect(page.getByText(/details changed/)).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(backend.calls.filter((call) => call.method === "DELETE")).toHaveLength(
    0,
  );
});

test("OTP resend uses the reviewed instruction, key and a fresh PIN after the bank window", async ({
  page,
  backend,
}) => {
  ledger(backend);
  const state = transfer(backend, "UPI", { otp: true });
  await page.clock.install({ time: Date.now() });
  await review(page, "UPI");
  await confirm(page, "UPI");
  await expect(page.getByLabel("Email verification code")).toBeVisible();
  await expect(button(page, "Request email code again")).toHaveCount(0);
  await page.clock.fastForward(61000);
  await expect(page.getByLabel("Current UPI PIN")).toHaveValue("");
  await page.getByLabel("Current UPI PIN").fill(pin);
  await button(page, "Request email code again").click();
  await expect(page.getByLabel("Email verification code")).toBeVisible();
  expect(state.keys).toHaveLength(2);
  expect(new Set(state.keys).size).toBe(1);
});

test("HTTP-date read restrictions survive navigation and cache eviction", async ({
  page,
  backend,
}) => {
  const state = ledger(backend);
  const listRead = backend.handlers.get(list);
  const until = new Date(Date.now() + 60000).toUTCString();
  await page.clock.install({ time: Date.now() });
  backend.handlers.set(list, (route) => {
    state.reads++;
    return ok(route, { code: "RATE_LIMIT_EXCEEDED" }, 429, {
      "Retry-After": until,
    });
  });
  await page.goto(saved);
  await expect(button(page, "Refresh beneficiaries")).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await link(page, "Pay & transfer").click();
  await link(page, "Manage beneficiaries").click();
  await expect(page.getByText(/waiting period/)).toBeVisible();
  expect(state.reads).toBe(1);
  backend.handlers.set(list, listRead);
  await page.clock.fastForward(61000);
  await button(page, "Refresh beneficiaries").click();
  await expect(page.getByText("No saved beneficiaries yet.")).toBeVisible();
  expect(state.reads).toBe(2);
});

test("lost beneficiary proof never enables creation", async ({
  page,
  backend,
}) => {
  ledger(backend);
  wire(
    backend,
    list + "/verify-recipient",
    "POST",
    { accountNumber: recipient.accountNumber, ifsc: recipient.ifsc },
    (route) =>
      ok(route, {
        ...otp(),
        ...recipient,
        status: "VERIFIED",
        verificationId: challengeId,
      }),
  );
  wire(
    backend,
    list + "/challenges/" + challengeId + "/verify",
    "POST",
    { code },
    (route) => route.abort("failed"),
  );
  await page.goto(saved);
  await button(page, "Add beneficiary").click();
  await page.getByLabel("Account number").fill(recipient.accountNumber);
  await page.getByLabel("IFSC").fill(recipient.ifsc);
  await button(page, "Verify recipient and send code").click();
  await page.getByLabel("Email verification code").fill(code);
  await button(page, "Verify email code").click();
  await expect(page.getByText(/verification is unconfirmed/)).toBeVisible();
  await expect(button(page, "Confirm and add beneficiary")).toHaveCount(0);
  await expect(page.getByLabel("Email verification code")).toHaveCount(0);
});

test("a cooling relationship still permits direct account payment", async ({
  page,
  backend,
}) => {
  const state = ledger(backend);
  state.items = [{ ...item, status: "COOLING", usableAt: iso(90000) }];
  const payment = transfer(backend, "ACCOUNT_IFSC");
  await page.goto(pay);
  await button(page, "Account + IFSC").click();
  await button(page, "Saved beneficiaries").click();
  await expect(button(page, "Pay")).toBeDisabled();
  await button(page, "Enter account details").click();
  await page.getByLabel("Account number").fill(recipient.accountNumber);
  await page.getByLabel("IFSC").fill(recipient.ifsc);
  await button(page, "Verify recipient").click();
  await review(page, "ACCOUNT_IFSC", true);
  await confirm(page, "ACCOUNT_IFSC");
  await expect(page.getByText(reference)).toBeVisible();
  expect(payment.keys).toHaveLength(1);
});

test("leaving a dispatched payment blocks new intents until a receipt arrives", async ({
  page,
  backend,
}) => {
  ledger(backend);
  const state = transfer(backend, "ACCOUNT_IFSC");
  const pending = deferred();
  state.handler = async (route) => {
    await pending.promise;
    return ok(route, state.receipt, 201);
  };
  await review(page, "ACCOUNT_IFSC");
  await button(page, "Confirm payment").evaluate((element) => {
    element.click();
    element.click();
  });
  await expect(page.getByText("Submitting payment")).toBeVisible();
  await link(page, "Manage beneficiaries").click();
  await link(page, "Pay & transfer").click();
  await expect(page.getByText("Submitting payment")).toBeVisible();
  await expect(button(page, "Account + IFSC")).toHaveCount(0);
  pending.resolve();
  await expect(page.getByText(reference)).toBeVisible();
  expect(state.keys).toHaveLength(1);
});

test("an interrupted resend keeps the original payment locked beyond the code and quote deadlines", async ({
  page,
  backend,
}) => {
  ledger(backend);
  const state = transfer(backend, "UPI", { otp: true });
  await page.clock.install({ time: Date.now() });
  await review(page, "UPI");
  await confirm(page, "UPI");
  await expect(page.getByLabel("Email verification code")).toBeVisible();
  await page.clock.fastForward(61000);
  state.handler = (route) => route.abort("failed");
  await page.getByLabel("Current UPI PIN").fill(pin);
  await button(page, "Request email code again").click();
  await expect(button(page, "Check/retry same payment")).toBeVisible();
  await page.clock.fastForward(185000);
  await expect(button(page, "Check/retry same payment")).toBeVisible();
  await expect(button(page, "UPI ID")).toHaveCount(0);
  expect(state.keys).toHaveLength(2);
  state.handler = (route) => ok(route, state.receipt, 201);
  await page.getByLabel("Current UPI PIN").fill(pin);
  await button(page, "Check/retry same payment").click();
  await expect(page.getByText(reference)).toBeVisible();
  expect(state.keys).toHaveLength(3);
  expect(new Set(state.keys).size).toBe(1);
});

test("refresh keeps a selected later-page account until the bank removes it", async ({
  page,
  backend,
}) => {
  const state = ledger(
    backend,
    Array.from({ length: 21 }, (_, i) => i + 1),
  );
  await page.goto(pay);
  await button(page, "Own accounts").click();
  await button(page, "Load more accounts").click();
  const destination = page.getByLabel("Destination account");
  await destination.selectOption(accountId(21));
  await button(page, "Refresh accounts").click();
  await expect(destination).toBeEnabled();
  await expect(destination).toHaveValue(accountId(21));
  state.rows.pop();
  await button(page, "Refresh accounts").click();
  await expect(page.getByText(/account is no longer available/)).toBeVisible();
  await expect(destination).toHaveValue("");
  await destination.selectOption(other);
  await button(page, "Verify recipient").click();
  await expect(page.getByLabel("Source account")).toBeVisible();
});

test("a verified OTP proof expires before any new submission", async ({
  page,
  backend,
}) => {
  ledger(backend);
  const state = transfer(backend, "PHONE", { otp: true });
  await page.clock.install({ time: Date.now() });
  await review(page, "PHONE");
  await confirm(page, "PHONE");
  await page.getByLabel("Email verification code").fill(code);
  await button(page, "Verify email code").click();
  await expect(page.getByText("Email verified", { exact: true })).toBeVisible();
  await page.getByLabel("Current UPI PIN").fill(pin);
  await page.clock.fastForward(125000);
  await expect(page.getByText(/review expired/)).toBeVisible();
  await expect(page.getByLabel("Current UPI PIN")).toHaveCount(0);
  expect(state.keys).toHaveLength(1);
});

test("bank changes to the saved beneficiary during review block the quote", async ({
  page,
  backend,
}) => {
  const state = ledger(backend);
  state.items = [item];
  transfer(backend, "ACCOUNT_IFSC", { saved: true });
  await page.goto(saved);
  await button(page, "Pay").click();
  await expect(page.getByLabel("Source account")).toBeVisible();
  state.items = [{ ...item, recipient: { ...recipient, ifsc: "APEX0000123" } }];
  await fillPayment(page, "ACCOUNT_IFSC", true);
  await expect(
    page.getByText(/beneficiary changed or is unavailable/),
  ).toBeVisible();
  expect(backend.calls.some((call) => call.path.endsWith("/quote"))).toBe(
    false,
  );
});

test("a locked PIN honors the bank wait across UPI and mobile payments", async ({
  page,
  backend,
}) => {
  ledger(backend);
  const state = transfer(backend, "UPI");
  state.handler = (route) =>
    ok(route, { code: "UPI_PIN_TEMPORARILY_BLOCKED" }, 429, {
      "Retry-After": "60",
    });
  await page.clock.install({ time: Date.now() });
  await review(page, "UPI");
  await confirm(page, "UPI");
  await expect(page.getByText(/temporarily blocked/)).toBeVisible();
  await expect(button(page, "Confirm payment")).toBeDisabled();
  await button(page, "Start again").click();
  const mobile = transfer(backend, "PHONE");
  await button(page, "Mobile number").click();
  await page.getByLabel("Mobile number").fill(methods.PHONE.verify.phoneNumber);
  await button(page, "Verify recipient").click();
  await review(page, "PHONE", true);
  await expect(button(page, "Confirm payment")).toBeDisabled();
  await page.clock.fastForward(61000);
  await confirm(page, "PHONE");
  await expect(page.getByText(reference)).toBeVisible();
  expect(mobile.keys).toHaveLength(1);
});
