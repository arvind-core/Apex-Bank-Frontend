import { expect } from "@playwright/test";
import { test, api, verified, accessibility, theme } from "./bank-fixture";
import {
  accountId,
  accountDetail,
  accountRow,
  accountPage,
  accountsApiPath,
  branchesApiPath,
  openingBranches,
} from "../customer-data";

const profile = api + "/customers/me";
const pending = profile + "/pending-requests";
const changes = api + "/customer-profile-change-requests";
const notices = api + "/notifications";
const id = accountId(41),
  second = accountId(42);
const createdAt = "2026-12-01T00:00:00.123456Z";
const validTill = "2099-12-31T00:00:00Z";
const reply = (route, json, status = 200) =>
  route.fulfill({
    status,
    json,
    headers: { "cache-control": "no-store", date: new Date().toUTCString() },
  });
const pageData = (items, size = 20) => ({
  page: 0,
  pageSize: size,
  items,
  totalPages: items.length ? 1 : 0,
  totalElements: items.length,
});
const button = (page, name) => page.getByRole("button", { name, exact: true });
const field = (page, name) => page.getByLabel(name, { exact: true });
const link = (page, name) => page.getByRole("link", { name, exact: true });
const stage = (status, challengeId = id) => ({
  challengeId,
  status,
  expiresAt: validTill,
  serverTime: createdAt,
  ...(status === "VERIFIED"
    ? { consumptionExpiresAt: validTill }
    : { resendAvailableAt: createdAt, codeLength: 6 }),
});
const verify = async (page, label = "Code from current email") => {
  await field(page, label).fill("001234");
  await button(page, "Verify code").click();
};
function setup(backend) {
  verified(backend, "CUSTOMER");
  const customer = {
    customerId: accountId(50),
    userId: "CUSTOMER-01",
    email: "sample@example.test",
    fullName: "Sample Customer",
    nickname: null,
    mobileNumber: "9876543210",
    dateOfBirth: "1990-03-20",
    telegram: { linked: false },
    address: {
      line1: "Example Road",
      line2: null,
      city: "Mumbai",
      state: "Maharashtra",
      postalCode: "400001",
      country: "IN",
    },
    profilePhoto: { available: false },
  };
  const writes = [];
  function endpoint(path, handler) {
    backend.handlers.set(path, async (route) => {
      const request = route.request();
      const headers = await request.allHeaders();
      expect(headers.authorization).toBe("Bearer test-bearer-1");
      expect(headers.cookie).toBeUndefined();
      if (request.method() !== "GET")
        writes.push({
          path,
          method: request.method(),
          body: request.postData(),
          key: headers["idempotency-key"],
        });
      return handler(route, request);
    });
  }
  endpoint(profile, (route, request) => {
    if (request.method() === "PATCH") {
      customer.nickname = request.postDataJSON().nickname;
      return reply(route, {
        customerId: customer.customerId,
        nickname: customer.nickname,
      });
    }
    return reply(route, customer);
  });
  return { customer, writes, endpoint };
}
async function expectConfirmation(page, text) {
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText(text, { exact: true })).toBeVisible();
  await expect(
    page.getByRole("main").getByRole("status").filter({ hasText: text }),
  ).toHaveCount(1);
}

async function photoFile(page) {
  const jpeg = await page.evaluate(
    () =>
      document.createElement("canvas").toDataURL("image/jpeg").split(",")[1],
  );
  return {
    name: "image.jpg",
    mimeType: "image/jpeg",
    buffer: Buffer.from(jpeg, "base64"),
  };
}

test("profile menu, nickname, private photo upload and removal", async ({
  page,
  backend,
}) => {
  const { customer, writes, endpoint } = setup(backend);
  const grant = api + "/customer-profile-photos/view/" + "a".repeat(43);
  const file = await photoFile(page);
  endpoint(grant, (route) =>
    route.fulfill({
      contentType: "image/jpeg",
      body: file.buffer,
      headers: { "cache-control": "no-store" },
    }),
  );
  endpoint(profile + "/profile-photo", (route, request) => {
    if (request.method() === "DELETE") {
      customer.profilePhoto = { available: false };
      return reply(route, undefined, 204);
    }
    expect(request.headers()["content-type"]).toMatch(
      /^multipart\/form-data; boundary=/,
    );
    expect(request.postDataBuffer().toString("latin1")).toContain(
      'name="photo"',
    );
    customer.profilePhoto = {
      available: true,
      url: grant,
      updatedAt: createdAt,
    };
    return reply(
      route,
      customer.profilePhoto,
      request.method() === "POST" ? 201 : 200,
    );
  });
  await page.goto("/customer/dashboard");
  await button(page, "Profile").click();
  await page.getByRole("menuitem", { name: "Profile & settings" }).click();
  await expect(page.getByText("CUSTOMER-01")).toBeVisible();
  await expect(page.getByText("20/03/1990")).toBeVisible();
  await accessibility(page);
  await theme(page, "Light");
  const violations = await page.evaluateHandle(() => {
    const issues = [];
    const confirmations = [
      "Nickname saved.",
      "Photo upload confirmed.",
      "Removal confirmed.",
    ];
    // Observe every DOM update, including the interval before the dialog closes.
    new MutationObserver(() => {
      const feedback = [
        ...document.querySelectorAll('[role="status"], [role="alert"]'),
      ];
      for (const text of confirmations) {
        const matches = feedback.filter((node) => node.textContent === text);
        if (
          matches.length > 1 ||
          matches.some((node) => !node.matches('main [role="status"]'))
        )
          issues.push(text);
      }
    }).observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["role"],
    });
    return issues;
  });
  await button(page, "Edit nickname").click();
  await field(page, "Nickname").fill("  Demo  ");
  await button(page, "Save nickname").click();
  await expectConfirmation(page, "Nickname saved.");
  await expect(
    page.getByRole("main").getByText("Demo", { exact: true }),
  ).toBeVisible();
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({
    method: "PATCH",
    body: '{"nickname":"Demo"}',
  });
  await expect(button(page, "Profile")).toHaveText("D");
  await button(page, "Edit nickname").click();
  await expect(
    page.getByRole("dialog").getByText("Nickname saved."),
  ).toHaveCount(0);
  await button(page.getByRole("dialog"), "Close").click();
  await expectConfirmation(page, "Nickname saved.");
  await field(page, "Upload photo").setInputFiles({
    name: "image.svg",
    mimeType: "image/svg+xml",
    buffer: Buffer.from("<svg/>"),
  });
  await expect(page.getByText(/Choose a static/)).toBeVisible();
  await field(page, "Upload photo").setInputFiles(file);
  await button(page.getByRole("dialog"), "Upload photo").click();
  await expectConfirmation(page, "Photo upload confirmed.");
  await expect(button(page, "Profile").locator("img")).toHaveAttribute(
    "src",
    /^blob:/,
  );
  await field(page, "Replace photo").setInputFiles(file);
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByAltText("Selected photo")).toBeVisible();
  await expect(dialog.getByText("Photo upload confirmed.")).toHaveCount(0);
  await expect(page.getByText("Photo upload confirmed.")).toHaveCount(1);
  await button(dialog, "Replace photo").click();
  await expectConfirmation(page, "Photo upload confirmed.");
  await expect.poll(() => writes.length).toBe(3);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await button(page, "Remove photo").click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Remove photo" })
    .click();
  await expectConfirmation(page, "Removal confirmed.");
  expect(await violations.jsonValue()).toEqual([]);
  await expect(button(page, "Profile").locator("img")).toHaveCount(0);
  expect(writes.map((w) => w.method)).toEqual([
    "PATCH",
    "POST",
    "PUT",
    "DELETE",
  ]);
  expect(writes[0].body).toBe('{"nickname":"Demo"}');
  expect(writes.slice(1).every((w) => w.key?.length === 36)).toBe(true);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
test("profile feedback keeps a rejected edit in the dialog and returns it to the panel on dismissal", async ({
  page,
  backend,
}) => {
  const { customer, endpoint, writes } = setup(backend);
  endpoint(profile, (route, request) =>
    request.method() === "PATCH"
      ? reply(route, { code: "INVALID_NICKNAME" }, 400)
      : reply(route, customer),
  );
  await page.goto("/customer/profile");
  await button(page, "Edit nickname").click();
  const dialog = page.getByRole("dialog");
  const input = field(dialog, "Nickname");
  await input.fill("a".repeat(151));
  await button(dialog, "Save nickname").click();
  await expect(input).toHaveAttribute("aria-invalid", "true");
  await expect(input).toHaveAccessibleDescription(/Enter up to 150 characters/);
  expect(writes).toHaveLength(0);
  await input.fill("Demo");
  await button(dialog, "Save nickname").click();
  const error = "Check the request and try again.";
  await expect(dialog.getByRole("alert")).toHaveText(error);
  await expect(page.getByText(error)).toHaveCount(1);
  await expect(button(dialog, "Save nickname")).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByRole("main").getByRole("alert").filter({ hasText: error }),
  ).toBeVisible();
  await expect(button(page, "Edit nickname")).toBeFocused();
  expect(writes).toHaveLength(1);
});

test("profile photo feedback closes an unconfirmed upload and offers only the original request for recovery", async ({
  page,
  backend,
}) => {
  const { endpoint, writes } = setup(backend);
  const file = await photoFile(page);
  const payloads = [];
  endpoint(profile + "/profile-photo", (route, request) => {
    const bytes = request.postDataBuffer();
    expect(bytes.includes(file.buffer)).toBe(true);
    // The browser generates a fresh multipart boundary on each request.
    payloads.push(
      bytes.subarray(bytes.indexOf("\r\n"), bytes.lastIndexOf("\r\n--")),
    );
    return route.abort("failed");
  });
  await page.goto("/customer/profile");
  await field(page, "Upload photo").setInputFiles(file);
  await button(page.getByRole("dialog"), "Upload photo").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page
      .getByRole("main")
      .getByRole("alert")
      .filter({ hasText: "response is unconfirmed" }),
  ).toBeVisible();
  await expect(field(page, "Upload photo")).toHaveCount(0);
  await expect(button(page, "Remove photo")).toHaveCount(0);
  const retry = button(page, "Retry original request");
  await expect(retry).toBeEnabled();
  expect(writes).toHaveLength(1);
  await retry.click();
  await expect(retry).toBeEnabled();
  expect(writes.map((w) => w.method)).toEqual(["POST", "POST"]);
  expect(writes[0].key).toHaveLength(36);
  expect(writes[1].key).toBe(writes[0].key);
  expect(payloads).toHaveLength(2);
  expect(payloads[1]).toEqual(payloads[0]);
});

test("two distinct email stages require a final confirmation and clear the session", async ({
  page,
  backend,
}) => {
  const { endpoint, writes } = setup(backend);
  endpoint(profile + "/email/change", (route) =>
    reply(route, stage("VERIFICATION_REQUIRED"), 202),
  );
  endpoint(api + "/auth/challenges/" + id + "/verify", (route) =>
    reply(route, {
      ...stage("NEW_EMAIL_VERIFICATION_REQUIRED", second),
      purpose: "CUSTOMER_EMAIL_CHANGE_NEW",
    }),
  );
  endpoint(api + "/auth/challenges/" + second + "/verify", (route) =>
    reply(route, {
      ...stage("VERIFIED", second),
      purpose: "CUSTOMER_EMAIL_CHANGE_NEW",
    }),
  );
  endpoint(profile + "/email", (route) => reply(route, undefined, 204));
  await page.goto("/customer/profile");
  await button(page, "Change primary email").click();
  await field(page, "New primary email").fill("New@example.test");
  await button(page, "Review email change").click();
  await button(page, "Send verification code").click();
  await verify(page);
  await verify(page, "Code from new email");
  await expect(button(page, "Confirm email change and sign out")).toBeVisible();
  expect(writes.length).toBe(3);
  await button(page, "Confirm email change and sign out").click();
  await expect(page).toHaveURL("/login");
  await expect(page.getByText(/Primary email changed/)).toBeVisible();
  expect(writes.map((w) => JSON.parse(w.body))).toEqual([
    { newEmail: "new@example.test" },
    { code: "001234" },
    { code: "001234" },
    { email: "new@example.test", verificationChallengeId: second },
  ]);
});
test("mobile consent precedes OTP and an interrupted completion retains its original proof", async ({
  page,
  backend,
}) => {
  const { endpoint, writes, customer } = setup(backend);
  endpoint(profile + "/preferences", (route) =>
    reply(route, {
      marketingEmailEnabled: false,
      nonCriticalTelegramEnabled: false,
    }),
  );
  const path = profile + "/mobile-number/change";
  const number = "8123456789";
  endpoint(path + "/challenges", (route, request) =>
    request.postDataJSON().confirmScheduledPaymentDeletion
      ? reply(
          route,
          {
            ...stage("SECOND_FACTOR_REQUIRED"),
            affectedScheduledPaymentCount: 2,
          },
          202,
        )
      : reply(
          route,
          {
            code: "SCHEDULED_PAYMENT_CONFIRMATION_REQUIRED",
            details: { affectedScheduledPaymentCount: 2 },
          },
          409,
        ),
  );
  endpoint(path + "/challenges/" + id + "/verify", (route) =>
    reply(route, stage("VERIFIED")),
  );
  endpoint(path, (route) => {
    customer.mobileNumber = number;
    return writes.filter((w) => w.path === path).length === 1
      ? route.abort("failed")
      : reply(route, {
          defaultUpiId: second,
          accountId: null,
          deletedScheduledPaymentCount: 2,
        });
  });
  endpoint(api + "/scheduled-payments", (route) => reply(route, pageData([])));
  backend.upis.set("GET " + api + "/upis", (route) =>
    reply(route, {
      items: [
        {
          upiId: second,
          upiAddress: number + "@apex",
          type: "DEFAULT_PHONE",
          status: "RESERVED",
          accountId: null,
          isPrimary: false,
        },
      ],
    }),
  );
  await page.goto("/customer/profile");
  await button(page, "Change mobile number").click();
  await field(page, "New mobile number").fill(number);
  await button(page, "Review number change").click();
  await button(page, "Send verification code").click();
  await expect(page.getByText(/delete 2 scheduled payments/)).toBeVisible();
  await button(page, "Consent to deletion and send code").click();
  await verify(page);
  await button(page, "Confirm mobile change").click();
  await expect(button(page, "Retry original request")).toBeVisible();
  await link(page, "Preferences").click();
  await link(page, "Back to profile").click();
  await button(page, "Retry original request").click();
  await expect(page.getByText(/Default UPI reserved/)).toBeVisible();
  expect(writes[0].key).not.toBe(writes[1].key);
  expect(writes.slice(1).every((w) => w.key === writes[1].key)).toBe(true);
  expect(writes[3]).toEqual(writes[4]);
  expect(JSON.parse(writes[4].body).verificationChallengeId).toBe(id);
});
test("optional preferences and Telegram verification are independent", async ({
  page,
  backend,
}) => {
  const { endpoint, writes, customer } = setup(backend);
  const prefs = {
    marketingEmailEnabled: true,
    nonCriticalTelegramEnabled: false,
  };
  const telegram = profile + "/telegram-link";
  endpoint(profile + "/preferences", (route, request) => {
    if (request.method() === "PATCH")
      Object.assign(prefs, request.postDataJSON());
    return reply(route, prefs);
  });
  endpoint(telegram, (route, request) =>
    request.postData()
      ? reply(
          route,
          {
            status: "PENDING",
            botLink:
              "https://t.me/SyntheticBot?start=BANK_" + "a".repeat(43) + "_TG",
            expiresAt: validTill,
          },
          201,
        )
      : reply(route, stage("SECOND_FACTOR_REQUIRED"), 202),
  );
  endpoint(api + "/auth/challenges/" + id + "/verify", (route) =>
    reply(route, { ...stage("VERIFIED"), purpose: "TELEGRAM_LINK" }),
  );
  endpoint(telegram + "/verify", (route) => {
    if (writes.filter((w) => w.path === telegram + "/verify").length === 1)
      return reply(route, { status: "PENDING" }, 202);
    customer.telegram.linked = true;
    return reply(route, { status: "LINKED", telegram: { linked: true } });
  });
  await page.goto("/customer/profile/preferences");
  await field(page, "Marketing emails").uncheck();
  await button(page, "Save preferences").click();
  await expect(page.getByText("Preferences saved.")).toBeVisible();
  expect(JSON.parse(writes[0].body)).toEqual({ marketingEmailEnabled: false });
  await button(page, "Link Telegram").click();
  await button(page, "Review Telegram change").click();
  await button(page, "Send verification code").click();
  await verify(page);
  await button(page, "Create Telegram link").click();
  await expect(link(page, "Open Telegram bot")).toHaveAttribute(
    "rel",
    "noopener noreferrer",
  );
  await button(page, "Verify Telegram link").click();
  await expect(page.getByText(/Still waiting/)).toBeVisible();
  await button(page, "Verify Telegram link").click();
  await expect(button(page, "Unlink Telegram")).toBeVisible();
  const unlink = telegram + "/unlink";
  endpoint(unlink, (route, request) => {
    expect(request.method()).toBe("POST");
    if (!request.postData())
      return reply(route, stage("SECOND_FACTOR_REQUIRED"), 202);
    expect(request.postDataJSON()).toEqual({ verificationChallengeId: id });
    customer.telegram.linked = false;
    return route.fulfill({
      status: 204,
      headers: { "cache-control": "no-store" },
    });
  });
  endpoint(api + "/auth/challenges/" + id + "/verify", (route) =>
    reply(route, { ...stage("VERIFIED"), purpose: "TELEGRAM_UNLINK" }),
  );
  await button(page, "Unlink Telegram").click();
  await button(page, "Review Telegram change").click();
  await button(page, "Send verification code").click();
  await verify(page);
  await button(page, "Confirm unlink").click();
  await expect(page.getByText("Telegram unlinked.")).toBeVisible();
  await expect(button(page, "Link Telegram")).toBeVisible();
  expect(
    writes
      .filter((w) => w.path === telegram + "/verify")
      .every((w) => w.body === null),
  ).toBe(true);
});
test("notification preview and detail use explicit read actions and safe links", async ({
  page,
  backend,
}) => {
  const { endpoint, writes } = setup(backend);
  const item = {
    id,
    title: "Email updated",
    message: "<b>Security notice</b>",
    read: false,
    priority: "HIGH",
    type: "EMAIL_CHANGED",
    createdAt,
    validUntil: validTill,
    deepLink: "/profile",
  };
  endpoint(notices + "/unread-count", (route) =>
    reply(route, { count: item.read ? 0 : 1 }),
  );
  endpoint(notices, (route, request) =>
    reply(
      route,
      pageData(
        item.read && request.url().includes("read=false") ? [] : [item],
        Number(new URL(request.url()).searchParams.get("pageSize")),
      ),
    ),
  );
  endpoint(notices + "/" + id, (route) => reply(route, item));
  endpoint(notices + "/" + id + "/read", (route) => {
    item.read = true;
    return reply(route, item);
  });
  await page.goto("/customer/dashboard");
  await button(page, "Notifications, 1 unread").press("Enter");
  await link(page, "Email updated").click();
  await expect(page.getByText("<b>Security notice</b>")).toBeVisible();
  expect(writes).toHaveLength(0);
  await expect(link(page, "View related records")).toHaveAttribute(
    "href",
    "/customer/profile",
  );
  await button(page, "Mark read").click();
  await expect(button(page, "Notifications, 0 unread")).toBeVisible();
  await link(page, "Back to notifications").click();
  await field(page, "Read status").selectOption("false");
  await button(page, "Apply filters").click();
  await expect(
    page.getByText("No notifications match these filters."),
  ).toBeVisible();
  expect(writes).toHaveLength(1);
});
test("an expired notification is hidden locally until the inbox is refreshed", async ({
  page,
  backend,
}) => {
  const { endpoint, writes } = setup(backend);
  const now = Math.floor(Date.now() / 1000) * 1000;
  await page.clock.install({ time: now });
  let current = [
    {
      id,
      title: "Email updated",
      message: "Synthetic security notice",
      read: false,
      priority: "HIGH",
      type: "EMAIL_CHANGED",
      createdAt,
      validUntil: new Date(now + 10_000).toISOString(),
      deepLink: null,
    },
  ];
  endpoint(notices, (route) => reply(route, pageData(current)));
  await page.goto("/customer/notifications");
  await expect(link(page, "Email updated")).toBeVisible();
  await expect(button(page, "Notifications, 0 unread")).toBeVisible();
  const initial = backend.calls.length;
  current = [];
  await page.clock.fastForward(35_000);
  await page.evaluate(() => {
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(
      new PageTransitionEvent("pageshow", { persisted: true }),
    );
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(link(page, "Email updated")).toHaveCount(0);
  await expect(
    page.getByText(/Refresh notifications to check current/),
  ).toBeVisible();
  expect(backend.calls).toHaveLength(initial);
  await button(page, "Refresh notifications").click();
  await expect(page.getByText("No notifications to show.")).toBeVisible();
  expect(backend.calls).toHaveLength(initial + 1);
  expect(writes).toHaveLength(0);
});

test("a pending request deadline hides stale links until the customer refreshes", async ({
  page,
  backend,
}) => {
  const { endpoint, writes } = setup(backend);
  const now = Math.floor(Date.now() / 1000) * 1000;
  await page.clock.install({ time: now });
  let items = [
    {
      requestType: "PROFILE_CHANGE",
      requestId: id,
      status: "PENDING",
      summary: "Profile change request",
      createdAt: new Date(now - 60_000).toISOString(),
      validTill: new Date(now + 10_000).toISOString(),
      cancellationAllowed: true,
      navigation: { detailPath: changes + "/" + id, cardId: null },
    },
  ];
  endpoint(pending, (route) =>
    route.fulfill({
      headers: {
        "cache-control": "no-store",
        date: new Date(now).toUTCString(),
      },
      json: pageData(items),
    }),
  );
  await page.goto("/customer/pending-requests");
  const request = link(page, "Profile change request");
  await expect(request).toBeVisible();
  await expect(button(page, "Notifications, 0 unread")).toBeVisible();
  const initial = backend.calls.length;
  items = [];
  await page.clock.runFor(11_000);
  await expect(request).toHaveCount(0);
  await expect(
    page.getByText(/Refresh pending requests to check/),
  ).toBeVisible();
  expect(backend.calls).toHaveLength(initial);
  await button(page, "Refresh pending requests").click();
  await expect(page.getByText("No pending requests to show.")).toBeVisible();
  expect(backend.calls.filter((call) => call.path === pending)).toHaveLength(2);
  expect(writes).toHaveLength(0);
});

test("direct pending instruction routes read the requested record before offering an action", async ({
  page,
  backend,
}) => {
  const { endpoint, writes } = setup(backend);
  const outgoing = {
    moneyRequestId: id,
    createdAt,
    validTill,
    status: "PENDING",
    direction: "OUTGOING",
    active: true,
    amount: 20,
    payer: {
      displayName: "Sample Payer",
      upiAddress: "payer@apex",
      customerId: second,
    },
    receiver: {
      displayName: "Sample Customer",
      upiAddress: "customer@apex",
      accountNumber: "123456789012",
    },
  };
  const schedule = {
    id: second,
    status: "SCHEDULED",
    amount: 25,
    createdAt,
    sourceAccountId: accountId(2),
    sourceUpiId: "customer@apex",
    receiverAccountId: accountId(3),
    receiverUpiId: "payer@apex",
    scheduledAt: "2099-12-01T00:00:00Z",
    executionDeadline: "2099-12-01T00:10:00Z",
  };
  endpoint(api + "/money-requests/" + id, (route) => reply(route, outgoing));
  endpoint(api + "/scheduled-payments/" + second, (route) =>
    reply(route, schedule),
  );
  endpoint(pending, (route) =>
    reply(
      route,
      pageData([
        {
          requestId: id,
          requestType: "MONEY_REQUEST",
          direction: "OUTGOING",
          status: "PENDING",
          summary: "Money request",
          createdAt,
          validTill,
          cancellationAllowed: true,
          navigation: {
            detailPath: api + "/money-requests/" + id,
            cardId: null,
          },
        },
      ]),
    ),
  );
  await page.goto("/customer/pending-requests");
  await link(page, "Money request").click();
  await expect(page).toHaveURL(
    "/customer/pending-requests/money-request/" + id,
  );
  await expect(button(page, "Cancel request")).toBeVisible();
  await expect(button(page, "Accept and pay")).toHaveCount(0);
  await page.goto("/customer/pending-requests/scheduled-payment/" + second);
  await expect(button(page, "Cancel schedule")).toBeVisible();
  await page.reload();
  await expect(button(page, "Cancel schedule")).toBeVisible();
  await page.goto("/customer/pending-requests/money-request/invalid");
  await expect(page.getByText("Request unavailable.")).toBeVisible();
  expect(writes).toHaveLength(0);
});
test("profile review uses owned branch and cancellation from the pending list", async ({
  isMobile,
  page,
  backend,
}) => {
  const { endpoint, writes } = setup(backend);
  let record;
  endpoint(accountsApiPath, (route) =>
    reply(route, accountPage([accountRow(1)])),
  );
  endpoint(accountsApiPath + "/" + accountId(1), (route) =>
    reply(route, accountDetail(1)),
  );
  endpoint(branchesApiPath, (route) =>
    reply(route, { items: openingBranches }),
  );
  endpoint(pending, (route, request) =>
    reply(
      route,
      pageData(
        record
          ? [
              {
                requestType: "PROFILE_CHANGE",
                requestId: id,
                status: "PENDING",
                summary: "Profile change request",
                createdAt,
                validTill,
                cancellationAllowed: true,
                navigation: { detailPath: changes + "/" + id, cardId: null },
              },
            ]
          : [],
        Number(new URL(request.url()).searchParams.get("pageSize")),
      ),
    ),
  );
  endpoint(changes, (route, request) => {
    const { branchId, reason, changes } = request.postDataJSON();
    record = {
      requestId: id,
      branchId,
      reason,
      requestedChanges: changes,
      createdAt,
      validTill,
      status: "PENDING",
      decidedAt: null,
      decisionReason: null,
    };
    return reply(route, record, 201);
  });
  endpoint(changes + "/" + id, (route, request) => {
    if (request.method() === "DELETE") {
      record = null;
      return reply(route, undefined, 204);
    }
    return record
      ? reply(route, record)
      : reply(route, { code: "PROFILE_CHANGE_REQUEST_NOT_FOUND" }, 404);
  });
  await page.goto("/customer/profile/changes/new");
  await field(page, "Change legal name").check();
  await field(page, "Legal name").fill("Updated Customer");
  await field(page, "Review branch").selectOption(openingBranches[0].branchId);
  await field(page, "Reason").fill("Name correction");
  await button(page, "Review request").click();
  await button(page, "Submit request").click();
  await expect(link(page, "View profile change")).toBeVisible();
  if (isMobile) await button(page, "More navigation").click();
  await link(page, "Pending requests").click();
  await expect(page).toHaveURL("/customer/pending-requests");
  await link(page, "Profile change request").click();
  await page.reload();
  await button(page, "Cancel request").click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Cancel request" })
    .click();
  await expect(page.getByText("Cancellation confirmed.")).toBeVisible();
  expect(writes.map((w) => w.method)).toEqual(["POST", "DELETE"]);
});
