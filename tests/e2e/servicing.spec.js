import { expect } from "@playwright/test";
import { test, verified, accessibility, theme, origin } from "./bank-fixture";
import {
  accountDetail,
  accountId,
  accountPage,
  accountRow,
  accountsApiPath,
  dashboardApiPath,
  emptyDashboard,
} from "../customer-data";
import { challenge, verifiedProof, otpCode, proofId } from "../card-data";
import { loanId, product, page as productPage } from "../loan-data";
import {
  issued,
  installment,
  closurePrice,
  dateHeader,
  dayDue,
  advanceDay,
  servicingPage,
  servicingRoute,
  servicingRoot,
  sourceId,
  reference,
  payment,
} from "../servicing-data";

test.use({ trace: "off", screenshot: "off", video: "off" });
const prefix = "/api/v1";
const path = prefix + servicingRoot;
const route = "/customer/loans/portfolio";
const source = accountDetail(2, { balance: 1600, accountType: "CURRENT" });
const button = (page, name) => page.getByRole("button", { name, exact: true });
const link = (page, name) => page.getByRole("link", { name, exact: true });
const dialog = (page) => page.getByRole("dialog");
const nextProofId = accountId(832);
const cases = {
  mandate: [
    "Change automatic EMI account",
    "emi-payment-account",
    "Confirm account change",
    { accountId: sourceId },
  ],
  due: [
    "Pay due EMI",
    "emi-payments",
    "Confirm EMI payment",
    { sourceAccountId: sourceId, paymentMode: "DUE" },
  ],
  advance: [
    "Advance EMIs",
    "emi-payments",
    "Confirm advance payment",
    { sourceAccountId: sourceId, paymentMode: "ADVANCE", numberOfEmis: 3 },
  ],
  closure: [
    "Get closure quote",
    "early-closure",
    "Confirm full closure",
    { sourceAccountId: sourceId, asOf: dayDue, servicingVersion: 0 },
  ],
};
function bankFixture(backend, kind = "due") {
  verified(backend, "CUSTOMER");
  const bank = {
    date: kind === "advance" ? advanceDay : dayDue,
    version: 0,
    paid: 0,
    closed: false,
    mandate: accountId(1),
    payments: [],
    finals: [],
    challenges: 0,
    verifies: 0,
    effects: 0,
    challengeId: proofId,
    closedQuoteReads: 0,
    source,
    outlet: "drop",
    readCode: null,
    replacement: false,
  };
  const reply = (r, json, status = 200, extra = {}) =>
    r.fulfill({
      json,
      status,
      headers: {
        date: dateHeader(bank.date),
        "cache-control": "no-store",
        ...extra,
      },
    });
  const model = () => issued(bank.date, bank.paid, bank.closed, bank.mandate);
  const row = (i) =>
    installment(
      i,
      bank.date,
      i <= bank.paid || bank.closed
        ? {
            status:
              i <= bank.paid ? "PAID" : i === 1 ? "EARLY_SETTLED" : "WAIVED",
            paidAt: dayDue + "T08:05:00Z",
          }
        : undefined,
    );
  const slice = (r, rows) => {
    const params = new URL(r.request().url()).searchParams;
    const page = Number(params.get("page"));
    const size = Number(params.get("pageSize"));
    return servicingPage(
      rows.slice(page * size, (page + 1) * size),
      page,
      size,
      rows.length > (page + 1) * size,
    );
  };
  const read = (url, respond) =>
    backend.handlers.set(url, (r) => {
      expect(r.request().method()).toBe("GET");
      expect(r.request().headers().authorization).toMatch(
        /^Bearer test-bearer-/,
      );
      expect(r.request().headers()["idempotency-key"]).toBeUndefined();
      return respond(r);
    });
  read(prefix + "/loans", (r) => {
    const params = new URL(r.request().url()).searchParams;
    const status = params.get("status");
    const loan = model().loan;
    const content = status && status !== loan.status ? [] : [loan];
    return reply(r, slice(r, content));
  });
  read(prefix + "/loan-applications", (r) => reply(r, productPage([])));
  read(prefix + "/loan-products", (r) =>
    reply(r, productPage([{ ...product, active: false }])),
  );
  read(path, (r) =>
    bank.readCode
      ? reply(r, { code: bank.readCode }, 404)
      : r.fulfill({
          status: 200,
          headers: {
            "content-type": "application/json",
            "cache-control": "no-store",
            date: dateHeader(bank.date),
          },
          body: JSON.stringify(model()).replace(
            '"overdueFee":10',
            '"overdueFee":1e1',
          ),
        }),
  );
  read(path + "/early-closure-quote", (r) => {
    if (bank.closed) {
      bank.closedQuoteReads++;
      return reply(r, { code: "LOAN_ALREADY_CLOSED" }, 409);
    }
    return reply(r, {
      ...closurePrice(bank.date, bank.paid),
      loanId,
      servicingVersion: bank.version,
    });
  });
  read(path + "/emis", (r) => {
    const filters = new URL(r.request().url()).searchParams;
    const status = filters.get("status");
    const entries = Array.from({ length: 12 }, (_, i) => row(i + 1)).filter(
      (row) =>
        (!status || row.status === status) &&
        (!filters.has("dueFrom") || row.dueDate >= filters.get("dueFrom")) &&
        (!filters.has("dueTo") || row.dueDate <= filters.get("dueTo")),
    );
    return reply(r, slice(r, entries));
  });
  for (let i = 1; i <= 12; i++)
    read(path + "/emis/" + row(i).emiId, (r) => reply(r, row(i)));
  read(path + "/payments", (r) => reply(r, slice(r, bank.payments)));
  read(accountsApiPath, (r) => {
    const params = new URL(r.request().url()).searchParams;
    const many = Array.from({ length: 20 }, (_, i) =>
      accountRow(i + 20, { status: "CLOSED" }),
    );
    return reply(
      r,
      +params.get("page")
        ? accountPage([bank.source], 1, 21)
        : accountPage(many, 0, 21),
    );
  });
  read(accountsApiPath + "/" + sourceId, (r) => reply(r, bank.source));

  const [, suffix, , initial] = cases[kind];
  const endpoint = path + "/" + suffix;
  const remember = (r, expected, method) => {
    expect(r.request().method()).toBe(method);
    const headers = r.request().headers();
    expect(headers.authorization).toMatch(/^Bearer test-bearer-/);
    expect(headers.origin).toBe(origin);
    expect(headers["content-type"]).toBe("application/json");
    const key = headers["idempotency-key"];
    expect(key).toMatch(/^[a-f\d-]{36}$/);
    expect(new URL(r.request().url()).search).toBe("");
    expect(r.request().postDataJSON()).toEqual(expected);
    return key;
  };
  for (const [operation, endpointPath, body, response, status] of [
    [
      "challenges",
      endpoint + "/challenges",
      initial,
      () => ({
        ...challenge(Date.now(), 60_000),
        challengeId: bank.challengeId,
      }),
      202,
    ],
    [
      "verifies",
      endpoint + "/challenges/" + proofId + "/verify",
      { ...initial, code: otpCode },
      () => verifiedProof(),
      200,
    ],
    [
      "verifies",
      endpoint + "/challenges/" + nextProofId + "/verify",
      { ...initial, code: otpCode },
      () => ({ ...verifiedProof(), challengeId: nextProofId }),
      200,
    ],
  ]) {
    backend.privatePaths.add(endpointPath);
    backend.handlers.set(endpointPath, (r) => {
      const key = remember(r, body, "POST");
      if (operation === "challenges") bank.challengeKey = key;
      else {
        expect(key).toBe(bank.challengeKey);
        expect(endpointPath).toBe(
          endpoint + "/challenges/" + bank.challengeId + "/verify",
        );
      }
      bank[operation]++;
      return reply(r, response(), status);
    });
  }
  backend.privatePaths.add(endpoint);
  backend.handlers.set(endpoint, (r) => {
    const sentProof = r.request().postDataJSON().verificationChallengeId;
    const key = remember(
      r,
      sentProof
        ? { ...initial, verificationChallengeId: bank.challengeId }
        : initial,
      kind === "mandate" ? "PUT" : "POST",
    );
    expect(key).toBe(bank.challengeKey);
    bank.finals.push({ key, proof: Boolean(sentProof) });
    if (bank.retained) return reply(r, bank.retained);
    if (!sentProof)
      return reply(r, { code: "STRONG_AUTHENTICATION_REQUIRED" }, 403);
    if (bank.outlet === "uncommitted") return r.abort("failed");
    if (bank.outlet === "date-conflict") {
      bank.date = "2024-03-01";
      return reply(r, { code: "CONCURRENT_LOAN_OPERATION" }, 409);
    }
    const current = model();
    if (kind === "mandate") {
      bank.mandate = sourceId;
      bank.retained = {
        loanId,
        accountId: sourceId,
        servicingVersion: ++bank.version,
      };
    } else if (kind === "closure") {
      bank.retained = {
        loanId,
        paymentReference: reference,
        status: "SUCCESS",
        totalPaid: current.summary.earlyClosure.amount,
        closedAt: dayDue + "T08:05:00Z",
        settlement: {
          ...current.summary.earlyClosure,
          loanId,
          servicingVersion: bank.version,
        },
      };
      bank.version++;
      bank.closed = true;
    } else {
      const count = kind === "due" ? 1 : 3;
      bank.retained = {
        loanId,
        paymentReference: reference,
        status: "SUCCESS",
        paidEmis: Array.from(
          { length: count },
          (_, i) => row(bank.paid + i + 1).emiId,
        ),
        totalPaid: count * 100,
        loanOutstandingPrincipal:
          current.loan.outstandingPrincipal - count * 100,
      };
      bank.paid += count;
      bank.version++;
    }
    bank.effects++;
    if (bank.outlet === "drop") return r.abort("failed");
    return reply(r, bank.retained);
  });
  return bank;
}
async function begin(page, kind) {
  await page.goto(servicingRoute);
  await button(page, cases[kind][0]).click();
  await dialog(page)
    .getByRole("button", { name: "Load more accounts" })
    .click();
  await dialog(page)
    .getByLabel(
      kind === "mandate" ? "New automatic EMI account" : "Source account",
    )
    .selectOption(sourceId);
  if (kind === "advance")
    await dialog(page).getByLabel("Number of future installments").fill("3");
  await button(page, "Review request").click();
  await expect(button(page, "Send email code")).toBeFocused();
}
async function verify(page) {
  await button(page, "Send email code").click();
  await dialog(page).getByLabel("Email verification code").fill(otpCode);
  await button(page, "Verify code").click();
  await expect(dialog(page).getByText(/Email verified/)).toBeVisible();
}
async function layout(page) {
  await accessibility(page);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
}

test("portfolio, schedule and payment history respect routes, privacy and accessibility", async ({
  page,
  backend,
}) => {
  const bank = bankFixture(backend);
  bank.payments = [
    payment({
      status: "FAILED",
      installments: [],
      failureReason: "INSUFFICIENT_FUNDS",
    }),
  ];
  backend.handlers.set(dashboardApiPath, (r) =>
    r.fulfill({ json: emptyDashboard() }),
  );
  await page.goto("/customer/loans");
  await link(page, "My loans").click();
  await expect(page).toHaveURL(route);
  await expect(link(page, "View loan details")).toBeVisible();
  await expect(page.getByText("₹1,200.00", { exact: true })).toHaveCount(0);
  await layout(page);
  await button(page, "Show balances").click();
  await expect(
    page.getByText("₹1,200.00", { exact: true }).first(),
  ).toBeVisible();
  await page.getByLabel("Status", { exact: true }).selectOption("CLOSED");
  await button(page, "Apply filters").click();
  await expect(page.getByText("No results match these filters")).toBeVisible();
  expect(
    backend.calls.some(
      ({ path, search }) =>
        path === prefix + "/loans" &&
        new URLSearchParams(search).get("status") === "CLOSED",
    ),
  ).toBe(true);
  await button(page, "Reset filters").click();
  await link(page, "View loan details").click();
  await link(page, "EMI schedule").click();
  await link(page, "View installment 2").click();
  await expect(
    page.getByRole("heading", { name: "Installment 2", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Scheduled final retry", { exact: true }),
  ).toBeVisible();
  await expect(button(page, "Pay due EMI")).toHaveCount(0);
  await page.reload();
  await link(page, "Payment history").click();
  await expect(
    page.getByText("Automatic EMI debit", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Attempted amount", { exact: true }),
  ).toBeVisible();
  await expect(link(page, reference)).toHaveAttribute(
    "href",
    "/customer/history/transactions/" + reference,
  );
  await layout(page);
  await theme(page, "light");
  await layout(page);
  const reads = backend.calls.filter((call) =>
    call.path.startsWith(path),
  ).length;
  await page.goto(servicingRoute + "/emis/" + encodeURIComponent("x/y"));
  await expect(page.getByText("Loan page unavailable")).toBeVisible();
  expect(
    backend.calls.filter((call) => call.path.startsWith(path)),
  ).toHaveLength(reads);
});

for (const kind of Object.keys(cases))
  test(`${kind} lost response recovers unchanged after navigation`, async ({
    page,
    backend,
  }) => {
    const bank = bankFixture(backend, kind);
    await begin(page, kind);
    await verify(page);
    expect(bank.finals).toHaveLength(0);
    await button(page, cases[kind][2]).click();
    await expect(
      dialog(page).getByText(/original result is unconfirmed/i),
    ).toBeVisible();
    expect(bank.effects).toBe(1);
    await button(page, "Done").click();
    await link(page, "EMI schedule").click();
    await link(page, "Loan details").click();
    await button(page, "Check or recover operation").click();
    await button(page, "Check bank status").click();
    await button(page, "Recover original response").click();
    await expect(
      dialog(page).getByRole("heading", { name: "Bank response" }),
    ).toBeVisible();
    expect(bank.challenges).toBe(1);
    expect(bank.verifies).toBe(1);
    expect(bank.effects).toBe(1);
    expect(bank.finals).toEqual([
      { key: bank.challengeKey, proof: true },
      { key: bank.challengeKey, proof: false },
    ]);
    if (kind === "closure") {
      expect(bank.closedQuoteReads).toBe(0);
      await button(page, "Done").click();
      await expect(button(page, "Pay due EMI")).toHaveCount(0);
    }
  });

for (const [kind, change] of [
  [
    "mandate",
    (bank) => {
      bank.source = {
        ...bank.source,
        branch: { ...bank.source.branch, branchId: accountId(222) },
      };
    },
  ],
  [
    "due",
    (bank) => {
      bank.paid = 1;
      bank.version++;
    },
  ],
  [
    "advance",
    (bank) => {
      bank.date = dayDue;
    },
  ],
  [
    "closure",
    (bank) => {
      bank.version++;
    },
  ],
])
  test(`${kind} blocks final after reviewed evidence changes`, async ({
    page,
    backend,
  }) => {
    const bank = bankFixture(backend, kind);
    await begin(page, kind);
    await verify(page);
    change(bank);
    await button(page, cases[kind][2]).click();
    await expect(dialog(page).getByRole("alert")).toBeVisible();
    expect(bank.finals).toHaveLength(0);
  });

test("a live proof can deliberately retry the same original response", async ({
  page,
  backend,
}) => {
  const bank = bankFixture(backend);
  await begin(page, "due");
  await verify(page);
  await button(page, "Confirm EMI payment").click();
  await button(page, "Check bank status").click();
  await button(page, "Retry original request").click();
  await expect(
    dialog(page).getByText("EMI payment confirmed", { exact: false }),
  ).toBeVisible();
  expect(bank.effects).toBe(1);
  expect(bank.finals.map((value) => value.proof)).toEqual([true, true]);
});

test("missing original result can be reverified under the same key after unchanged review", async ({
  page,
  backend,
}) => {
  const bank = bankFixture(backend);
  bank.outlet = "uncommitted";
  await begin(page, "due");
  await verify(page);
  await button(page, "Confirm EMI payment").click();
  await button(page, "Check bank status").click();
  await button(page, "Recover original response").click();
  await button(page, "Review original request").click();
  bank.outlet = "pass";
  await verify(page);
  await button(page, "Confirm EMI payment").click();
  await expect(
    dialog(page).getByText("EMI payment confirmed", { exact: false }),
  ).toBeVisible();
  expect(bank.effects).toBe(1);
  expect(new Set(bank.finals.map((value) => value.key)).size).toBe(1);
  expect(bank.finals.map((value) => value.proof)).toEqual([true, false, true]);
});

test("the dashboard links owned loan and installment identities", async ({
  page,
  backend,
}) => {
  bankFixture(backend);
  const emiId = installment(1).emiId;
  const loanDue = {
    product: "LOAN",
    productId: loanId,
    obligationId: emiId,
    dueDate: dayDue,
    amount: 100,
    overdue: false,
    detailPath: path + "/emis/" + emiId,
  };
  backend.handlers.set(dashboardApiPath, (r) =>
    r.fulfill({
      json: emptyDashboard({
        asOf: dayDue + "T08:00:00Z",
        nearestDues: [
          loanDue,
          { ...loanDue, obligationId: accountId(990), detailPath: null },
        ],
        activeLoans: [
          {
            loanId,
            outstandingPrincipal: 1200,
            due: { overdueAmount: 0, nonOverdueAmount: 100 },
            nextInstallment: loanDue,
          },
        ],
      }),
    }),
  );
  await page.goto("/customer/dashboard");
  await expect(link(page, "View loan")).toHaveAttribute("href", servicingRoute);
  await expect(link(page, "Loan instalment").first()).toHaveAttribute(
    "href",
    servicingRoute + "/emis/" + emiId,
  );
  await expect(link(page, "Loan instalment").last()).toHaveAttribute(
    "href",
    route,
  );
  await link(page, "View loan").click();
  await expect(
    page.getByRole("heading", { name: "Loan details" }),
  ).toBeVisible();
});

test("expired dialog verification can recover the original response without sending proof", async ({
  page,
  backend,
}) => {
  const bank = bankFixture(backend);
  await page.clock.install();
  await begin(page, "due");
  await verify(page);
  await button(page, "Confirm EMI payment").click();
  await expect(
    dialog(page).getByText(/original result is unconfirmed/i),
  ).toBeVisible();
  await page.clock.fastForward(121_000);
  await button(page, "Check bank status").click();
  await expect(button(page, "Retry original request")).toHaveCount(0);
  await button(page, "Recover original response").click();
  await expect(
    dialog(page).getByRole("heading", { name: "Bank response" }),
  ).toBeVisible();
  expect(bank.effects).toBe(1);
  expect(bank.finals.map((value) => value.proof)).toEqual([true, false]);
});

test("recovery stops at the original retention deadline", async ({
  page,
  backend,
}) => {
  const bank = bankFixture(backend);
  await page.clock.install();
  await begin(page, "due");
  await verify(page);
  await button(page, "Confirm EMI payment").click();
  await expect(
    dialog(page).getByText(/original result is unconfirmed/i),
  ).toBeVisible();
  await page.clock.fastForward(24 * 60 * 60 * 1000);
  await expect(
    dialog(page).getByText(/same-key recovery window has ended/),
  ).toBeVisible();
  await expect(button(page, "Check bank status")).toHaveCount(0);
  expect(bank.finals).toHaveLength(1);
});

test("a first-final date conflict requires fresh review and a new verification", async ({
  page,
  backend,
}) => {
  const bank = bankFixture(backend);
  bank.outlet = "date-conflict";
  await begin(page, "due");
  await verify(page);
  const originalKey = bank.challengeKey;
  await button(page, "Confirm EMI payment").click();
  const alert = dialog(page).getByRole("alert");
  await expect(alert).toHaveText(
    /bank business date changed.*Refresh.*review again/,
  );
  await expect(alert).toBeFocused();
  await expect(
    dialog(page).getByText(/original result is unconfirmed/i),
  ).toHaveCount(0);
  await expect(button(page, "Confirm EMI payment")).toHaveCount(0);
  await expect(button(page, "Send email code")).toHaveCount(0);
  await expect(page.getByText("Latest bank response")).toHaveCount(0);
  await expect(
    page.locator("dd").filter({ hasText: / · Overdue/ }),
  ).toBeVisible();
  expect(bank.finals).toEqual([{ key: originalKey, proof: true }]);
  expect([bank.effects, bank.paid, bank.challenges, bank.verifies]).toEqual([
    0, 0, 1, 1,
  ]);

  await dialog(page)
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  await expect(button(page, "Check or recover operation")).toHaveCount(0);
  await button(page, "Pay due EMI").click();
  await button(page, "Load more accounts").click();
  await dialog(page).getByLabel("Source account").selectOption(sourceId);
  await button(page, "Review request").click();
  await expect(button(page, "Send email code")).toBeFocused();
  await expect(button(page, "Confirm EMI payment")).toHaveCount(0);
  expect(bank.challenges).toBe(1);
  bank.challengeId = nextProofId;
  await verify(page);
  expect(bank.challengeKey).not.toBe(originalKey);
  expect(bank.finals).toEqual([{ key: originalKey, proof: true }]);
  expect([bank.effects, bank.paid, bank.challenges, bank.verifies]).toEqual([
    0, 0, 2, 2,
  ]);
});
