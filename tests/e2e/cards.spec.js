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
  expect(request.postDataJSON()).toEqual(body);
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

async function reviewPurchase(page) {
  await click(page, "Simulate purchase");
  await page.getByLabel("Amount (INR)").fill("10.25");
  await page.getByLabel("Merchant name").fill("Sample Store");
  await page.getByLabel("Merchant category").fill("GENERAL");
  await page.getByLabel("Region").selectOption("domestic");
  await page.getByLabel("Purchase type").selectOption("in-person");
  await page.getByLabel("Debit-card PIN").fill(purchasePin);
  await click(page, "Review");
  await click(page, "Confirm");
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

test("safe anonymous card detail returns after the customer signs in", async ({
  page,
  backend,
}) => {
  setup(backend, { anonymous: true });
  authHandlers(backend, "CUSTOMER");
  backend.handlers.set("/api/v1/auth/refresh", (route) =>
    route.fulfill({ status: 401, json: { code: "INVALID_REFRESH_TOKEN" } }),
  );
  await page.goto(detail);
  await expect(page).toHaveURL(/\/login$/);
  expect(
    backend.calls.filter(({ path }) => path.startsWith(cardRoot)),
  ).toHaveLength(0);
  await fillForm(page, { "User ID": syntheticId, Password: originalPassword });
  await page.getByLabel("Password", { exact: true }).press("Enter");
  await typeCode(page);
  await expect(page).toHaveURL(new RegExp(detail + "$"));
  await expect(
    page.getByRole("heading", { name: "Card ending in 0101" }),
  ).toBeVisible();
});

test("reports suspected fraud and then lost on a suspended account with separate verification", async ({
  page,
  backend,
}) => {
  const model = setup(backend, {
    account: accountDetail(1, { status: "SUSPENDED" }),
  });
  const reasons = ["SUSPECTED_FRAUD", "LOST"];
  let operations = 0;
  backend.handlers.set(api + "/block", async (route) => {
    const payload = route.request().postDataJSON();
    const reason = reasons[operations];
    if (!payload.verificationChallengeId) {
      await collect(route, "POST", { reason });
      return reply(route, challenge(), 202);
    }
    await collect(route, "POST", { reason, verificationChallengeId: proofId });
    operations++;
    model.cards = [
      debitCard(101, 1, reason === "LOST" ? "PERMANENTLY_UNUSABLE" : "BLOCKED"),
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
  await expect(page.getByRole("button", { name: "Unblock card" })).toHaveCount(
    0,
  );
  await expect(
    page.getByRole("link", { name: "View transactions" }),
  ).toBeVisible();
  expect(operations).toBe(2);
});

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
