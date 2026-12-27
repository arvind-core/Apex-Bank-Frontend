// @vitest-environment jsdom
import { it, expect, vi, afterEach } from "vitest";
import {
  accountId,
  accountPage,
  accountDetail,
  emptyDashboard,
} from "../../../tests/customer-data";
import {
  customer,
  access,
  memoryTabs,
  deferred,
  admin,
} from "../../../tests/fixtures";
import { createBankStore } from "@/app/store";
import { safeReturnPath } from "@/app/paths";
import { apiError } from "@/shared/http/errors";
import { createTransport } from "@/shared/http/client";
import {
  isPaymentRead,
  isPaymentWrite,
  challengePath,
  moneyRequests,
  schedules,
  paymentJson,
} from "@/shared/http/payment-paths";
import {
  parseRecord,
  parseRecords,
  istTime,
  matchResult,
} from "./instruction-contract";
import { amountInput, paymentInput, parseQuote } from "./payment-contract";
import { clockSample } from "./upi-operation";
import { parseAccountDetails } from "./contracts";
import { createCustomerPayments } from "./payment-operation";
import { createCustomerUpiPin } from "./upi-pin-operation";
import { readRecord } from "./instruction-queries";

const sourceAccountId = accountId(1);
const id = accountId(2);
const quoteId = accountId(3);
const challengeId = accountId(4);
const pin = "001256";
const upiAddress = "account@bank-test";
const recipient = { upiAddress, accountHolderName: "Verified Person" };
const filters = { page: 0, pageSize: 20 };
const headers = { "Idempotency-Key": accountId(5) };
const requestPath = moneyRequests + "/" + id;
const accept = requestPath + "/accept";
const amount = "99999999999999999.99";
const scheduleBody = {
  sourceAccountId,
  recipient: { type: "UPI_ID", value: upiAddress },
  sourceUpiId: "source@bank-test",
  amount,
  scheduledAt: "2028-02-29T10:30:00+05:30",
};
const requestBody = { requesterUpiId: id, payerUpiId: upiAddress, amount };
const authorization = { quoteId, upiPin: pin };
const iso = (ms = 0) => new Date(Date.now() + ms).toISOString();
const incoming = () => ({
  moneyRequestId: id,
  direction: "INCOMING",
  status: "PENDING",
  createdAt: iso(-10000),
  validTill: iso(120000),
  amount: "9.99",
  active: true,
  receiver: { displayName: recipient.accountHolderName, upiAddress },
  payer: {
    customerId: accountId(7),
    displayName: "Sample",
    upiAddress: "mine@bank-test",
  },
});
const schedule = () => ({
  id,
  sourceAccountId,
  sourceUpiId: scheduleBody.sourceUpiId,
  receiverAccountId: accountId(8),
  receiverUpiId: upiAddress,
  createdAt: iso(-10000),
  scheduledAt: "2028-02-29T05:00:00Z",
  executionDeadline: "2028-02-29T05:10:00Z",
  status: "SCHEDULED",
  amount,
  remark: null,
});
const result = () => ({
  transactionId: "FT-" + accountId(9),
  amount: "9.99",
  status: "PAID",
  processedAt: iso(),
});
const quote = () => ({
  quoteId,
  principal: "9.99",
  fee: "0.01",
  totalDebit: 10,
  recipientName: recipient.accountHolderName,
  expiresAt: iso(30000),
});
const ok = (data, status = 200) => ({ data, status });
const fail = (status, code, retryAt) => ({
  error: apiError(status, { code, message: "private" }),
  retryAt,
});
const dispose = [];
afterEach(() => {
  dispose.splice(0).forEach((fn) => fn());
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("restricts customer return paths and business reads to exact resources and filters", () => {
  for (const path of [moneyRequests, schedules]) {
    const page = "/customer" + path;
    expect(safeReturnPath(page, "CUSTOMER")).toBe(page);
    for (const bad of [page + "?x=1", page + "/" + id, page + "#draft"])
      expect(safeReturnPath(bad, "CUSTOMER")).toBeNull();
    expect(safeReturnPath(page, "MANAGER")).toBeNull();
    expect(isPaymentRead({ path, params: filters })).toBe(true);
    expect(isPaymentRead({ path: path + "/" + id })).toBe(true);
    expect(isPaymentRead({ path: path + "/" + id, params: {} })).toBe(false);
    for (const extra of [
      { page: -1 },
      { pageSize: 100 },
      { page: "1" },
      { limit: 1 },
      { status: "EXPIRED" },
      { direction: "BOTH" },
      { fromDate: "2028-02-30" },
      { fromDate: "2027-01-02", toDate: "2027-01-01" },
    ])
      expect(isPaymentRead({ path, params: { ...filters, ...extra } })).toBe(
        false,
      );
  }
  expect(
    isPaymentRead({
      path: moneyRequests,
      params: { ...filters, direction: "OUTGOING", status: "PENDING" },
    }),
  ).toBe(true);
  expect(
    isPaymentRead({
      path: schedules,
      params: {
        ...filters,
        status: "SUCCESS",
        sourceAccountId,
        fromDate: "2028-02-29",
        toDate: "2028-02-29",
      },
    }),
  ).toBe(true);
});
it("limits every instruction write to its own method, exact body and headers", () => {
  const post = (path, body, key = false) => ({
    method: "POST",
    path,
    body,
    ...(key && { headers }),
  });
  const operations = [
    post(moneyRequests, requestBody, true),
    post(
      moneyRequests,
      { amount, requesterUpiId: id, payerPhoneNumber: "9000000000" },
      true,
    ),
    post(accept + "/quote", { sourceAccountId }),
    post(accept, { sourceAccountId, ...authorization }, true),
    post(requestPath + "/cancel", undefined, true),
    post(requestPath + "/decline", undefined, true),
    post(schedules + "/quote", scheduleBody),
    post(
      schedules,
      {
        ...scheduleBody,
        ...authorization,
        verificationChallengeId: challengeId,
      },
      true,
    ),
    { path: schedules + "/" + id, method: "DELETE" },
    ...[moneyRequests, schedules].map((base) =>
      post(challengePath(base, challengeId), { code: "001234" }),
    ),
  ];
  for (const op of operations) {
    expect(isPaymentWrite(op)).toBe(true);
    for (const extra of [
      { method: "PATCH" },
      { path: op.path + "/" },
      { params: {} },
      { headers: { ...headers, Authorization: "x" } },
      { body: { ...op.body, extra: 1 } },
    ])
      expect(isPaymentWrite({ ...op, ...extra })).toBe(false);
    expect(
      isPaymentWrite({ ...op, headers: op.headers ? undefined : headers }),
    ).toBe(false);
  }
  for (const data of [
    { payerPhoneNumber: "9876543210" },
    { payerUpiId: id },
    { requesterUpiId: upiAddress },
    { payerUpiId: undefined },
    { remark: "\ud800" },
    { amount: "1e2" },
  ])
    expect(
      isPaymentWrite(post(moneyRequests, { ...requestBody, ...data }, true)),
    ).toBe(false);
  for (const data of [
    { sourceUpiId: id },
    { recipient: { type: "PHONE_NUMBER", value: "1234567890" } },
    { scheduledAt: "2028-02-29T05:00:00Z" },
    { upiPin: pin },
    { remark: "bad\n" },
  ])
    expect(
      isPaymentWrite(post(schedules + "/quote", { ...scheduleBody, ...data })),
    ).toBe(false);
  expect(
    isPaymentWrite(
      post(accept, { sourceAccountId, ...authorization, amount }, true),
    ),
  ).toBe(false);
  expect(
    isPaymentWrite(
      post(
        accept,
        { sourceAccountId, ...authorization, upiPin: "12345" },
        true,
      ),
    ),
  ).toBe(false);
});
it("keeps exact paise and rejects invalid amounts, controls, invalid dates and unpaired surrogates", () => {
  expect(paymentJson({ amount })).toBe('{"amount":99999999999999999.99}');
  expect(amountInput.parse("000.01")).toBe("0.01");
  for (const bad of ["0", "-1", "1.234", "1e6", "100000000000000000", "1,000"])
    expect(amountInput.safeParse(bad).success).toBe(false);
  const values = { amount, sourceAccountId };
  expect(paymentInput.parse({ ...values, remark: "  Test 😀  " }).remark).toBe(
    "Test 😀",
  );
  for (const remark of ["\u0000", "\u0085", "\udfff", "😀".repeat(251)])
    expect(paymentInput.safeParse({ ...values, remark }).success).toBe(false);
  expect(istTime("2028-02-29", "10:30")).toBe(scheduleBody.scheduledAt);
  for (const date of ["0000-02-01", "2027-02-29", "2028-04-31", "2028-13-01"])
    expect(istTime(date, "10:30")).toBeNull();
  for (const time of ["24:00", "11:60", "00:00:00", "9:30"])
    expect(istTime("2028-02-29", time)).toBeNull();
});
it("validates pending participant views, privacy, exact detail and server-relative expiry", () => {
  const clock = clockSample();
  const row = incoming();
  expect(parseRecord(row, moneyRequests, clock, id)).toBeTruthy();
  expect(parseRecord(row, moneyRequests, clock, sourceAccountId)).toBeNull();
  for (const changes of [
    { active: false },
    { status: "PAID" },
    { direction: "OUTGOING" },
    { validTill: new Date(clock.wall - 1).toISOString() },
    { createdAt: iso(5000) },
    { receiver: { ...row.receiver, accountNumber: "001234567890" } },
    { payer: { ...row.payer, pin } },
  ])
    expect(
      parseRecord({ ...row, ...changes }, moneyRequests, clock, id),
    ).toBeNull();
  const expired = { ...row, active: false, validTill: iso(-5000) };
  expect(parseRecord(expired, moneyRequests, clock, id)?.active).toBe(false);
  expect(
    parseRecords(accountPage([expired]), moneyRequests, filters, clock),
  ).toBeNull();
  expect(
    parseRecords(accountPage([row, row]), moneyRequests, filters, clock),
  ).toBeNull();
  expect(
    parseRecords(
      accountPage([row]),
      moneyRequests,
      { ...filters, direction: "OUTGOING" },
      clock,
    ),
  ).toBeNull();
  expect(
    parseRecords(
      accountPage([row]),
      moneyRequests,
      { ...filters, page: 1 },
      clock,
    ),
  ).toBeNull();
});
it("validates retained schedule ordering, dates, status, identity and deadline", () => {
  const clock = clockSample();
  const row = schedule();
  const parse = (item, extra = {}) =>
    parseRecords(
      accountPage([item]),
      schedules,
      { ...filters, ...extra },
      clock,
    );
  for (const status of ["SCHEDULED", "PROCESSING", "FAILED", "SUCCESS"])
    expect(
      parse(
        { ...row, status },
        { status, fromDate: "2028-02-29", toDate: "2028-02-29" },
      ),
    ).toBeTruthy();
  for (const change of [
    { status: "CANCELLED" },
    { receiverAccountId: sourceAccountId },
    { receiverUpiId: id },
    { executionDeadline: row.scheduledAt },
    { scheduledAt: "2028-02-29T05:00:00.0000001Z" },
    { holderName: "private" },
  ])
    expect(parse({ ...row, ...change })).toBeNull();
  expect(parse(row, { fromDate: "2028-03-01" })).toBeNull();
  expect(parse(row, { sourceAccountId: id })).toBeNull();
  expect(
    parseRecords(
      accountPage([row, { ...row, id: accountId(1) }]),
      schedules,
      filters,
      clock,
    ),
  ).toBeNull();
  expect(
    matchResult(
      { ...ok(row, 201), started: clock },
      { kind: "schedule", body: scheduleBody, recipient },
    ),
  ).toBeTruthy();
  expect(
    matchResult(
      {
        ...ok({ ...row, receiverUpiId: "wrong@bank-test" }, 201),
        started: clock,
      },
      { kind: "schedule", body: scheduleBody, recipient },
    ),
  ).toBeNull();
});
it("rejects a mismatched quote or financial receipt even when the response shape is valid", () => {
  const clock = clockSample();
  for (const change of [
    { fee: 0 },
    { principal: "9.98" },
    { recipientName: "Different" },
    { expiresAt: iso(-1) },
  ])
    expect(
      parseQuote(
        ok({ ...quote(), ...change }),
        { amount: "9.99" },
        recipient,
        clock,
      ),
    ).toBeNull();
  const intent = {
    kind: "accept",
    body: { sourceAccountId },
    record: incoming(),
  };
  for (const change of [
    { amount: "9.98" },
    { processedAt: iso(5000) },
    { transactionId: id },
  ])
    expect(
      matchResult(
        { ...ok({ ...result(), ...change }), started: clock },
        intent,
      ),
    ).toBeNull();
});
it("only exposes a strictly matched acceptance receipt on 409 and ignores raw errors", async () => {
  const failed = {
    ...result(),
    status: "FAILED",
    failureReason: "INSUFFICIENT_FUNDS",
  };
  const instance = { request: vi.fn() };
  const transport = createTransport(instance);
  const send = (path, data, status = 409) => {
    instance.request.mockResolvedValue({
      data: JSON.stringify(data),
      headers: { "content-type": "application/json" },
      status,
    });
    return transport(
      {
        method: "POST",
        path,
        headers,
        body:
          path === accept
            ? { sourceAccountId, ...authorization }
            : { ...scheduleBody, ...authorization },
      },
      "test",
    );
  };
  const numeric = { ...failed, amount: 9.99 };
  expect((await send(accept, numeric)).data).toEqual(failed);
  expect((await send(schedules, numeric)).data).toBeUndefined();
  expect(
    (await send(accept, { ...numeric, reason: "secret" })).error.status,
  ).toBe("INVALID_RESPONSE");
  expect(
    (await send(accept, { ...numeric, amount: "9.99" })).error.status,
  ).toBe("INVALID_RESPONSE");
  expect(
    (await send(accept, { ...numeric, status: "PAID" }, 200)).error.status,
  ).toBe("INVALID_RESPONSE");
  const error = await send(accept, {
    code: "REQUESTER_UPI_CHANGED",
    message: "secret",
    details: "secret",
  });
  expect(error.error.code).toBe("REQUESTER_UPI_CHANGED");
  expect(JSON.stringify(error)).not.toContain("secret");
});
async function setup(identity = customer) {
  const handlers = new Map();
  const row = incoming();
  const request = vi.fn(async (args) => {
    if (args.path === "/auth/me") return ok(identity);
    if (args.path.endsWith("/refresh")) return ok(access());
    if (handlers.has(args.path)) return handlers.get(args.path)(args);
    if (args.path === requestPath) return ok(row);
    if (args.path === moneyRequests) return ok(accountPage([row]));
    if (args.path === "/accounts/" + sourceAccountId)
      return ok(accountDetail(1));
    if (args.path === "/customers/me/dashboard") return ok(emptyDashboard());
    if (args.path === accept + "/quote") return ok(quote());
    if (args.path === accept) return ok(result());
    return fail(403, "DENIED");
  });
  const { session, store } = createBankStore({ request, tabs: memoryTabs() });
  dispose.push(() => session.dispose());
  await session.restore(identity === customer ? "customer" : "employee");
  const signal = session.verifiedWorkSignal(identity);
  const payments = createCustomerPayments();
  const upiPin = createCustomerUpiPin();
  payments.connect(store, identity, signal);
  upiPin.connect(store, identity, signal);
  const service = payments.instructions;
  const token = Symbol();
  service.enter(token, moneyRequests);
  const calls = (path) =>
    request.mock.calls
      .map(([args]) => args)
      .filter((args) => args.path === path);
  const review = async () => {
    await service.open(parseRecord(row, moneyRequests, clockSample()));
    service.resolve("accept");
    await service.review(
      parseAccountDetails(accountDetail(1), sourceAccountId),
      null,
      {},
    );
    expect(service.get().stage).toBe("review");
  };
  return {
    service,
    session,
    payments,
    upiPin,
    handlers,
    calls,
    review,
    store,
    token,
    signal,
  };
}
it("refuses employee and generic protected instruction writes", async () => {
  const { session, calls } = await setup(admin);
  expect(
    (await session.authorizedRequest({ path: moneyRequests, params: filters }))
      .error.status,
  ).toBe(403);
  expect(
    (
      await session.protectedWriteRequest(
        { identity: admin, audience: "employee" },
        {
          path: accept,
          method: "POST",
          body: { sourceAccountId, ...authorization },
          headers,
        },
      )
    ).notDispatched,
  ).toBe(true);
  expect(calls(accept)).toHaveLength(0);
  expect(calls(moneyRequests)).toHaveLength(0);
});
it("replaces only a different domain's completed receipt and ignores its late reconciliation", async () => {
  const { service, review, handlers, token } = await setup();
  const refresh = deferred();
  handlers.set("/customers/me/dashboard", () => refresh.promise);
  await review();
  const completing = service.submit(pin);
  await vi.waitFor(() => expect(service.get().stage).toBe("receipt"));
  const receipt = service.get();
  service.create();
  expect(service.get()).toBe(receipt);
  service.leave(token);
  service.enter(Symbol(), schedules);
  expect(service.get()).toBe(receipt);
  service.create();
  const draft = service.get();
  expect(draft).toMatchObject({
    stage: "draft",
    base: schedules,
    kind: "schedule",
    version: receipt.version,
    receipt: null,
    record: null,
    source: null,
    recipient: null,
    quote: null,
    warning: false,
  });
  refresh.resolve(fail(503, "UNAVAILABLE"));
  await completing;
  expect(service.get()).toBe(draft);
});
it("retains a single unknown instruction across navigation, locks Pay, and expires recovery at 24 hours", async () => {
  const { service, review, handlers, calls, payments, token, store } =
    await setup();
  const gate = deferred();
  handlers.set(accept, () => gate.promise);
  await review();
  const send = service.submit(pin);
  await service.submit(pin);
  await vi.waitFor(() => expect(calls(accept)).toHaveLength(1));
  service.leave(token);
  const pay = Symbol();
  payments.enter(pay);
  payments.choose("UPI", pay);
  expect(payments.get().method).toBeNull();
  gate.resolve(ok({ ...result(), amount: "8.99" }));
  await send;
  expect(service.get().stage).toBe("unknown");
  expect(JSON.stringify([service.get(), store.getState()])).not.toContain(pin);
  expect(JSON.stringify(service.get())).not.toContain(quoteId);
  service.enter(Symbol(), moneyRequests);
  const wall = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(wall + 86400000);
  service.check();
  expect(service.get().recoverable).toBe(false);
  await service.submit(pin);
  expect(calls(accept)).toHaveLength(1);
});
it("keeps the key after a lost final OTP response, then blocks replay if the proof is lost", async () => {
  const { service, review, handlers, calls, token, store } = await setup();
  await review();
  handlers.set(accept, () =>
    ok(
      {
        status: "SECOND_FACTOR_REQUIRED",
        challengeId,
        codeLength: 6,
        serverTime: iso(),
        expiresAt: iso(20000),
        resendAvailableAt: iso(10000),
      },
      202,
    ),
  );
  await service.submit(pin);
  const verify = challengePath(moneyRequests, challengeId);
  handlers.set(verify, () => fail(400, "INVALID_OTP"));
  await service.verifyCode("123456");
  expect(service.get().stage).toBe("otp");
  handlers.set(verify, () => {
    const expiresAt = iso(20000);
    return ok({
      status: "VERIFIED",
      challengeId,
      serverTime: iso(),
      expiresAt,
      consumptionExpiresAt: expiresAt,
    });
  });
  await service.verifyCode("012345");
  expect(service.get().stage).toBe("confirmed");
  expect(calls(accept)).toHaveLength(1);
  handlers.set(accept, () => fail("NETWORK"));
  await service.submit(pin);
  expect(service.get().recoverable).toBe(true);
  expect(JSON.stringify([store.getState(), service.get()])).not.toContain(
    challengeId,
  );
  service.leave(token);
  service.enter(Symbol(), moneyRequests);
  expect(service.get().recoverable).toBe(false);
  await service.submit(pin);
  expect(calls(accept)).toHaveLength(2);
  expect(calls(accept)[0].headers).toEqual(calls(accept)[1].headers);
});
it("honors a customer-wide PIN block without blocking a PIN-free decline", async () => {
  const { service, review, handlers, calls, upiPin, payments, token } =
    await setup();
  await review();
  handlers.set(accept, () =>
    fail(429, "UPI_PIN_TEMPORARILY_BLOCKED", Date.now() + 60000),
  );
  await service.submit(pin);
  expect(service.get().retryAt).toBeGreaterThan(Date.now());
  await service.submit(pin);
  expect(calls(accept)).toHaveLength(1);
  upiPin.choose("change", Symbol());
  expect(upiPin.get().stage).toBe("choose");
  service.close();
  service.leave(token);
  const pay = Symbol();
  payments.enter(pay);
  payments.choose("UPI", pay);
  handlers.set("/transfers/verify-recipient", () =>
    ok({ transferMethod: "UPI", verified: true, recipient }),
  );
  handlers.set("/transfers/upi/quote", () => ok(quote()));
  await payments.verify({ upiAddress });
  await payments.quote({ sourceAccountId, amount: "9.99", remark: "" });
  expect(payments.get().retryAt).toBeGreaterThan(Date.now());
  await payments.submit(pin);
  expect(calls("/transfers/upi")).toHaveLength(0);
  payments.leave(pay);
  service.enter(Symbol(), moneyRequests);
  await service.open(parseRecord(incoming(), moneyRequests, clockSample()));
  service.resolve("decline");
  handlers.set(requestPath + "/decline", () => ok(null, 204));
  await service.submit();
  expect(service.get().stage).toBe("receipt");
});
it("retains a read wait after cache eviction and clears it on session replacement", async () => {
  const { handlers, signal, store, calls, session, service } = await setup();
  const read = () =>
    readRecord({ store, userId: customer.userId }, moneyRequests, id, signal);
  handlers.set(requestPath, () => fail(503, "UNAVAILABLE", Date.now() + 30000));
  expect((await read()).error.retryAt).toBeGreaterThan(Date.now());
  await new Promise((done) => setTimeout(done, 10));
  await read();
  expect(calls(requestPath)).toHaveLength(1);
  session.signOut();
  expect(signal.aborted).toBe(true);
  expect(service.get().stage).toBe("list");
});
it("keeps a verified request available through slower account reads for quote and acceptance", async () => {
  const { review, handlers, calls, service, store } = await setup();
  const detailPath = "/accounts/" + sourceAccountId;
  const pending = deferred();
  handlers.set(detailPath, () => pending.promise);
  const preparing = review();
  await vi.waitFor(() => expect(calls(detailPath)).toHaveLength(1));
  pending.resolve(ok(accountDetail(1)));
  await preparing;
  const fresh = deferred();
  handlers.set(detailPath, () => fresh.promise);
  const submitting = service.submit(pin);
  await vi.waitFor(() => expect(calls(detailPath)).toHaveLength(2));
  fresh.resolve(ok(accountDetail(1)));
  await submitting;
  expect(service.get().stage).toBe("receipt");
  expect(calls(accept)).toHaveLength(1);
  await vi.waitFor(() =>
    expect(JSON.stringify(store.getState().bankApi.queries)).not.toContain(
      "customerInstruction(",
    ),
  );
});
it("stops on changed details before dispatch and never submits a stale instruction", async () => {
  const { review, handlers, calls, service } = await setup();
  await review();
  handlers.set(requestPath, () => ok({ ...incoming(), amount: "99.99" }));
  await service.submit(pin);
  expect(service.get().stage).toBe("rejected");
  expect(calls(accept)).toHaveLength(0);
});
it("retains the original key for an explicit OTP resend and expires a verified proof before final submission", async () => {
  const { review, handlers, calls, service } = await setup();
  await review();
  const pending = {
    status: "SECOND_FACTOR_REQUIRED",
    challengeId,
    codeLength: 6,
    serverTime: iso(),
    expiresAt: iso(20000),
    resendAvailableAt: iso(5000),
  };
  handlers.set(accept, () => ok(pending, 202));
  await service.submit(pin);
  await service.submit(pin);
  expect(calls(accept)).toHaveLength(1);
  const start = Date.now();
  const mono = performance.now();
  vi.spyOn(Date, "now").mockReturnValue(start + 6000);
  vi.spyOn(performance, "now").mockReturnValue(mono + 6000);
  const replacement = accountId(99);
  handlers.set(accept, () =>
    ok(
      {
        ...pending,
        challengeId: replacement,
        serverTime: iso(),
        expiresAt: iso(20000),
        resendAvailableAt: iso(6000),
        resendOutcome: "REQUESTED",
      },
      202,
    ),
  );
  await service.submit(pin);
  expect(calls(accept)).toHaveLength(2);
  expect(calls(accept)[0].headers).toEqual(calls(accept)[1].headers);
  handlers.set(challengePath(moneyRequests, replacement), () => {
    const expiresAt = iso(6000);
    return ok({
      status: "VERIFIED",
      challengeId: replacement,
      serverTime: iso(),
      expiresAt,
      consumptionExpiresAt: expiresAt,
    });
  });
  await service.verifyCode("123456");
  expect(service.get().stage).toBe("confirmed");
  vi.spyOn(Date, "now").mockReturnValue(start + 13000);
  await service.submit(pin);
  expect(service.get().stage).toBe("expired");
  expect(calls(accept)).toHaveLength(2);
});
it("clears the current operation on terminal authentication loss without retrying the write", async () => {
  const { review, service, handlers, calls, signal } = await setup();
  await review();
  handlers.set(accept, () => fail(401, "AUTHENTICATION_REQUIRED"));
  await service.submit(pin);
  expect(signal.aborted).toBe(true);
  expect(service.get().stage).toBe("list");
  expect(calls(accept)).toHaveLength(1);
});
