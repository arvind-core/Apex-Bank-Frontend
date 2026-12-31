import { expect } from "@playwright/test";
import {
  test,
  verified,
  accessibility,
  theme,
  deferred,
  origin,
  authHandlers,
  fillForm,
  syntheticId,
  originalPassword,
  typeCode,
  refresh,
  closuresApiPath,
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
import { challenge, verifiedProof, otpCode, proofId } from "../card-data";
import {
  productId,
  applicationId,
  offerId,
  loanId,
  branchId,
  product,
  pending,
  mandate,
  offer,
  answered,
  preview,
  page as envelope,
  createdAt,
} from "../loan-data";

test.use({ trace: "off", screenshot: "off", video: "off" });
const products = "/api/v1/loan-products",
  applications = "/api/v1/loan-applications";
const productApi = products + "/" + productId,
  detail = applications + "/" + applicationId;
const route = "/customer/loans",
  productRoute = route + "/products/" + productId,
  detailRoute = route + "/applications/" + applicationId;
const acceptance = detail + "/offer-acceptance",
  change = detail + "/disbursement-account";
const bankDay = "Wed, 31 Jan 2024 00:00:00 GMT";
const reply = (r, json, status = 200, headers = {}) =>
  r.fulfill({
    json,
    status,
    headers: { "cache-control": "no-store", date: bankDay, ...headers },
  });
const button = (page, name) => page.getByRole("button", { name, exact: true });
const click = (page, name) => button(page, name).click();
const link = (page, name) => page.getByRole("link", { name, exact: true });
const field = (page, name) => page.getByLabel(name, { exact: true });
const dialog = (page) => page.getByRole("dialog");
const request = {
  loanProductId: productId,
  branchId,
  requestedAmount: 1200,
  requestedTenureMonths: 12,
  previewedProductVersion: 1,
};
const consent = { automaticEmiConsent: true };
const acceptanceBody = { offerId, accountId: accountId(1), ...consent };
function setup(backend, application = pending) {
  verified(backend, "CUSTOMER");
  const bank = {
    application,
    product,
    account: accountDetail(1, {
      branch: { ...accountRow(1).branch, branchId },
    }),
    writes: [],
    date: bankDay,
  };
  const read = (path, get) =>
    backend.handlers.set(path, (r) => {
      expect(r.request().method()).toBe("GET");
      expect(r.request().headers().authorization).toMatch(
        /^Bearer test-bearer-/,
      );
      expect(r.request().headers()["idempotency-key"]).toBeUndefined();
      return reply(r, get(), 200, { date: bank.date });
    });
  read(products, () => envelope([bank.product]));
  read(productApi, () => bank.product);
  read(applications, () =>
    envelope(bank.application ? [bank.application] : []),
  );
  read(detail, () => bank.application);
  read(accountsApiPath, () =>
    accountPage([bank.account, accountRow(2, { branch: bank.account.branch })]),
  );
  read(accountsApiPath + "/" + accountId(1), () => bank.account);
  read(accountsApiPath + "/" + accountId(2), () =>
    accountDetail(2, { branch: bank.account.branch }),
  );
  backend.handlers.set(productApi + "/emi-preview", (r) => {
    expect(r.request().method()).toBe("POST");
    expect(r.request().headers()["idempotency-key"]).toBeUndefined();
    expect(r.request().postDataJSON()).toEqual({
      amount: 1200,
      tenureMonths: 12,
    });
    return reply(r, preview);
  });
  return bank;
}
function command(backend, bank, path, body, response, method = "POST", lookup) {
  const read = backend.handlers.get(path);
  backend.privatePaths.add(path);
  backend.handlers.set(path, async (r) => {
    const sent = r.request();
    if (sent.method() === "GET" && read) return read(r);
    expect(sent.method()).toBe(method);
    expect(new URL(sent.url()).search).toBe("");
    const headers = await sent.allHeaders();
    expect(headers.authorization).toMatch(/^Bearer test-bearer-/);
    expect(headers.cookie).toBeUndefined();
    expect(headers.origin).toBe(origin);
    const keys = (await sent.headersArray()).filter(
      (h) => h.name.toLowerCase() === "idempotency-key",
    );
    expect(keys).toHaveLength(1);
    expect(keys[0].value).toMatch(/^[0-9a-f-]{36}$/);
    if (body) {
      expect(headers["content-type"]).toBe("application/json");
      const expected =
        lookup && bank.writes.some((w) => w.path === path) ? lookup : body;
      expect(sent.postDataJSON()).toEqual(expected);
      if (expected.requestedAmount)
        expect(sent.postData()).toContain('"requestedAmount":1200');
    } else expect(sent.postData()).toBeNull();
    bank.writes.push({ key: keys[0].value, path });
    return response(r);
  });
}
function proof(backend, bank, start, body, id = proofId) {
  command(backend, bank, start, body, (r) =>
    reply(r, { ...challenge(Date.now(), 60000), challengeId: id }, 202),
  );
  command(
    backend,
    bank,
    start + "/" + id + "/verify",
    { ...body, code: otpCode },
    (r) => reply(r, { ...verifiedProof(), challengeId: id }),
  );
}
async function verify(page) {
  await click(page, "Send code");
  await expect(button(page, "Resend code")).toBeDisabled();
  await field(page, "Email verification code").fill(otpCode);
  await click(page, "Verify code");
  await expect(dialog(page).getByText(/Email verified/)).toBeVisible();
}
async function quote(page) {
  await page.goto(productRoute);
  await field(page, "Amount (₹)").fill("1200.00");
  await field(page, "Tenure (months)").fill("12");
  await click(page, "Preview EMI");
  await field(page, "Review branch").selectOption(branchId);
}
async function accept(page) {
  await page.goto(detailRoute);
  await click(page, "Check account for acceptance");
  await page.getByRole("checkbox").check();
  await click(page, "Review acceptance");
  await verify(page);
}
async function layout(page) {
  await accessibility(page);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
}

test("catalog navigation, filters, history and responsive layout", async ({
  page,
  backend,
}) => {
  const bank = setup(backend);
  bank.product = { ...product, description: "Long".repeat(240) };
  await page.goto(route);
  await expect(link(page, "View application")).toBeVisible();
  await layout(page);
  await field(page, "From (IST)").fill("2024-01-31");
  await field(page, "To (IST)").fill("2024-01-31");
  await field(page, "Status").selectOption("PENDING_REVIEW");
  await field(page, "Order").selectOption("validTill,asc");
  await field(page, "Product").selectOption(productId);
  await click(page, "Apply filters");
  await expect
    .poll(() => backend.calls.filter((c) => c.path === applications).length)
    .toBe(2);
  expect(
    Object.fromEntries(
      new URLSearchParams(
        backend.calls.filter((c) => c.path === applications).at(-1).search,
      ),
    ),
  ).toEqual({
    page: "0",
    pageSize: "20",
    createdFrom: "2024-01-30T18:30:00.000Z",
    createdTo: "2024-01-31T18:30:00.000Z",
    status: "PENDING_REVIEW",
    sort: "validTill,asc",
    loanProductId: productId,
  });
  await click(page, "Reset filters");
  await link(page, "Browse products").click();
  await expect(link(page, "View product")).toBeVisible();
  await layout(page);
  await link(page, "View product").click();
  await expect(page).toHaveURL(productRoute);
  await theme(page, "Light");
  await layout(page);
  await page.goBack();
  await expect(page).toHaveURL(route + "/products");
  await page.reload();
  await expect(link(page, "View product")).toBeVisible();
});

test("application without destination, dropped creation and same-key replay", async ({
  page,
  backend,
}) => {
  const bank = setup(backend, null);
  let sent = false;
  command(backend, bank, applications, request, (r) => {
    bank.application = pending;
    if (!sent) {
      sent = true;
      return r.abort();
    }
    return reply(r, pending, 201, { location: detail });
  });
  await quote(page);
  await field(page, "Disbursement account").selectOption("later");
  await click(page, "Review application");
  await layout(page);
  await page.keyboard.press("Escape");
  await expect(button(page, "Review application")).toBeFocused();
  expect(bank.writes).toHaveLength(0);
  await click(page, "Review application");
  await click(page, "Submit application");
  await expect(dialog(page).getByText(/Result not confirmed/)).toBeVisible();
  await dialog(page).getByRole("button", { name: "Check bank status" }).click();
  await click(page, "Retry original request");
  await expect(dialog(page).getByText("Pending review")).toBeVisible();
  expect(bank.writes).toHaveLength(2);
  expect(bank.writes[0].key).toBe(bank.writes[1].key);
  await dialog(page)
    .getByRole("link", { name: "View current application" })
    .click();
  await expect(page).toHaveURL(detailRoute);
});

test("verified submission needs consent, separate proof and confirmation", async ({
  page,
  backend,
}) => {
  const bank = setup(backend, null);
  const body = { ...request, disbursementAccountId: accountId(1), ...consent };
  proof(backend, bank, applications + "/disbursement-account-challenges", body);
  command(
    backend,
    bank,
    applications,
    { ...body, verificationChallengeId: proofId },
    (r) => reply(r, { ...pending, ...mandate }, 201, { location: detail }),
  );
  await quote(page);
  await field(page, "Disbursement account").selectOption(accountId(1));
  await expect(button(page, "Review application")).toBeDisabled();
  await page.getByRole("checkbox").check();
  await click(page, "Review application");
  await verify(page);
  expect(bank.writes).toHaveLength(2);
  await click(page, "Submit application");
  await expect(dialog(page).getByText("Pending review")).toBeVisible();
  expect(new Set(bank.writes.map((w) => w.key)).size).toBe(1);
  expect(
    await page.evaluate(() =>
      JSON.stringify([localStorage, sessionStorage, location.href]),
    ),
  ).not.toContain(proofId);
});

test("dismissed cancellation and an empty confirmed cancellation", async ({
  page,
  backend,
}) => {
  const bank = setup(backend);
  command(backend, bank, detail + "/cancellation", undefined, (r) => {
    bank.application = {
      ...pending,
      status: "CANCELLED",
      cancellationAllowed: false,
    };
    return reply(r, bank.application);
  });
  await page.goto(detailRoute);
  await click(page, "Cancel application");
  await page.keyboard.press("Escape");
  await expect(button(page, "Cancel application")).toBeFocused();
  expect(bank.writes).toHaveLength(0);
  await click(page, "Cancel application");
  await click(page, "Confirm cancellation");
  await expect(dialog(page).getByText("Cancelled")).toBeVisible();
  await click(page, "Close review");
  await expect(button(page, "Cancel application")).toHaveCount(0);
  expect(bank.writes).toHaveLength(1);
});

test("decline works independently of account lookup", async ({
  page,
  backend,
}) => {
  const bank = setup(backend, offer);
  backend.handlers.set(accountsApiPath, (r) => reply(r, {}, 503));
  command(backend, bank, acceptance, { offerId, decision: "DECLINE" }, (r) => {
    bank.application = answered("DECLINED");
    return reply(r, bank.application);
  });
  await page.goto(detailRoute);
  await click(page, "Decline offer");
  await dialog(page).getByRole("button", { name: "Decline offer" }).click();
  await expect(dialog(page).getByText("Declined")).toBeVisible();
  expect(bank.writes).toHaveLength(1);
});

for (const state of ["DISBURSED", "ACCEPTED_AWAITING_FUNDS"]) {
  test(
    "accepts a revised offer and shows " + state,
    async ({ page, backend }) => {
      const bank = setup(backend, offer);
      proof(backend, bank, acceptance + "/challenges", acceptanceBody);
      command(
        backend,
        bank,
        acceptance,
        {
          ...acceptanceBody,
          decision: "ACCEPT",
          verificationChallengeId: proofId,
        },
        (r) => {
          bank.application = answered(state);
          return reply(r, bank.application);
        },
      );
      await accept(page);
      await click(page, "Accept offer");
      await expect(
        dialog(page).getByText(
          state === "DISBURSED" ? new RegExp(loanId) : /Funds have yet/,
        ),
      ).toBeVisible();
      await click(page, "Close review");
      await expect(button(page, "Review acceptance")).toHaveCount(0);
      if (state === "ACCEPTED_AWAITING_FUNDS") {
        bank.application = answered("DISBURSED");
        await click(page, "Refresh application");
        await expect(page.getByText(loanId, { exact: true })).toBeVisible();
      }
      expect(bank.writes).toHaveLength(3);
      expect(new Set(bank.writes.map((w) => w.key)).size).toBe(1);
    },
  );
}

test("lost acceptance replays the waiting snapshot without a second posting", async ({
  page,
  backend,
}) => {
  const bank = setup(backend, offer);
  proof(backend, bank, acceptance + "/challenges", acceptanceBody);
  let postings = 0;
  command(
    backend,
    bank,
    acceptance,
    { ...acceptanceBody, decision: "ACCEPT", verificationChallengeId: proofId },
    (r) => {
      if (!postings) {
        postings++;
        bank.application = answered("DISBURSED");
        return r.abort();
      }
      return reply(r, answered("ACCEPTED_AWAITING_FUNDS"));
    },
  );
  await accept(page);
  await click(page, "Accept offer");
  await dialog(page).getByRole("button", { name: "Check bank status" }).click();
  await expect(
    dialog(page).getByText("Current bank status · Disbursed"),
  ).toBeVisible();
  await click(page, "Retry original request");
  await expect(
    dialog(page).getByText("Accepted, awaiting funds"),
  ).toBeVisible();
  await click(page, "Close review");
  await expect(page.getByText(loanId, { exact: true })).toBeVisible();
  await expect(page.getByText("Original bank response")).toBeVisible();
  expect(postings).toBe(1);
  expect(bank.writes).toHaveLength(4);
  expect(new Set(bank.writes.map((w) => w.key)).size).toBe(1);
});

test("moved account invalidates a verified acceptance", async ({
  page,
  backend,
}) => {
  const bank = setup(backend, offer);
  proof(backend, bank, acceptance + "/challenges", acceptanceBody);
  await accept(page);
  bank.account = { ...bank.account, branch: accountRow(1).branch };
  await click(page, "Accept offer");
  await expect(
    dialog(page).getByText(/Review the current details/),
  ).toBeVisible();
  expect(bank.writes).toHaveLength(2);
});

test("a waiting offer at the exclusive deadline stays locked until a deliberate status check", async ({
  page,
  backend,
}) => {
  const bank = setup(
    backend,
    answered("ACCEPTED_AWAITING_FUNDS", {
      replacementRequired: true,
      validTill: "2024-01-31T00:00:10Z",
    }),
  );
  await page.clock.install();
  await page.goto(detailRoute);
  await expect(button(page, "Review account change")).toBeVisible();
  const reads = () =>
    backend.calls.filter((call) => call.path === detail).length;
  const first = reads();
  bank.date = "Wed, 31 Jan 2024 00:00:10 GMT";
  await page.clock.fastForward(10_000);
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await expect(page.getByText(/deadline has passed/)).toBeVisible();
  await expect(button(page, "Review account change")).toHaveCount(0);
  await expect(button(page, "Decline offer")).toHaveCount(0);
  expect(reads()).toBe(first);
  await click(page, "Refresh application");
  await expect.poll(reads).toBe(first + 1);
  await expect(page.getByText(/deadline has passed/)).toBeVisible();
  expect(bank.writes).toHaveLength(0);
});

test("a changed destination has its own proof and never accepts automatically", async ({
  page,
  backend,
}) => {
  const bank = setup(backend, offer);
  const body = { accountId: accountId(2), ...consent };
  proof(backend, bank, change + "/challenges", body);
  command(
    backend,
    bank,
    change,
    { ...body, verificationChallengeId: proofId },
    (r) => {
      bank.application = {
        ...offer,
        proposedEmiAccountId: accountId(2),
        disbursementAccountId: accountId(2),
        mandateVerifiedAt: "2024-01-31T00:00:01Z",
        updatedAt: "2024-01-31T00:00:01Z",
      };
      return reply(r, bank.application);
    },
    "PUT",
  );
  await page.goto(detailRoute);
  await field(page, "Disbursement account").selectOption(accountId(2));
  await page.getByRole("checkbox").check();
  await click(page, "Review account change");
  await verify(page);
  await click(page, "Confirm account change");
  await expect(dialog(page).getByText("Revised offer")).toBeVisible();
  await click(page, "Close review");
  await expect(page.getByText(accountId(2), { exact: true })).toBeVisible();
  expect(bank.writes).toHaveLength(3);
  await click(page, "Check account for acceptance");
  await page.getByRole("checkbox").check();
  await click(page, "Review acceptance");
  await expect(button(page, "Send code")).toBeVisible();
});

test("edits invalidate an in-flight preview and stale versions block submission", async ({
  page,
  backend,
}) => {
  const bank = setup(backend);
  const gate = deferred();
  let calls = 0;
  backend.handlers.set(productApi + "/emi-preview", async (r) => {
    if (++calls === 1) await gate.promise;
    await reply(r, preview).catch(() => {});
  });
  await page.goto(productRoute);
  await field(page, "Amount (₹)").fill("1200");
  await field(page, "Tenure (months)").fill("12");
  await click(page, "Preview EMI");
  await expect.poll(() => calls).toBe(1);
  await field(page, "Amount (₹)").fill("1e3");
  await click(page, "Preview EMI");
  await expect(page.getByText(/Enter an amount/)).toBeVisible();
  await field(page, "Amount (₹)").fill("1200");
  await click(page, "Preview EMI");
  await field(page, "Review branch").selectOption(branchId);
  gate.resolve();
  await field(page, "Disbursement account").selectOption("later");
  await click(page, "Review application");
  bank.product = { ...product, version: 2 };
  await click(page, "Submit application");
  await expect(
    dialog(page).getByText(/Review the current details/),
  ).toBeVisible();
  await click(page, "Close review");
  await expect(page.getByText("Indicative repayment")).toHaveCount(0);
  expect(bank.writes).toHaveLength(0);
});

test("dashboard links only matching loan requests", async ({
  page,
  backend,
}) => {
  verified(backend, "CUSTOMER");
  const dashboard = emptyDashboard();
  dashboard.pendingRequests = {
    totalElements: 4,
    items: ["PENDING_REVIEW", "OFFER_PENDING", "ACCEPTED_AWAITING_FUNDS"].map(
      (status, i) => ({
        requestType: "LOAN_APPLICATION",
        requestId: accountId(200 + i),
        status,
        createdAt,
        summary: [
          "Loan application",
          "Loan offer",
          "Accepted loan offer awaiting funds",
          "Loan offer",
        ][i],
        navigation: {
          detailPath: applications + "/" + accountId(i === 3 ? 0 : 200 + i),
        },
      }),
    ),
  };
  backend.handlers.set(dashboardApiPath, (r) => reply(r, dashboard));
  await page.goto("/customer/dashboard");
  for (const [index, name] of [
    "Loan application",
    "Loan offer",
    "Accepted loan offer awaiting funds",
  ].entries())
    await expect(link(page, name)).toHaveAttribute(
      "href",
      route + "/applications/" + accountId(200 + index),
    );
  await expect(link(page, "Loan offer")).toHaveCount(1);
  dashboard.pendingRequests.items[1].navigation.detailPath =
    applications + "/" + applicationId;
  await page.reload();
  await expect(page.getByText("Loan offer", { exact: true })).toBeVisible();
  await expect(link(page, "Loan offer")).toHaveCount(0);
});

test("invalid paths issue no loan requests", async ({ page, backend }) => {
  verified(backend, "CUSTOMER");
  for (const url of [
    route + "/products/invalid",
    detailRoute + "%2Fmore",
    detailRoute + "/more",
    detailRoute + "?code=bad",
    route + "/portfolio/" + loanId,
  ]) {
    await page.goto(url);
    await expect(page.getByRole("heading").first()).toBeVisible();
  }
  expect(
    backend.calls.filter((c) => c.path.startsWith("/api/v1/loan")),
  ).toHaveLength(0);
});

test("restores an authorized loan detail after sign-in and marks its parent", async ({
  page,
  backend,
  isMobile,
}) => {
  setup(backend, offer);
  backend.handlers.set(refresh, (r) =>
    r.fulfill({ status: 401, json: { code: "AUTHENTICATION_REQUIRED" } }),
  );
  authHandlers(backend);
  await page.goto(detailRoute);
  await expect(page).toHaveURL("/login");
  expect(backend.calls.some((c) => c.path === detail)).toBe(false);
  await fillForm(page, { "User ID": syntheticId, Password: originalPassword });
  await field(page, "Password").press("Enter");
  await typeCode(page);
  await expect(page).toHaveURL(detailRoute);
  await expect(page.getByText("Lower limit")).toBeVisible();
  if (isMobile) await click(page, "More navigation");
  await expect(link(page, "Loans & EMIs")).toHaveAttribute(
    "aria-current",
    "page",
  );
});

test("rejects an employee before loan reads and clears private details after access loss", async ({
  page,
  backend,
}) => {
  verified(backend, "MANAGER", refresh);
  await page.goto(detailRoute);
  await expect(page.getByRole("heading").first()).toBeVisible();
  expect(backend.calls.some((c) => c.path === detail)).toBe(false);
});

test("clears a historical application on 404 and rejects a wrong resource", async ({
  page,
  backend,
}) => {
  const bank = setup(backend, {
    ...pending,
    status: "REJECTED",
    cancellationAllowed: false,
    review: {
      decision: "REJECT",
      reason: "Private explanation",
      reviewedAt: createdAt,
    },
  });
  await page.goto(detailRoute);
  await expect(page.getByText("Private explanation")).toBeVisible();
  expect(backend.calls.some((c) => c.path.startsWith(products))).toBe(false);
  bank.application = { ...pending, applicationId: loanId };
  await click(page, "Refresh application");
  await expect(page.getByText("Application unavailable")).toBeVisible();
  await expect(page.getByText("Private explanation")).toHaveCount(0);
  backend.handlers.set(detail, (r) =>
    reply(r, { code: "LOAN_APPLICATION_NOT_FOUND" }, 404),
  );
  await click(page, "Refresh application");
  await expect(page.getByText("Application unavailable")).toBeVisible();
  await expect(button(page, "Cancel application")).toHaveCount(0);
});

test("keeps history through a catalog outage and retries only the failed page", async ({
  page,
  backend,
}) => {
  setup(backend);
  backend.handlers.set(products, (r) => reply(r, {}, 503));
  const rows = Array.from({ length: 20 }, (_, i) => ({
    ...pending,
    applicationId: accountId(700 - i),
  }));
  let failures = 0;
  backend.handlers.set(applications, (r) => {
    const params = new URL(r.request().url()).searchParams;
    if (params.get("status")) return reply(r, envelope([]));
    if (params.get("page") === "0") return reply(r, envelope(rows, 0, true));
    if (!failures++) return reply(r, {}, 503);
    return reply(
      r,
      envelope([{ ...pending, applicationId: accountId(600) }], 1),
    );
  });
  await page.goto(route);
  await expect(link(page, "View application")).toHaveCount(20);
  await click(page, "Load more");
  await expect(button(page, "Retry loading more")).toBeVisible();
  await expect(link(page, "View application")).toHaveCount(20);
  await click(page, "Retry loading more");
  await expect(link(page, "View application")).toHaveCount(21);
  await expect(button(page, "Load more")).toHaveCount(0);
  await field(page, "Status").selectOption("EXPIRED");
  await click(page, "Apply filters");
  await expect(page.getByText("No matching applications")).toBeVisible();
  await expect(link(page, "View application")).toHaveCount(0);
});

test("includes an expired suspension from a later page and keeps branch-only submission available during closure", async ({
  page,
  backend,
}) => {
  const bank = setup(backend);
  const { branchId: Unused, ...summaryBranch } = bank.account.branch;
  bank.account = {
    ...bank.account,
    status: "SUSPENDED",
    suspendedUntil: "2024-01-30T00:00:00Z",
  };
  backend.handlers.set(accountsApiPath, (r) => {
    const number = new URL(r.request().url()).searchParams.get("page");
    return reply(
      r,
      number === "0"
        ? accountPage(
            Array.from({ length: 20 }, (_, i) =>
              accountRow(i + 10, { status: "CLOSED" }),
            ),
            0,
            21,
          )
        : accountPage([{ ...bank.account, branch: summaryBranch }], 1, 21),
    );
  });
  backend.handlers.set(closuresApiPath, (r) =>
    reply(r, {
      ...accountPage([
        {
          requestId: loanId,
          accountId: accountId(1),
          customerId: accountId(999),
          status: "PENDING",
          createdAt,
          validTill: pending.validTill,
        },
      ]),
      pageSize: 1,
    }),
  );
  await page.goto(productRoute);
  await field(page, "Amount (₹)").fill("1200");
  await field(page, "Tenure (months)").fill("12");
  await click(page, "Preview EMI");
  await click(page, "Load more accounts");
  await field(page, "Review branch").selectOption(branchId);
  await field(page, "Disbursement account").selectOption(accountId(1));
  await expect(page.getByText(/Choose another eligible account/)).toBeVisible();
  await expect(button(page, "Review application")).toBeDisabled();
  await field(page, "Disbursement account").selectOption("later");
  await click(page, "Review application");
  await expect(button(page, "Submit application")).toBeVisible();
  expect(bank.writes).toHaveLength(0);
});

test("late verification after dismissal cannot authorize acceptance", async ({
  page,
  backend,
}) => {
  const bank = setup(backend, offer);
  const start = acceptance + "/challenges";
  const gate = deferred();
  command(backend, bank, start, acceptanceBody, (r) =>
    reply(r, challenge(), 202),
  );
  command(
    backend,
    bank,
    start + "/" + proofId + "/verify",
    { ...acceptanceBody, code: otpCode },
    async (r) => {
      await gate.promise;
      await reply(r, verifiedProof()).catch(() => {});
    },
  );
  await page.goto(detailRoute);
  await click(page, "Check account for acceptance");
  await page.getByRole("checkbox").check();
  await click(page, "Review acceptance");
  await click(page, "Send code");
  await field(page, "Email verification code").fill(otpCode);
  await click(page, "Verify code");
  await expect.poll(() => bank.writes.length).toBe(2);
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  gate.resolve();
  await click(page, "Review acceptance");
  await expect(button(page, "Send code")).toBeVisible();
  await expect(button(page, "Accept offer")).toHaveCount(0);
});

test("keeps an unconfirmed cancellation across navigation and preserves its key", async ({
  page,
  backend,
}) => {
  const bank = setup(backend);
  command(backend, bank, detail + "/cancellation", undefined, (r) => {
    bank.application = {
      ...pending,
      status: "CANCELLED",
      cancellationAllowed: false,
    };
    return bank.writes.length === 1 ? r.abort() : reply(r, bank.application);
  });
  await page.goto(detailRoute);
  await click(page, "Cancel application");
  await click(page, "Confirm cancellation");
  await expect(dialog(page).getByText(/Result not confirmed/)).toBeVisible();
  await click(page, "Close review");
  await link(page, "Back to applications").click();
  await link(page, "View application").click();
  await click(page, "Check bank status");
  await dialog(page).getByRole("button", { name: "Check bank status" }).click();
  await click(page, "Retry original request");
  await expect(dialog(page).getByText("Cancelled")).toBeVisible();
  expect(bank.writes).toHaveLength(2);
  expect(bank.writes[0].key).toBe(bank.writes[1].key);
});

test("waits for a fresh status after a confirmed response and retains it on a failed refresh", async ({
  page,
  backend,
}) => {
  const bank = setup(backend, offer);
  command(backend, bank, acceptance, { offerId, decision: "DECLINE" }, (r) => {
    backend.handlers.set(detail, (read) => reply(read, {}, 503));
    return reply(r, answered("DECLINED"));
  });
  await page.goto(detailRoute);
  await click(page, "Decline offer");
  await dialog(page).getByRole("button", { name: "Decline offer" }).click();
  await expect(dialog(page).getByText("Declined")).toBeVisible();
  await click(page, "Close review");
  await expect(page.getByText("Application unavailable")).toBeVisible();
  await expect(page.getByText("Offer declined")).toBeVisible();
  await expect(button(page, "Decline offer")).toHaveCount(0);
});

test("empty history, an empty catalog and an inactive product stay distinct", async ({
  page,
  backend,
}) => {
  setup(backend, null);
  backend.handlers.set(products, (r) => reply(r, envelope([])));
  await page.goto(route);
  await expect(page.getByText("No applications yet")).toBeVisible();
  await link(page, "Browse products").click();
  await expect(page.getByText("No products available")).toBeVisible();
  backend.handlers.set(productApi, (r) =>
    reply(r, { code: "LOAN_PRODUCT_NOT_FOUND" }, 404),
  );
  await page.goto(productRoute);
  await expect(page.getByText("Product unavailable")).toBeVisible();
  await expect(button(page, "Preview EMI")).toHaveCount(0);
});

test("a delayed page cannot replace a new filtered selection", async ({
  page,
  backend,
}) => {
  setup(backend);
  const gate = deferred();
  let first = true;
  backend.handlers.set(applications, async (r) => {
    const status = new URL(r.request().url()).searchParams.get("status");
    if (first) {
      first = false;
      await gate.promise;
      await reply(r, envelope([pending])).catch(() => {});
      return;
    }
    expect(status).toBe("OFFER_PENDING");
    return reply(r, envelope([offer]));
  });
  await page.goto(route);
  await expect.poll(() => first).toBe(false);
  await field(page, "Status").selectOption("OFFER_PENDING");
  await click(page, "Apply filters");
  await expect(
    page.getByRole("listitem").getByText("Revised offer", { exact: true }),
  ).toBeVisible();
  gate.resolve();
  await expect(
    page.getByRole("listitem").getByText("Pending review", { exact: true }),
  ).toHaveCount(0);
});

test("handles infeasible quotes and lets the customer retry with the same inputs", async ({
  page,
  backend,
}) => {
  setup(backend);
  let calls = 0;
  backend.handlers.set(productApi + "/emi-preview", (r) => {
    expect(r.request().postDataJSON()).toEqual({
      amount: 1200,
      tenureMonths: 12,
    });
    return ++calls === 1
      ? reply(r, { code: "LOAN_INSTALLMENTS_INFEASIBLE" }, 422)
      : reply(r, preview);
  });
  await page.goto(productRoute);
  await field(page, "Amount (₹)").fill("1200");
  await field(page, "Tenure (months)").fill("1.5");
  await click(page, "Preview EMI");
  await expect(page.getByText(/Enter whole months/)).toBeVisible();
  expect(calls).toBe(0);
  await field(page, "Tenure (months)").fill("12");
  await click(page, "Preview EMI");
  await expect(page.getByText(/feasible EMI/)).toBeVisible();
  await click(page, "Preview EMI");
  await expect(page.getByText("Indicative repayment")).toBeVisible();
  expect(calls).toBe(2);
});

for (const state of ["PENDING_REVIEW", "ACCEPTED_AWAITING_FUNDS"]) {
  test("verifies a new destination for " + state, async ({ page, backend }) => {
    const waiting = state === "ACCEPTED_AWAITING_FUNDS";
    const bank = setup(
      backend,
      waiting ? answered(state, { replacementRequired: true }) : pending,
    );
    const body = { accountId: accountId(2), ...consent };
    proof(backend, bank, change + "/challenges", body);
    command(
      backend,
      bank,
      change,
      { ...body, verificationChallengeId: proofId },
      (r) => {
        bank.application = {
          ...bank.application,
          disbursementAccountId: accountId(2),
          proposedEmiAccountId: accountId(2),
          mandateVerifiedAt: "2024-01-31T00:00:01Z",
          updatedAt: "2024-01-31T00:00:01Z",
          replacementRequired: false,
        };
        return reply(r, bank.application);
      },
      "PUT",
    );
    await page.goto(detailRoute);
    if (waiting) {
      await expect(
        page.getByText(/Choose another eligible account/),
      ).toBeVisible();
      await expect(
        field(page, "Disbursement account").locator(
          "option[value='" + accountId(1) + "']",
        ),
      ).toHaveCount(0);
    }
    await field(page, "Disbursement account").selectOption(accountId(2));
    await page.getByRole("checkbox").check();
    await click(page, "Review account change");
    await verify(page);
    await click(page, "Confirm account change");
    await expect(
      dialog(page).getByRole("heading", { name: "Bank response" }),
    ).toBeVisible();
    await click(page, "Close review");
    await expect(page.getByText(accountId(2), { exact: true })).toBeVisible();
    await expect(page.getByText(/Choose another eligible account/)).toHaveCount(
      0,
    );
    expect(bank.writes).toHaveLength(3);
  });
}

test("resolves a duplicate application into a product-filtered history", async ({
  page,
  backend,
}) => {
  const bank = setup(backend);
  command(backend, bank, applications, request, (r) =>
    reply(r, { code: "ACTIVE_LOAN_APPLICATION_EXISTS" }, 409),
  );
  await quote(page);
  await field(page, "Disbursement account").selectOption("later");
  await click(page, "Review application");
  await click(page, "Submit application");
  await expect(dialog(page).getByText(/already have an active/)).toBeFocused();
  await link(page, "View applications for this product").click();
  await expect(link(page, "View application")).toBeVisible();
  expect(
    new URLSearchParams(
      backend.calls
        .filter((c) => c.path === applications && c.method === "GET")
        .at(-1).search,
    ).get("loanProductId"),
  ).toBe(productId);
  expect(bank.writes).toHaveLength(1);
});

test("displays a direct approval and hides resolved actions", async ({
  page,
  backend,
}) => {
  setup(backend, {
    ...pending,
    ...mandate,
    status: "DISBURSED",
    cancellationAllowed: false,
    loanId,
    review: {
      decision: "APPROVE",
      reviewedAt: createdAt,
      approvedAmount: 1200,
    },
  });
  await page.goto(detailRoute);
  await expect(page.getByText("Original request approved")).toBeVisible();
  await expect(link(page, "View issued loan")).toHaveAttribute(
    "href",
    route + "/" + loanId,
  );
  await expect(page.getByText(loanId, { exact: true })).toBeVisible();
  await expect(button(page, "Cancel application")).toHaveCount(0);
  await expect(button(page, "Review account change")).toHaveCount(0);
  await layout(page);
});

const recoveryButton = "Recover original response";
const acceptFields = { ...acceptanceBody, decision: "ACCEPT" };
async function reopenApplication(page) {
  await click(page, "Close review");
  await link(page, "Back to applications").click();
  await link(page, "View application").click();
  await click(page, "Check bank status");
}
async function checkRecovery(page) {
  await expect(button(page, recoveryButton)).toHaveCount(0);
  await click(page, "Check bank status");
  await expect(button(page, recoveryButton)).toBeEnabled();
}

for (const suspended of [false, true]) {
  test(
    "recovers a dismissed acceptance before replacing the destination" +
      (suspended ? " after suspension" : ""),
    async ({ page, backend }) => {
      const bank = setup(backend, offer);
      const original = answered("ACCEPTED_AWAITING_FUNDS");
      const replacement = { accountId: accountId(2), ...consent };
      const newProof = accountId(900);
      let effects = 0;
      proof(backend, bank, acceptance + "/challenges", acceptanceBody);
      command(
        backend,
        bank,
        acceptance,
        { ...acceptFields, verificationChallengeId: proofId },
        (r) => {
          if (effects) return reply(r, original);
          effects++;
          bank.application = {
            ...original,
            replacementRequired: true,
            updatedAt: "2024-01-31T00:00:31Z",
          };
          if (suspended) {
            bank.account = {
              ...bank.account,
              status: "SUSPENDED",
              suspendedUntil: "2024-02-01T00:00:00Z",
            };
            bank.date = "Wed, 31 Jan 2024 00:00:31 GMT";
          }
          return r.abort();
        },
        "POST",
        acceptFields,
      );
      proof(backend, bank, change + "/challenges", replacement, newProof);
      command(
        backend,
        bank,
        change,
        { ...replacement, verificationChallengeId: newProof },
        (r) => {
          bank.application = {
            ...bank.application,
            disbursementAccountId: accountId(2),
            proposedEmiAccountId: accountId(2),
            replacementRequired: false,
            mandateVerifiedAt: "2024-01-31T00:00:32Z",
            updatedAt: "2024-01-31T00:00:32Z",
          };
          return reply(r, bank.application);
        },
        "PUT",
      );
      await accept(page);
      await click(page, "Accept offer");
      await expect(
        dialog(page).getByText(/Result not confirmed/),
      ).toBeVisible();
      await reopenApplication(page);
      await click(page, "Check bank status");
      await expect(
        dialog(page).getByText(
          "Current bank status · Accepted, awaiting funds",
        ),
      ).toBeVisible();
      expect(bank.writes).toHaveLength(3);
      await expect(button(page, recoveryButton)).toBeFocused();
      await layout(page);
      await page.keyboard.press("Enter");
      await expect(
        dialog(page).getByText("Original bank response"),
      ).toBeVisible();
      await expect(dialog(page).getByRole("status")).toBeFocused();
      await click(page, "Close review");
      await expect(page.locator("#loan-status")).toBeFocused();
      await expect(
        page.getByText(/Choose another eligible account/),
      ).toBeVisible();
      await expect(page.getByText("Original bank response")).toBeVisible();
      await expect(button(page, "Review acceptance")).toHaveCount(0);
      await field(page, "Disbursement account").selectOption(accountId(2));
      await page.getByRole("checkbox").check();
      await click(page, "Review account change");
      await verify(page);
      expect(bank.writes).toHaveLength(6);
      await click(page, "Confirm account change");
      await expect(
        dialog(page).getByRole("heading", { name: "Bank response" }),
      ).toBeVisible();
      await click(page, "Close review");
      await expect(page.getByText(accountId(2), { exact: true })).toBeVisible();
      expect(effects).toBe(1);
      expect(bank.writes.map((w) => w.path)).toEqual([
        acceptance + "/challenges",
        acceptance + "/challenges/" + proofId + "/verify",
        acceptance,
        acceptance,
        change + "/challenges",
        change + "/challenges/" + newProof + "/verify",
        change,
      ]);
      const keys = bank.writes.map((w) => w.key);
      expect(keys.slice(0, 4)).toEqual(Array(4).fill(keys[0]));
      expect(keys.slice(4)).toEqual(Array(3).fill(keys[4]));
      expect(keys[4]).not.toBe(keys[0]);
    },
  );
}

test("recovers a verified creation after returning to its product", async ({
  page,
  backend,
}) => {
  const bank = setup(backend, null);
  const body = { ...request, disbursementAccountId: accountId(1), ...consent };
  const original = { ...pending, ...mandate };
  proof(backend, bank, applications + "/disbursement-account-challenges", body);
  command(
    backend,
    bank,
    applications,
    { ...body, verificationChallengeId: proofId },
    (r) => {
      if (bank.application)
        return reply(r, original, 201, { location: detail });
      bank.application = original;
      return r.abort();
    },
    "POST",
    body,
  );
  await quote(page);
  await field(page, "Disbursement account").selectOption(accountId(1));
  await page.getByRole("checkbox").check();
  await click(page, "Review application");
  await verify(page);
  await click(page, "Submit application");
  await expect(dialog(page).getByText(/Result not confirmed/)).toBeVisible();
  await click(page, "Close review");
  await link(page, "Back to products").click();
  await link(page, "View product").click();
  await click(page, "Check bank status");
  await checkRecovery(page);
  await click(page, recoveryButton);
  await expect(dialog(page).getByText("Original bank response")).toBeVisible();
  await dialog(page)
    .getByRole("link", { name: "View current application" })
    .click();
  await expect(page).toHaveURL(detailRoute);
  await expect(page.getByText(accountId(1), { exact: true })).toBeVisible();
  expect(bank.writes).toHaveLength(4);
  expect(new Set(bank.writes.map((w) => w.key)).size).toBe(1);
});

test("recovers a verified account change after dismissal without accepting the offer", async ({
  page,
  backend,
}) => {
  const bank = setup(backend, offer);
  const body = { accountId: accountId(2), ...consent };
  proof(backend, bank, change + "/challenges", body);
  command(
    backend,
    bank,
    change,
    { ...body, verificationChallengeId: proofId },
    (r) => {
      if (bank.application.disbursementAccountId === accountId(2))
        return reply(r, bank.application);
      bank.application = {
        ...offer,
        disbursementAccountId: accountId(2),
        proposedEmiAccountId: accountId(2),
        mandateVerifiedAt: "2024-01-31T00:00:01Z",
        updatedAt: "2024-01-31T00:00:01Z",
      };
      return r.abort();
    },
    "PUT",
    body,
  );
  await page.goto(detailRoute);
  await field(page, "Disbursement account").selectOption(accountId(2));
  await page.getByRole("checkbox").check();
  await click(page, "Review account change");
  await verify(page);
  await click(page, "Confirm account change");
  await expect(dialog(page).getByText(/Result not confirmed/)).toBeVisible();
  await reopenApplication(page);
  await checkRecovery(page);
  await click(page, recoveryButton);
  await expect(dialog(page).getByText("Original bank response")).toBeVisible();
  await click(page, "Close review");
  await expect(page.getByText(accountId(2), { exact: true })).toBeVisible();
  await expect(button(page, "Check account for acceptance")).toBeEnabled();
  expect(bank.writes).toHaveLength(4);
  expect(new Set(bank.writes.map((w) => w.key)).size).toBe(1);
});

for (const expired of [false, true]) {
  test(
    "recovers a historical waiting response after " +
      (expired ? "proof expiry" : "navigation") +
      " and preserves the issued loan",
    async ({ page, backend }) => {
      const bank = setup(backend, offer);
      proof(backend, bank, acceptance + "/challenges", acceptanceBody);
      command(
        backend,
        bank,
        acceptance,
        { ...acceptFields, verificationChallengeId: proofId },
        (r) => {
          if (bank.application.status === "DISBURSED")
            return reply(r, answered("ACCEPTED_AWAITING_FUNDS"));
          bank.application = answered("DISBURSED");
          return r.abort();
        },
        "POST",
        acceptFields,
      );
      await accept(page);
      await click(page, "Accept offer");
      await expect(
        dialog(page).getByText(/Result not confirmed/),
      ).toBeVisible();
      if (expired) {
        await page.clock.setFixedTime(Date.now() + 130000);
        await page.evaluate(() => window.dispatchEvent(new Event("focus")));
        await expect(
          dialog(page).getByText(/Verification expired/),
        ).toBeVisible();
      } else await reopenApplication(page);
      await checkRecovery(page);
      await click(page, recoveryButton);
      await expect(
        dialog(page).getByText("Original bank response"),
      ).toBeVisible();
      await expect(dialog(page).getByRole("status")).toBeFocused();
      await click(page, "Close review");
      await expect(page.locator("#loan-status")).toBeFocused();
      await expect(page.getByText(loanId, { exact: true })).toBeVisible();
      await expect(button(page, "Decline offer")).toHaveCount(0);
      await expect(button(page, "Review acceptance")).toHaveCount(0);
      await expect(button(page, "Review account change")).toHaveCount(0);
      expect(bank.writes).toHaveLength(4);
      expect(new Set(bank.writes.map((w) => w.key)).size).toBe(1);
    },
  );
}

test("a missing receipt requires a fresh review, verification and final click with the original key", async ({
  page,
  backend,
}) => {
  const bank = setup(backend, offer);
  const newProof = accountId(910);
  const start = acceptance + "/challenges";
  proof(backend, bank, start, acceptanceBody);
  let attempts = 0;
  command(
    backend,
    bank,
    acceptance,
    { ...acceptFields, verificationChallengeId: proofId },
    (r) => {
      if (++attempts === 1) return r.abort();
      if (attempts === 2)
        return reply(r, { code: "STRONG_AUTHENTICATION_REQUIRED" }, 403);
      bank.application = answered("DISBURSED");
      return reply(r, bank.application);
    },
    "POST",
    acceptFields,
  );
  await accept(page);
  await click(page, "Accept offer");
  await expect(dialog(page).getByText(/Result not confirmed/)).toBeVisible();
  await reopenApplication(page);
  await checkRecovery(page);
  await click(page, recoveryButton);
  await expect(button(page, "Review original request")).toBeVisible();
  expect(bank.writes).toHaveLength(4);
  await click(page, "Review original request");
  await expect(button(page, "Send code")).toBeEnabled();
  expect(bank.writes).toHaveLength(4);
  proof(backend, bank, start, acceptanceBody, newProof);
  command(
    backend,
    bank,
    acceptance,
    { ...acceptFields, verificationChallengeId: newProof },
    (r) => {
      bank.application = answered("DISBURSED");
      return reply(r, bank.application);
    },
  );
  await verify(page);
  expect(bank.writes).toHaveLength(6);
  await click(page, "Accept offer");
  await expect(dialog(page).getByText(new RegExp(loanId))).toBeVisible();
  expect(bank.writes).toHaveLength(7);
  expect(new Set(bank.writes.map((w) => w.key)).size).toBe(1);
});

test("keeps a refused lookup locked when the original account moves", async ({
  page,
  backend,
}) => {
  const bank = setup(backend, offer);
  proof(backend, bank, acceptance + "/challenges", acceptanceBody);
  command(
    backend,
    bank,
    acceptance,
    { ...acceptFields, verificationChallengeId: proofId },
    (r) =>
      bank.writes.length === 3
        ? r.abort()
        : reply(r, { code: "STRONG_AUTHENTICATION_REQUIRED" }, 403),
    "POST",
    acceptFields,
  );
  await accept(page);
  await click(page, "Accept offer");
  await expect(dialog(page).getByText(/Result not confirmed/)).toBeVisible();
  await reopenApplication(page);
  await checkRecovery(page);
  await click(page, recoveryButton);
  await expect(button(page, "Review original request")).toBeVisible();
  bank.account = { ...bank.account, branch: accountRow(1).branch };
  await click(page, "Review original request");
  await expect(
    dialog(page).getByText(/original request could not be verified/),
  ).toBeVisible();
  await expect(button(page, "Send code")).toHaveCount(0);
  await click(page, "Close review");
  await expect(button(page, "Decline offer")).toBeDisabled();
  expect(bank.writes).toHaveLength(4);
});

test("keeps the recovered receipt through a failed refresh and hides it after access loss", async ({
  page,
  backend,
}) => {
  const bank = setup(backend, offer);
  const logs = [];
  page.on("console", (message) => logs.push(message.text()));
  proof(backend, bank, acceptance + "/challenges", acceptanceBody);
  command(
    backend,
    bank,
    acceptance,
    { ...acceptFields, verificationChallengeId: proofId },
    (r) => {
      if (bank.writes.length === 3) {
        bank.application = answered("ACCEPTED_AWAITING_FUNDS", {
          replacementRequired: true,
        });
        return r.abort();
      }
      backend.handlers.set(detail, (read) => reply(read, {}, 503));
      return reply(r, answered("ACCEPTED_AWAITING_FUNDS"));
    },
    "POST",
    acceptFields,
  );
  await accept(page);
  await click(page, "Accept offer");
  await expect(dialog(page).getByText(/Result not confirmed/)).toBeVisible();
  await reopenApplication(page);
  await checkRecovery(page);
  await click(page, recoveryButton);
  await expect(dialog(page).getByText("Original bank response")).toBeVisible();
  await click(page, "Close review");
  await expect(page.getByText("Application unavailable")).toBeVisible();
  await expect(page.getByText("Original bank response")).toBeVisible();
  await expect(button(page, "Review account change")).toHaveCount(0);
  backend.handlers.set(detail, (r) =>
    reply(r, { code: "LOAN_APPLICATION_NOT_FOUND" }, 404),
  );
  await click(page, "Refresh application");
  await expect(page.getByText("Original bank response")).toHaveCount(0);
  await expect(page.getByText(/Lower limit/)).toHaveCount(0);
  expect(bank.writes).toHaveLength(4);
  const privateState = await page.evaluate(() =>
    JSON.stringify([
      location.href,
      history.state,
      localStorage,
      sessionStorage,
    ]),
  );
  for (const value of [proofId, otpCode, bank.writes[0].key]) {
    expect(privateState).not.toContain(value);
    expect(logs.join(" ")).not.toContain(value);
  }
});
