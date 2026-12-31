import { expect } from "@playwright/test";
import {
  test,
  verified,
  authHandlers,
  fillForm,
  originalPassword,
  syntheticId,
  typeCode,
  deferred,
  openSignOut,
  identity,
  sessionToken,
  employeeRefresh,
  accessibility,
  theme,
} from "./bank-fixture";
import {
  accountId,
  accountPage,
  accountDetail,
  accountRow,
  accountsApiPath,
  dashboardApiPath,
  emptyDashboard,
} from "../customer-data";
import {
  cardId,
  cardRoot,
  cardRoute,
  cardApi,
  debitCard,
  cardDetail,
  challenge,
  verifiedProof,
  proofId,
  otpCode,
  sampleNumber,
  sampleCvv,
  purchasePin,
  purchaseItem,
  purchaseReceipt,
} from "../card-data";

const overview = "/customer/cards";
const card = cardId(101);
const detail = cardRoute(card);
const api = cardApi(card);
const pending = "/api/v1/customers/me/pending-requests";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

test.use({ trace: "off", screenshot: "off", video: "off" });
function reply(route, json, status = 200, headers = {}) {
  return route.fulfill({
    status,
    ...(json !== undefined && { json }),
    headers: {
      "cache-control": "no-store",
      date: new Date().toUTCString(),
      ...headers,
    },
  });
}
function setup(backend, overrides = {}) {
  const model = {
    cards: [debitCard()],
    account: accountDetail(1, { balance: 100 }),
    capabilities: {},
    ...overrides,
  };
  if (!model.anonymous) verified(backend, "CUSTOMER");
  backend.handlers.set(cardRoot, (route) => {
    expect(route.request().method()).toBe("GET");
    return reply(route, model.cards);
  });
  backend.handlers.set(api, (route) =>
    reply(
      route,
      cardDetail(
        model.cards.find((item) => item.cardId === card),
        model.capabilities,
      ),
    ),
  );
  backend.handlers.set(accountsApiPath, (route) =>
    route.fulfill({ json: accountPage([model.account]) }),
  );
  backend.handlers.set(accountsApiPath + "/" + accountId(1), (route) =>
    route.fulfill({ json: model.account }),
  );
  backend.handlers.set(pending, (route) => {
    const filters = Object.fromEntries(
      new URL(route.request().url()).searchParams,
    );
    expect(filters).toEqual({
      requestType: "DEBIT_CARD_LIMIT",
      status: "PENDING",
      page: "0",
      pageSize: "20",
    });
    return reply(route, accountPage([]));
  });
  return model;
}
async function collect(route, method, body, keyed = false) {
  const request = route.request();
  const headers = await request.allHeaders();
  expect(request.method()).toBe(method);
  expect(new URL(request.url()).search).toBe("");
  expect(headers.authorization).toMatch(/^Bearer test-bearer-/);
  expect(headers["content-type"]).toBe("application/json");
  expect(headers.origin).toBe("http://127.0.0.1:4173");
  expect(headers["x-apexbank-session"]).toBeUndefined();
  const actual = request.postDataJSON();
  expect(Object.keys(actual).sort()).toEqual(Object.keys(body).sort());
  for (const [field, value] of Object.entries(body)) {
    if (
      [
        "code",
        "pin",
        "currentPin",
        "newPin",
        "verificationChallengeId",
      ].includes(field)
    ) {
      expect(
        actual[field] === value,
        field + " matches the reviewed request",
      ).toBe(true);
    } else {
      expect(actual[field]).toEqual(value);
    }
  }
  if (keyed) expect(headers["idempotency-key"]).toMatch(uuid);
  else expect(headers["idempotency-key"]).toBeUndefined();
  return headers["idempotency-key"];
}
function click(page, name) {
  return page.getByRole("button", { name, exact: true }).click();
}
async function cardsNavSelected(page) {
  const more = page.getByRole("button", { name: "More navigation" });
  if (await more.isVisible()) {
    await more.click();
    const drawer = page.getByRole("dialog", { name: "More" });
    await expect(
      drawer.getByRole("link", { name: "Cards", exact: true }),
    ).toHaveAttribute("aria-current", "page");
    await drawer.getByRole("button", { name: "Close" }).click();
  } else {
    await expect(
      page
        .getByRole("navigation", { name: "Workspace navigation", exact: true })
        .getByRole("link", { name: "Cards", exact: true }),
    ).toHaveAttribute("aria-current", "page");
  }
}
async function openReview(page, name) {
  await click(page, name);
  await click(page, "Review");
}
async function verifyCode(page) {
  await page.getByLabel("Email verification code").fill(otpCode);
  await click(page, "Verify code");
}

test("Cards groups returned cards and rejects an invalid nested path without a card request", async ({
  page,
  backend,
}) => {
  setup(backend, {
    cards: [
      debitCard(305, 2, "BLOCKED"),
      debitCard(101),
      debitCard(90, 1, "EXPIRED"),
      debitCard(91, 1, "REPLACED"),
    ],
  });
  await page.goto(overview);
  await expect(
    page.getByRole("heading", { name: "Cards", exact: true }),
  ).toBeVisible();
  const former = page.getByRole("region", { name: "Previous cards" });
  await expect(former.getByRole("heading", { level: 3 })).toHaveText([
    "Debit card ending in 0090",
    "Debit card ending in 0091",
  ]);
  await cardsNavSelected(page);
  await accessibility(page);
  await page.getByRole("link", { name: "View card ending in 0101" }).click();
  await expect(
    page.getByRole("heading", { name: "Card ending in 0101" }),
  ).toBeVisible();
  await cardsNavSelected(page);
  // Replacement eligibility requires the detail, linked account and card list.
  // Finish those valid reads before counting requests from malformed routes.
  await expect(
    page.getByRole("button", { name: "Replace card" }),
  ).toBeEnabled();
  const count = backend.calls.filter(({ path }) =>
    path.startsWith(cardRoot),
  ).length;
  for (const url of [
    overview + "/debit/bad",
    detail + "?secret=ignored",
    detail + "/transactions/extra",
  ]) {
    await page.goto(url);
    await expect(
      page.getByRole("heading", { name: /card unavailable|page not found/i }),
    ).toBeVisible();
  }
  expect(
    backend.calls.filter(({ path }) => path.startsWith(cardRoot)),
  ).toHaveLength(count);
});

for (const role of ["MANAGER", "ADMIN"]) {
  test(
    "denies " + role + " access before any private card traffic",
    async ({ page, backend }) => {
      verified(backend, role, employeeRefresh);
      await page.goto("/" + role.toLowerCase() + "/dashboard");
      await expect(
        page.getByRole("button", { name: "Profile", exact: true }),
      ).toBeVisible();
      await page.evaluate((destination) => {
        history.pushState({}, "", destination);
        window.dispatchEvent(new PopStateEvent("popstate"));
      }, detail + "/transactions");
      await expect(
        page.getByRole("heading", { name: "Access forbidden" }),
      ).toBeVisible();
      expect(
        backend.calls.filter(
          ({ path }) => path.startsWith(cardRoot) || path === pending,
        ),
      ).toHaveLength(0);
    },
  );
}

test("owned historical history pages preserve bank order and send only typed filters", async ({
  page,
  backend,
}) => {
  setup(backend, {
    cards: [debitCard(101, 1, "EXPIRED")],
    account: accountDetail(1, {
      status: "CLOSED",
      closedAt: "2026-12-25T00:00:00Z",
    }),
  });
  backend.handlers.set(api + "/transactions", (route) => {
    const params = Object.fromEntries(
      new URL(route.request().url()).searchParams,
    );
    expect(params.pageSize).toBe("20");
    if (params.direction) {
      expect(params).toEqual({
        page: "0",
        pageSize: "20",
        direction: "INCOMING",
        from: "2024-03-01",
        to: "2024-03-01",
        status: "FAILED",
      });
      return reply(route, accountPage([]));
    }
    expect(params).toEqual({ page: params.page, pageSize: "20" });
    if (params.page === "1")
      return reply(
        route,
        accountPage(
          [purchaseItem(21, { merchantName: "Last purchase" })],
          1,
          21,
        ),
      );
    return reply(
      route,
      accountPage(
        Array.from({ length: 20 }, (_, i) => purchaseItem(20 - i)),
        0,
        21,
      ),
    );
  });
  await page.goto(detail + "/transactions");
  await expect(
    page.getByRole("heading", { name: "Card transactions", exact: true }),
  ).toBeVisible();
  const results = page.getByRole("region", {
    name: "Debit card purchases",
    exact: true,
  });
  await expect(
    results.getByRole("link", { name: "View transaction CARD-SAMPLE-20" }),
  ).toBeVisible();
  expect(backend.calls.findIndex(({ path }) => path === api)).toBeLessThan(
    backend.calls.findIndex(({ path }) => path === api + "/transactions"),
  );
  await click(page, "Load more purchases");
  await expect(
    page.getByRole("heading", { name: "Last purchase" }),
  ).toBeVisible();
  await expect(page.getByText("All matching purchases loaded.")).toBeVisible();
  await page.getByLabel("From date (IST)").fill("2024-03-01");
  await page.getByLabel("To date (IST)").fill("2024-03-01");
  await page.getByLabel("Direction").selectOption("INCOMING");
  await page.getByLabel("Status").selectOption("FAILED");
  await click(page, "Apply filters");
  await expect(
    page.getByText("No posted purchases match these filters."),
  ).toBeVisible();
});

test("issues a reviewed card for an owned account on a later page", async ({
  page,
  backend,
}) => {
  const model = setup(backend, { cards: [debitCard(90, 22, "EXPIRED")] });
  const issue = debitCard(101, 22, "ISSUED");
  let writes = 0;
  backend.handlers.set(cardRoot, async (route) => {
    if (route.request().method() === "GET") return reply(route, model.cards);
    writes++;
    await collect(route, "POST", { accountId: accountId(22) }, true);
    model.cards = [issue, ...model.cards];
    return reply(route, issue, 201, { location: api });
  });
  backend.handlers.set(accountsApiPath, (route) => {
    const next =
      new URL(route.request().url()).searchParams.get("page") === "1";
    return route.fulfill({
      json: next
        ? accountPage([accountRow(22)], 1, 21)
        : accountPage(
            Array.from({ length: 20 }, (_, i) =>
              accountRow(i + 1, { status: "SUSPENDED" }),
            ),
            0,
            21,
          ),
    });
  });
  backend.handlers.set(accountsApiPath + "/" + accountId(22), (route) =>
    route.fulfill({ json: accountDetail(22) }),
  );
  await page.goto(overview);
  await click(page, "Request debit card");
  await click(page, "Load more accounts");
  await click(page, "Review request");
  await click(page, "Review");
  expect(writes).toBe(0);
  await click(page, "Confirm");
  await expect(
    page.getByRole("link", { name: "View issued card" }),
  ).toBeVisible();
  expect(writes).toBe(1);
  await page.getByRole("link", { name: "View issued card" }).click();
  await expect(
    page.getByRole("button", { name: "Activate card" }),
  ).toBeVisible();
});

test("activation uses proof only after explicit completion, and PIN setup accepts empty success", async ({
  page,
  backend,
}) => {
  const model = setup(backend, { cards: [debitCard(101, 1, "ISSUED")] });
  let activation = 0,
    pinWrites = 0;
  backend.handlers.set(api + "/activate", async (route) => {
    activation++;
    if (activation === 1) {
      await collect(route, "POST", {});
      return reply(route, challenge(), 202);
    }
    await collect(route, "POST", { verificationChallengeId: proofId });
    model.cards = [debitCard()];
    return reply(route, model.cards[0]);
  });
  backend.handlers.set(api + "/pin", async (route) => {
    pinWrites++;
    await collect(route, "PUT", {
      newPin: "012345678901",
      ...(pinWrites === 2 && { verificationChallengeId: proofId }),
    });
    return pinWrites === 1
      ? reply(route, challenge(), 202)
      : reply(route, undefined);
  });
  for (const group of ["activation-challenges", "pin-challenges"])
    backend.handlers.set(
      api + "/" + group + "/" + proofId + "/verify",
      async (route) => {
        await collect(route, "POST", { code: otpCode });
        return reply(route, verifiedProof());
      },
    );
  await page.goto(detail);
  await openReview(page, "Activate card");
  await click(page, "Confirm");
  await verifyCode(page);
  await expect(
    page.getByText("Email verified. Confirm to finish."),
  ).toBeVisible();
  expect(activation).toBe(1);
  await click(page, "Confirm");
  await expect(page.getByRole("button", { name: "Manage PIN" })).toBeVisible();
  await click(page, "Manage PIN");
  await click(page, "Set PIN");
  await page.getByLabel("New debit-card PIN").fill("012345678901");
  await page.getByLabel("Confirm new PIN").fill("012345678901");
  await click(page, "Review");
  await click(page, "Confirm");
  await verifyCode(page);
  await click(page, "Confirm");
  await expect(page.getByText("Debit-card PIN updated.")).toBeVisible();
  expect(pinWrites).toBe(2);
});

test("independent protected disclosures preserve leading zeros and clear on pagehide and hide", async ({
  page,
  backend,
}) => {
  setup(backend, {
    capabilities: { numberRevealAvailable: true, cvvRevealAvailable: true },
  });
  const ids = new Set();
  let disclosures = 0;
  for (const [field, credential, label] of [
    ["number", sampleNumber, "card number"],
    ["cvv", sampleCvv, "CVV"],
  ]) {
    const path = api + "/" + field + "-reveal";
    let attempt;
    backend.handlers.set(path, async (route) => {
      const payload = route.request().postDataJSON();
      expect(payload.requestId).toMatch(uuid);
      if (!payload.verificationChallengeId) {
        expect(ids.has(payload.requestId)).toBe(false);
        ids.add(payload.requestId);
        attempt = payload.requestId;
        await collect(route, "POST", { requestId: attempt });
        return reply(route, challenge(), 202);
      }
      await collect(route, "POST", {
        requestId: attempt,
        verificationChallengeId: proofId,
      });
      disclosures++;
      return reply(route, {
        [field === "number" ? "cardNumber" : "cvv"]: credential,
        displayDurationSeconds: 30,
      });
    });
    backend.handlers.set(
      path + "/challenges/" + proofId + "/verify",
      async (route) => {
        await collect(route, "POST", { code: otpCode });
        return reply(route, verifiedProof());
      },
    );
    if (field === "number") {
      await page.goto(detail);
      await click(page, "Show balances");
      await expect(page.getByText(sampleNumber, { exact: true })).toHaveCount(
        0,
      );
    }
    await openReview(page, "Reveal " + label);
    await click(page, "Request email code");
    await verifyCode(page);
    await expect(page.getByText(credential, { exact: true })).toHaveCount(0);
    await click(page, "Show " + label);
    await expect(page.getByText(credential, { exact: true })).toBeVisible();
    if (field === "number")
      await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    else await click(page, "Hide CVV");
    await expect(page.getByText(credential, { exact: true })).toHaveCount(0);
  }
  expect(disclosures).toBe(2);
  expect(
    await page.evaluate(() =>
      JSON.stringify([
        Object.entries(localStorage),
        Object.entries(sessionStorage),
        history.state,
      ]),
    ),
  ).not.toContain(sampleNumber);
});

test("renewing a safe read cancels the disclosure before verification", async ({
  page,
  backend,
}) => {
  const model = setup(backend, {
    capabilities: { numberRevealAvailable: true },
  });
  let reads = 0;
  let refreshes = 0;
  backend.handlers.set("/api/v1/auth/refresh", (route) =>
    reply(route, sessionToken(++refreshes)),
  );
  backend.handlers.set(api, (route) => {
    if (++reads === 2)
      return reply(route, { code: "AUTHENTICATION_REQUIRED" }, 401, {
        "www-authenticate": 'Bearer error="invalid_token"',
      });
    return reply(route, cardDetail(model.cards[0], model.capabilities));
  });
  const path = api + "/number-reveal";
  let starts = 0;
  backend.handlers.set(path, async (route) => {
    starts++;
    const { requestId } = route.request().postDataJSON();
    expect(requestId).toMatch(uuid);
    await collect(route, "POST", { requestId });
    return reply(route, challenge(), 202);
  });
  await page.goto(detail);
  await openReview(page, "Reveal card number");
  await click(page, "Request email code");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Reveal card number" }),
  ).toBeEnabled();
  expect(refreshes).toBe(2);
  expect(reads).toBe(3);
  expect(starts).toBe(0);
  await openReview(page, "Reveal card number");
  await click(page, "Request email code");
  await expect(page.getByRole("button", { name: "Verify code" })).toBeVisible();
  expect(starts).toBe(1);
});

test("a wrong disclosure code clears the input and a rejected challenge cannot authorize display", async ({
  page,
  backend,
}) => {
  setup(backend, { capabilities: { cvvRevealAvailable: true } });
  const path = api + "/cvv-reveal";
  let attempts = 0;
  backend.handlers.set(path, async (route) => {
    const { requestId } = route.request().postDataJSON();
    expect(requestId).toMatch(uuid);
    await collect(route, "POST", { requestId });
    return reply(route, { ...challenge(), codeLength: 4 }, 202);
  });
  backend.handlers.set(
    path + "/challenges/" + proofId + "/verify",
    async (route) => {
      await collect(route, "POST", { code: "0123" });
      return ++attempts === 1
        ? reply(route, { code: "INVALID_OTP" }, 400)
        : reply(route, { code: "OTP_ATTEMPTS_EXCEEDED" }, 409);
    },
  );
  await page.goto(detail);
  await openReview(page, "Reveal CVV");
  await click(page, "Request email code");
  const code = page.getByLabel("Email verification code");
  await code.fill("01234");
  await click(page, "Verify code");
  await expect(page.getByRole("alert")).toContainText("Enter all 4 digits.");
  expect(attempts).toBe(0);
  await code.fill("0123");
  await click(page, "Verify code");
  await expect(page.getByRole("alert")).toContainText(
    "email code was incorrect",
  );
  await expect(code).toHaveValue("");
  await code.fill("0123");
  await click(page, "Verify code");
  await expect(page.getByRole("alert")).toContainText(
    "refused further attempts",
  );
  await expect(code).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Show CVV" })).toHaveCount(0);
  expect(attempts).toBe(2);
});

test("late disclosure after navigation never displays or replays", async ({
  page,
  backend,
}) => {
  setup(backend, { capabilities: { numberRevealAvailable: true } });
  const entered = deferred();
  const release = deferred();
  const path = api + "/number-reveal";
  let finalCalls = 0;
  backend.handlers.set(path, async (route) => {
    if (!route.request().postDataJSON().verificationChallengeId)
      return reply(route, challenge(), 202);
    finalCalls++;
    entered.resolve();
    await release.promise;
    await reply(route, {
      cardNumber: sampleNumber,
      displayDurationSeconds: 30,
    }).catch(() => {});
  });
  backend.handlers.set(path + "/challenges/" + proofId + "/verify", (route) =>
    reply(route, verifiedProof()),
  );
  await page.goto(overview);
  await page.getByRole("link", { name: "View card ending in 0101" }).click();
  await openReview(page, "Reveal card number");
  await click(page, "Request email code");
  await verifyCode(page);
  await click(page, "Show card number");
  await entered.promise;
  await page.goBack();
  await expect(
    page.getByRole("heading", { name: "Cards", exact: true }),
  ).toBeVisible();
  release.resolve();
  await expect(page.getByText(sampleNumber, { exact: true })).toHaveCount(0);
  expect(finalCalls).toBe(1);
});

async function reviewPurchase(page, amount = "10.25") {
  await click(page, "Simulate purchase");
  await page.getByLabel("Amount (INR)").fill(amount);
  await page.getByLabel("Merchant name").fill("Sample Store");
  await page.getByLabel("Merchant category").fill("GENERAL");
  await page.getByLabel("Region").selectOption("domestic");
  await page.getByLabel("Purchase type").selectOption("in-person");
  await page.getByLabel("Debit-card PIN").fill(purchasePin);
  await click(page, "Review");
  await click(page, "Confirm");
}
test("a definitive same-key limit refusal releases the card for another reviewed purchase", async ({
  page,
  backend,
}) => {
  const model = setup(backend);
  const keys = [];
  backend.handlers.set(api + "/transactions", (route) =>
    reply(route, accountPage([])),
  );
  backend.handlers.set(api + "/purchases", async (route) => {
    const amount = keys.length === 2 ? 5 : 10.25;
    keys.push(
      await collect(
        route,
        "POST",
        {
          amount,
          merchantName: "Sample Store",
          merchantCategory: "GENERAL",
          isInternational: false,
          onlinePurchase: false,
          pin: purchasePin,
        },
        true,
      ),
    );
    if (keys.length === 1) {
      model.cards = [
        debitCard(101, 1, "ACTIVE", { domesticTransactionLimit: 5 }),
      ];
      return route.abort("failed");
    }
    if (keys.length === 2)
      return reply(
        route,
        {
          code: "CARD_TRANSACTION_LIMIT_EXCEEDED",
          message: "The purchase exceeds the card's per-transaction limit.",
          traceId: "synthetic-refusal",
          fieldErrors: [],
        },
        409,
      );
    return reply(
      route,
      purchaseReceipt(2, { amount: 5, totalDebit: 5, balanceAfter: 95 }),
    );
  });
  await page.goto(detail);
  await reviewPurchase(page);
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("alert")).toContainText("Result not confirmed");
  await dialog
    .getByRole("button", { name: "Close", exact: true })
    .last()
    .click();
  await click(page, "Check bank status");
  await dialog.getByRole("button", { name: "Check bank status" }).click();
  await page.getByLabel("Debit-card PIN").fill(purchasePin);
  await click(page, "Review");
  expect(keys).toHaveLength(1);
  await click(page, "Retry same request");
  await expect(dialog.getByRole("alert")).toContainText(
    "per-transaction limit",
  );
  await expect(dialog.getByRole("alert")).toContainText("no successful result");
  await accessibility(page);
  expect(keys).toEqual([keys[0], keys[0]]);
  await expect(
    page.getByRole("heading", { name: "Purchase receipt" }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "Report lost or stolen" }),
  ).toBeEnabled();
  await expect(
    page.getByRole("button", { name: "Simulate purchase" }),
  ).toBeEnabled();
  await reviewPurchase(page, "5");
  await expect(page.getByText("CARD-SAMPLE-2", { exact: true })).toBeVisible();
  expect(keys[2]).not.toBe(keys[0]);
});

const bankTime = Date.parse("2030-01-01T00:00:00Z");
const bankHeaders = { date: new Date(bankTime).toUTCString() };
const elapsedAccount = (index = 1) =>
  accountDetail(index, {
    status: "SUSPENDED",
    suspendedUntil: new Date(bankTime - 60000).toISOString(),
  });

test("elapsed suspension allows both independent protected disclosures", async ({
  page,
  backend,
}) => {
  await page.clock.install();
  const model = setup(backend, {
    account: elapsedAccount(),
    capabilities: { numberRevealAvailable: true, cvvRevealAvailable: true },
  });
  backend.handlers.set(accountsApiPath + "/" + accountId(1), (route) =>
    reply(route, model.account, 200, bankHeaders),
  );
  const attempts = new Set();
  for (const [field, label, key, value] of [
    ["number", "card number", "cardNumber", sampleNumber],
    ["cvv", "CVV", "cvv", sampleCvv],
  ]) {
    const path = api + "/" + field + "-reveal";
    let requestId;
    backend.handlers.set(path, async (route) => {
      const body = route.request().postDataJSON();
      if (!body.verificationChallengeId) {
        requestId = body.requestId;
        expect(requestId).toMatch(uuid);
        attempts.add(requestId);
        await collect(route, "POST", { requestId });
        return reply(route, challenge(), 202);
      }
      await collect(route, "POST", {
        requestId,
        verificationChallengeId: proofId,
      });
      return reply(route, { [key]: value, displayDurationSeconds: 30 });
    });
    backend.handlers.set(
      path + "/challenges/" + proofId + "/verify",
      async (route) => {
        await collect(route, "POST", { code: otpCode });
        return reply(route, verifiedProof());
      },
    );
    if (field === "number") await page.goto(detail);
    await expect(page.getByText("Suspended", { exact: true })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Reveal " + label }),
    ).toBeEnabled();
    await openReview(page, "Reveal " + label);
    await click(page, "Request email code");
    await verifyCode(page);
    await click(page, "Show " + label);
    await expect(page.getByText(value, { exact: true })).toBeVisible();
    await page.clock.fastForward(30000);
    await expect(page.getByText(value, { exact: true })).toHaveCount(0);
  }
  expect(attempts.size).toBe(2);
});

test("suspended issuance checks only the selected account on a later page", async ({
  page,
  backend,
}) => {
  const model = setup(backend, { cards: [debitCard(101, 1)] });
  const selected = accountId(21);
  const accountPath = accountsApiPath + "/" + selected;
  const suspended = { status: "SUSPENDED" };
  backend.handlers.set(accountsApiPath, (route) => {
    const next =
      new URL(route.request().url()).searchParams.get("page") === "1";
    return reply(
      route,
      next
        ? accountPage([accountRow(21, suspended)], 1, 21)
        : accountPage(
            Array.from({ length: 20 }, (_, i) => accountRow(i + 1, suspended)),
            0,
            21,
          ),
    );
  });
  let owned = elapsedAccount(21);
  backend.handlers.set(accountPath, (route) =>
    reply(route, owned, 200, bankHeaders),
  );
  let writes = 0;
  backend.handlers.set(cardRoot, async (route) => {
    if (route.request().method() === "GET") return reply(route, model.cards);
    await collect(route, "POST", { accountId: selected }, true);
    writes++;
    const issued = debitCard(102, 21, "ISSUED");
    model.cards.unshift(issued);
    return reply(route, issued, 201, { location: cardApi(issued.cardId) });
  });
  const accountReads = () =>
    backend.calls.filter(({ path }) => path.startsWith(accountsApiPath + "/"));
  await page.goto(overview);
  await click(page, "Request debit card");
  await click(page, "Load more accounts");
  const row = page.getByRole("listitem").filter({ hasText: "Ending in 0021" });
  const check = row.getByRole("button", { name: "Check eligibility" });
  await expect(check).toBeEnabled();
  await expect(
    page
      .getByRole("listitem")
      .filter({ hasText: "Ending in 0001" })
      .getByRole("link", { name: "View current card" }),
  ).toBeVisible();
  expect(accountReads()).toHaveLength(0);
  for (const fields of [
    { suspendedUntil: new Date(bankTime + 1000).toISOString() },
    { suspendedUntil: undefined },
    { suspendedUntil: "invalid" },
    { accountId: accountId(2) },
  ]) {
    owned = { ...elapsedAccount(21), ...fields };
    await check.click();
    await expect(page.getByRole("alert")).toContainText(
      "do not confirm eligibility",
    );
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(writes).toBe(0);
  }
  owned = elapsedAccount(21);
  await check.focus();
  await check.press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
  await click(page, "Review");
  await expect(
    page.getByRole("button", { name: "Confirm", exact: true }),
  ).toBeFocused();
  await expect(page.getByRole("dialog")).toContainText("ending in 0021");
  await accessibility(page);
  expect(writes).toBe(0);
  await click(page, "Confirm");
  await expect(
    page.getByRole("link", { name: "View issued card" }),
  ).toBeVisible();
  expect(writes).toBe(1);
  expect(accountReads().map(({ path }) => path)).toEqual(
    Array(6).fill(accountPath),
  );
});

test("a suspension boundary requires fresh card and account reads despite browser clock skew", async ({
  page,
  backend,
}) => {
  await page.clock.install();
  const model = setup(backend, {
    account: {
      ...elapsedAccount(),
      suspendedUntil: "2030-01-01T00:00:00.000001Z",
    },
    capabilities: { numberRevealAvailable: true, cvvRevealAvailable: true },
  });
  let time = bankTime;
  const accountPath = accountsApiPath + "/" + accountId(1);
  backend.handlers.set(accountPath, (route) =>
    reply(route, model.account, 200, { date: new Date(time).toUTCString() }),
  );
  const count = (path) =>
    backend.calls.filter((call) => call.path === path).length;
  const number = page.getByRole("button", { name: "Reveal card number" });
  const cvv = page.getByRole("button", { name: "Reveal CVV" });
  await page.goto(detail);
  await expect(
    page.getByRole("button", { name: "Check card eligibility" }),
  ).toBeEnabled();
  await expect(number).toHaveCount(0);
  await expect(cvv).toHaveCount(0);
  await page.clock.fastForward(2000);
  await expect(number).toHaveCount(0);
  expect(count(accountPath)).toBe(1);
  expect(count(api)).toBe(1);
  time += 1000;
  model.capabilities.numberRevealAvailable = false;
  await click(page, "Check card eligibility");
  await expect(cvv).toBeEnabled();
  await expect(number).toHaveCount(0);
  model.capabilities = {
    numberRevealAvailable: true,
    cvvRevealAvailable: false,
  };
  await click(page, "Check card eligibility");
  await expect(number).toBeEnabled();
  await expect(cvv).toHaveCount(0);
  expect(count(accountPath)).toBe(3);
  expect(count(api)).toBe(3);
  expect(
    backend.calls.filter(
      ({ path, method }) => path.startsWith(cardRoot) && method !== "GET",
    ),
  ).toHaveLength(0);
  await expect(
    page.getByRole("button", { name: "Report lost or stolen" }),
  ).toBeEnabled();
});

test("elapsed suspension disclosure fails closed on lost capability, denied reads and foreign details", async ({
  page,
  backend,
}) => {
  const model = setup(backend, {
    account: elapsedAccount(),
    capabilities: { cvvRevealAvailable: true, numberRevealAvailable: true },
  });
  const accountPath = accountsApiPath + "/" + accountId(1);
  backend.handlers.set(accountPath, (route) =>
    reply(route, model.account, 200, bankHeaders),
  );
  const number = page.getByRole("button", { name: "Reveal card number" });
  const cvv = page.getByRole("button", { name: "Reveal CVV" });
  await page.goto(detail);
  await openReview(page, "Reveal card number");
  model.capabilities.numberRevealAvailable = false;
  await click(page, "Request email code");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(number).toHaveCount(0);
  await expect(cvv).toBeEnabled();
  await openReview(page, "Reveal CVV");
  backend.handlers.set(accountPath, (route) =>
    reply(route, { code: "ACCESS_DENIED" }, 403),
  );
  await click(page, "Request email code");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByText("Linked account information is unavailable."),
  ).toBeVisible();
  await expect(cvv).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Report lost or stolen" }),
  ).toBeEnabled();
  backend.handlers.set(accountPath, (route) =>
    reply(route, model.account, 200, bankHeaders),
  );
  await click(page, "Refresh linked account");
  await openReview(page, "Reveal CVV");
  backend.handlers.set(api, (route) =>
    reply(route, cardDetail(debitCard(102), model.capabilities)),
  );
  await click(page, "Request email code");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Card details unavailable" }),
  ).toBeVisible();
  await expect(cvv).toHaveCount(0);
  expect(
    backend.calls.filter(
      ({ path, method }) => path.startsWith(cardRoot) && method !== "GET",
    ),
  ).toHaveLength(0);
});

for (const status of ["ACTIVE", "SUSPENDED", "CLOSED"]) {
  test(
    "elapsed suspension proof rechecks the linked account after a transition to " +
      status,
    async ({ page, backend }) => {
      const model = setup(backend, {
        account: elapsedAccount(),
        cards: [debitCard(101, 1, "ISSUED")],
      });
      backend.handlers.set(accountsApiPath + "/" + accountId(1), (route) =>
        reply(route, model.account, 200, bankHeaders),
      );
      let writes = 0;
      backend.handlers.set(api + "/activate", async (route) => {
        writes++;
        if (writes === 1) {
          await collect(route, "POST", {});
          return reply(route, challenge(), 202);
        }
        await collect(route, "POST", { verificationChallengeId: proofId });
        model.cards = [debitCard()];
        return reply(route, model.cards[0]);
      });
      backend.handlers.set(
        api + "/activation-challenges/" + proofId + "/verify",
        async (route) => {
          await collect(route, "POST", { code: otpCode });
          return reply(route, verifiedProof());
        },
      );
      await page.goto(detail);
      await openReview(page, "Activate card");
      await click(page, "Confirm");
      await verifyCode(page);
      await expect(
        page.getByText("Email verified. Confirm to finish."),
      ).toBeVisible();
      model.account = accountDetail(1, {
        status,
        ...(status === "SUSPENDED" && {
          suspendedUntil: "2030-01-03T00:00:00Z",
        }),
        ...(status === "CLOSED" && { closedAt: "2030-01-01T00:00:00Z" }),
      });
      await click(page, "Confirm");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      if (status === "ACTIVE") {
        await expect(
          page.getByRole("button", { name: "Manage PIN" }),
        ).toBeEnabled();
        expect(writes).toBe(2);
      } else {
        await expect(
          page.getByRole("button", { name: "Activate card" }),
        ).toHaveCount(0);
        expect(writes).toBe(1);
      }
    },
  );
}

test("lost purchase is retried with the same key after fresh bank reads, then a distinct purchase gets a new key", async ({
  page,
  backend,
}) => {
  setup(backend);
  const keys = [];
  backend.handlers.set(api + "/transactions", (route) =>
    reply(route, accountPage([purchaseItem()])),
  );
  backend.handlers.set(api + "/purchases", async (route) => {
    keys.push(
      await collect(
        route,
        "POST",
        {
          amount: 10.25,
          merchantName: "Sample Store",
          merchantCategory: "GENERAL",
          isInternational: false,
          onlinePurchase: false,
          pin: purchasePin,
        },
        true,
      ),
    );
    if (keys.length === 1) return route.abort("failed");
    return reply(route, purchaseReceipt(keys.length === 2 ? 1 : 2));
  });
  await page.goto(detail);
  await reviewPurchase(page);
  await expect(
    page.getByText(
      "Result not confirmed. Check bank status before attempting another card action.",
    ),
  ).toBeVisible();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Close", exact: true })
    .last()
    .click();
  await click(page, "Check bank status");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Check bank status" })
    .click();
  await page.getByLabel("Debit-card PIN").fill(purchasePin);
  await click(page, "Review");
  await click(page, "Retry same request");
  await expect(
    page.getByRole("heading", { name: "Purchase receipt" }),
  ).toBeVisible();
  expect(keys[0]).toBe(keys[1]);
  await reviewPurchase(page);
  await expect(page.getByText("CARD-SAMPLE-2", { exact: true })).toBeVisible();
  expect(keys[2]).not.toBe(keys[1]);
});

test("a purchase interrupted by navigation retains only the reviewed request and requires PIN reentry", async ({
  page,
  backend,
}) => {
  setup(backend);
  const entered = deferred();
  const release = deferred();
  const finished = deferred();
  const keys = [];
  backend.handlers.set(api + "/transactions", (route) =>
    reply(route, accountPage([purchaseItem()])),
  );
  backend.handlers.set(api + "/purchases", async (route) => {
    keys.push(
      await collect(
        route,
        "POST",
        {
          amount: 10.25,
          merchantName: "Sample Store",
          merchantCategory: "GENERAL",
          isInternational: false,
          onlinePurchase: false,
          pin: purchasePin,
        },
        true,
      ),
    );
    if (keys.length === 1) {
      entered.resolve();
      await release.promise;
      await reply(route, purchaseReceipt()).catch(() => {});
      finished.resolve();
      return;
    }
    return reply(route, purchaseReceipt());
  });
  await page.goto(overview);
  await page.getByRole("link", { name: "View card ending in 0101" }).click();
  await reviewPurchase(page);
  await entered.promise;
  await page.goBack();
  await expect(
    page.getByRole("heading", { name: "Cards", exact: true }),
  ).toBeVisible();
  release.resolve();
  await finished.promise;
  await page.getByRole("link", { name: "View card ending in 0101" }).click();
  await expect(
    page.getByRole("heading", { name: "Result not confirmed" }),
  ).toBeVisible();
  await click(page, "Check bank status");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Check bank status" })
    .click();
  const pin = page.getByLabel("Debit-card PIN");
  await expect(pin).toHaveValue("");
  await expect(
    page.getByRole("heading", { name: "Purchase receipt" }),
  ).toHaveCount(0);
  expect(keys).toHaveLength(1);
  await pin.fill(purchasePin);
  await click(page, "Review");
  await click(page, "Retry same request");
  await expect(
    page.getByRole("heading", { name: "Purchase receipt" }),
  ).toBeVisible();
  expect(keys).toEqual([keys[0], keys[0]]);
});

test("a previously verified activation still requires one explicit final confirmation", async ({
  page,
  backend,
}) => {
  const model = setup(backend, { cards: [debitCard(101, 1, "ISSUED")] });
  let writes = 0;
  backend.handlers.set(api + "/activate", async (route) => {
    if (++writes === 1) {
      await collect(route, "POST", {});
      return reply(route, verifiedProof(), 202);
    }
    await collect(route, "POST", { verificationChallengeId: proofId });
    model.cards = [debitCard()];
    return reply(route, model.cards[0]);
  });
  await page.goto(detail);
  await openReview(page, "Activate card");
  await click(page, "Confirm");
  await expect(
    page.getByText("Email verified. Confirm to finish."),
  ).toBeVisible();
  expect(writes).toBe(1);
  await page
    .getByRole("button", { name: "Confirm", exact: true })
    .evaluate((button) => {
      button.click();
      button.click();
    });
  await expect(page.getByText("Active", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(writes).toBe(2);
});

for (const route of [overview, detail, detail + "/transactions"]) {
  test(
    "safe anonymous return to " + route.split("/").at(-1),
    async ({ page, backend }) => {
      setup(backend, { anonymous: true });
      authHandlers(backend, "CUSTOMER");
      backend.handlers.set("/api/v1/auth/refresh", (route) =>
        route.fulfill({ status: 401, json: { code: "INVALID_REFRESH_TOKEN" } }),
      );
      backend.handlers.set(api + "/transactions", (request) =>
        reply(request, accountPage([])),
      );
      await page.goto(route);
      await expect(page).toHaveURL(/\/login$/);
      expect(
        backend.calls.filter(({ path }) => path.startsWith(cardRoot)),
      ).toHaveLength(0);
      await fillForm(page, {
        "User ID": syntheticId,
        Password: originalPassword,
      });
      await page.getByLabel("Password", { exact: true }).press("Enter");
      await typeCode(page);
      await expect(page).toHaveURL(new RegExp(route + "$"));
      await expect(
        page.getByRole("heading", {
          level: 1,
          name:
            route === overview
              ? "Cards"
              : route === detail
                ? "Debit card"
                : "Card transactions",
        }),
      ).toBeVisible();
      if (route === detail)
        await expect(
          page.getByRole("heading", { name: "Card ending in 0101" }),
        ).toBeVisible();
    },
  );
}

for (const permanentReason of ["LOST", "STOLEN"]) {
  test(
    "reports suspected fraud and then " +
      permanentReason +
      " on a suspended account with separate verification",
    async ({ page, backend }) => {
      const model = setup(backend, {
        account: accountDetail(1, { status: "SUSPENDED" }),
      });
      const reasons = ["SUSPECTED_FRAUD", permanentReason];
      let operations = 0;
      backend.handlers.set(api + "/block", async (route) => {
        const payload = route.request().postDataJSON();
        const reason = reasons[operations];
        if (!payload.verificationChallengeId) {
          await collect(route, "POST", { reason });
          return reply(route, challenge(), 202);
        }
        await collect(route, "POST", {
          reason,
          verificationChallengeId: proofId,
        });
        operations++;
        model.cards = [
          debitCard(
            101,
            1,
            reason === permanentReason ? "PERMANENTLY_UNUSABLE" : "BLOCKED",
          ),
        ];
        return reply(route, model.cards[0]);
      });
      backend.handlers.set(
        api + "/servicing-challenges/block/" + proofId + "/verify",
        async (route) => {
          await collect(route, "POST", { code: otpCode });
          return reply(route, verifiedProof());
        },
      );
      await page.goto(detail);
      for (const [label, reason] of [
        ["Block card temporarily", reasons[0]],
        ["Report lost or stolen", reasons[1]],
      ]) {
        await click(page, label);
        await page.getByLabel("Reason").selectOption(reason);
        await click(page, "Review");
        await click(page, "Confirm");
        await verifyCode(page);
        await click(page, "Confirm");
        await expect(page.getByRole("dialog")).toHaveCount(0);
      }
      await expect(
        page.getByText("Permanently unusable", { exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Unblock card" }),
      ).toHaveCount(0);
      await expect(
        page.getByRole("link", { name: "View transactions" }),
      ).toBeVisible();
      expect(operations).toBe(2);
    },
  );
}

test("controls send only the changed boolean, and a pending limit leaves the effective limit intact", async ({
  page,
  backend,
}) => {
  const model = setup(backend, {
    cards: [debitCard(101, 1, "ACTIVE", { onlineEnabled: true })],
  });
  let controls = 0;
  backend.handlers.set(api + "/controls", async (route) => {
    controls++;
    await collect(route, "PATCH", { onlineEnabled: false });
    model.cards = [debitCard()];
    return reply(route, model.cards[0]);
  });
  const keys = [];
  const requestId = cardId(999);
  backend.handlers.set(api + "/limit-requests", async (route) => {
    const final = keys.length === 1;
    keys.push(
      await collect(
        route,
        "POST",
        {
          limitType: "DOMESTIC_PER_TRANSACTION",
          requestedLimit: 50000.01,
          ...(final && { verificationChallengeId: proofId }),
        },
        true,
      ),
    );
    if (!final) return reply(route, challenge(), 202);
    return reply(
      route,
      {
        status: "PENDING_MANAGER_REVIEW",
        card: model.cards[0],
        request: {
          requestId,
          cardId: card,
          accountId: accountId(1),
          customerId: accountId(99),
          branchId: accountId(31),
          submittedBranchId: accountId(31),
          status: "PENDING",
          limitType: "DOMESTIC_PER_TRANSACTION",
          previousLimit: 50000,
          requestedLimit: 50000.01,
          approvedLimit: null,
          reviewedBy: null,
          reviewedBranchId: null,
          reviewedAt: null,
          reviewReason: null,
          createdAt: "2026-12-27T10:00:00Z",
          validTill: "2026-12-29T10:00:00Z",
        },
      },
      201,
    );
  });
  backend.handlers.set(
    api + "/servicing-challenges/limit-change/" + proofId + "/verify",
    async (route) => {
      await collect(route, "POST", { code: otpCode });
      return reply(route, verifiedProof());
    },
  );
  await page.goto(detail);
  await click(page, "Edit usage controls");
  await page.getByLabel("Online purchases", { exact: true }).uncheck();
  await click(page, "Review");
  await click(page, "Confirm");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(controls).toBe(1);
  await click(page, "Request change to Domestic per transaction");
  await page.getByLabel("Proposed limit (INR)").fill("50000.01");
  await click(page, "Review");
  await click(page, "Confirm");
  await verifyCode(page);
  await click(page, "Confirm");
  await expect(
    page.getByText("Limit request submitted for manager review."),
  ).toBeVisible();
  expect(keys[0]).toBe(keys[1]);
  await click(page, "Show balances");
  const limit = page
    .getByRole("listitem")
    .filter({ hasText: "Domestic per transaction" });
  await expect(limit).toContainText("50,000.00");
});

test("lost replacement checks the bank before replaying the same key and opening the issued successor", async ({
  page,
  backend,
}) => {
  const model = setup(backend);
  const successor = debitCard(102, 1, "ISSUED");
  backend.handlers.set(cardApi(successor.cardId), (route) =>
    reply(route, cardDetail(successor)),
  );
  const keys = [];
  backend.handlers.set(api + "/replacement", async (route) => {
    const n = keys.length;
    keys.push(
      await collect(
        route,
        "POST",
        n === 1 ? { verificationChallengeId: proofId } : {},
        true,
      ),
    );
    if (n === 0) return reply(route, challenge(), 202);
    if (n === 1) {
      model.cards = [successor, debitCard(101, 1, "REPLACED")];
      return route.abort("failed");
    }
    return reply(route, successor, 201, {
      location: cardApi(successor.cardId),
    });
  });
  backend.handlers.set(
    api + "/servicing-challenges/replacement/" + proofId + "/verify",
    async (route) => {
      await collect(route, "POST", { code: otpCode });
      return reply(route, verifiedProof());
    },
  );
  await page.goto(detail);
  await openReview(page, "Replace card");
  await click(page, "Confirm");
  await verifyCode(page);
  await click(page, "Confirm");
  await expect(
    page.getByText(
      "Result not confirmed. Check bank status before attempting another card action.",
    ),
  ).toBeVisible();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Close", exact: true })
    .last()
    .click();
  await click(page, "Check bank status");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Check bank status" })
    .click();
  await click(page, "Retry same request");
  await page.getByRole("link", { name: "View issued card" }).click();
  await expect(
    page.getByRole("heading", { name: "Card ending in 0102" }),
  ).toBeVisible();
  expect(keys).toEqual([keys[0], keys[0], keys[0]]);
});

test("disclosure reuses the pending request for resend and times out against elapsed browser time", async ({
  page,
  backend,
}) => {
  await page.clock.install();
  setup(backend, { capabilities: { numberRevealAvailable: true } });
  let attempt;
  let initiation = 0;
  const path = api + "/number-reveal";
  const issued = challenge(Date.now(), 10000);
  backend.handlers.set(path, async (route) => {
    const payload = route.request().postDataJSON();
    if (!payload.verificationChallengeId) {
      attempt ??= payload.requestId;
      await collect(route, "POST", { requestId: attempt });
      if (++initiation === 1) return reply(route, issued, 202);
      return reply(route, verifiedProof());
    }
    await collect(route, "POST", {
      requestId: attempt,
      verificationChallengeId: proofId,
    });
    return reply(route, {
      cardNumber: sampleNumber,
      displayDurationSeconds: 30,
    });
  });
  await page.goto(detail);
  await openReview(page, "Reveal card number");
  await click(page, "Request email code");
  const resend = page.getByRole("button", { name: "Request another code" });
  await expect(resend).toBeDisabled();
  await page.clock.fastForward(11000);
  await resend.click();
  await expect(
    page.getByText("Email verified. Confirm to finish."),
  ).toBeVisible();
  await click(page, "Show card number");
  await expect(page.getByText(sampleNumber, { exact: true })).toBeVisible();
  await page.clock.fastForward(31000);
  await expect(page.getByText(sampleNumber, { exact: true })).toHaveCount(0);
  expect(initiation).toBe(2);
});

test("bank-adjusted card expiry clears a visible CVV before its display timeout", async ({
  page,
  backend,
}) => {
  await page.clock.install();
  const bankTime = Date.parse("2030-01-01T00:00:00Z");
  const model = setup(backend, {
    cards: [
      debitCard(101, 1, "ACTIVE", {
        expiresAt: new Date(bankTime + 15000).toISOString(),
      }),
    ],
    capabilities: { cvvRevealAvailable: true },
  });
  let reads = 0;
  backend.handlers.set(api, (route) => {
    reads++;
    return reply(route, cardDetail(model.cards[0], model.capabilities), 200, {
      date: new Date(bankTime).toUTCString(),
    });
  });
  const path = api + "/cvv-reveal";
  let attempt;
  backend.handlers.set(path, async (route) => {
    if (!route.request().postDataJSON().verificationChallengeId) {
      attempt = route.request().postDataJSON().requestId;
      expect(attempt).toMatch(uuid);
      await collect(route, "POST", { requestId: attempt });
      return reply(route, challenge(bankTime), 202);
    }
    await collect(route, "POST", {
      requestId: attempt,
      verificationChallengeId: proofId,
    });
    return reply(route, { cvv: sampleCvv, displayDurationSeconds: 30 });
  });
  backend.handlers.set(
    path + "/challenges/" + proofId + "/verify",
    async (route) => {
      await collect(route, "POST", { code: otpCode });
      return reply(route, verifiedProof(bankTime));
    },
  );
  await page.goto(detail);
  await openReview(page, "Reveal CVV");
  await click(page, "Request email code");
  await verifyCode(page);
  await click(page, "Show CVV");
  await expect(page.getByText(sampleCvv, { exact: true })).toBeVisible();
  const beforeExpiry = reads;
  model.cards = [debitCard(101, 1, "EXPIRED")];
  model.capabilities = {};
  await page.clock.fastForward(16000);
  await expect(page.getByText(sampleCvv, { exact: true })).toHaveCount(0);
  await expect(
    page.getByText(/The card reached its expiry time/),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Reveal CVV" })).toHaveCount(0);
  expect(reads).toBe(beforeExpiry);
  await click(page, "Refresh card details");
  await expect(page.getByText("Expired", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Reveal CVV" })).toHaveCount(0);
  expect(reads).toBe(beforeExpiry + 1);
});

test("the protected detail clears after a bank denial and both themes fit the viewport", async ({
  page,
  backend,
}) => {
  setup(backend);
  await page.goto(detail);
  await expect(
    page.getByRole("heading", { name: "Card ending in 0101" }),
  ).toBeVisible();
  await accessibility(page);
  await theme(page, "Dark");
  await accessibility(page);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(page.viewportSize().width);
  backend.handlers.set(api, (route) =>
    reply(
      route,
      { code: "ACCESS_DENIED", message: "discard this message" },
      403,
    ),
  );
  await click(page, "Refresh card details");
  await expect(
    page.getByRole("heading", { name: "Card details unavailable" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Card ending in 0101" }),
  ).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Manage PIN" })).toHaveCount(0);
});

test("dashboard and owned account links lead to Cards and only debit-card limits link directly", async ({
  page,
  backend,
}) => {
  setup(backend);
  backend.handlers.set(
    accountsApiPath + "/" + accountId(1) + "/transactions",
    (route) => reply(route, accountPage([])),
  );
  const commonRequest = {
    requestId: proofId,
    status: "PENDING",
    createdAt: "2026-12-27T10:00:00Z",
    validTill: "2026-12-29T10:00:00Z",
    cancellationAllowed: false,
    maskedHint: "************0101",
    direction: null,
  };
  await page.goto("/customer/accounts/" + accountId(1));
  await page.getByRole("link", { name: "View Cards", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(overview + "$"));
  backend.handlers.set(dashboardApiPath, (route) =>
    reply(
      route,
      emptyDashboard({
        pendingRequests: {
          totalElements: 2,
          items: [
            {
              ...commonRequest,
              requestType: "DEBIT_CARD_LIMIT",
              summary: "Debit card limit request",
              navigation: { cardId: card, detailPath: api },
            },
            {
              ...commonRequest,
              requestId: cardId(999),
              requestType: "CREDIT_CARD_LIMIT",
              summary: "Credit card limit request",
              navigation: { cardId: card, detailPath: api },
            },
          ],
        },
      }),
      200,
      { date: "Mon, 28 Dec 2026 10:00:00 GMT" },
    ),
  );
  await page.goto("/customer/dashboard");
  await expect(
    page.getByRole("link", { name: "Credit card limit request", exact: true }),
  ).toHaveCount(0);
  await page
    .getByRole("link", { name: "Debit card limit request", exact: true })
    .click();
  await expect(page).toHaveURL(new RegExp(detail + "$"));
});

test("a malformed card list and absent disclosure capability fail closed", async ({
  page,
  backend,
}) => {
  const model = setup(backend, {
    cards: [debitCard(101, 1, "ACTIVE", { cardNumber: sampleNumber })],
  });
  await page.goto(overview);
  await expect(
    page.getByRole("heading", { name: "Cards unavailable" }),
  ).toBeVisible();
  await expect(page.getByText(sampleNumber, { exact: true })).toHaveCount(0);
  model.cards = [debitCard()];
  backend.handlers.set(api, (route) => {
    const data = cardDetail(model.cards[0]);
    delete data.numberRevealAvailable;
    delete data.cvvRevealAvailable;
    return reply(route, data);
  });
  await page.goto(detail);
  await expect(
    page.getByText("Full card number disclosure is unavailable."),
  ).toBeVisible();
  await expect(page.getByText("CVV disclosure is unavailable.")).toBeVisible();
  await click(page, "Show balances");
  await expect(
    page.getByRole("button", { name: /Reveal (card number|CVV)/ }),
  ).toHaveCount(0);
  expect(
    backend.calls.filter(({ path }) => path.includes("-reveal")),
  ).toHaveLength(0);
});

test("observed reveal wait applies across separately enabled fields", async ({
  page,
  backend,
}) => {
  setup(backend, {
    capabilities: { numberRevealAvailable: true, cvvRevealAvailable: true },
  });
  let cvvCalls = 0;
  backend.handlers.set(api + "/number-reveal", (route) =>
    reply(route, { code: "RATE_LIMIT_EXCEEDED" }, 429, { "retry-after": "90" }),
  );
  backend.handlers.set(api + "/cvv-reveal", (route) => {
    cvvCalls++;
    return reply(route, challenge(), 202);
  });
  await page.goto(detail);
  await openReview(page, "Reveal card number");
  await click(page, "Request email code");
  await expect(
    page.getByText("The bank asked you to wait before trying again."),
  ).toBeVisible();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Close", exact: true })
    .last()
    .click();
  await openReview(page, "Reveal CVV");
  await expect(
    page.getByRole("button", { name: "Request email code", exact: true }),
  ).toBeDisabled();
  expect(cvvCalls).toBe(0);
});

test("lost final disclosure requires a new attempt and never repeats the consumed proof", async ({
  page,
  backend,
}) => {
  setup(backend, { capabilities: { cvvRevealAvailable: true } });
  const attempts = [];
  let finals = 0;
  const path = api + "/cvv-reveal";
  backend.handlers.set(path, async (route) => {
    const data = route.request().postDataJSON();
    if (!data.verificationChallengeId) {
      attempts.push(data.requestId);
      return reply(route, challenge(), 202);
    }
    finals++;
    await collect(route, "POST", {
      requestId: attempts.at(-1),
      verificationChallengeId: proofId,
    });
    return route.abort("failed");
  });
  backend.handlers.set(path + "/challenges/" + proofId + "/verify", (route) =>
    reply(route, verifiedProof()),
  );
  await page.goto(detail);
  await openReview(page, "Reveal CVV");
  await click(page, "Request email code");
  await verifyCode(page);
  await click(page, "Show CVV");
  await expect(
    page.getByText(
      "The credential was not displayed. Start a new attempt with a fresh email code.",
    ),
  ).toBeVisible();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Close", exact: true })
    .last()
    .click();
  await openReview(page, "Reveal CVV");
  await click(page, "Request email code");
  await expect(page.getByRole("button", { name: "Verify code" })).toBeVisible();
  expect(attempts).toHaveLength(2);
  expect(attempts[0]).not.toBe(attempts[1]);
  expect(finals).toBe(1);
});

test("session-policy activation finishes directly, and changing a PIN sends only current and new PINs", async ({
  page,
  backend,
}) => {
  const model = setup(backend, { cards: [debitCard(101, 1, "ISSUED")] });
  let activations = 0;
  backend.handlers.set(api + "/activate", async (route) => {
    await collect(route, "POST", {});
    activations++;
    model.cards = [debitCard()];
    return reply(route, model.cards[0]);
  });
  let pinAttempts = 0;
  backend.handlers.set(api + "/pin", async (route) => {
    await collect(route, "PUT", { currentPin: "0123", newPin: "0042" });
    pinAttempts++;
    return reply(route, { code: "INVALID_DEBIT_CARD_PIN" }, 403);
  });
  await page.goto(detail);
  await openReview(page, "Activate card");
  await click(page, "Confirm");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(activations).toBe(1);
  await click(page, "Manage PIN");
  await click(page, "Change PIN");
  await page.getByLabel("Current debit-card PIN").fill("0123");
  await page.getByLabel("New debit-card PIN").fill("0042");
  await page.getByLabel("Confirm new PIN").fill("0043");
  await click(page, "Review");
  await expect(
    page.getByText("Enter 4–12 digits and check that the new PINs match."),
  ).toBeVisible();
  expect(pinAttempts).toBe(0);
  await page.getByLabel("Confirm new PIN").fill("0042");
  await click(page, "Review");
  await click(page, "Confirm");
  await expect(
    page.getByText("The debit-card PIN was incorrect."),
  ).toBeVisible();
  expect(pinAttempts).toBe(1);
});

test("rejects invalid PINs and a no-op controls edit locally and explains bank PIN policy", async ({
  page,
  backend,
}) => {
  setup(backend);
  let writes = 0;
  backend.handlers.set(api + "/pin", async (route) => {
    writes++;
    await collect(route, "PUT", { newPin: "012345678901" });
    return reply(route, { code: "VALIDATION_FAILED" }, 400);
  });
  await page.goto(detail);
  await click(page, "Edit usage controls");
  await click(page, "Review");
  await expect(page.getByText("Change at least one control.")).toBeVisible();
  expect(
    backend.calls.filter(({ path }) => path === api + "/controls"),
  ).toHaveLength(0);
  await page.keyboard.press("Escape");
  await click(page, "Manage PIN");
  await click(page, "Set PIN");
  const pin = page.getByLabel("New debit-card PIN");
  const confirm = page.getByLabel("Confirm new PIN");
  for (const invalid of ["123", "12 4", "１２３４", "0123456789012"]) {
    await pin.fill(invalid);
    await confirm.fill(invalid);
    await click(page, "Review");
    await expect(
      page.getByRole("dialog").getByRole("alert").first(),
    ).toContainText("4–12 digits");
  }
  expect(writes).toBe(0);
  await pin.fill("012345678901");
  await confirm.fill("012345678901");
  await click(page, "Review");
  await click(page, "Confirm");
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText(
    "configured PIN length",
  );
  expect(writes).toBe(1);
  await expect(pin).toHaveCount(0);
});

test("international OTP purchase keeps the frozen request and shows the fee and original receipt after refresh failure", async ({
  page,
  backend,
}) => {
  setup(backend, {
    cards: [
      debitCard(101, 1, "ACTIVE", {
        internationalEnabled: true,
        onlineEnabled: true,
      }),
    ],
  });
  const keys = [];
  backend.handlers.set(api + "/purchases", async (route) => {
    const final = keys.length > 0;
    keys.push(
      await collect(
        route,
        "POST",
        {
          amount: 10.25,
          merchantName: "Sample Store",
          merchantCategory: "GENERAL",
          isInternational: true,
          onlinePurchase: true,
          pin: purchasePin,
          ...(final && { verificationChallengeId: proofId }),
        },
        true,
      ),
    );
    if (!final) return reply(route, challenge(), 202);
    backend.handlers.set(api, (read) =>
      reply(read, { code: "SERVICE_UNAVAILABLE" }, 503),
    );
    return reply(
      route,
      purchaseReceipt(1, {
        isInternational: true,
        onlinePurchase: true,
        appliedFeeRate: 4,
        feeAmount: 0.41,
        totalDebit: 10.66,
        balanceAfter: 89.34,
      }),
    );
  });
  backend.handlers.set(
    api + "/servicing-challenges/purchase/" + proofId + "/verify",
    async (route) => {
      await collect(route, "POST", { code: otpCode });
      return reply(route, verifiedProof());
    },
  );
  await page.goto(detail);
  await click(page, "Show balances");
  await click(page, "Simulate purchase");
  await page.getByLabel("Amount (INR)").fill("10.25");
  await page.getByLabel("Merchant name").fill("Sample Store");
  await page.getByLabel("Merchant category").fill("GENERAL");
  await page.getByLabel("Region").selectOption("international");
  await page.getByLabel("Purchase type").selectOption("online");
  await page.getByLabel("Debit-card PIN").fill(purchasePin);
  await click(page, "Review");
  await click(page, "Confirm");
  await verifyCode(page);
  await expect(
    page.getByText("Email verified. Confirm to finish."),
  ).toBeVisible();
  expect(keys).toHaveLength(1);
  await click(page, "Confirm");
  await expect(
    page.getByRole("heading", { name: "Card details unavailable" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Purchase receipt" }),
  ).toBeVisible();
  await expect(page.getByText("₹10.66", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("link", { name: "View transaction CARD-SAMPLE-1" }),
  ).toBeVisible();
  expect(keys).toEqual([keys[0], keys[0]]);
});

test("pending limit pagination finds a card on a later bank page without accepting other navigation", async ({
  page,
  backend,
}) => {
  setup(backend);
  backend.handlers.set(pending, (route) => {
    const filters = Object.fromEntries(
      new URL(route.request().url()).searchParams,
    );
    expect(filters).toEqual({
      requestType: "DEBIT_CARD_LIMIT",
      status: "PENDING",
      page: filters.page,
      pageSize: "20",
    });
    const item = (index, cardIdValue, lastFour) => ({
      requestId: cardId(index),
      requestType: "DEBIT_CARD_LIMIT",
      status: "PENDING",
      createdAt: "2026-12-27T10:00:00Z",
      validTill: "2026-12-29T10:00:00Z",
      summary: "Debit card limit request",
      cancellationAllowed: false,
      direction: null,
      maskedHint: "************" + lastFour,
      navigation: { cardId: cardIdValue, detailPath: cardApi(cardIdValue) },
    });
    return reply(
      route,
      filters.page === "1"
        ? accountPage([item(901, card, "0101")], 1, 21)
        : accountPage(
            Array.from({ length: 20 }, (_, i) =>
              item(500 + i, cardId(202), "0202"),
            ),
            0,
            21,
          ),
    );
  });
  await page.goto(detail);
  await expect(
    page.getByText("No matching requests on the pages loaded."),
  ).toBeVisible();
  await expect(
    page.getByText("No pending requests for this card."),
  ).toHaveCount(0);
  await click(page, "Load more pending requests");
  await expect(
    page.getByText("Awaiting manager review", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Request reference " + cardId(901)),
  ).toBeVisible();
  await expect(page.getByText("Request reference " + cardId(500))).toHaveCount(
    0,
  );
});

test("card history retries only the failed offset, drops superseded pages, and clears a scoped denial", async ({
  page,
  backend,
}) => {
  setup(backend);
  const first = Array.from({ length: 20 }, (_, i) => purchaseItem(i + 1));
  const calls = [];
  const offsetStarted = deferred();
  const offsetRelease = deferred();
  const offsetCompleted = deferred();
  let next = 0,
    denied = false;
  backend.handlers.set(api + "/transactions", async (route) => {
    const params = new URL(route.request().url()).searchParams;
    calls.push(params.get("page") + "/" + (params.get("status") ?? ""));
    if (denied) return reply(route, { code: "CARD_NOT_FOUND" }, 404);
    if (params.get("status") === "FAILED") return reply(route, accountPage([]));
    if (params.get("page") === "0")
      return reply(route, accountPage(first, 0, 21));
    if (++next === 1) return reply(route, { code: "SERVICE_UNAVAILABLE" }, 503);
    offsetStarted.resolve();
    await offsetRelease.promise;
    await reply(
      route,
      accountPage(
        [purchaseItem(21, { merchantName: "Delayed old purchase" })],
        1,
        21,
      ),
    ).catch(() => {});
    offsetCompleted.resolve();
  });
  await page.goto(detail + "/transactions");
  const firstPurchase = page.getByRole("link", {
    name: "View transaction CARD-SAMPLE-1",
    exact: true,
  });
  await expect(firstPurchase).toBeVisible();
  await click(page, "Load more purchases");
  await expect(
    page.getByRole("heading", { name: "More purchases unavailable" }),
  ).toBeVisible();
  await expect(firstPurchase).toBeVisible();
  await click(page, "Try again");
  await offsetStarted.promise;
  await page.getByLabel("Status").selectOption("FAILED");
  await click(page, "Apply filters");
  await expect(
    page.getByText("No posted purchases match these filters."),
  ).toBeVisible();
  offsetRelease.resolve();
  await offsetCompleted.promise;
  await expect(page.getByText("Delayed old purchase")).toHaveCount(0);
  await expect(firstPurchase).toHaveCount(0);
  expect(calls).toEqual(["0/", "1/", "1/", "0/FAILED"]);
  denied = true;
  await click(page, "Refresh card transactions");
  await expect(
    page.getByRole("heading", { name: "Card transactions unavailable" }),
  ).toBeVisible();
  await expect(firstPurchase).toHaveCount(0);
});

test("entering card transactions waits for fresh detail even after visiting the same card", async ({
  page,
  backend,
}) => {
  setup(backend);
  const checked = deferred();
  const release = deferred();
  let delay = false;
  let history = 0;
  backend.handlers.set(api, async (route) => {
    if (delay) {
      checked.resolve();
      await release.promise;
    }
    return reply(route, cardDetail(debitCard()));
  });
  backend.handlers.set(api + "/transactions", (route) => {
    history++;
    return reply(route, accountPage([purchaseItem()]));
  });
  await page.goto(detail);
  await expect(
    page.getByRole("heading", { name: "Card ending in 0101" }),
  ).toBeVisible();
  delay = true;
  await page
    .getByRole("link", { name: "View transactions", exact: true })
    .click();
  await checked.promise;
  await expect(page.getByText("Checking card access…")).toBeVisible();
  expect(history).toBe(0);
  release.resolve();
  await expect(
    page.getByRole("link", { name: "View transaction CARD-SAMPLE-1" }),
  ).toBeVisible();
  expect(history).toBe(1);
});

test("returns from a posted transaction to its later card history page with fresh data", async ({
  page,
  backend,
}) => {
  setup(backend);
  const item = purchaseItem(21);
  const pages = [];
  backend.handlers.set(api + "/transactions", (route) => {
    const params = new URL(route.request().url()).searchParams;
    expect(Object.fromEntries(params)).toEqual({
      page: params.get("page"),
      pageSize: "20",
      status: "SUCCESS",
    });
    pages.push(params.get("page"));
    return reply(
      route,
      params.get("page") === "1"
        ? accountPage([item], 1, 21)
        : accountPage(
            Array.from({ length: 20 }, (_, index) => purchaseItem(index + 1)),
            0,
            21,
          ),
    );
  });
  // Keep the initial unfiltered request independent of the saved SUCCESS results.
  const filtered = backend.handlers.get(api + "/transactions");
  backend.handlers.set(api + "/transactions", (route) =>
    new URL(route.request().url()).searchParams.has("status")
      ? filtered(route)
      : reply(route, accountPage([])),
  );
  backend.handlers.set(
    "/api/v1/transactions/" + item.transactionReference,
    (route) =>
      reply(route, {
        transactionReference: item.transactionReference,
        status: "SUCCESS",
        transactionType: "DEBIT_CARD_PURCHASE",
        transferMethod: "DEBIT_CARD",
        amount: item.amount,
        fees: item.feeAmount,
        transactionAt: item.transactionAt,
        sourceAccount: {
          accountId: accountId(1),
          accountNumber: accountRow(1).accountNumber,
          accountHolderName: "Sample Customer",
          ifsc: "APEX0000001",
        },
        accountEffects: [
          {
            accountId: accountId(1),
            direction: "DEBIT",
            amount: item.totalDebit,
          },
        ],
      }),
  );
  await page.goto(detail + "/transactions");
  await page.getByLabel("Status").selectOption("SUCCESS");
  await click(page, "Apply filters");
  const more = page.getByRole("button", { name: "Load more purchases" });
  await more.focus();
  await more.press("Enter");
  const posted = page.getByRole("link", {
    name: "View transaction " + item.transactionReference,
  });
  await posted.click();
  await expect(
    page.getByRole("button", { name: "Copy reference" }),
  ).toBeVisible();
  await expect(page.getByText("Sample Store")).toHaveCount(0);
  await page.getByRole("link", { name: "Back to card transactions" }).click();
  await expect(page.getByLabel("Status")).toHaveValue("SUCCESS");
  await expect(posted).toBeInViewport();
  expect(pages).toEqual(["0", "1", "0", "1"]);
  await posted.click();
  await expect(
    page.getByRole("button", { name: "Copy reference" }),
  ).toBeVisible();
  await page.goBack();
  await expect(posted).toBeInViewport();
  expect(pages).toEqual(["0", "1", "0", "1", "0", "1"]);
});

test("checks bank records and recovers a lost issuance with the original key", async ({
  page,
  backend,
}) => {
  const model = setup(backend, { cards: [] });
  const original = debitCard(101, 1, "ISSUED");
  const keys = [];
  const requestsBeforeReplay = [];
  backend.handlers.set(cardRoot, async (route) => {
    if (route.request().method() === "GET") {
      if (keys.length === 1) requestsBeforeReplay.push("cards");
      return reply(route, model.cards);
    }
    keys.push(await collect(route, "POST", { accountId: accountId(1) }, true));
    if (keys.length === 1) {
      model.cards = [original];
      return route.abort("failed");
    }
    return reply(route, original, 201, { location: api });
  });
  backend.handlers.set(accountsApiPath + "/" + accountId(1), (route) => {
    if (keys.length === 1) requestsBeforeReplay.push("account");
    return reply(route, model.account);
  });
  await page.goto(overview);
  await click(page, "Request debit card");
  await openReview(page, "Review request");
  await click(page, "Confirm");
  await expect(
    page.getByText(
      "Result not confirmed. Check bank status before attempting another card action.",
    ),
  ).toBeVisible();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Close", exact: true })
    .last()
    .click();
  await click(page, "Check bank status");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Check bank status", exact: true })
    .click();
  await click(page, "Retry same request");
  await expect(
    page.getByRole("link", { name: "View issued card" }),
  ).toHaveAttribute("href", detail);
  expect(keys).toEqual([keys[0], keys[0]]);
  expect(requestsBeforeReplay).toEqual(
    expect.arrayContaining(["cards", "account"]),
  );
});

test("clears an account that changed eligibility and distinguishes a bank issuance conflict", async ({
  page,
  backend,
}) => {
  const model = setup(backend, { cards: [] });
  const alternate = accountDetail(2);
  let chooseFirst = true;
  let writes = 0;
  backend.handlers.set(accountsApiPath, (route) =>
    reply(
      route,
      accountPage(chooseFirst ? [model.account, alternate] : [alternate]),
    ),
  );
  backend.handlers.set(accountsApiPath + "/" + accountId(2), (route) =>
    reply(route, alternate),
  );
  backend.handlers.set(cardRoot, async (route) => {
    if (route.request().method() === "GET") return reply(route, model.cards);
    writes++;
    await collect(route, "POST", { accountId: accountId(2) }, true);
    return reply(route, { code: "CARD_ALREADY_ISSUED" }, 409);
  });
  await page.goto(overview);
  await click(page, "Request debit card");
  await page
    .getByRole("listitem")
    .filter({ hasText: "Ending in 0001" })
    .getByRole("button", { name: "Review request" })
    .click();
  await click(page, "Review");
  model.account = accountDetail(1, { status: "SUSPENDED" });
  await click(page, "Confirm");
  await expect(page.getByRole("alert")).toContainText("latest bank details");
  expect(writes).toBe(0);
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Close", exact: true })
    .last()
    .click();
  chooseFirst = false;
  await click(page, "Refresh account choices");
  await expect(
    page.getByText(
      "The previous account choice is unavailable. Choose another account.",
    ),
  ).toBeVisible();
  await openReview(page, "Review request");
  await click(page, "Confirm");
  await expect(page.getByRole("alert")).toContainText(
    "already has a current debit card",
  );
  await expect(
    page.getByRole("link", { name: "View issued card" }),
  ).toHaveCount(0);
  expect(writes).toBe(1);
});

test("blocks on customer request then unblocks without changing controls, and verifies a mixed control patch", async ({
  page,
  backend,
}) => {
  const model = setup(backend, {
    cards: [debitCard(101, 1, "ACTIVE", { onlineEnabled: true })],
  });
  const actions = [
    [
      "Block card temporarily",
      "block",
      "POST",
      { reason: "CUSTOMER_REQUEST" },
      { status: "BLOCKED" },
    ],
    ["Unblock card", "unblock", "POST", {}, { status: "ACTIVE" }],
    [
      "Edit usage controls",
      "controls",
      "PATCH",
      { onlineEnabled: false, internationalEnabled: true },
      { onlineEnabled: false, internationalEnabled: true },
    ],
  ];
  for (const [, name, method, body, fields] of actions) {
    backend.handlers.set(api + "/" + name, async (route) => {
      if (!route.request().postDataJSON().verificationChallengeId) {
        await collect(route, method, body);
        return reply(route, challenge(), 202);
      }
      await collect(route, method, {
        ...body,
        verificationChallengeId: proofId,
      });
      model.cards[0] = { ...model.cards[0], ...fields };
      return reply(route, model.cards[0]);
    });
    backend.handlers.set(
      api + "/servicing-challenges/" + name + "/" + proofId + "/verify",
      async (route) => {
        await collect(route, "POST", { code: otpCode });
        return reply(route, verifiedProof());
      },
    );
  }
  await page.goto(detail);
  for (const [label, name] of actions) {
    await click(page, label);
    if (name === "block")
      await page.getByLabel("Reason").selectOption("CUSTOMER_REQUEST");
    if (name === "controls") {
      await click(page, "Review");
      await expect(
        page.getByText("Change at least one control."),
      ).toBeVisible();
      await page.getByLabel("Online purchases", { exact: true }).uncheck();
      await page.getByLabel("International purchases", { exact: true }).check();
    }
    await click(page, "Review");
    await click(page, "Confirm");
    await verifyCode(page);
    await expect(
      page.getByText("Email verified. Confirm to finish."),
    ).toBeVisible();
    await click(page, "Confirm");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const controls = page.locator("#card-usage-controls");
    await expect(controls.locator("dd")).toHaveText(
      name === "controls" ? ["Off", "On"] : ["On", "Off"],
    );
  }
});

for (const [code, status, message] of [
  ["CARD_TRANSACTION_LIMIT_EXCEEDED", 409, "per-transaction limit"],
  ["CARD_MONTHLY_LIMIT_EXCEEDED", 409, "monthly limit"],
  ["INSUFFICIENT_FUNDS", 409, "insufficient funds"],
  ["DEBIT_CARD_PIN_NOT_SET", 409, "set a debit-card PIN first"],
  ["INVALID_DEBIT_CARD_PIN", 403, "PIN was incorrect"],
  ["CARD_ONLINE_DISABLED", 409, "Online purchases are off"],
  ["CARD_INTERNATIONAL_DISABLED", 409, "International purchases are off"],
  ["CARD_NOT_ELIGIBLE", 409, "does not currently allow this action"],
  [
    "PIN_OPERATION_BLOCKED",
    429,
    "temporarily blocked debit-card PIN operations",
  ],
  [
    "DEBIT_CARD_PIN_UNAVAILABLE",
    503,
    "PIN verification is temporarily unavailable",
  ],
]) {
  test(
    "purchase refusal " +
      code +
      " preserves bank state without presenting a receipt",
    async ({ page, backend }) => {
      const onlinePurchase = code === "CARD_ONLINE_DISABLED";
      const isInternational = code === "CARD_INTERNATIONAL_DISABLED";
      setup(backend, {
        cards: [
          debitCard(101, 1, "ACTIVE", {
            onlineEnabled: true,
            internationalEnabled: true,
          }),
        ],
      });
      let posts = 0;
      backend.handlers.set(api + "/purchases", async (route) => {
        posts++;
        await collect(
          route,
          "POST",
          {
            amount: 10.25,
            merchantName: "Sample Store",
            merchantCategory: "GENERAL",
            isInternational,
            onlinePurchase,
            pin: purchasePin,
          },
          true,
        );
        return reply(
          route,
          { code, message: "Raw bank text must stay private." },
          status,
          [429, 503].includes(status) ? { "retry-after": "90" } : {},
        );
      });
      await page.goto(detail);
      await click(page, "Simulate purchase");
      await page.getByLabel("Amount (INR)").fill("10.25");
      await page.getByLabel("Merchant name").fill("Sample Store");
      await page.getByLabel("Merchant category").fill("GENERAL");
      await page
        .getByLabel("Region")
        .selectOption(isInternational ? "international" : "domestic");
      await page
        .getByLabel("Purchase type")
        .selectOption(onlinePurchase ? "online" : "in-person");
      await page.getByLabel("Debit-card PIN").fill(purchasePin);
      await click(page, "Review");
      await click(page, "Confirm");
      await expect(page.getByRole("dialog").getByRole("alert")).toContainText(
        message,
      );
      await expect(
        page.getByText("Raw bank text must stay private."),
      ).toHaveCount(0);
      await expect(
        page.getByRole("heading", { name: "Purchase receipt" }),
      ).toHaveCount(0);
      expect(posts).toBe(1);
      if ([429, 503].includes(status)) {
        await page
          .getByRole("dialog")
          .getByRole("button", { name: "Close", exact: true })
          .last()
          .click();
        await click(page, "Manage PIN");
        await click(page, "Set PIN");
        await page.getByLabel("New debit-card PIN").fill(purchasePin);
        await page.getByLabel("Confirm new PIN").fill(purchasePin);
        await click(page, "Review");
        await expect(
          page.getByRole("button", { name: "Confirm", exact: true }),
        ).toBeDisabled();
      }
    },
  );
}

for (const [status, code] of [
  [401, "CARD_REVEAL_AUTHENTICATION_REQUIRED"],
  [403, "CARD_REVEAL_AUTHENTICATION_REQUIRED"],
  [403, "ACCESS_DENIED"],
  [404, "CARD_NOT_FOUND"],
  [409, "CARD_REVEAL_NOT_ALLOWED"],
  [503, "CARD_REVEAL_UNAVAILABLE"],
]) {
  test(
    "protected disclosure ends safely on " + status + " " + code,
    async ({ page, backend }) => {
      setup(backend, { capabilities: { numberRevealAvailable: true } });
      const path = api + "/number-reveal";
      let attempt;
      let finals = 0;
      backend.handlers.set(path, async (route) => {
        const body = route.request().postDataJSON();
        if (!body.verificationChallengeId) {
          attempt = body.requestId;
          expect(attempt).toMatch(uuid);
          await collect(route, "POST", { requestId: attempt });
          return reply(route, challenge(), 202);
        }
        finals++;
        await collect(route, "POST", {
          requestId: attempt,
          verificationChallengeId: proofId,
        });
        return reply(
          route,
          { code, message: "Protected failure details" },
          status,
        );
      });
      backend.handlers.set(
        path + "/challenges/" + proofId + "/verify",
        async (route) => {
          await collect(route, "POST", { code: otpCode });
          return reply(route, verifiedProof());
        },
      );
      await page.goto(detail);
      await openReview(page, "Reveal card number");
      await click(page, "Request email code");
      await verifyCode(page);
      await click(page, "Show card number");
      if (code === "CARD_REVEAL_AUTHENTICATION_REQUIRED") {
        await expect(page).toHaveURL(/\/login$/);
        expect(
          backend.calls.filter(({ path }) => path === "/api/v1/auth/refresh"),
        ).toHaveLength(1);
      } else {
        await expect(page.getByRole("dialog").getByRole("alert")).toContainText(
          "Start a new attempt with a fresh email code",
        );
      }
      expect(finals).toBe(1);
      await expect(page.getByText(sampleNumber, { exact: true })).toHaveCount(
        0,
      );
      await expect(page.getByText("Protected failure details")).toHaveCount(0);
    },
  );
}

test("cancels activation proof when a fresh card read reports expiry", async ({
  page,
  backend,
}) => {
  const model = setup(backend, { cards: [debitCard(101, 1, "ISSUED")] });
  let submissions = 0;
  backend.handlers.set(api + "/activate", async (route) => {
    submissions++;
    await collect(route, "POST", {});
    return reply(route, challenge(), 202);
  });
  backend.handlers.set(
    api + "/activation-challenges/" + proofId + "/verify",
    async (route) => {
      await collect(route, "POST", { code: otpCode });
      return reply(route, verifiedProof());
    },
  );
  await page.goto(detail);
  await openReview(page, "Activate card");
  await click(page, "Confirm");
  await verifyCode(page);
  await expect(
    page.getByText("Email verified. Confirm to finish."),
  ).toBeVisible();
  model.cards = [debitCard(101, 1, "EXPIRED")];
  await click(page, "Confirm");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText("Expired", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Activate card" })).toHaveCount(
    0,
  );
  expect(submissions).toBe(1);
});

test("hidden-page invalidation clears the visible field and requires fresh verification", async ({
  page,
  backend,
}) => {
  setup(backend, { capabilities: { cvvRevealAvailable: true } });
  const path = api + "/cvv-reveal";
  const attempts = [];
  let finishes = 0;
  backend.handlers.set(path, async (route) => {
    const payload = route.request().postDataJSON();
    if (!payload.verificationChallengeId) {
      attempts.push(payload.requestId);
      return reply(route, challenge(), 202);
    }
    finishes++;
    await collect(route, "POST", {
      requestId: attempts.at(-1),
      verificationChallengeId: proofId,
    });
    return reply(route, { cvv: sampleCvv, displayDurationSeconds: 30 });
  });
  backend.handlers.set(
    path + "/challenges/" + proofId + "/verify",
    async (route) => {
      await collect(route, "POST", { code: otpCode });
      return reply(route, verifiedProof());
    },
  );
  await page.goto(detail);
  await openReview(page, "Reveal CVV");
  await click(page, "Request email code");
  await verifyCode(page);
  await click(page, "Show CVV");
  await expect(page.getByText(sampleCvv, { exact: true })).toBeVisible();
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", {
      value: "hidden",
      configurable: true,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.getByText(sampleCvv, { exact: true })).toHaveCount(0);
  await page.evaluate(() => {
    Reflect.deleteProperty(document, "visibilityState");
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await openReview(page, "Reveal CVV");
  await click(page, "Request email code");
  await expect(
    page.getByRole("button", { name: "Verify code", exact: true }),
  ).toBeVisible();
  expect(attempts).toHaveLength(2);
  expect(attempts[1]).not.toBe(attempts[0]);
  expect(finishes).toBe(1);
});

test("honors an observed disclosure wait when switching to a different card", async ({
  page,
  backend,
}) => {
  const secondary = debitCard(102, 2, "ACTIVE");
  setup(backend, {
    cards: [debitCard(), secondary],
    capabilities: { numberRevealAvailable: true },
  });
  backend.handlers.set(cardApi(secondary.cardId), (route) =>
    reply(route, cardDetail(secondary, { cvvRevealAvailable: true })),
  );
  backend.handlers.set(accountsApiPath + "/" + accountId(2), (route) =>
    reply(route, accountDetail(2)),
  );
  backend.handlers.set(api + "/number-reveal", (route) =>
    reply(route, { code: "RATE_LIMIT_EXCEEDED" }, 429, { "retry-after": "90" }),
  );
  let secondaryAttempts = 0;
  backend.handlers.set(cardApi(secondary.cardId) + "/cvv-reveal", (route) => {
    secondaryAttempts++;
    return reply(route, challenge(), 202);
  });
  await page.goto(detail);
  await openReview(page, "Reveal card number");
  await click(page, "Request email code");
  await expect(
    page.getByText("The bank asked you to wait before trying again."),
  ).toBeVisible();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Close", exact: true })
    .last()
    .click();
  await page.getByRole("link", { name: "Back to Cards" }).click();
  await page.getByRole("link", { name: "View card ending in 0102" }).click();
  await openReview(page, "Reveal CVV");
  await expect(
    page.getByRole("button", { name: "Request email code", exact: true }),
  ).toBeDisabled();
  expect(secondaryAttempts).toBe(0);
});

test("reads all four effective limits from the bank after reviewed changes", async ({
  page,
  backend,
}) => {
  const model = setup(backend);
  const changes = [
    [
      "Domestic per transaction",
      "DOMESTIC_PER_TRANSACTION",
      "domesticTransactionLimit",
      "0",
      0,
      "APPLIED",
    ],
    [
      "Domestic monthly",
      "DOMESTIC_MONTHLY",
      "domesticMonthlyLimit",
      "100000",
      100000,
      "UNCHANGED",
    ],
    [
      "International per transaction",
      "INTERNATIONAL_PER_TRANSACTION",
      "internationalTransactionLimit",
      "9999.01",
      9999.01,
      "APPLIED",
    ],
    [
      "International monthly",
      "INTERNATIONAL_MONTHLY",
      "internationalMonthlyLimit",
      "20000",
      20000,
      "UNCHANGED",
    ],
  ];
  let completed = 0;
  let key;
  backend.handlers.set(api + "/limit-requests", async (route) => {
    const [, limitType, field, , requestedLimit, status] = changes[completed];
    const body = { limitType, requestedLimit };
    if (!route.request().postDataJSON().verificationChallengeId) {
      key = await collect(route, "POST", body, true);
      return reply(route, challenge(), 202);
    }
    expect(
      await collect(
        route,
        "POST",
        { ...body, verificationChallengeId: proofId },
        true,
      ),
    ).toBe(key);
    model.cards[0] = { ...model.cards[0], [field]: requestedLimit };
    completed++;
    return reply(route, { status, card: model.cards[0], request: null });
  });
  backend.handlers.set(
    api + "/servicing-challenges/limit-change/" + proofId + "/verify",
    async (route) => {
      await collect(route, "POST", { code: otpCode });
      return reply(route, verifiedProof());
    },
  );
  await page.goto(detail);
  for (const [label, , , amount] of changes) {
    await click(page, "Request change to " + label);
    await page.getByLabel("Proposed limit (INR)").fill(amount);
    await click(page, "Review");
    await click(page, "Confirm");
    await verifyCode(page);
    await click(page, "Confirm");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
  expect(completed).toBe(4);
  await click(page, "Show balances");
  await expect(
    page
      .getByRole("listitem")
      .filter({ hasText: "International per transaction" }),
  ).toContainText("9,999.01");
});

for (const [status, code, message] of [
  [409, "ACTIVE_LIMIT_REQUEST_EXISTS", "already has a pending request"],
  [422, "INVALID_CARD_LIMIT", "outside the bank’s current limit policy"],
]) {
  test(
    "a declined limit " +
      code +
      " preserves the current limit and creates no receipt",
    async ({ page, backend }) => {
      setup(backend);
      let posts = 0;
      backend.handlers.set(api + "/limit-requests", async (route) => {
        posts++;
        await collect(
          route,
          "POST",
          { limitType: "DOMESTIC_PER_TRANSACTION", requestedLimit: 60000.01 },
          true,
        );
        return reply(route, { code }, status);
      });
      await page.goto(detail);
      await click(page, "Show balances");
      await click(page, "Request change to Domestic per transaction");
      const input = page.getByLabel("Proposed limit (INR)");
      for (const invalid of ["1e3", "100.001"]) {
        await input.fill(invalid);
        await click(page, "Review");
        await expect(
          page.getByText("Enter an amount with up to two decimal places."),
        ).toBeVisible();
      }
      expect(posts).toBe(0);
      await input.fill("60000.01");
      await click(page, "Review");
      await click(page, "Confirm");
      await expect(page.getByRole("dialog").getByRole("alert")).toContainText(
        message,
      );
      await expect(
        page.getByText("Limit request submitted for manager review."),
      ).toHaveCount(0);
      expect(posts).toBe(1);
      await page
        .getByRole("dialog")
        .getByRole("button", { name: "Close", exact: true })
        .last()
        .click();
      await expect(
        page
          .getByRole("listitem")
          .filter({ hasText: "Domestic per transaction" }),
      ).toContainText("50,000.00");
    },
  );
}

test("a successful PIN change uses the same reviewed values after email verification", async ({
  page,
  backend,
}) => {
  setup(backend);
  let writes = 0;
  backend.handlers.set(api + "/pin", async (route) => {
    writes++;
    await collect(route, "PUT", {
      currentPin: "0123",
      newPin: "0042",
      ...(writes === 2 && { verificationChallengeId: proofId }),
    });
    return writes === 1 ? reply(route, challenge(), 202) : reply(route);
  });
  backend.handlers.set(
    api + "/pin-challenges/" + proofId + "/verify",
    async (route) => {
      await collect(route, "POST", { code: otpCode });
      return reply(route, verifiedProof());
    },
  );
  await page.goto(detail);
  await click(page, "Manage PIN");
  await click(page, "Change PIN");
  await page.getByLabel("Current debit-card PIN").fill("12X3");
  await page.getByLabel("New debit-card PIN").fill("0042");
  await page.getByLabel("Confirm new PIN").fill("0042");
  await click(page, "Review");
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText(
    "Enter 4–12 digits",
  );
  expect(writes).toBe(0);
  await page.getByLabel("Current debit-card PIN").fill("0123");
  await click(page, "Review");
  await click(page, "Confirm");
  await verifyCode(page);
  await expect(
    page.getByText("Email verified. Confirm to finish."),
  ).toBeVisible();
  expect(writes).toBe(1);
  await click(page, "Confirm");
  await expect(page.getByText("Debit-card PIN updated.")).toBeVisible();
  expect(writes).toBe(2);
});

test("an expired disclosure proof closes without sending the final request", async ({
  page,
  backend,
}) => {
  await page.clock.install();
  setup(backend, { capabilities: { cvvRevealAvailable: true } });
  const path = api + "/cvv-reveal";
  let starts = 0;
  let final = 0;
  backend.handlers.set(path, (route) => {
    if (route.request().postDataJSON().verificationChallengeId) {
      final++;
      return reply(route, { cvv: sampleCvv, displayDurationSeconds: 30 });
    }
    starts++;
    return reply(route, challenge(), 202);
  });
  backend.handlers.set(path + "/challenges/" + proofId + "/verify", (route) =>
    reply(route, verifiedProof()),
  );
  await page.goto(detail);
  await openReview(page, "Reveal CVV");
  await click(page, "Request email code");
  await verifyCode(page);
  await expect(page.getByRole("button", { name: "Show CVV" })).toBeVisible();
  await page.clock.fastForward(121000);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText(sampleCvv, { exact: true })).toHaveCount(0);
  await openReview(page, "Reveal CVV");
  await click(page, "Request email code");
  await expect(page.getByRole("button", { name: "Verify code" })).toBeVisible();
  expect(starts).toBe(2);
  expect(final).toBe(0);
});

test("discards a late disclosure across sign-out and a different verified customer", async ({
  page,
  context,
  backend,
}) => {
  setup(backend, { capabilities: { numberRevealAvailable: true } });
  authHandlers(backend);
  const second = {
    ...identity.CUSTOMER,
    userId: "66666666-6666-4666-8666-666666666666",
  };
  let current = identity.CUSTOMER;
  backend.handlers.set("/api/v1/auth/me", (route) =>
    route.fulfill({ json: current }),
  );
  backend.handlers.set("/api/v1/auth/verify-second-factor", (route) =>
    route.fulfill({
      json: {
        ...sessionToken(5),
        status: "AUTHENTICATED",
        user: { userId: second.userId, role: "CUSTOMER" },
      },
    }),
  );
  const entered = deferred();
  const release = deferred();
  const replied = deferred();
  const route = api + "/number-reveal";
  let finals = 0;
  backend.handlers.set(route, async (request) => {
    if (!request.request().postDataJSON().verificationChallengeId)
      return reply(request, challenge(), 202);
    finals++;
    entered.resolve();
    await release.promise;
    await reply(request, {
      cardNumber: sampleNumber,
      displayDurationSeconds: 30,
    }).catch(() => {});
    replied.resolve();
  });
  backend.handlers.set(
    route + "/challenges/" + proofId + "/verify",
    (request) => reply(request, verifiedProof()),
  );
  const other = await context.newPage();
  await other.goto("/customer/dashboard");
  await expect(
    other.getByRole("heading", { name: "Customer dashboard" }),
  ).toBeVisible();
  await page.bringToFront();
  await page.goto(detail);
  await openReview(page, "Reveal card number");
  await click(page, "Request email code");
  await verifyCode(page);
  await click(page, "Show card number");
  await entered.promise;
  await other.bringToFront();
  await openSignOut(other);
  await other
    .getByRole("dialog")
    .getByRole("button", { name: "Sign out" })
    .click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(
    page.getByRole("heading", { name: "Card ending in 0101" }),
  ).toHaveCount(0);
  await page.bringToFront();
  current = second;
  backend.handlers.set(cardRoot, (request) => reply(request, []));
  backend.handlers.set(accountsApiPath, (request) =>
    reply(request, accountPage([])),
  );
  backend.handlers.set(api, (request) =>
    reply(request, { code: "CARD_NOT_FOUND" }, 404),
  );
  await fillForm(page, { "User ID": syntheticId, Password: originalPassword });
  await page.getByLabel("Password", { exact: true }).press("Enter");
  await typeCode(page);
  await expect(
    page.getByRole("heading", { name: "Customer dashboard" }),
  ).toBeVisible();
  release.resolve();
  await replied.promise;
  await page.goto(detail);
  await expect(
    page.getByRole("heading", { name: "Card details unavailable" }),
  ).toBeVisible();
  await expect(page.getByText(sampleNumber, { exact: true })).toHaveCount(0);
  expect(finals).toBe(1);
});

test("a pending request with a mismatched card mask remains unavailable until refreshed", async ({
  page,
  backend,
}) => {
  setup(backend);
  let mask = "************0102";
  backend.handlers.set(pending, (route) =>
    reply(
      route,
      accountPage([
        {
          requestId: cardId(919),
          requestType: "DEBIT_CARD_LIMIT",
          status: "PENDING",
          createdAt: "2026-12-27T10:00:00Z",
          validTill: "2026-12-29T10:00:00Z",
          summary: "Debit card limit request",
          cancellationAllowed: false,
          direction: null,
          maskedHint: mask,
          navigation: { cardId: card, detailPath: api },
        },
      ]),
    ),
  );
  await page.goto(detail);
  await expect(
    page.getByRole("heading", { name: "Pending limit requests unavailable" }),
  ).toBeVisible();
  await expect(page.getByText("Awaiting manager review")).toHaveCount(0);
  await expect(
    page.getByText("No pending requests for this card."),
  ).toHaveCount(0);
  mask = "************0101";
  await click(page, "Refresh pending limit requests");
  await expect(page.getByText("Awaiting manager review")).toBeVisible();
});

test("a lost final PIN change stays unconfirmed and bank checks never resend the secret", async ({
  page,
  backend,
}) => {
  setup(backend);
  let writes = 0;
  backend.handlers.set(api + "/pin", async (route) => {
    writes++;
    await collect(route, "PUT", {
      currentPin: "0123",
      newPin: "0042",
      ...(writes === 2 && { verificationChallengeId: proofId }),
    });
    return writes === 1
      ? reply(route, challenge(), 202)
      : route.abort("failed");
  });
  backend.handlers.set(
    api + "/pin-challenges/" + proofId + "/verify",
    async (route) => {
      await collect(route, "POST", { code: otpCode });
      return reply(route, verifiedProof());
    },
  );
  await page.goto(detail);
  await click(page, "Manage PIN");
  await click(page, "Change PIN");
  await page.getByLabel("Current debit-card PIN").fill("0123");
  await page.getByLabel("New debit-card PIN").fill("0042");
  await page.getByLabel("Confirm new PIN").fill("0042");
  await click(page, "Review");
  await click(page, "Confirm");
  await verifyCode(page);
  await click(page, "Confirm");
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText(
    "Result not confirmed.",
  );
  await expect(page.getByLabel("New debit-card PIN")).toHaveCount(0);
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Close", exact: true })
    .last()
    .click();
  await click(page, "Check bank status");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Check bank status" })
    .click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText(
    "A masked card read cannot confirm a PIN update.",
  );
  await expect(
    page.getByRole("button", { name: "Retry same request" }),
  ).toHaveCount(0);
  expect(writes).toBe(2);
});

test("a malformed successful purchase stays unconfirmed and retains the original reviewed key", async ({
  page,
  backend,
}) => {
  setup(backend);
  const keys = [];
  backend.handlers.set(api + "/transactions", (route) =>
    reply(route, accountPage([purchaseItem()])),
  );
  backend.handlers.set(api + "/purchases", async (route) => {
    keys.push(
      await collect(
        route,
        "POST",
        {
          amount: 10.25,
          merchantName: "Sample Store",
          merchantCategory: "GENERAL",
          isInternational: false,
          onlinePurchase: false,
          pin: purchasePin,
        },
        true,
      ),
    );
    return reply(
      route,
      purchaseReceipt(1, keys.length === 1 ? { accountId: accountId(2) } : {}),
    );
  });
  await page.goto(detail);
  await reviewPurchase(page);
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText(
    "Result not confirmed.",
  );
  await expect(
    page.getByRole("heading", { name: "Purchase receipt" }),
  ).toHaveCount(0);
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Close", exact: true })
    .last()
    .click();
  await click(page, "Check bank status");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Check bank status" })
    .click();
  await page.getByLabel("Debit-card PIN").fill(purchasePin);
  await click(page, "Review");
  await click(page, "Retry same request");
  await expect(
    page.getByRole("heading", { name: "Purchase receipt" }),
  ).toBeVisible();
  expect(keys).toEqual([keys[0], keys[0]]);
});

test("checks a lost block on the owned card even when the linked account cannot be read", async ({
  page,
  backend,
}) => {
  const model = setup(backend);
  backend.handlers.set(accountsApiPath + "/" + accountId(1), (route) =>
    reply(route, { code: "ACCOUNT_NOT_FOUND" }, 404),
  );
  let writes = 0;
  backend.handlers.set(api + "/block", async (route) => {
    writes++;
    await collect(route, "POST", {
      reason: "CUSTOMER_REQUEST",
      ...(writes === 2 && { verificationChallengeId: proofId }),
    });
    if (writes === 1) return reply(route, challenge(), 202);
    model.cards = [debitCard(101, 1, "BLOCKED")];
    return route.abort("failed");
  });
  backend.handlers.set(
    api + "/servicing-challenges/block/" + proofId + "/verify",
    async (route) => {
      await collect(route, "POST", { code: otpCode });
      return reply(route, verifiedProof());
    },
  );
  await page.goto(detail);
  await expect(
    page.getByText("Linked account information is unavailable."),
  ).toBeVisible();
  await click(page, "Block card temporarily");
  await page.getByLabel("Reason").selectOption("CUSTOMER_REQUEST");
  await click(page, "Review");
  await click(page, "Confirm");
  await verifyCode(page);
  await click(page, "Confirm");
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText(
    "Result not confirmed.",
  );
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Close", exact: true })
    .last()
    .click();
  await click(page, "Check bank status");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Check bank status" })
    .click();
  await click(page, "Acknowledge unconfirmed result");
  await expect(page.getByText("Blocked", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Report lost or stolen" }),
  ).toBeEnabled();
  expect(writes).toBe(2);
});
