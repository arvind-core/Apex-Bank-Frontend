import { expect } from "@playwright/test";
import { test, verified, accessibility } from "./bank-fixture";
import {
  cardRoot,
  debitCard,
  challenge,
  verifiedProof,
  proofId,
  otpCode,
  purchasePin,
  sampleNumber,
  sampleCvv,
  cardId,
} from "../card-data";
import {
  accountsApiPath,
  accountDetail,
  accountId,
  accountPage,
  openingBranches,
  branchesApiPath,
} from "../customer-data";
import {
  route,
  api,
  card,
  owner,
  application,
  cycle,
  limit,
  creditView,
  statement,
  limitView,
  applicationView,
  purchase,
  purchaseResult,
  payment,
  paymentResult,
  reward,
  redemption,
  settlement,
  settlementResult,
  pageOf,
  time,
} from "../credit-data";
test.use({ trace: "off", screenshot: "off", video: "off" });
const root = "/api/v1" + api;
const applications = "/api/v1/credit-card-applications";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const button = (page, name) => page.getByRole("button", { name, exact: true });
const click = (page, name) => button(page, name).click();
const fill = (page, name, value) =>
  page.getByLabel(name, { exact: true }).fill(value);
const dialog = (page) => page.getByRole("dialog");
const reply = (request, json, status = 200, headers = {}) =>
  request.fulfill({
    status,
    json,
    headers: {
      "cache-control": "no-store",
      date: new Date().toUTCString(),
      ...headers,
    },
  });
async function write(request, body, method = "POST", keyed = false) {
  const sent = request.request();
  const headers = await sent.allHeaders();
  expect(sent.method()).toBe(method);
  expect(new URL(sent.url()).search).toBe("");
  expect(headers.authorization).toMatch(/^Bearer test-bearer-/);
  expect(headers.origin).toBe("http://127.0.0.1:4173");
  expect(headers.cookie).toBeUndefined();
  if (body === undefined) expect(sent.postData()).toBeNull();
  else {
    expect(headers["content-type"]).toBe("application/json");
    const actual = sent.postDataJSON();
    expect(Object.keys(actual).sort()).toEqual(Object.keys(body).sort());
    for (const [key, value] of Object.entries(body)) {
      if (
        [
          "pin",
          "currentPin",
          "newPin",
          "code",
          "verificationChallengeId",
        ].includes(key)
      )
        expect(actual[key] === value).toBe(true);
      else expect(actual[key]).toEqual(value);
    }
  }
  if (keyed) expect(headers["idempotency-key"]).toMatch(uuid);
  else expect(headers["idempotency-key"]).toBeUndefined();
  return headers["idempotency-key"];
}
function setup(backend, changes = {}) {
  verified(backend, "CUSTOMER");
  const bank = {
    card: creditView(changes),
    cycles: [statement()],
    account: accountDetail(1, { balance: 1000 }),
    rewards: reward,
    applications: [],
    limits: [],
    payments: [],
    transactions: [],
    history: [],
  };
  backend.handlers.set("/api/v1/customers/me", (r) =>
    reply(r, { customerId: owner, profilePhoto: { available: false } }),
  );
  backend.handlers.set(cardRoot, (r) => reply(r, [debitCard()]));
  backend.handlers.set("/api/v1/credit-cards", (r) => reply(r, [bank.card]));
  backend.handlers.set(root, (r) => reply(r, bank.card));
  backend.handlers.set(accountsApiPath, (r) =>
    reply(r, accountPage([bank.account])),
  );
  backend.handlers.set(accountsApiPath + "/" + accountId(1), (r) =>
    reply(r, bank.account),
  );
  backend.handlers.set(branchesApiPath, (r) =>
    reply(r, { items: openingBranches }),
  );
  backend.handlers.set(root + "/rewards", (r) => reply(r, bank.rewards));
  backend.handlers.set(root + "/automatic-payment-account", (r) =>
    reply(r, { accountId: bank.card.automaticPaymentAccountId }),
  );
  for (const [path, field] of [
    [applications, "applications"],
    [root + "/billing-cycles", "cycles"],
    [root + "/transactions", "transactions"],
    [root + "/payments", "payments"],
    [root + "/limit-requests", "limits"],
    [root + "/rewards/history", "history"],
  ]) {
    backend.handlers.set(path, (r) => {
      const req = r.request();
      if (req.method() !== "GET") return bank[path](r);
      const params = new URL(req.url()).searchParams;
      const size = Number(params.get("pageSize")),
        page = Number(params.get("page"));
      expect([20, 100]).toContain(size);
      expect(req.headers().authorization).toMatch(/^Bearer test-bearer-/);
      return reply(
        r,
        pageOf(
          bank[field].slice(page * size, (page + 1) * size),
          page,
          size,
          bank[field].length,
        ),
      );
    });
  }
  for (const [path, field] of [
    [applications + "/" + application, "applications"],
    [root + "/billing-cycles/" + cycle, "cycles"],
    [root + "/limit-requests/" + limit, "limits"],
  ])
    backend.handlers.set(path, (r) => reply(r, bank[field][0]));
  return bank;
}
function otp(backend, path, action) {
  const url =
    root +
    "/" +
    (action ? "challenges/" + action : path + "/challenges") +
    "/" +
    proofId +
    "/verify";
  backend.handlers.set(url, async (r) => {
    await write(r, { code: otpCode });
    return reply(r, verifiedProof());
  });
}
async function verify(page) {
  await fill(page, "Email verification code", otpCode);
  await click(page, "Verify code");
  await expect(dialog(page)).toContainText("Email verified");
}
async function open(page, name) {
  await click(page, name);
  await click(dialog(page), "Review");
}
async function purchaseReview(page, international = false) {
  await click(page, "Simulate purchase");
  await fill(page, "Amount (INR)", "10.25");
  await fill(page, "Merchant name", purchase.merchantName);
  await fill(page, "Merchant category", purchase.merchantCategory);
  if (international)
    await page.getByLabel("International purchase", { exact: true }).check();
  await click(page, "Review");
}
const wirePurchase = { ...purchase, amount: 10.25, pin: purchasePin };
const wireResult = {
  ...purchaseResult,
  amount: 10.25,
  outstandingAmount: 110.25,
  availableCredit: 889.75,
};
async function pinConfirm(page, label = "Confirm") {
  await fill(page, "Credit card PIN", purchasePin);
  await click(dialog(page), label);
}
test("overview separates card types, supports deep links and rejects malformed routes", async ({
  page,
  backend,
}) => {
  setup(backend);
  await page.goto("/customer/cards");
  await expect(
    page.getByText("Debit card ending in 0101", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("link", { name: "View credit card ending in 0101" })
    .click();
  await expect(page).toHaveURL(route);
  await expect(button(page, "Simulate purchase")).toBeVisible();
  await accessibility(page);
  await page.getByRole("link", { name: "Billing cycles", exact: true }).click();
  await page.getByRole("link", { name: "View billing cycle" }).click();
  await expect(page).toHaveURL(route + "/billing-cycles/" + cycle);
  await page.reload();
  await expect(page.getByText("Minimum due", { exact: true })).toBeVisible();
  await accessibility(page);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  const count = backend.calls.filter((c) => c.path.startsWith(root)).length;
  await page.goto(route.toUpperCase());
  await expect(
    page.getByText("Card unavailable", { exact: true }),
  ).toBeVisible();
  expect(backend.calls.filter((c) => c.path.startsWith(root))).toHaveLength(
    count,
  );
});
test("application sends only a branch and checks the returned Location", async ({
  page,
  backend,
}) => {
  const bank = setup(backend);
  bank[applications] = async (r) => {
    await write(r, { branchId: bank.account.branch.branchId }, "POST", true);
    bank.applications = [applicationView()];
    return reply(r, bank.applications[0], 201, {
      location: applications + "/" + application,
    });
  };
  await page.goto("/customer/cards/applications");
  await click(page, "Apply for credit card");
  await click(dialog(page), "Select");
  await expect(dialog(page)).toContainText("Sample Central Branch");
  await click(dialog(page), "Confirm");
  await expect(page.getByText("Application submitted")).toBeVisible();
  await page.getByRole("link", { name: "View application" }).first().click();
  await expect(page).toHaveURL("/customer/cards/applications/" + application);
  await expect(page.getByText("Awaiting review")).toBeVisible();
  await page.reload();
  await expect(page.getByText("Awaiting review")).toBeVisible();
  expect(
    backend.calls.some(
      ({ method, path }) =>
        method === "GET" && path === applications + "/" + application,
    ),
  ).toBe(true);
});
test("activation and email-protected servicing require explicit confirmation", async ({
  page,
  backend,
}) => {
  const bank = setup(backend, { status: "ISSUED" });
  backend.handlers.set(root + "/activate", async (r) => {
    await write(r, {});
    bank.card.status = "ACTIVE";
    return reply(r, bank.card);
  });
  await page.goto(route);
  await open(page, "Activate card");
  await click(dialog(page), "Confirm");
  await expect(page.getByText("Card activated")).toBeVisible();
  for (const [path, action, label, payload, method, changes] of [
    ["pin", "SET_PIN", "Set PIN", { newPin: purchasePin }, "PUT", {}],
    [
      "pin",
      "CHANGE_PIN",
      "Change PIN",
      { newPin: purchasePin, currentPin: "0345" },
      "PUT",
      {},
    ],
    [
      "controls",
      "CONTROLS",
      "Edit usage controls",
      { onlineEnabled: false },
      "PATCH",
      { onlineEnabled: false },
    ],
    ["block", "BLOCK", "Block card", {}, "POST", { status: "BLOCKED" }],
    ["unblock", "UNBLOCK", "Unblock card", {}, "POST", { status: "ACTIVE" }],
  ]) {
    otp(backend, path, action);
    let sent = 0;
    backend.handlers.set(root + "/" + path, async (r) => {
      sent++;
      await write(
        r,
        { ...payload, ...(sent === 2 && { verificationChallengeId: proofId }) },
        method,
      );
      if (sent === 1) return reply(r, challenge(), 202);
      bank.card = { ...bank.card, ...changes };
      return reply(r, bank.card);
    });
    await click(page, label);
    if (path === "controls")
      await dialog(page).getByLabel("Online purchases").uncheck();
    await click(dialog(page), "Review");
    for (let stage = 0; stage < 2; stage++) {
      if (path === "pin") {
        if (payload.currentPin)
          await fill(page, "Current credit card PIN", payload.currentPin);
        await fill(page, "New credit card PIN", purchasePin);
        await fill(page, "Confirm new PIN", purchasePin);
      }
      await click(dialog(page), "Confirm");
      if (!stage) {
        await verify(page);
        expect(sent).toBe(1);
      }
    }
    await expect(dialog(page)).toHaveCount(0);
    expect(sent).toBe(2);
  }
});
for (const field of ["number-reveal", "cvv-reveal"]) {
  test(
    "independent " +
      field +
      " requires proof, hides on navigation and never persists",
    async ({ page, backend }) => {
      const number = field === "number-reveal";
      const title = number ? "card number" : "CVV";
      const value = number ? sampleNumber : sampleCvv;
      setup(backend, {
        numberRevealAvailable: number,
        cvvRevealAvailable: !number,
      });
      otp(backend, field);
      let attempt;
      backend.handlers.set(root + "/" + field, async (r) => {
        if (!attempt) {
          attempt = r.request().postDataJSON().requestId;
          expect(attempt).toMatch(uuid);
          await write(r, { requestId: attempt });
          return reply(r, challenge(), 202);
        }
        await write(r, {
          requestId: attempt,
          verificationChallengeId: proofId,
        });
        return reply(r, {
          [number ? "cardNumber" : "cvv"]: value,
          displayDurationSeconds: 30,
        });
      });
      await page.goto(route);
      await open(page, "Reveal " + title);
      await expect(
        button(page, "Reveal " + (number ? "CVV" : "card number")),
      ).toHaveCount(0);
      await click(page, "Request email code");
      await verify(page);
      await click(page, "Show " + title);
      await expect(page.locator(".card-credential")).toHaveText(value);
      expect(
        await page.evaluate(
          (secret) =>
            ![
              location.href,
              JSON.stringify(localStorage),
              JSON.stringify(sessionStorage),
              JSON.stringify(history.state),
            ].some((v) => v.includes(secret)),
          value,
        ),
      ).toBe(true);
      if (number) await click(page, "Hide " + title);
      else
        await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
      await expect(page.locator(".card-credential")).toHaveCount(0);
    },
  );
}
for (const decline of [true, false]) {
  test(
    "lost purchase response preserves the key and " +
      (decline ? "releases a confirmed decline" : "accepts a retained receipt"),
    async ({ page, backend }) => {
      const bank = setup(backend);
      const keys = [];
      bank[root + "/purchases"] = async (r) => {
        keys.push(await write(r, wirePurchase, "POST", true));
        if (keys.length === 1) return r.abort();
        if (decline && keys.length === 2)
          return reply(r, { code: "INSUFFICIENT_AVAILABLE_CREDIT" }, 422);
        return reply(r, wireResult);
      };
      backend.handlers.set(root + "/purchases", (r) =>
        bank[root + "/purchases"](r),
      );
      await page.goto(route);
      await purchaseReview(page);
      await pinConfirm(page);
      await expect(page.getByText(/Result not confirmed/)).toBeVisible();
      await expect(button(page, "Simulate purchase")).toBeDisabled();
      await click(page, "Check bank status");
      await click(dialog(page), "Check bank status");
      await pinConfirm(page, "Retry same request");
      if (decline) {
        await expect(dialog(page)).toContainText("Purchase declined");
        await dialog(page).getByText("Close", { exact: true }).click();
        await purchaseReview(page);
        await pinConfirm(page);
        await expect.poll(() => keys.length).toBe(3);
        expect(keys[2]).not.toBe(keys[0]);
      }
      await expect(page.getByText("Purchase confirmed")).toBeVisible();
      expect(keys[0]).toBe(keys[1]);
    },
  );
}
test("mandatory limit verification and pending request retain the effective limit", async ({
  page,
  backend,
}) => {
  const bank = setup(backend);
  otp(backend, "limit-requests", "LIMIT");
  let key;
  bank[root + "/limit-requests"] = async (r) => {
    const sent = await write(
      r,
      {
        requestedLimit: 1500,
        ...(key && { verificationChallengeId: proofId }),
      },
      "POST",
      true,
    );
    if (!key) {
      key = sent;
      return reply(r, challenge(), 202);
    }
    expect(sent).toBe(key);
    bank.limits = [limitView()];
    return reply(r, { creditLimit: 1000, request: bank.limits[0] }, 201);
  };
  await page.goto(route);
  await click(page, "Request limit change");
  await fill(page, "Proposed limit (INR)", "1500");
  await click(page, "Review");
  await click(dialog(page), "Confirm");
  await verify(page);
  await click(dialog(page), "Confirm");
  await page.getByRole("link", { name: "View request" }).click();
  await expect(page).toHaveURL(route + "/limit-requests/" + limit);
  await expect(page.getByText("Pending", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Back to Limit requests" }).click();
  await expect(page).toHaveURL(route + "/limit-requests");
  await expect(page.getByText("1 records", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("article").getByText("Pending", { exact: true }),
  ).toBeVisible();
  expect(
    backend.calls.some(
      ({ method, path }) =>
        method === "GET" && path === root + "/limit-requests",
    ),
  ).toBe(true);
});
for (const status of ["BLOCKED", "EXPIRED"]) {
  test(
    status +
      " card accepts billed payments after elapsed suspension and preserves the original key",
    async ({ page, backend }) => {
      const bank = setup(backend, { status });
      bank.account = {
        ...bank.account,
        status: "SUSPENDED",
        suspendedUntil: "2020-01-01T00:00:00.000001Z",
      };
      otp(backend, "payments", "REPAYMENT");
      let key;
      bank[root + "/payments"] = async (r) => {
        const sent = await write(
          r,
          { ...payment, ...(key && { verificationChallengeId: proofId }) },
          "POST",
          true,
        );
        if (!key) {
          key = sent;
          bank.account = accountDetail(1, { balance: 1000 });
          return reply(r, challenge(), 202);
        }
        expect(sent).toBe(key);
        bank.card = creditView({
          status,
          outstandingAmount: 80,
          availableCredit: 920,
        });
        bank.cycles = [
          statement({ status: "PARTIAL", paidAmount: 20, remainingAmount: 80 }),
        ];
        return reply(r, paymentResult);
      };
      await page.goto(route);
      await click(page, "Pay bill");
      await click(page, "Check eligibility");
      await fill(page, "Amount (INR)", "20");
      await click(page, "Review");
      await expect(dialog(page)).toContainText("Remaining billed");
      await click(dialog(page), "Confirm");
      await verify(page);
      await click(dialog(page), "Confirm");
      await expect(page.getByText("Payment confirmed")).toBeVisible();
      await expect(
        page.getByRole("link", { name: "Billing cycle 1" }),
      ).toBeVisible();
    },
  );
}
test("renewed suspension invalidates payment proof before a debit", async ({
  page,
  backend,
}) => {
  const bank = setup(backend);
  otp(backend, "payments", "REPAYMENT");
  let count = 0;
  bank[root + "/payments"] = async (r) => {
    count++;
    await write(r, payment, "POST", true);
    return reply(r, challenge(), 202);
  };
  await page.goto(route);
  await click(page, "Pay bill");
  await click(page, "Select");
  await fill(page, "Amount (INR)", "20");
  await click(page, "Review");
  await click(dialog(page), "Confirm");
  await verify(page);
  bank.account = {
    ...bank.account,
    status: "SUSPENDED",
    suspendedUntil: "2038-01-01T00:00:00Z",
  };
  await click(dialog(page), "Confirm");
  await expect(dialog(page)).toContainText("changed or are unavailable");
  expect(count).toBe(1);
});
test("set and remove an automatic payment account with explicit null", async ({
  page,
  backend,
}) => {
  const bank = setup(backend);
  otp(backend, "automatic-payment-account", "AUTOPAY");
  let verifiedStage = false;
  backend.handlers.set(root + "/automatic-payment-account", async (r) => {
    if (r.request().method() === "GET")
      return reply(r, { accountId: bank.card.automaticPaymentAccountId });
    const accountId = bank.card.automaticPaymentAccountId
      ? null
      : bank.account.accountId;
    await write(
      r,
      { accountId, ...(verifiedStage && { verificationChallengeId: proofId }) },
      "PUT",
    );
    verifiedStage = !verifiedStage;
    if (verifiedStage) return reply(r, challenge(), 202);
    bank.card.automaticPaymentAccountId = accountId;
    return reply(r, { accountId });
  });
  await page.goto(route);
  await click(page, "Set account");
  await click(page, "Select");
  await click(dialog(page), "Confirm");
  await verify(page);
  await click(dialog(page), "Confirm");
  await open(page, "Remove account");
  await click(dialog(page), "Confirm");
  await verify(page);
  await click(dialog(page), "Confirm");
  await expect(
    page.getByText("Automatic payment account removed"),
  ).toBeVisible();
});
test("redeem points, settle full credit and close with history retained", async ({
  page,
  backend,
}) => {
  const bank = setup(backend, {
    status: "BLOCKED",
    outstandingAmount: 0,
    availableCredit: 1000,
  });
  bank.cycles = [
    statement({ status: "PAID", paidAmount: 100, remainingAmount: 0 }),
  ];
  backend.handlers.set(root + "/rewards/redemptions", async (r) => {
    await write(r, { points: 20 }, "POST", true);
    bank.rewards = { availablePoints: 0, availableValue: 0 };
    bank.card = { ...bank.card, creditBalance: 5, availableCredit: 1005 };
    return reply(r, { ...redemption, debtReduction: 0, creditBalance: 5 });
  });
  otp(backend, "credit-balance-settlements", "CREDIT_SETTLEMENT");
  let key;
  backend.handlers.set(root + "/credit-balance-settlements", async (r) => {
    const sent = await write(
      r,
      { ...settlement, ...(key && { verificationChallengeId: proofId }) },
      "POST",
      true,
    );
    if (!key) {
      key = sent;
      return reply(r, challenge(), 202);
    }
    expect(key).toBe(sent);
    bank.card = { ...bank.card, creditBalance: 0, availableCredit: 1000 };
    return reply(r, settlementResult);
  });
  backend.handlers.set(root + "/closure", async (r) => {
    await write(r, undefined);
    bank.card.status = "CLOSED";
    return reply(r, { cardId: card, status: "CLOSED" });
  });
  await page.goto(route);
  await page.getByRole("link", { name: "Reward history" }).click();
  await expect(page).toHaveURL(route + "/rewards");
  await click(page, "Redeem rewards");
  await fill(page, "Points", "20");
  await click(page, "Review");
  await click(dialog(page), "Confirm");
  await expect(page.getByText("Rewards redeemed")).toBeVisible();
  await page.getByRole("link", { name: "Back to credit card" }).click();
  await click(page, "Settle credit balance");
  await click(page, "Select");
  await click(dialog(page), "Confirm");
  await verify(page);
  await click(dialog(page), "Confirm");
  await expect(page.getByText("Credit balance settled")).toBeVisible();
  await open(page, "Close credit card");
  await click(page, "Close permanently");
  await expect(page.getByText("Credit card closed")).toBeVisible();
  await expect(button(page, "Close credit card")).toHaveCount(0);
  await page.getByRole("link", { name: "Payment history" }).click();
  await expect(page.getByText("No records found.")).toBeVisible();
});
test("purchase and payment histories display failed rows and reward history supports filters", async ({
  page,
  backend,
}) => {
  const bank = setup(backend, { status: "CLOSED" });
  const item = { ...wireResult };
  for (const key of [
    "cardId",
    "availableCredit",
    "outstandingAmount",
    "paymentMethod",
  ])
    delete item[key];
  bank.transactions = [
    { ...item, status: "FAILED", failureCode: "INSUFFICIENT_AVAILABLE_CREDIT" },
  ];
  bank.payments = [
    {
      ...payment,
      transactionReference: paymentResult.transactionReference,
      status: "FAILED",
      transactionAt: time,
      failureCode: "INSUFFICIENT_FUNDS",
      paymentMethod: "CREDIT_CARD_MANUAL_PAYMENT",
    },
  ];
  bank.history = [
    {
      rewardId: cardId(121),
      eventType: "EARN",
      points: 20,
      value: 5,
      inrPerPoint: 0.25,
      earningRate: 0.1,
      purchaseTransactionId: cardId(122),
      expiresAt: "2038-01-01T00:00:00Z",
      createdAt: time,
    },
  ];
  for (const [path, expected] of [
    ["transactions", "Insufficient available credit"],
    ["payments", "Insufficient funds"],
    ["rewards", "20 points"],
  ]) {
    await page.goto(route + "/" + path);
    await page.locator("summary").click();
    await expect(page.getByText(expected, { exact: true })).toBeVisible();
    await fill(page, "From (IST)", "2025-05-05");
    await click(page, "Apply filters");
    await expect
      .poll(() =>
        backend.calls.some(
          (c) =>
            c.path ===
              root + "/" + (path === "rewards" ? "rewards/history" : path) &&
            c.search.includes("from=2025-05-05"),
        ),
      )
      .toBe(true);
  }
});
test("expires a revealed credential after thirty seconds and honors resend timing", async ({
  page,
  backend,
}) => {
  await page.clock.install();
  setup(backend, { numberRevealAvailable: true });
  let requestId;
  const issued = challenge(Date.now(), 10000);
  backend.handlers.set(root + "/number-reveal", async (r) => {
    const body = r.request().postDataJSON();
    if (!requestId) {
      requestId = body.requestId;
      await write(r, { requestId });
      return reply(r, issued, 202);
    }
    if (!body.verificationChallengeId) {
      await write(r, { requestId });
      return reply(r, verifiedProof());
    }
    await write(r, { requestId, verificationChallengeId: proofId });
    return reply(r, { cardNumber: sampleNumber, displayDurationSeconds: 30 });
  });
  await page.goto(route);
  await open(page, "Reveal card number");
  await click(page, "Request email code");
  await expect(button(page, "Request another code")).toBeDisabled();
  await page.clock.fastForward(11000);
  await click(page, "Request another code");
  await click(page, "Show card number");
  await expect(page.locator(".card-credential")).toHaveText(sampleNumber);
  await page.clock.fastForward(31000);
  await expect(page.locator(".card-credential")).toHaveCount(0);
});
test("OTP expires before final confirmation without posting a control change", async ({
  page,
  backend,
}) => {
  await page.clock.install();
  setup(backend);
  otp(backend, "controls", "CONTROLS");
  let sent = 0;
  backend.handlers.set(root + "/controls", async (r) => {
    sent++;
    await write(r, { internationalEnabled: false }, "PATCH");
    return reply(r, challenge(), 202);
  });
  await page.goto(route);
  await click(page, "Edit usage controls");
  await page.getByLabel("International purchases", { exact: true }).uncheck();
  await click(page, "Review");
  await click(dialog(page), "Confirm");
  await verify(page);
  await page.clock.fastForward(121000);
  await expect(dialog(page)).toHaveCount(0);
  expect(sent).toBe(1);
});
test("lost final disclosure cannot be replayed and a new attempt gets its own ID", async ({
  page,
  backend,
}) => {
  setup(backend, { cvvRevealAvailable: true });
  otp(backend, "cvv-reveal");
  const ids = [];
  backend.handlers.set(root + "/cvv-reveal", async (r) => {
    const body = r.request().postDataJSON();
    if (!body.verificationChallengeId) {
      ids.push(body.requestId);
      await write(r, { requestId: body.requestId });
      return reply(r, challenge(), 202);
    }
    await write(r, { requestId: ids[0], verificationChallengeId: proofId });
    return r.abort();
  });
  await page.goto(route);
  await open(page, "Reveal CVV");
  await click(page, "Request email code");
  await verify(page);
  await click(page, "Show CVV");
  await expect(dialog(page)).toContainText("Disclosure could not be confirmed");
  await dialog(page).getByText("Close", { exact: true }).click();
  await open(page, "Reveal CVV");
  await click(page, "Request email code");
  await expect(page.getByLabel("Email verification code")).toBeVisible();
  expect(ids).toHaveLength(2);
  expect(ids[0]).not.toBe(ids[1]);
});
test("overpayment is rejected before sending and failed payments stay out of receipts", async ({
  page,
  backend,
}) => {
  const bank = setup(backend);
  let sent = 0;
  bank[root + "/payments"] = async (r) => {
    sent++;
    await write(r, payment, "POST", true);
    return reply(r, { code: "INSUFFICIENT_FUNDS" }, 409);
  };
  await page.goto(route);
  await click(page, "Pay bill");
  await click(page, "Select");
  await fill(page, "Amount (INR)", "100.01");
  await click(page, "Review");
  await expect(dialog(page)).toContainText("remaining billed amount");
  expect(sent).toBe(0);
  await fill(page, "Amount (INR)", "20");
  await click(page, "Review");
  await click(dialog(page), "Confirm");
  await expect(dialog(page)).toContainText("No debit was made");
  expect(sent).toBe(1);
  await expect(page.getByText("Payment confirmed")).toHaveCount(0);
});
test("shows the last genuine receipt when a card refresh fails", async ({
  page,
  backend,
}) => {
  setup(backend);
  backend.handlers.set(root + "/purchases", async (r) => {
    await write(r, wirePurchase, "POST", true);
    backend.handlers.set(root, (request) =>
      reply(request, { code: "SERVICE_UNAVAILABLE" }, 503),
    );
    return reply(r, wireResult);
  });
  await page.goto(route);
  await purchaseReview(page);
  await pinConfirm(page);
  await expect(page.getByText("Purchase confirmed")).toBeVisible();
  await expect(page.getByText("Information unavailable")).toBeVisible();
  await expect(
    page.getByText(wireResult.transactionReference, { exact: false }),
  ).toBeVisible();
});
test("account picker reaches a later page and rejects changed branch eligibility", async ({
  page,
  backend,
}) => {
  const bank = setup(backend);
  backend.handlers.set(accountsApiPath, (r) => {
    const index = Number(new URL(r.request().url()).searchParams.get("page"));
    return reply(
      r,
      accountPage(
        index
          ? [bank.account]
          : Array.from({ length: 20 }, (_, i) =>
              accountDetail(i + 2, { status: "CLOSED" }),
            ),
        index,
        21,
      ),
    );
  });
  await page.goto("/customer/cards/applications");
  await click(page, "Apply for credit card");
  await click(page, "Load more accounts");
  await click(dialog(page), "Select");
  await expect(dialog(page)).toContainText("Sample Central Branch");
  bank.account = { ...bank.account, branch: openingBranches[1] };
  await click(dialog(page), "Confirm");
  await expect(dialog(page)).toContainText("changed or are unavailable");
  expect(
    backend.calls.filter((c) => c.method === "POST" && c.path === applications),
  ).toHaveLength(0);
});
test("credit list failure leaves debit cards available and can be retried", async ({
  page,
  backend,
}) => {
  setup(backend);
  let failed = true;
  backend.handlers.set("/api/v1/credit-cards", (r) =>
    failed
      ? reply(r, { code: "SERVICE_UNAVAILABLE" }, 503)
      : reply(r, [creditView()]),
  );
  await page.goto("/customer/cards");
  await expect(
    page.getByText("Debit card ending in 0101", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Information unavailable")).toBeVisible();
  failed = false;
  await click(page, "Try again");
  await expect(
    page.getByText("Credit card ending in 0101", { exact: true }),
  ).toBeVisible();
  await accessibility(page);
});
const internationalResult = {
  ...wireResult,
  isInternational: true,
  feeAmount: 1.03,
  outstandingAmount: 111.28,
  availableCredit: 888.72,
};
function rawReply(r, data) {
  return r.fulfill({
    status: 200,
    body: JSON.stringify(data),
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      date: new Date().toUTCString(),
    },
  });
}
async function retryPurchase(page) {
  await click(page, "Check bank status");
  await click(dialog(page), "Check bank status");
  await pinConfirm(page, "Retry same request");
}
for (const lost of [false, true]) {
  test(
    "raw exponent receipt " +
      (lost ? "after explicit recovery" : "on first response"),
    async ({ page, backend }) => {
      const bank = setup(backend);
      const keys = [];
      let postings = 0;

      const snapshot = {
        ...internationalResult,
        appliedFeeRate: JSON.rawJSON("1E+1"),
      };
      backend.handlers.set(root + "/purchases", async (r) => {
        keys.push(
          await write(
            r,
            { ...wirePurchase, isInternational: true },
            "POST",
            true,
          ),
        );
        if (keys.at(-1) !== keys[0]) {
          postings++;
          bank.card = creditView({
            outstandingAmount: 122.56,
            availableCredit: 877.44,
          });
          return rawReply(r, {
            ...snapshot,
            transactionReference: "FT-" + cardId(406),
            outstandingAmount: 122.56,
            availableCredit: 877.44,
          });
        }
        if (keys.length === 1) {
          postings++;
          bank.card = creditView({
            outstandingAmount: 111.28,
            availableCredit: 888.72,
          });
          if (lost) return r.abort();
        }
        return rawReply(r, snapshot);
      });
      await page.goto(route);
      await purchaseReview(page, true);
      await expect(
        dialog(page).getByLabel("Credit card PIN", { exact: true }),
      ).toBeVisible();
      await accessibility(page);
      await fill(page, "Credit card PIN", purchasePin);
      await button(dialog(page), "Confirm").press("Enter");
      if (lost) {
        await expect(page.getByText(/Result not confirmed/)).toBeVisible();
        await expect(button(page, "Block card")).toBeDisabled();
        expect(keys).toHaveLength(1);
        await retryPurchase(page);
      }
      await expect(page.getByText("Purchase confirmed")).toBeVisible();
      await expect(button(page, "Block card")).toBeEnabled();
      await expect(
        page.getByText("Sample Store · GENERAL · 10% fee"),
      ).toBeVisible();
      await expect(
        page.getByText(internationalResult.transactionReference, {
          exact: false,
        }),
      ).toBeVisible();
      await click(page, "Show balances");
      for (const amount of ["1.03", "10.25", "111.28", "888.72"])
        await expect(
          page.getByRole("region", { name: "Last confirmed action" }),
        ).toContainText(amount);
      expect(keys).toEqual(lost ? [keys[0], keys[0]] : [keys[0]]);
      expect(postings).toBe(1);
      if (lost) {
        await purchaseReview(page, true);
        await pinConfirm(page);
        await expect(
          page.getByText("FT-" + cardId(406), { exact: false }),
        ).toBeVisible();
        expect(keys).toHaveLength(3);
        expect(keys[2]).not.toBe(keys[0]);
        expect(postings).toBe(2);
      }
    },
  );
}
test("invalid exponent stays unresolved without automatic replay or replacing the prior receipt", async ({
  page,
  backend,
}) => {
  setup(backend);
  const keys = [];
  backend.handlers.set(root + "/purchases", async (r) => {
    const international = keys.length > 0;
    keys.push(
      await write(
        r,
        { ...wirePurchase, isInternational: international },
        "POST",
        true,
      ),
    );
    if (!international) return reply(r, wireResult);
    return rawReply(r, {
      ...internationalResult,
      transactionReference: "FT-" + cardId(406),
      appliedFeeRate: JSON.rawJSON("1.00000000000000000001e1"),
    });
  });
  await page.goto(route);
  await purchaseReview(page);
  await pinConfirm(page);
  await expect(page.getByText("Purchase confirmed")).toBeVisible();
  await purchaseReview(page, true);
  await pinConfirm(page);
  await expect(page.getByText(/Result not confirmed/)).toBeVisible();
  await expect(button(page, "Block card")).toBeDisabled();
  await expect(
    page.getByText(wireResult.transactionReference, { exact: false }),
  ).toBeVisible();
  await expect(
    page.getByText("FT-" + cardId(406), { exact: false }),
  ).toHaveCount(0);
  expect(keys).toHaveLength(2);
  await retryPurchase(page);
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByText(/Result not confirmed/)).toBeVisible();
  expect(keys).toEqual([keys[0], keys[1], keys[1]]);
  expect(keys[0]).not.toBe(keys[1]);
});
test("raw exponent purchase history and reward values stay exact on refresh", async ({
  page,
  backend,
}) => {
  setup(backend);
  const entry = {
    ...internationalResult,
    appliedFeeRate: JSON.rawJSON("1E+1"),
    feeAmount: JSON.rawJSON("103e-2"),
    failureCode: null,
  };
  for (const key of [
    "cardId",
    "availableCredit",
    "outstandingAmount",
    "paymentMethod",
  ])
    delete entry[key];
  const declined = {
    ...entry,
    status: "FAILED",
    transactionReference: "FT-" + cardId(404),
    feeAmount: 0,
    failureCode: "INSUFFICIENT_AVAILABLE_CREDIT",
  };
  backend.handlers.set(root + "/transactions", (r) =>
    rawReply(r, pageOf([entry, declined])),
  );
  backend.handlers.set(root + "/rewards", (r) =>
    rawReply(r, {
      availablePoints: JSON.rawJSON("2e1"),
      availableValue: JSON.rawJSON("5E+0"),
    }),
  );
  backend.handlers.set(root + "/rewards/history", (r) =>
    rawReply(
      r,
      pageOf([
        {
          rewardId: cardId(121),
          eventType: "EARN",
          points: 20,
          value: JSON.rawJSON("500e-2"),
          inrPerPoint: JSON.rawJSON("25e-2"),
          earningRate: JSON.rawJSON("1E+1"),
          purchaseTransactionId: cardId(122),
          expiresAt: "2038-01-01T00:00:00Z",
          createdAt: time,
        },
      ]),
    ),
  );
  await page.goto(route);
  await page.getByRole("link", { name: "Purchase history" }).click();
  await expect(page).toHaveURL(route + "/transactions");
  await expect(
    page.getByRole("heading", { name: "Purchases", exact: true }),
  ).toBeVisible();
  await click(page, "Show balances");
  await page.locator("summary").first().click();
  await expect(page.getByRole("article").first()).toContainText("10%");
  await expect(page.getByRole("article").first()).toContainText("1.03");
  await page.locator("summary").last().click();
  await expect(page.getByRole("article").last()).toContainText(
    "Insufficient available credit",
  );
  await expect(page.getByRole("article").last()).toContainText("10%");
  await click(page, "Refresh records");
  await expect(page.getByRole("article").first()).toContainText("1.03");
  await page.goto(route + "/rewards");
  await click(page, "Show balances");
  const balance = page.locator("dl").filter({ hasText: "Available points" });
  await expect(balance).toContainText("20");
  await expect(balance).toContainText("₹5.00");
  await page.locator("summary").click();
  await expect(page.getByRole("article")).toContainText("0.25");
  await expect(page.getByRole("article")).toContainText("Earning rate");
  await expect(page.getByText("10", { exact: true })).toBeVisible();
  await accessibility(page);
});
