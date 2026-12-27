// @vitest-environment node
import { expect, it, vi } from "vitest";
import { safeReturnPath } from "@/app/paths";
import { createTransport } from "@/shared/http/client";
import { formatInr } from "@/shared/format";
import {
  isHistoryRead,
  isStatementFile,
  isStatementWrite,
  statementFilePath,
  resendPath,
  accountHistoryApiPath,
  istStart,
  businessDay,
  nextDay,
  dayMs,
} from "@/shared/http/history-paths";
import { readStatementFile } from "@/shared/http/statement-file";
import { accountId, accountPage } from "../../../tests/customer-data";
import {
  parseHistoryPage,
  parseStatementPage,
  parseStatement,
  parseAcceptance,
  parseTransaction,
  combinePages,
} from "./history-contract";
import { eligibility, available } from "./statement-operation";

const id = accountId(1),
  other = accountId(2);
const params = { page: 0, pageSize: 20 };
const base = {
  transactionReference: "T_001",
  transactionType: "ACCOUNT_TRANSFER",
  transferMethod: "UPI",
  status: "SUCCESS",
  amount: "12345678901234567.89",
  fees: 1,
  transactionAt: "2024-02-29T18:30:00.000001Z",
  sourceAccount: {
    accountId: id,
    accountNumber: "000000000012",
    ifsc: "APEX0000001",
  },
  destination: { accountHolderName: "Example" },
  accountEffects: [
    { accountId: id, direction: "DEBIT", amount: "12345678901234568.89" },
  ],
};
const accepted = {
  statementRequestId: id,
  status: "REQUESTED",
  format: "CSV",
  requestedAt: base.transactionAt,
};
const ready = {
  ...accepted,
  status: "READY",
  readyAt: "2024-03-01T00:00:00.123456Z",
  expiresAt: "2024-03-02T00:00:00.123456Z",
  failureCode: null,
};
const criteria = {
  accountIds: [id, other],
  format: "CSV",
  from: "2024-02-29",
  until: "2024-03-01",
  direction: "ALL",
};
const post = {
  path: "/statements",
  method: "POST",
  headers: { "Idempotency-Key": other },
  body: criteria,
};

it("limits return targets to authorized exact paths", () => {
  const path = "/customer/history";
  for (const suffix of [
    "",
    "/accounts/" + id,
    "/statements",
    "/transactions/T_001",
    "/statements/" + id,
  ]) {
    expect(safeReturnPath(path + suffix, "CUSTOMER")).toBe(path + suffix);
    for (const role of ["MANAGER", "ADMIN", "OTHER"])
      expect(safeReturnPath(path + suffix, role)).toBeNull();
  }
  for (const suffix of [
    "/",
    "/statements/../file",
    "/transactions/a%2Fb",
    "/transactions/A?x",
    "/transactions/abc#x",
    "/transactions/" + "x".repeat(65),
    "/accounts/" + id + "/extra",
    "/statements/" + id + "/file",
  ])
    expect(safeReturnPath(path + suffix, "CUSTOMER")).toBeNull();
});
it("accepts only canonical query keys and dates, including an inclusive leap day", () => {
  const filters = {
    ...params,
    accountId: id,
    direction: "INCOMING",
    status: "SUCCESS",
    transactionType: "ACCOUNT_TRANSFER",
    transferMethod: "UPI",
    from: "2024-02-29",
    to: "2024-02-29",
  };
  const path = "/transactions";
  expect(isHistoryRead({ path, params: filters })).toBe(true);
  expect(
    isHistoryRead({ path: accountHistoryApiPath(id), params: filters }),
  ).toBe(false);
  for (const extra of [
    { from: "2023-02-29" },
    { to: "2024-02-28" },
    { status: "ALL" },
    { transferMethod: "PHONE" },
    { page: -1 },
    { pageSize: 21 },
    { cardId: id },
    { sort: "desc" },
    { direction: ["INCOMING"] },
    { accountId: "" },
    { search: "x" },
  ])
    expect(isHistoryRead({ path, params: { ...filters, ...extra } })).toBe(
      false,
    );
  for (const value of ["2024-02-29", "2024-12-31"])
    expect(businessDay(istStart(value))).toBe(value);
  expect(nextDay("2024-02-29")).toBe("2024-03-01");
  expect(istStart("2024-03-01")).toBe("2024-02-29T18:30:00.000Z");
  expect(
    isHistoryRead({ path: "/statements", params: { ...params, page: 1001 } }),
  ).toBe(false);
  expect(
    isHistoryRead({
      path: "/statements",
      params: {
        ...params,
        from: accepted.requestedAt,
        until: accepted.requestedAt,
      },
    }),
  ).toBe(false);
});
it("rejects unexpected writes, keys, media, headers and body shapes", async () => {
  expect(isStatementWrite(post)).toBe(true);
  expect(
    isStatementWrite({ ...post, path: resendPath(id), body: undefined }),
  ).toBe(true);
  for (const extra of [
    { accountIds: [id, id] },
    { accountIds: [] },
    { from: "0000-01-01" },
    { until: "2024-02-29" },
    { email: "test" },
    { direction: "DEBIT" },
  ])
    expect(isStatementWrite({ ...post, body: { ...criteria, ...extra } })).toBe(
      false,
    );
  const file = { path: statementFilePath(id), responseMedia: "CSV" };
  expect(isStatementFile(file)).toBe(true);
  const request = vi.fn();
  const transport = createTransport({ request });
  for (const args of [
    { ...file, params: {} },
    { ...file, headers: {} },
    { ...file, responseMedia: "blob" },
    { ...file, path: "/transactions/T" },
    { ...post, headers: {} },
    { ...post, method: "PATCH" },
    { ...post, path: "/Statements" },
    { ...post, path: resendPath(id), body: {} },
    { path: "/transactions/T", params: {} },
    { path: "/transactions/T", body: null },
    { path: "/accounts/" + id + "/transactions/extra" },
    { path: "/transactions/../a" },
  ])
    await expect(transport(args, "token")).rejects.toThrow();
  await expect(transport(file)).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
});
it("preserves exact numeric JSON, masks leading zero snapshots and rejects quoted wire amounts", async () => {
  const response = {
    status: 200,
    headers: { "content-type": "application/json" },
    data: JSON.stringify(base).replaceAll(/"(\d+\.\d+)"/g, "$1"),
  };
  const request = vi.fn(() => response);
  const transport = createTransport({ request });
  const read = () => transport({ path: "/transactions/T_001" }, "token");
  const item = parseTransaction((await read()).data, base.transactionReference);
  expect(formatInr(item.amount)).toBe("₹12,34,56,78,90,12,34,567.89");
  expect(item.sourceAccount.maskedAccountNumber).toBe("****0012");
  expect(JSON.stringify(item)).not.toContain("000000000012");
  expect(item.accountEffects[0].amount).toBe(base.accountEffects[0].amount);
  response.data = JSON.stringify(base);
  expect((await read()).error.status).toBe("INVALID_RESPONSE");
});
it.each([
  "ACCOUNT_INITIAL_FUNDING",
  "DEBIT_CARD_PURCHASE",
  "CREDIT_CARD_PAYMENT",
  "CREDIT_CARD_CREDIT_SETTLEMENT",
  "LOAN_DISBURSEMENT",
  "LOAN_PAYMENT",
])("accepts %s with optional participants and no rail", (transactionType) => {
  const item = {
    ...base,
    transactionType,
    transferMethod: undefined,
    sourceAccount: {},
    destination: undefined,
    accountEffects: [],
    ...(transactionType.startsWith("LOAN") && { loanId: id }),
  };
  const parsed = parseTransaction(item, "T_001");
  expect(parsed.transactionType).toBe(transactionType);
  expect(parsed).not.toHaveProperty("loanId");
});
it("rejects leaked fields, invalid references, mismatched scope and external UPI details", () => {
  for (const extra of [
    { destination: { accountNumber: "123456789012" } },
    { destination: { ifsc: "APEX0000001" } },
    { destination: { phoneNumber: "1234" } },
    { destination: { upiAddress: "test@example" } },
    { ledgerId: id },
    { accountEffects: [{ ...base.accountEffects[0], previousBalance: 1 }] },
    { fees: null },
    { fees: -1 },
    { transactionAt: "2024-02-30T01:00:00Z" },
    { transferMethod: "PHONE" },
    { accountEffects: [{ ...base.accountEffects[0], accountId: other }] },
  ])
    expect(parseTransaction({ ...base, ...extra }, "T_001")).toBeNull();
  expect(parseTransaction(base, "t_001")).toBeNull();
  expect(parseHistoryPage(accountPage([base]), params, other)).toBeNull();
  expect(
    parseTransaction(
      {
        ...base,
        transferMethod: "ACCOUNT_IFSC",
        destination: { accountNumber: "000000000111", ifsc: "APEX0000002" },
      },
      "T_001",
    ).destination.maskedAccountNumber,
  ).toBe("****0111");
});
it("keeps both owned effects once and failed outgoing requests without a posting", () => {
  const own = {
    ...base,
    transferMethod: "OWN_ACCOUNT",
    destination: { accountId: other },
    accountEffects: [
      ...base.accountEffects,
      { direction: "CREDIT", amount: base.amount, accountId: other },
    ],
  };
  for (const direction of ["INCOMING", "OUTGOING"])
    expect(
      parseHistoryPage(accountPage([own]), { ...params, direction }).items,
    ).toHaveLength(1);
  expect(parseHistoryPage(accountPage([own]), params, id)).toBeNull();
  const failed = {
    ...base,
    status: "FAILED",
    fees: 0,
    accountEffects: [],
    failureReason: "<internal error>",
  };
  expect(
    parseHistoryPage(
      accountPage([failed]),
      { ...params, direction: "OUTGOING" },
      id,
    ).items[0].failureReason,
  ).toBe("The bank could not complete this transaction.");
  expect(
    parseHistoryPage(accountPage([failed]), {
      ...params,
      direction: "INCOMING",
    }),
  ).toBeNull();
  expect(
    parseTransaction(
      { ...failed, accountEffects: base.accountEffects },
      "T_001",
    ),
  ).toBeNull();
});
it("preserves timestamp ties and detects count shifts, ordering errors and conflicting overlaps", () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({
    ...base,
    transactionReference: "T_" + i,
  }));
  const page = parseHistoryPage(accountPage(rows, 0, 21), params);
  expect(page.items.map((x) => x.transactionReference)).toEqual(
    rows.map((x) => x.transactionReference),
  );
  const next = (item) =>
    parseHistoryPage(
      accountPage([item], 1, 21),
      { ...params, page: 1 },
      undefined,
      page,
    );
  expect(combinePages([page, next(rows[19])])).toHaveLength(20);
  expect(combinePages([page, next({ ...rows[19], fees: 2 })])).toBeNull();
  expect(
    next({ ...base, transactionAt: "2024-02-29T18:30:00.000002Z" }),
  ).toBeNull();
  expect(parseHistoryPage(accountPage(rows, 0, 20), params)).toBeTruthy();
  for (const extra of [
    { totalPages: 1 },
    { page: 1 },
    { totalElements: 19 },
    { items: [...rows.slice(1), rows[1]] },
  ])
    expect(parseHistoryPage({ ...page, ...extra }, params)).toBeNull();
  expect(
    parseHistoryPage(
      accountPage([base], 1, 22),
      { ...params, page: 1 },
      undefined,
      page,
    ),
  ).toBeNull();
});
it("validates metadata, UTC ordering, exact 24-hour deadlines and narrow receipts", () => {
  expect(parseStatement(ready, id)).toEqual(ready);
  expect(parseStatement(accepted, id).readyAt).toBeNull();
  expect(
    parseStatement(
      {
        ...accepted,
        status: "FAILED",
        failureCode: "STATEMENT_LIMIT_EXCEEDED",
      },
      id,
    ),
  ).toBeTruthy();
  for (const extra of [
    { email: "private" },
    { status: "PROCESSING" },
    { requestedAt: "2024-03-01T00:00:00.123457Z" },
    { expiresAt: "2024-03-02T00:00:00.123455Z" },
    { failureCode: "STATEMENT_GENERATION_FAILED" },
    { readyAt: null },
    { statementRequestId: other },
  ])
    expect(parseStatement({ ...ready, ...extra }, id)).toBeNull();
  const items = [accepted, { ...accepted, statementRequestId: other }];
  expect(parseStatementPage(accountPage(items), params)).toBeNull();
  expect(
    parseStatementPage(accountPage(items), {
      ...params,
      sort: "requestedAt,asc",
    }),
  ).toBeTruthy();
  expect(
    parseStatementPage(accountPage(items), {
      ...params,
      sort: "requestedAt,asc",
      until: accepted.requestedAt,
    }),
  ).toBeNull();
  expect(parseAcceptance(accepted, { body: criteria })).toEqual(accepted);
  expect(
    parseAcceptance({ ...accepted, format: "PDF" }, { body: criteria }),
  ).toBeNull();
  expect(
    parseAcceptance({ statementRequestId: other, resendRequestId: id }, { id }),
  ).toBeNull();
});
it("bases availability on the bank clock, pending status and READY expiry", () => {
  const clock = {
    server: Date.parse(ready.readyAt),
    wall: Date.now(),
    mono: performance.now(),
  };
  const empty = { items: [], clock };
  expect(available({ ...ready, clock })).toBe(true);
  expect(eligibility([empty, empty, { items: [ready], clock }]).allowed).toBe(
    false,
  );
  expect(eligibility([{ items: [accepted] }, empty, empty]).allowed).toBe(
    false,
  );
  expect(
    eligibility([
      empty,
      empty,
      { items: [ready], clock: { ...clock, server: clock.server + dayMs + 1 } },
    ]).allowed,
  ).toBe(true);
  expect(
    available({ ...ready, clock: { ...clock, server: clock.server + dayMs } }),
  ).toBe(false);
});
it("combines only valid server-relative cooldowns and retry headers", async () => {
  const response = {
    status: 429,
    headers: {
      "content-type": "application/json",
      date: "Fri, 01 Mar 2024 02:00:00 GMT",
    },
    data: "",
  };
  const transport = createTransport({ request: () => response });
  const wait = async (details, code = "STATEMENT_REQUEST_LIMIT_REACHED") => {
    response.data = JSON.stringify({ code, details, message: "private" });
    const now = Date.now();
    const result = await transport(post, "token");
    expect(result.error.message).not.toBe("private");
    return result.retryAt ? result.retryAt - now : 0;
  };
  const details = {
    retryAfterSeconds: 10,
    nextAllowedAt: "2024-03-01T02:00:30Z",
  };
  expect(await wait(details)).toBeGreaterThanOrEqual(30000);
  expect(await wait({ ...details, retryAfterSeconds: -1 })).toBe(0);
  expect(await wait({ ...details, nextAllowedAt: "bad" })).toBe(0);
  expect(await wait(details, "STATEMENT_RESEND_LIMIT_REACHED")).toBe(0);
  response.headers["retry-after"] = "60";
  expect(await wait(details)).toBeGreaterThanOrEqual(60000);
});
it("refuses malformed binary attachments before a URL is created", async () => {
  const headers = {
    "content-disposition": "attachment",
    "content-type": "text/csv",
    "x-content-type-options": "nosniff",
    "cache-control": "private, no-store",
  };
  const check = (body, extra = {}) =>
    readStatementFile(
      {
        status: 200,
        headers: { ...headers, ...extra },
        data: new Blob([body]),
      },
      "CSV",
    );
  for (const body of [
    "",
    "<html>bad</html>",
    '{"key":1}',
    "MZ,exe",
    'A,unclosed\n"quote',
    new Uint8Array([255, 0, 1]),
    new Uint8Array(4194305),
  ])
    expect((await check(body)).error.status).toBe("INVALID_RESPONSE");
  for (const extra of [
    { "content-length": "1" },
    { "cache-control": "private" },
    { "content-disposition": "inline" },
    { "content-type": "text/html" },
    { "x-content-type-options": "none" },
  ])
    expect((await check("A,B", extra)).error.status).toBe("INVALID_RESPONSE");
});
