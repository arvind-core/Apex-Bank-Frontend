import { expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import {
  accountId,
  accountPage,
  accountRow,
  accountDetail,
  accountsApiPath,
  emptyDashboard,
  dashboardApiPath,
} from "../customer-data";
import {
  test,
  verified,
  accessibility,
  theme,
  refresh,
  observeIdleRequests,
  authHandlers,
  fillForm,
  syntheticId,
  originalPassword,
  typeCode,
  deferred,
} from "./bank-fixture";

test.use({ trace: "off", timezoneId: "America/Los_Angeles" });
const history = "/customer/history";
const statements = history + "/statements";
const transactions = "/api/v1/transactions";
const requests = "/api/v1/statements";
const id = accountId(80);
const detail = requests + "/" + id;
const event = {
  transactionReference: "AbC_01",
  status: "SUCCESS",
  transactionType: "ACCOUNT_TRANSFER",
  transferMethod: "OWN_ACCOUNT",
  amount: 100,
  fees: 0,
  transactionAt: "2024-02-29T18:30:00.000001Z",
  sourceAccount: {
    accountId: accountId(1),
    accountNumber: "001234560001",
    accountHolderName: "Sample Customer",
    ifsc: "APEX0000001",
  },
  destination: {
    accountId: accountId(2),
    accountNumber: "001234560002",
    accountHolderName: "Sample Customer",
    ifsc: "APEX0000002",
  },
  accountEffects: [
    { accountId: accountId(1), direction: "DEBIT", amount: 100 },
    { accountId: accountId(2), direction: "CREDIT", amount: 100 },
  ],
};
const accepted = {
  statementRequestId: id,
  format: "PDF",
  status: "REQUESTED",
  requestedAt: "2024-02-29T18:30:00Z",
};
const ready = {
  ...accepted,
  status: "READY",
  readyAt: "2024-03-01T01:00:00Z",
  expiresAt: "2024-03-02T01:00:00Z",
  failureCode: null,
};
const serverDate = "Fri, 01 Mar 2024 02:00:00 GMT";
function pdfBytes() {
  let pdf = "%PDF-1.4\n";
  const offsets = ["0000000000 65535 f \n"];
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << >> >>",
  ];
  objects.forEach((object, index) => {
    offsets.push(String(pdf.length).padStart(10, "0") + " 00000 n \n");
    pdf += index + 1 + " 0 obj\n" + object + "\nendobj\n";
  });
  const table = pdf.length;
  return (
    pdf +
    "xref\n0 4\n" +
    offsets.join("") +
    "trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n" +
    table +
    "\n%%EOF\n"
  );
}
function setup(backend) {
  verified(backend, "CUSTOMER");
  backend.handlers.set(accountsApiPath, (route) =>
    route.fulfill({
      json: accountPage([
        accountRow(1, { status: "CLOSED" }),
        accountRow(2, { status: "SUSPENDED" }),
      ]),
    }),
  );
  for (const i of [1, 2])
    backend.handlers.set(accountsApiPath + "/" + accountId(i), (route) =>
      route.fulfill({
        json: accountDetail(i, {
          status: i === 1 ? "CLOSED" : "SUSPENDED",
          ...(i === 1 && { closedAt: "2026-12-25T00:00:00Z" }),
        }),
      }),
    );
  backend.handlers.set(transactions, (route) =>
    route.fulfill({ json: accountPage([event]) }),
  );
  backend.handlers.set(
    transactions + "/" + event.transactionReference,
    (route) => route.fulfill({ json: event }),
  );
}
function list(backend, items = [], date = serverDate) {
  backend.handlers.set(requests, (route) => {
    const params = new URL(route.request().url()).searchParams;
    const status = params.get("status");
    const filtered = items.filter((item) => !status || item.status === status);
    const pageSize = Number(params.get("pageSize"));
    return route.fulfill({
      headers: { date },
      json: {
        ...accountPage(filtered.slice(0, pageSize)),
        pageSize,
        totalElements: filtered.length,
        totalPages: Math.ceil(filtered.length / pageSize),
      },
    });
  });
}
const button = (page, name) => page.getByRole("button", { name, exact: true });
const link = (page, name) => page.getByRole("link", { name, exact: true });
const calls = (backend, path) =>
  backend.calls.filter((call) => call.path === path);
const query = (call) => Object.fromEntries(new URLSearchParams(call.search));
const checkWidth = async (page) =>
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
test("history filters, IST date, private amounts and return navigation", async ({
  page,
  backend,
  isMobile,
}) => {
  setup(backend);
  await page.goto(history);
  await expect(page.getByText("Between your accounts")).toBeVisible();
  await expect(page.getByRole("heading", { name: "1 Mar 2024" })).toBeVisible();
  await expect(page.getByText("Amount hidden")).toHaveCount(2);
  await expect(page.getByRole("main")).not.toContainText("₹100");
  await expect(page.getByRole("main")).not.toContainText("00123456");
  await expect(link(page, "History")).toHaveAttribute("aria-current", "page");
  await page.getByLabel("Direction").selectOption("INCOMING");
  await page.getByLabel("Status").selectOption("SUCCESS");
  await page.getByLabel("Transfer method").selectOption("OWN_ACCOUNT");
  await page.getByLabel("Transaction type").selectOption("ACCOUNT_TRANSFER");
  await fillForm(page, {
    "Start date (IST)": "2024-03-01",
    "End date (IST)": "2024-03-01",
  });
  await button(page, "Apply").click();
  await expect.poll(() => calls(backend, transactions).length).toBe(2);
  expect(query(calls(backend, transactions)[1])).toEqual({
    direction: "INCOMING",
    status: "SUCCESS",
    transferMethod: "OWN_ACCOUNT",
    transactionType: "ACCOUNT_TRANSFER",
    from: "2024-03-01",
    to: "2024-03-01",
    page: "0",
    pageSize: "20",
  });
  await button(page, "Show balances").click();
  await expect(page.getByText("₹100.00")).toHaveCount(2);
  await page.getByRole("link", { name: /AbC_01/ }).press("Enter");
  await expect(
    page.getByRole("heading", { name: "Transaction details" }),
  ).toBeVisible();
  await expect(page.getByText("₹100.00")).toHaveCount(3);
  await expect(link(page, "History")).toHaveAttribute("aria-current", "page");
  await checkWidth(page);
  await accessibility(page);
  await page.goBack();
  await expect(page.getByLabel("Direction")).toHaveValue("INCOMING");
  await page.goForward();
  await expect(button(page, "Copy reference")).toBeVisible();
  await link(page, "← Back to History").click();
  await button(page, "Reset").click();
  await expect(page.getByLabel("Direction")).toHaveValue("");
  await theme(page, "Light");
  await accessibility(page);
  await checkWidth(page);
  if (isMobile) {
    await button(page, "More navigation").click();
    await expect(
      page
        .getByRole("navigation", { name: "Drawer navigation" })
        .getByRole("link", { name: "History" }),
    ).toHaveAttribute("aria-current", "page");
    await page.keyboard.press("Escape");
  }
});
test("dashboard detail uses reference, rejects malformed routes and denied reads", async ({
  page,
  backend,
}) => {
  setup(backend);
  backend.handlers.set(dashboardApiPath, (route) =>
    route.fulfill({
      json: emptyDashboard({
        recentActivity: [
          {
            transactionReference: event.transactionReference,
            amount: 100,
            transactionType: event.transactionType,
            status: event.status,
            transactionAt: event.transactionAt,
            detailPath: "https://example.test/unsafe",
          },
        ],
      }),
    }),
  );
  await page.goto("/customer/dashboard");
  await page.getByRole("link", { name: /Account transfer/ }).click();
  await expect(button(page, "Copy reference")).toBeVisible();
  await page.evaluate(() =>
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: () => Promise.reject() },
    }),
  );
  await button(page, "Copy reference").click();
  await expect(page.getByText(/Copy unavailable/)).toBeVisible();
  backend.handlers.set(transactions + "/AbC_01", (route) =>
    route.fulfill({ status: 404, json: { code: "TRANSACTION_NOT_FOUND" } }),
  );
  await button(page, "Refresh transaction").click();
  await expect(page.getByText("This resource is unavailable.")).toBeVisible();
  await expect(page.getByText("Sample Customer")).toHaveCount(0);
  for (const path of [
    "/transactions/x%2Fy",
    "/transactions/x?bad=1",
    "/accounts/invalid",
    "/statements/invalid",
  ]) {
    await page.goto(history + path);
    await expect(
      page.getByRole("heading", { name: "Page unavailable" }),
    ).toBeVisible();
  }
  expect(calls(backend, transactions + "/AbC_01")).toHaveLength(2);
});
test("account history checks readable scope and preselects a closed account", async ({
  page,
  backend,
}) => {
  setup(backend);
  list(backend);
  const scoped = accountsApiPath + "/" + accountId(1) + "/transactions";
  backend.handlers.set(scoped, (route) =>
    route.fulfill({
      json: accountPage([
        { ...event, accountEffects: event.accountEffects.slice(0, 1) },
      ]),
    }),
  );
  await page.goto("/customer/accounts/" + accountId(1));
  const preview = page.getByText("Show recent transactions", { exact: true });
  await expect(preview).toBeVisible();
  expect(calls(backend, scoped)).toHaveLength(0);
  await preview.press("Enter");
  await expect(page.getByText("Between your accounts")).toBeVisible();
  await link(page, "View account history").click();
  await expect(
    page.getByText("Outgoing", { exact: false }).last(),
  ).toBeVisible();
  expect(query(calls(backend, scoped).at(-1))).toEqual({
    page: "0",
    pageSize: "20",
  });
  await expect(page.getByLabel("Account", { exact: true })).toHaveCount(0);
  await page.goBack();
  await link(page, "Statements").click();
  await expect(page.getByRole("checkbox", { name: /0001/ })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: /0002/ })).not.toBeChecked();
  await checkWidth(page);
});
test("lost create response survives history navigation and retries the exact selection", async ({
  page,
  backend,
}) => {
  setup(backend);
  list(backend);
  const handler = backend.handlers.get(requests);
  const sent = [];
  backend.handlers.set(requests, (route) => {
    if (route.request().method() === "GET") return handler(route);
    sent.push(route.request().postData());
    if (sent.length === 1) return route.abort();
    return route.fulfill({ status: 202, json: accepted });
  });
  await page.goto(statements);
  await page.getByRole("checkbox", { name: /0002/ }).check();
  await page.getByRole("checkbox", { name: /0001/ }).check();
  await fillForm(
    page.locator("form").filter({ hasText: "Request a statement" }),
    {
      "Start date (IST)": "2024-02-29",
      "End date (IST)": "2024-02-29",
    },
  );
  await button(page, "Review request").click();
  await expect(
    page.getByRole("heading", { name: "Review statement request" }),
  ).toBeVisible();
  await expect(page.locator("section:focus")).toContainText(
    "Review statement request",
  );
  expect(sent).toHaveLength(0);
  await button(page, "Submit request").press("Enter");
  await expect(page.getByText("Outcome unknown")).toBeVisible();
  expect(JSON.parse(sent[0])).toEqual({
    accountIds: [accountId(1), accountId(2)],
    format: "PDF",
    from: "2024-02-29",
    until: "2024-03-01",
    direction: "ALL",
  });
  await link(page, "← Back to History").click();
  await expect(page.getByText("Between your accounts")).toBeVisible();
  await link(page, "Statements").click();
  await button(page, "Retry original request").click();
  await expect(page.getByText("Statement request accepted")).toBeVisible();
  expect(sent).toEqual([sent[0], sent[0]]);
  const writes = calls(backend, requests).filter((c) => c.method === "POST");
  expect(writes[0].headers["idempotency-key"]).toMatch(/^[a-f0-9-]{36}$/);
  expect(writes[0].headers["idempotency-key"]).toBe(
    writes[1].headers["idempotency-key"],
  );
  expect(
    await page.evaluate(() =>
      JSON.stringify([history.state, localStorage, sessionStorage]),
    ),
  ).not.toContain(writes[0].headers["idempotency-key"]);
  await expect(button(page, "Review request")).toBeVisible();
  await accessibility(page);
  await checkWidth(page);
});
test("pending and cooldown checks are independent of the filtered list", async ({
  page,
  backend,
}) => {
  setup(backend);
  list(backend, [{ ...accepted, status: "PROCESSING" }]);
  await page.goto(statements);
  await expect(page.getByText("Statement pending")).toBeVisible();
  await page.getByLabel("Status").selectOption("FAILED");
  await button(page, "Apply").click();
  await expect(page.getByText("No matching statements")).toBeVisible();
  await expect(button(page, "Review request")).toHaveCount(0);
  // Start inside the 23-hour window, away from the hour boundary.
  list(backend, [ready], "Fri, 01 Mar 2024 01:59:30 GMT");
  const first = calls(backend, requests).length;
  await button(page, "Refresh statements").evaluate((control) => {
    control.click();
    control.click();
  });
  await expect(page.getByText("New request on hold")).toBeVisible();
  await expect(page.getByText(/Time remaining 23h 0m/)).toBeVisible();
  expect(
    calls(backend, requests)
      .slice(first)
      .map((call) => query(call).status)
      .sort(),
  ).toEqual(["FAILED", "PROCESSING", "READY", "REQUESTED"]);
  await expect(button(page, "Submit request")).toHaveCount(0);
});

test("statement cooldown ends locally and needs a fresh bank read before another request", async ({
  page,
  backend,
}) => {
  setup(backend);
  await page.clock.install({ time: Date.now() });
  list(backend, [ready], "Sat, 02 Mar 2024 00:59:50 GMT");
  await page.goto(statements);
  const hold = page.getByRole("heading", { name: "New request on hold" });
  await expect(hold).toBeVisible();
  await expect(
    page.getByRole("link", { name: /PDF statement Ready/ }),
  ).toBeVisible();
  await expect(button(page, "Notifications, 0 unread")).toBeVisible();
  const initial = backend.calls.length;
  list(backend, [ready], "Sat, 02 Mar 2024 01:00:01 GMT");
  await page.clock.runFor(11_000);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByText("File expired", { exact: true })).toBeVisible();
  await expect(page.getByText(/Time remaining 0h 0m 0s/)).toBeVisible();
  await expect(button(page, "Review request")).toHaveCount(0);
  expect(backend.calls).toHaveLength(initial);
  await button(page, "Refresh statements").click();
  await expect(button(page, "Review request")).toBeVisible();
  await expect(hold).toHaveCount(0);
  expect(
    backend.calls.slice(initial).filter((call) => call.path === requests),
  ).toHaveLength(4);
});

for (const view of ["list", "detail"]) {
  test(`idle request counts for pending statement ${view}`, async ({
    page,
    backend,
  }, testInfo) => {
    setup(backend);
    const checkIdle = await observeIdleRequests(page, backend);
    const item = { ...accepted, status: "PROCESSING" };
    list(backend, [item]);
    backend.handlers.set(detail, (route) =>
      route.fulfill({ headers: { date: serverDate }, json: item }),
    );
    const inList = view === "list";
    const refreshButton = button(
      page,
      inList ? "Refresh statements" : "Refresh statement",
    );
    const processing = (
      inList
        ? page.getByRole("link", { name: /PDF statement Processing/ })
        : page
    ).getByText("Processing", { exact: true });
    await page.goto(inList ? statements : statements + "/" + id);
    await expect(processing).toBeVisible();
    if (inList)
      await expect(
        page.getByRole("heading", { name: "Statement pending" }),
      ).toBeVisible();
    await expect(refreshButton).toBeEnabled();
    await checkIdle(
      `${testInfo.project.name} statement ${view}`,
      inList ? requests : detail,
    );
    await expect(processing).toBeVisible();
    await expect(refreshButton).toBeEnabled();
  });
}
for (const format of ["PDF", "CSV"])
  test(
    "download original " + format + " bytes and queue a resend",
    async ({ page, backend }) => {
      setup(backend);
      const statement = { ...ready, format };
      const bytes = Buffer.from(
        format === "PDF"
          ? pdfBytes()
          : '\ufeff"Apex Bank Account Statement"\r\n"Date","Remark"\r\n"1 March","A < B, ""quoted"""\r\n',
      );
      backend.handlers.set(detail, (route) =>
        route.fulfill({ headers: { date: serverDate }, json: statement }),
      );
      backend.handlers.set(detail + "/file", (route) =>
        route.fulfill({
          body: bytes,
          headers: {
            "content-type": format === "PDF" ? "application/pdf" : "text/csv",
            "Content-Disposition": 'attachment; filename="../../bad.exe"',
            "Cache-Control": "no-store, private",
            "X-Content-Type-Options": "nosniff",
            "Content-Length": String(bytes.length),
            date: serverDate,
          },
        }),
      );
      backend.handlers.set(detail + "/resend", (route) =>
        route.fulfill({
          status: 202,
          json: { statementRequestId: id, resendRequestId: accountId(81) },
        }),
      );
      await page.goto(statements + "/" + id);
      await expect(button(page, "Download " + format)).toBeVisible();
      await accessibility(page);
      await page.evaluate(() => {
        const revoke = URL.revokeObjectURL;
        window.revokedCount = 0;
        URL.revokeObjectURL = (url) => {
          window.revokedCount++;
          revoke(url);
        };
      });
      const download = page.waitForEvent("download");
      await button(page, "Download " + format).click();
      const file = await download;
      expect(file.suggestedFilename()).toBe(
        "apex-bank-statement-" + id + "." + format.toLowerCase(),
      );
      expect(await readFile(await file.path())).toEqual(bytes);
      await expect.poll(() => page.evaluate(() => window.revokedCount)).toBe(1);
      const call = calls(backend, detail + "/file")[0];
      expect(call.headers.authorization).toBe("Bearer test-bearer-1");
      expect(call.headers.cookie).toBeUndefined();
      expect(call.search).toBe("");
      await button(page, "Resend by email").click();
      await button(page, "Confirm resend").click();
      await expect(page.getByText("Resend queued")).toBeVisible();
      const resend = calls(backend, detail + "/resend")[0];
      expect(resend.body).toBeNull();
      expect(resend.headers["idempotency-key"]).toMatch(/^[a-f0-9-]{36}$/);
      await expect(button(page, "Resend by email")).toBeVisible();
    },
  );
test("ambiguous resend can replay after expiry and 410 suppresses file actions", async ({
  page,
  backend,
}) => {
  setup(backend);
  list(backend, [ready]);
  let date = serverDate;
  backend.handlers.set(detail, (route) =>
    route.fulfill({ headers: { date }, json: ready }),
  );
  backend.handlers.set(detail + "/resend", (route) =>
    calls(backend, detail + "/resend").length === 1
      ? route.abort()
      : route.fulfill({
          status: 202,
          json: { statementRequestId: id, resendRequestId: accountId(81) },
        }),
  );
  await page.goto(statements + "/" + id);
  await button(page, "Resend by email").click();
  await button(page, "Confirm resend").click();
  await expect(page.getByText("Outcome unknown")).toBeVisible();
  await link(page, "← Back to statements").click();
  date = "Sat, 02 Mar 2024 01:00:00 GMT";
  await link(page, "Return to previous request").click();
  await expect(page.getByText("File expired")).toBeVisible();
  await button(page, "Retry original resend").click();
  await expect(page.getByText("Resend queued")).toBeVisible();
  const [a, b] = calls(backend, detail + "/resend");
  expect(a.headers["idempotency-key"]).toBe(b.headers["idempotency-key"]);
  await expect(button(page, "Resend by email")).toHaveCount(0);
  date = serverDate;
  backend.handlers.set(detail + "/file", (route) =>
    route.fulfill({ status: 410, json: { code: "STATEMENT_FILE_EXPIRED" } }),
  );
  await button(page, "Refresh statement").click();
  await button(page, "Download PDF").click();
  await expect(page.getByText(/No file saved/)).toBeVisible();
  await expect(button(page, "Download PDF")).toHaveCount(0);
  await expect(button(page, "Resend by email")).toHaveCount(0);
});
test("safe customer deep link reauthorizes after sign-in", async ({
  page,
  backend,
}) => {
  setup(backend);
  authHandlers(backend);
  backend.handlers.set(refresh, (route) =>
    route.fulfill({ status: 401, json: { code: "INVALID_REFRESH_TOKEN" } }),
  );
  await page.goto(history + "/transactions/AbC_01");
  await fillForm(page, { "User ID": syntheticId, Password: originalPassword });
  await page.getByLabel("Password", { exact: true }).press("Enter");
  await typeCode(page);
  await expect(button(page, "Copy reference")).toBeVisible();
  expect(calls(backend, transactions + "/AbC_01")).toHaveLength(1);
});
for (const role of ["ADMIN", "MANAGER"])
  test(role + " cannot read customer records", async ({ page, backend }) => {
    verified(backend, role);
    await page.goto(history);
    await expect(
      page.getByRole("heading", { name: "Customer sign in" }),
    ).toBeVisible();
    expect(calls(backend, transactions)).toHaveLength(0);
  });
test("a filter change ignores a delayed page and a denial clears visible results", async ({
  page,
  backend,
}) => {
  setup(backend);
  const wait = deferred();
  const items = Array.from({ length: 20 }, (_, i) => ({
    ...event,
    transactionReference: "txn_" + i,
  }));
  backend.handlers.set(transactions, async (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get("status") === "FAILED")
      return route.fulfill({ json: accountPage([]) });
    if (params.get("page") === "1") {
      await wait.promise;
      return route.fulfill({ json: accountPage([event], 1, 21) });
    }
    return route.fulfill({ json: accountPage(items, 0, 21) });
  });
  await page.goto(history);
  await button(page, "Load more").click();
  await expect.poll(() => calls(backend, transactions).length).toBe(2);
  await page.getByLabel("Status").selectOption("FAILED");
  await button(page, "Apply").click();
  await expect(page.getByText("No matching transactions")).toBeVisible();
  wait.resolve();
  await expect(page.getByText("AbC_01")).toHaveCount(0);
  await button(page, "Reset").click();
  await expect(page.getByText("txn_0")).toBeVisible();
  backend.handlers.set(transactions, (route) =>
    route.fulfill({ status: 403, json: { code: "ACCESS_DENIED" } }),
  );
  await button(page, "Refresh history").click();
  await expect(page.getByText("Unable to load transactions")).toBeVisible();
  await expect(page.getByText("txn_0")).toHaveCount(0);
});
test("a later account page is selectable and a single account filter uses the unified endpoint", async ({
  page,
  backend,
}) => {
  setup(backend);
  const rows = Array.from({ length: 20 }, (_, i) => accountRow(i + 1));
  backend.handlers.set(accountsApiPath, (route) => {
    const page = Number(
      new URL(route.request().url()).searchParams.get("page"),
    );
    return route.fulfill({
      json: accountPage(
        page ? [accountRow(21, { status: "CLOSED" })] : rows,
        page,
        21,
      ),
    });
  });
  backend.handlers.set(transactions, (route) => {
    const { searchParams } = new URL(route.request().url());
    return route.fulfill({
      json: accountPage(searchParams.has("accountId") ? [] : [event]),
    });
  });
  await page.goto(history);
  await button(page, "Load more accounts").click();
  await page
    .getByRole("combobox", { name: "Account", exact: true })
    .selectOption(accountId(21));
  await button(page, "Apply").click();
  await expect(page.getByText("No matching transactions")).toBeVisible();
  expect(query(calls(backend, transactions).at(-1))).toEqual({
    accountId: accountId(21),
    page: "0",
    pageSize: "20",
  });
  await button(page, "Reset").click();
  await expect(page.getByText("Between your accounts")).toBeVisible();
});
test("retains the first page during a transient failure and retries only the failed page", async ({
  page,
  backend,
}) => {
  setup(backend);
  const items = Array.from({ length: 20 }, (_, i) => ({
    ...event,
    transactionReference: "T_" + i,
  }));
  let second = 0;
  backend.handlers.set(transactions, (route) => {
    const page = Number(
      new URL(route.request().url()).searchParams.get("page"),
    );
    if (!page) return route.fulfill({ json: accountPage(items, 0, 21) });
    if (++second === 1)
      return route.fulfill({ status: 503, json: { code: "UNAVAILABLE" } });
    return route.fulfill({ json: accountPage([event], 1, 21) });
  });
  await page.goto(history);
  await button(page, "Load more").click();
  await expect(page.getByText("T_0", { exact: true })).toBeVisible();
  await button(page, "Retry loading more").click();
  await expect(page.getByText("End of transactions")).toBeVisible();
  await expect(page.getByRole("heading", { name: "1 Mar 2024" })).toHaveCount(
    1,
  );
  expect(calls(backend, transactions).map((c) => query(c).page)).toEqual([
    "0",
    "1",
    "1",
  ]);
  await page.getByRole("link", { name: /AbC_01/ }).click();
  await link(page, "← Back to History").click();
  await expect(page.getByText("AbC_01")).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => window.scrollY))
    .toBeGreaterThan(100);
});
function retryInPanel(page, heading) {
  const panel = page.locator("section.state-panel").filter({
    has: page.getByRole("heading", { name: heading, exact: true }),
  });
  return button(panel, "Try again");
}

const inactiveGuidance = (page) =>
  page.getByRole("heading", {
    name: "You don’t have an active account",
    exact: true,
  });

async function startTransactionWait(page, backend) {
  setup(backend);
  await page.clock.install({ time: Date.now() });
  backend.handlers.set(transactions, (route) =>
    route.fulfill({
      status: 429,
      headers: { "retry-after": "60" },
      json: { code: "LIMIT_REACHED" },
    }),
  );
  const retry = retryInPanel(page, "Unable to load transactions");
  await page.goto(history);
  await expect(retry).toHaveCount(1);
  await expect(retry).toBeVisible();
  await expect(retry).toHaveAttribute("aria-disabled", "true");
  expect(calls(backend, transactions)).toHaveLength(1);
  return retry;
}

async function retryAfterDeadline(page, backend, retry) {
  const accountReads = calls(backend, accountsApiPath).length;
  const dashboardReads = calls(backend, dashboardApiPath).length;
  expect(calls(backend, transactions)).toHaveLength(1);
  await page.clock.fastForward(61000);
  await expect(retry).toHaveAttribute("aria-disabled", "false");
  await expect(retry).toHaveCount(1);
  await expect(retry).toBeVisible();
  expect(calls(backend, transactions)).toHaveLength(1);
  backend.handlers.set(transactions, (route) =>
    route.fulfill({ json: accountPage([]) }),
  );
  await retry.click();
  await expect(page.getByText("No matching transactions")).toBeVisible();
  expect(calls(backend, transactions)).toHaveLength(2);
  expect(calls(backend, accountsApiPath)).toHaveLength(accountReads);
  expect(calls(backend, dashboardApiPath)).toHaveLength(dashboardReads);
}

test("history waits survive filters and navigation, with an explicit retry after the deadline", async ({
  page,
  backend,
}) => {
  const retry = await startTransactionWait(page, backend);
  const guidance = inactiveGuidance(page);
  await expect(guidance).toBeVisible();
  await page.getByLabel("Status").selectOption("FAILED");
  await button(page, "Apply").click();
  await expect(
    page.getByRole("status").filter({ hasText: "Failed" }),
  ).toBeVisible();
  await expect(retry).toHaveAttribute("aria-disabled", "true");
  expect(calls(backend, transactions)).toHaveLength(1);
  await link(page, "Home").click();
  await expect(
    page.getByRole("heading", { name: "Customer dashboard" }),
  ).toBeVisible();
  await expect(guidance).toBeVisible();
  await link(page, "History").click();
  await expect(retry).toHaveAttribute("aria-disabled", "true");
  // The clock jump also advances the transport timeout for in-flight reads.
  await expect(guidance).toBeVisible();
  await retryAfterDeadline(page, backend, retry);
  expect(query(calls(backend, transactions)[1]).status).toBe("FAILED");
  await expect(guidance).toBeVisible();
});

test("history keeps an independent retry for unavailable account guidance", async ({
  page,
  backend,
}) => {
  backend.handlers.set(dashboardApiPath, (route) =>
    route.fulfill({ status: 503, json: { code: "UNAVAILABLE" } }),
  );
  const retry = await startTransactionWait(page, backend);
  const retryGuidance = retryInPanel(page, "Information unavailable");
  await expect(retryGuidance).toBeVisible();
  await expect(retryGuidance).toHaveAttribute("aria-disabled", "false");
  await expect(retry).toHaveAttribute("aria-disabled", "true");
  expect(calls(backend, accountsApiPath)).toHaveLength(1);
  expect(calls(backend, dashboardApiPath)).toHaveLength(1);

  await retryAfterDeadline(page, backend, retry);
  await expect(retryGuidance).toBeVisible();
  await expect(retryGuidance).toHaveAttribute("aria-disabled", "false");
  backend.handlers.set(dashboardApiPath, (route) =>
    route.fulfill({ json: emptyDashboard() }),
  );
  await retryGuidance.click();
  await expect(inactiveGuidance(page)).toBeVisible();
  await expect(retryGuidance).toHaveCount(0);
  expect(calls(backend, accountsApiPath)).toHaveLength(1);
  expect(calls(backend, dashboardApiPath)).toHaveLength(2);
  expect(calls(backend, transactions)).toHaveLength(2);
});
test("statement filters use UTC boundaries and show limit failures without invented criteria", async ({
  page,
  backend,
}) => {
  setup(backend);
  const failed = {
    ...accepted,
    status: "FAILED",
    failureCode: "STATEMENT_LIMIT_EXCEEDED",
    format: "CSV",
  };
  list(backend, [failed]);
  await page.goto(statements);
  await expect(page.getByText(/shorter date range/)).toBeVisible();
  await page.getByLabel("Statement format").selectOption("CSV");
  await page.getByLabel("Status").selectOption("FAILED");
  await page.getByLabel("Sort").selectOption("requestedAt,asc");
  await fillForm(page, {
    "Requested Start date (IST)": "2024-03-01",
    "Requested End date (IST)": "2024-03-01",
  });
  await button(page, "Apply").click();
  await expect
    .poll(
      () =>
        calls(backend, requests).filter((c) => query(c).pageSize === "20")
          .length,
    )
    .toBe(2);
  expect(query(calls(backend, requests).at(-1))).toEqual({
    status: "FAILED",
    format: "CSV",
    sort: "requestedAt,asc",
    from: "2024-02-29T18:30:00.000Z",
    until: "2024-03-01T18:30:00.000Z",
    page: "0",
    pageSize: "20",
  });
  backend.handlers.set(detail, (route) => route.fulfill({ json: failed }));
  await page.getByRole("link", { name: /CSV statement/ }).click();
  await expect(page.getByText(/shorter date range/)).toBeVisible();
  await expect(button(page, "Download CSV")).toHaveCount(0);
  await expect(page.getByText(/Account ending/)).toHaveCount(0);
  await theme(page, "Light");
  await accessibility(page);
});
test("structured resend wait is specific to the statement, not downloads or other requests", async ({
  page,
  backend,
}) => {
  setup(backend);
  await page.clock.install({ time: Date.now() });
  const other = accountId(81);
  list(backend, [{ ...ready, statementRequestId: other }, { ...ready }]);
  for (const key of [id, other])
    backend.handlers.set(requests + "/" + key, (route) =>
      route.fulfill({
        headers: { date: serverDate },
        json: { ...ready, statementRequestId: key },
      }),
    );
  backend.handlers.set(detail + "/resend", (route) =>
    route.fulfill({
      status: 429,
      headers: { date: serverDate },
      json: {
        code: "STATEMENT_RESEND_LIMIT_REACHED",
        details: {
          retryAfterSeconds: 60,
          nextAllowedAt: "2024-03-01T02:01:00Z",
        },
      },
    }),
  );
  await page.goto(statements + "/" + id);
  await button(page, "Resend by email").click();
  await button(page, "Confirm resend").click();
  await expect(button(page, "Resend by email")).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await expect(button(page, "Download PDF")).toHaveAttribute(
    "aria-disabled",
    "false",
  );
  await link(page, "← Back to statements").click();
  await page
    .getByRole("link", { name: /PDF statement/ })
    .first()
    .click();
  await expect(button(page, "Resend by email")).toHaveAttribute(
    "aria-disabled",
    "false",
  );
  await page.goBack();
  await page
    .getByRole("link", { name: /PDF statement/ })
    .last()
    .click();
  await expect(button(page, "Resend by email")).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await page.clock.fastForward(61000);
  await expect(button(page, "Resend by email")).toHaveAttribute(
    "aria-disabled",
    "false",
  );
  expect(calls(backend, detail + "/resend")).toHaveLength(1);
});
test("a late download after leaving the route cannot save bytes", async ({
  page,
  backend,
}) => {
  setup(backend);
  const pending = deferred();
  const downloads = [];
  page.on("download", (d) => downloads.push(d));
  backend.handlers.set(detail, (route) =>
    route.fulfill({ headers: { date: serverDate }, json: ready }),
  );
  backend.handlers.set(detail + "/file", async (route) => {
    await pending.promise;
    return route.fulfill({
      body: pdfBytes(),
      headers: {
        "content-type": "application/pdf",
        "content-disposition": "attachment",
        "cache-control": "no-store, private",
        "x-content-type-options": "nosniff",
      },
    });
  });
  await page.goto(statements + "/" + id);
  await button(page, "Download PDF").click();
  await expect.poll(() => calls(backend, detail + "/file").length).toBe(1);
  await link(page, "History").click();
  await expect(page.getByText("Between your accounts")).toBeVisible();
  pending.resolve();
  await page.goBack();
  await expect(button(page, "Download PDF")).toBeVisible();
  expect(downloads).toHaveLength(0);
});
test("a fresh account denial prevents submission and permits a separate new review", async ({
  page,
  backend,
}) => {
  setup(backend);
  list(backend);
  await page.goto(statements);
  await page.getByRole("checkbox", { name: /0001/ }).check();
  await fillForm(page, {
    "Start date (IST)": "2024-03-01",
    "End date (IST)": "2024-03-02",
  });
  await button(page, "Review request").click();
  await expect(
    page.getByText("Choose an end date no later than today in India."),
  ).toBeVisible();
  await page.getByLabel("End date (IST)", { exact: true }).fill("2024-03-01");
  await button(page, "Review request").click();
  backend.handlers.set(accountsApiPath + "/" + accountId(1), (route) =>
    route.fulfill({ status: 404, json: { code: "ACCOUNT_NOT_FOUND" } }),
  );
  await button(page, "Submit request").click();
  await expect(page.getByText("This resource is unavailable.")).toBeVisible();
  expect(
    calls(backend, requests).filter((c) => c.method === "POST"),
  ).toHaveLength(0);
  await expect(button(page, "Review request")).toBeVisible();
});
test("a pending statement cannot be submitted when the bank rejects creation after review", async ({
  page,
  backend,
}) => {
  setup(backend);
  list(backend);
  const read = backend.handlers.get(requests);
  backend.handlers.set(requests, (route) => {
    if (route.request().method() === "GET") return read(route);
    list(backend, [accepted]);
    return route.fulfill({
      status: 409,
      json: { code: "STATEMENT_ALREADY_PENDING", message: "raw detail" },
    });
  });
  await page.goto(statements);
  await page.getByRole("checkbox", { name: /0002/ }).check();
  await page
    .getByRole("combobox", { name: "Format", exact: true })
    .selectOption("CSV");
  await page
    .getByRole("combobox", { name: "Direction", exact: true })
    .selectOption("INCOMING");
  await fillForm(page, {
    "Start date (IST)": "2024-02-29",
    "End date (IST)": "2024-03-01",
  });
  await button(page, "Review request").click();
  await button(page, "Submit request").evaluate((element) => {
    element.click();
    element.click();
  });
  await expect(page.getByText("Statement pending")).toBeVisible();
  await expect(page.getByText(/raw detail/)).toHaveCount(0);
  const writes = calls(backend, requests).filter((c) => c.method === "POST");
  expect(writes).toHaveLength(1);
  expect(JSON.parse(writes[0].body)).toEqual({
    accountIds: [accountId(2)],
    format: "CSV",
    direction: "INCOMING",
    from: "2024-02-29",
    until: "2024-03-02",
  });
});
test("file renewal rechecks ownership and suppresses a newly unavailable attachment", async ({
  page,
  backend,
}) => {
  setup(backend);
  const file = detail + "/file";
  backend.handlers.set(detail, (route) =>
    calls(backend, detail).length > 2
      ? route.fulfill({ status: 404, json: { code: "STATEMENT_NOT_FOUND" } })
      : route.fulfill({ headers: { date: serverDate }, json: ready }),
  );
  backend.handlers.set(file, (route) =>
    route.fulfill({
      status: 401,
      headers: { "www-authenticate": 'Bearer error="invalid_token"' },
      json: { code: "AUTHENTICATION_REQUIRED" },
    }),
  );
  await page.goto(statements + "/" + id);
  await button(page, "Download PDF").click();
  await expect(page.getByText(/No file saved/)).toBeVisible();
  await expect(page.getByText("PDF statement")).toHaveCount(0);
  await expect(button(page, "Download PDF")).toHaveCount(0);
  expect(calls(backend, refresh)).toHaveLength(2);
  expect(calls(backend, file)).toHaveLength(1);
});
test("pending detail refreshes once on demand after reconnect", async ({
  page,
  backend,
}) => {
  setup(backend);
  await page.clock.install({ time: Date.now() });
  backend.handlers.set(detail, (route) =>
    route.fulfill({
      headers: { date: serverDate },
      json: calls(backend, detail).length === 1 ? accepted : ready,
    }),
  );
  await page.goto(statements + "/" + id);
  await expect(
    page.getByText(
      "Generation normally runs overnight. Select Refresh statement to check progress.",
    ),
  ).toBeVisible();
  await page.context().setOffline(true);
  await expect(button(page, "Refresh statement")).toBeDisabled();
  await page.clock.runFor(50_000);
  expect(calls(backend, detail)).toHaveLength(1);
  await page.context().setOffline(false);
  await expect(button(page, "Refresh statement")).toBeEnabled();
  expect(calls(backend, detail)).toHaveLength(1);
  await button(page, "Refresh statement").evaluate((control) => {
    control.click();
    control.click();
  });
  await expect(button(page, "Download PDF")).toBeVisible();
  await page.clock.runFor(50_000);
  expect(calls(backend, detail)).toHaveLength(2);
});

test("statement resend closes before download at the bank cutoff", async ({
  page,
  backend,
}) => {
  setup(backend);
  await page.clock.install({ time: Date.now() });
  const date = new Date(Date.parse(ready.expiresAt) - 110_000).toUTCString();
  backend.handlers.set(detail, (route) =>
    route.fulfill({ headers: { date }, json: ready }),
  );
  await page.goto(statements + "/" + id);
  await button(page, "Resend by email").click();
  await expect(button(page, "Confirm resend")).toBeVisible();
  const initial = backend.calls.length;
  await page.clock.runFor(6_000);
  await page.evaluate(() => {
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(button(page, "Confirm resend")).toHaveCount(0);
  await expect(button(page, "Resend by email")).toHaveCount(0);
  await expect(button(page, "Download PDF")).toBeEnabled();
  expect(backend.calls).toHaveLength(initial);
});

test("statement expiry withholds download and resend before a suspended tab repaints", async ({
  page,
  backend,
}) => {
  setup(backend);
  const now = Math.floor(Date.now() / 1000) * 1000;
  await page.clock.install({ time: now });
  const shortWindow = new Date(
    Date.parse(ready.expiresAt) - 120_000,
  ).toUTCString();
  backend.handlers.set(detail, (route) =>
    route.fulfill({ headers: { date: shortWindow }, json: ready }),
  );
  await page.goto(statements + "/" + id);
  const download = button(page, "Download PDF");
  await expect(download).toBeEnabled();
  await button(page, "Resend by email").click();
  await expect(button(page, "Confirm resend")).toBeVisible();
  const initial = backend.calls.length;
  // A wall-clock jump can precede the next animation frame or clock callback.
  await page.clock.setSystemTime(now + 121_000);
  await page.evaluate(() => {
    for (const control of document.querySelectorAll("button")) {
      if (
        ["Download PDF", "Confirm resend"].includes(control.textContent.trim())
      )
        control.click();
    }
    window.dispatchEvent(
      new PageTransitionEvent("pageshow", { persisted: true }),
    );
  });
  await expect(page.getByText("File expired", { exact: true })).toBeVisible();
  await expect(page.getByRole("main").locator(".status-badge")).toHaveText(
    "Ready",
  );
  await expect(download).toHaveCount(0);
  await expect(button(page, "Confirm resend")).toHaveCount(0);
  expect(backend.calls).toHaveLength(initial);
});

test("a scheduling 503 leaves statement creation unconfirmed without passive retries", async ({
  page,
  backend,
}) => {
  setup(backend);
  list(backend);
  await page.clock.install({ time: Date.now() });
  const read = backend.handlers.get(requests);
  backend.handlers.set(requests, (route) => {
    if (route.request().method() === "GET") return read(route);
    return route.fulfill({
      status: 503,
      headers: { "retry-after": "20" },
      json: { code: "WORK_SCHEDULING_UNAVAILABLE" },
    });
  });
  await page.goto(statements);
  await page.getByRole("checkbox", { name: /0001/ }).check();
  await fillForm(page, {
    "Start date (IST)": "2024-02-29",
    "End date (IST)": "2024-03-01",
  });
  await button(page, "Review request").click();
  await button(page, "Submit request").click();
  await expect(page.getByText("Outcome unknown")).toBeVisible();
  const retry = button(page, "Retry original request");
  await expect(retry).toBeDisabled();
  // Four entry reads, three eligibility checks, one POST and four
  // reconciliation reads. Only the explicit retry may send another POST.
  await expect.poll(() => calls(backend, requests).length).toBe(12);
  const initial = backend.calls.length;
  await page.clock.runFor(50_000);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(retry).toBeEnabled();
  expect(backend.calls).toHaveLength(initial);
  const writes = calls(backend, requests).filter((c) => c.method === "POST");
  expect(writes).toHaveLength(1);
  await retry.click();
  await expect
    .poll(
      () => calls(backend, requests).filter((c) => c.method === "POST").length,
    )
    .toBe(2);
  await expect(retry).toBeDisabled();
  const replay = calls(backend, requests).filter((c) => c.method === "POST");
  expect(replay).toHaveLength(2);
  expect(replay[1].body).toBe(writes[0].body);
  expect(replay[1].headers["idempotency-key"]).toBe(
    writes[0].headers["idempotency-key"],
  );
});

test("statement detail keeps Retry-After across navigation and retries only on demand", async ({
  page,
  backend,
}) => {
  setup(backend);
  list(backend, [accepted]);
  const now = Math.floor(Date.now() / 1000) * 1000;
  await page.clock.install({ time: now });
  let limited = true;
  backend.handlers.set(detail, (route) =>
    limited
      ? route.fulfill({
          status: 503,
          headers: {
            date: new Date(now).toUTCString(),
            "retry-after": new Date(now + 20_000).toUTCString(),
          },
          json: { code: "STATEMENT_SERVICE_UNAVAILABLE" },
        })
      : route.fulfill({ headers: { date: serverDate }, json: accepted }),
  );
  await page.goto(statements + "/" + id);
  const refreshDetail = button(page, "Refresh statement");
  const wait = page
    .getByRole("alert")
    .filter({ hasText: "Retry becomes available" });
  await expect(wait).toBeVisible();
  await expect(refreshDetail).toBeDisabled();
  await link(page, "← Back to statements").click();
  await page.getByRole("link", { name: /PDF statement Requested/ }).click();
  await expect(wait).toBeVisible();
  await expect(refreshDetail).toBeDisabled();
  expect(calls(backend, detail)).toHaveLength(1);
  limited = false;
  await page.clock.fastForward(21_000);
  await expect(refreshDetail).toBeEnabled();
  expect(calls(backend, detail)).toHaveLength(1);
  await refreshDetail.click();
  await expect(page.getByRole("main").locator(".status-badge")).toHaveText(
    "Requested",
  );
  expect(calls(backend, detail)).toHaveLength(2);
});
