import { afterEach, expect, it, vi } from "vitest";
import { createBankStore } from "@/app/store";
import { createTransport } from "@/shared/http/client";
import { loanRequestSpec } from "@/shared/http/loan-paths";
import {
  accountDetail,
  accountId,
  accountPage,
} from "../../../tests/customer-data";
import { access, customer, memoryTabs } from "../../../tests/fixtures";
import {
  challenge,
  verifiedProof,
  proofId,
  otpCode,
} from "../../../tests/card-data";
import { loanId } from "../../../tests/loan-data";
import {
  advanceDay,
  closurePrice,
  dateHeader,
  dayDue,
  installment,
  issued,
  reference,
  servicingPage,
  servicingRoot,
  sourceId,
} from "../../../tests/servicing-data";
import {
  checkServicing,
  executeServicing,
  retentionDeadline,
  reviewNewServicing,
  servicingSession,
  servicingScope,
} from "./servicing-actions";
import { issuedDetailArg } from "./servicing-queries";
import { customerApi } from "./queries";

const sessions = [];
afterEach(() => {
  for (const session of sessions.splice(0)) session.dispose();
  vi.restoreAllMocks();
  vi.useRealTimers();
});
async function setup(fields = {}) {
  const secondLoan = accountId(420);
  const bank = {
    day: dayDue,
    version: 0,
    paid: 0,
    status: "ACTIVE",
    account: accountDetail(2, { balance: 99.99 }),
    mandate: accountId(1),
    pending: accountPage([]),
    responses: [],
    writes: [],
    ...fields,
  };
  const adapter = vi.fn(async (args) => {
    const path = args.url.slice(7);
    let response;
    if (args.method === "GET") {
      const target = path.includes(secondLoan) ? secondLoan : loanId;
      const root = "/loans/" + target;
      const model = issued(
        bank.day,
        bank.paid,
        bank.status === "CLOSED",
        bank.mandate,
      );
      const quote = {
        ...closurePrice(bank.day, bank.paid),
        loanId: target,
        servicingVersion: bank.version,
      };
      const data = {
        [root]: { ...model, loan: { ...model.loan, loanId: target } },
        [root + "/early-closure-quote"]: quote,
        [root + "/emis/" + installment(bank.paid + 1).emiId]: installment(
          bank.paid + 1,
          bank.day,
        ),
        ["/accounts/" + sourceId]: bank.account,
        "/account-closure-requests": { ...bank.pending, pageSize: 1 },
      };
      response = bank.customRead?.(path, args) ?? { data: data[path] };
      if (path === root && bank.denied)
        response = { status: 404, data: { code: "LOAN_NOT_FOUND" } };
    } else {
      bank.writes.push({
        method: args.method,
        path,
        key: args.headers.get("Idempotency-Key"),
        body: typeof args.data === "string" ? JSON.parse(args.data) : args.data,
      });
      response = await bank.responses.shift();
      if (response === "drop") throw new Error("synthetic network loss");
    }
    return {
      status: response?.status ?? 200,
      data: JSON.stringify(response?.data ?? null),
      headers: {
        "cache-control": "no-store",
        "content-type": "application/json",
        ...(bank.noDate ? {} : { date: dateHeader(bank.day) }),
        ...response?.headers,
      },
    };
  });
  const transport = createTransport({ request: adapter });
  const request = vi.fn((args, token, role) => {
    if (args.path === "/auth/refresh") return { status: 200, data: access() };
    if (args.path === "/auth/me") return { status: 200, data: customer };
    if (args.path === "/auth/logout") return { status: 204 };
    return transport(args, token, role);
  });
  const { session, store } = createBankStore({ tabs: memoryTabs(), request });
  sessions.push(session);
  await session.restore("customer");
  const service = servicingSession(session, customer);
  const context = (controller = new AbortController()) => ({
    store,
    session,
    service,
    identity: customer,
    signal: controller.signal,
  });
  const choose = (extra = {}) => ({
    userId: customer.userId,
    id: loanId,
    operation: "payment",
    mode: "DUE",
    count: 1,
    accountId: sourceId,
    ...extra,
  });
  return {
    adapter,
    bank,
    store,
    session,
    service,
    context,
    choose,
    request,
    secondLoan,
  };
}
const dueReceipt = {
  paidEmis: [installment(1).emiId],
  loanId,
  status: "SUCCESS",
  paymentReference: reference,
  totalPaid: 100,
  loanOutstandingPrincipal: 1100,
};
const start = () => ({ status: 202, data: challenge(Date.now(), 30_000) });
const verified = () => ({ data: verifiedProof() });
const failedFunds = { status: 409, data: { code: "INSUFFICIENT_FUNDS" } };
async function prepare(bank, context, selection) {
  const review = await reviewNewServicing(context, selection);
  const { intent } = review;
  expect(intent, review.message).toBeTruthy();
  bank.responses.push(start(), verified());
  const result = await executeServicing(context, { intent, stage: "start" });
  const { proof } = await executeServicing(context, {
    intent,
    proof: result.proof,
    code: otpCode,
    stage: "verify",
  });
  expect(proof?.verified).toBe(true);
  return { intent, proof };
}

it("locks concurrent loan actions synchronously and allows an independent issued loan", async () => {
  const { bank, service, context, choose, secondLoan } = await setup();
  const first = context();
  const pending = reviewNewServicing(first, choose());
  const competing = await reviewNewServicing(
    context(),
    choose({ operation: "mandate" }),
  );
  expect(competing.stale).toBe(true);
  expect((await pending).intent?.id).toBe(loanId);
  expect(
    (await reviewNewServicing(context(), choose({ id: secondLoan }))).intent
      ?.id,
  ).toBe(secondLoan);
  expect(service.records.size).toBe(2);
  expect(bank.writes).toHaveLength(0);
});

it("does not authorize copied proof objects, another operation, or proofless finals", async () => {
  const { bank, context, choose } = await setup();
  const work = context();
  const { intent, proof } = await prepare(bank, work, choose());
  for (const command of [
    { intent, stage: "final" },
    { intent, stage: "final", proof: { ...proof } },
    { intent: { ...intent }, stage: "final", proof },
  ]) {
    expect((await executeServicing(work, command)).stale).toBe(true);
  }
  const request = {
    path: servicingRoot + "/emi-payments",
    method: "POST",
    headers: { "Idempotency-Key": accountId(980) },
    body: intent.body,
    recovery: true,
  };
  expect(loanRequestSpec(request)).toBeNull();
  const result = await work.session.protectedWriteRequest(
    {
      audience: "customer",
      identity: customer,
      beforeDispatch: () => true,
      prepareDispatch: () => true,
    },
    request,
    work.signal,
  );
  expect(result.notDispatched).toBe(true);
  expect(bank.writes).toHaveLength(2);
  expect(JSON.stringify(work.store.getState())).not.toContain(otpCode);
  expect(JSON.stringify(work.store.getState())).not.toContain(proofId);
});

it("keeps an exact insufficient-funds snapshot authoritative after a lost response", async () => {
  const { bank, service, context, choose } = await setup();
  const controller = new AbortController();
  const work = context(controller);
  const { intent, proof } = await prepare(bank, work, choose());
  bank.responses.push("drop");
  const { unknown } = await executeServicing(work, {
    intent,
    proof,
    stage: "final",
  });
  expect(unknown?.stage).toBe("unknown");
  controller.abort();
  const returning = context();
  expect(
    (
      await executeServicing(returning, {
        intent,
        recovery: true,
        stage: "lookup",
      })
    ).stale,
  ).toBe(true);
  expect((await checkServicing(returning, unknown)).checked).toBe(true);
  bank.responses.push(failedFunds);
  expect(
    await executeServicing(returning, {
      intent,
      recovery: true,
      stage: "lookup",
    }),
  ).toEqual({ failed: true });
  expect(bank.writes.at(-1).body).toEqual({
    sourceAccountId: sourceId,
    paymentMode: "DUE",
  });
  expect(new Set(bank.writes.map(({ key }) => key)).size).toBe(1);
  expect(service.records.get(servicingScope(loanId))).toBeUndefined();
  const next = await prepare(bank, context(), choose());
  expect(next.intent.body).toEqual(intent.body);
  expect(bank.writes.at(-1).key).not.toBe(bank.writes[0].key);
});

it.each([
  ["missing Date", { noDate: true }],
  ["unverified source", { account: accountDetail(4) }],
  [
    "suspended source",
    {
      account: accountDetail(2, {
        status: "SUSPENDED",
        suspendedUntil: "2024-03-01T08:00:00Z",
      }),
    },
  ],
])("blocks a new review when the bank reports %s", async (_label, model) => {
  const { bank, context, choose } = await setup(model);
  expect(
    (await reviewNewServicing(context(), choose())).intent,
  ).toBeUndefined();
  expect(bank.writes).toHaveLength(0);
});

it("checks a pending closure only for a new automatic EMI account", async () => {
  const { bank, context, choose, adapter } = await setup();
  bank.customRead = (path) =>
    path === "/account-closure-requests"
      ? { status: 503, data: { code: "INTEGRATION_UNAVAILABLE" } }
      : undefined;
  expect(
    (await reviewNewServicing(context(), choose({ operation: "mandate" })))
      .intent,
  ).toBeUndefined();
  adapter.mockClear();
  expect((await reviewNewServicing(context(), choose())).intent).toBeTruthy();
  expect(
    adapter.mock.calls.some(([arg]) => arg.url.includes("closure-requests")),
  ).toBe(false);
});

it("accepts effective reactivation only after the account's bank-observed deadline", async () => {
  const { context, choose } = await setup({
    account: accountDetail(2, {
      status: "SUSPENDED",
      suspendedUntil: dayDue + "T07:59:00Z",
    }),
  });
  expect((await reviewNewServicing(context(), choose())).intent).toBeTruthy();
});

it("requires original allocation after a lookup refuses missing proof", async () => {
  const { bank, context, choose, service } = await setup();
  const work = context();
  const { intent, proof } = await prepare(bank, work, choose());
  bank.responses.push("drop", {
    status: 403,
    data: { code: "STRONG_AUTHENTICATION_REQUIRED" },
  });
  const { unknown } = await executeServicing(work, {
    intent,
    stage: "final",
    proof,
  });
  expect((await checkServicing(work, unknown)).checked).toBe(true);
  expect(
    (await executeServicing(work, { intent, stage: "lookup", recovery: true }))
      .refused,
  ).toBe(true);
  bank.paid = 1;
  bank.version = 1;
  expect(
    (await executeServicing(work, { intent, stage: "review", recovery: true }))
      .stale,
  ).toBe(true);
  expect(
    (await executeServicing(work, { intent, stage: "start", recovery: true }))
      .stale,
  ).toBe(true);
  expect(bank.writes).toHaveLength(4);
  expect(service.records.get(servicingScope(loanId))).toBe(unknown);
});

it("leaves uncertainty locked after a malformed response or generic conflict", async () => {
  const { bank, context, choose, service } = await setup();
  const work = context();
  const { intent, proof } = await prepare(bank, work, choose());
  bank.responses.push(
    { data: { ...dueReceipt, paidEmis: [installment(2).emiId] } },
    { status: 409, data: { code: "CONCURRENT_LOAN_OPERATION" } },
    { data: dueReceipt },
  );
  const { unknown } = await executeServicing(work, {
    intent,
    stage: "final",
    proof,
  });
  expect((await checkServicing(work, unknown)).checked).toBe(true);
  expect(
    (await executeServicing(work, { intent, stage: "lookup", recovery: true }))
      .unknown,
  ).toBe(unknown);
  expect(service.records.get(servicingScope(loanId))).toBe(unknown);
  expect((await checkServicing(work, unknown)).checked).toBe(true);
  expect(
    (await executeServicing(work, { intent, stage: "lookup", recovery: true }))
      .receipt?.totalPaid,
  ).toBe("100");
  expect(service.receipts.get(servicingScope(loanId)).receipt).toBeTruthy();
});

it("does not replay after loss of ownership, sign-out, or retention expiry", async () => {
  const { bank, context, choose, session, store, service } = await setup();
  const work = context();
  const { intent, proof } = await prepare(bank, work, choose());
  bank.responses.push("drop");
  const { unknown } = await executeServicing(work, {
    intent,
    stage: "final",
    proof,
  });
  bank.denied = true;
  expect((await checkServicing(work, unknown)).error?.status).toBe(404);
  expect(
    (await executeServicing(work, { intent, stage: "lookup", recovery: true }))
      .stale,
  ).toBe(true);
  bank.denied = false;
  expect((await checkServicing(work, unknown)).checked).toBe(true);
  vi.spyOn(Date, "now").mockReturnValue(retentionDeadline(unknown).wall);
  expect(
    (await executeServicing(work, { intent, stage: "lookup", recovery: true }))
      .stale,
  ).toBe(true);
  expect(bank.writes).toHaveLength(3);
  await session.signOut("customer");
  expect(service.records.size).toBe(0);
  expect(
    customerApi.endpoints.issuedDetail.select(
      issuedDetailArg(customer.userId, loanId),
    )(store.getState()).data,
  ).toBeUndefined();
});

it("keeps 429 retry timing at the dispatch boundary", async () => {
  const { bank, context, choose } = await setup();
  const work = context();
  const review = await reviewNewServicing(work, choose());
  bank.responses.push({
    status: 429,
    data: { code: "TOO_MANY_REQUESTS" },
    headers: { "retry-after": "30" },
  });
  const command = { intent: review.intent, stage: "start" };
  expect((await executeServicing(work, command)).keep).toBe(true);
  expect((await executeServicing(work, command)).keep).toBe(true);
  expect(bank.writes).toHaveLength(1);
});

it("requests the bounded ordered schedule prefix for more than 100 advance installments", async () => {
  const { bank, context, choose, adapter } = await setup({ day: advanceDay });
  const tenure = 120;
  const rows = Array.from({ length: tenure }, (_, i) => {
    const date = new Date(Date.UTC(2024, i + 2, 0)).toISOString().slice(0, 10);
    const when = (plus, time) =>
      new Date(
        Date.parse(date + "T" + time + "Z") + plus * 86400000,
      ).toISOString();
    return {
      ...installment(1, advanceDay),
      installmentNumber: i + 1,
      emiId: accountId(1100 + i),
      dueDate: date,
      remainingPrincipal: (tenure - i - 1) * 100,
      firstAttemptAt: when(0, "03:30:00"),
      firstRetryAt: when(1, "03:30:00"),
      finalRetryAt: when(2, "03:30:00"),
      lateChargeAt: when(0, "18:30:00"),
    };
  });
  const model = issued(advanceDay);
  Object.assign(model.loan, {
    tenureMonths: tenure,
    principal: 12000,
    outstandingPrincipal: 12000,
    netProceeds: 11880,
    processingFee: 120,
    nextEmi: { amount: 100, emiId: rows[0].emiId, dueDate: rows[0].dueDate },
  });
  const price = {
    ...model.summary.earlyClosure,
    principal: 12000,
    closureFee: 120,
    amount: 12120,
  };
  Object.assign(model.summary, {
    remainingScheduledAmount: 12000,
    installmentsRemaining: tenure,
    outstandingAmount: 12000,
    earlyClosure: price,
  });
  bank.customRead = (path, args) => {
    if (path === servicingRoot) return { data: model };
    if (path.endsWith("early-closure-quote"))
      return { data: { ...price, loanId, servicingVersion: 0 } };
    if (path.endsWith("/emis")) {
      const { page, pageSize } = args.params;
      return {
        data: servicingPage(
          rows.slice(page * pageSize, (page + 1) * pageSize),
          page,
          pageSize,
          (page + 1) * pageSize < rows.length,
        ),
      };
    }
  };
  const result = await reviewNewServicing(
    context(),
    choose({ mode: "ADVANCE", count: 101 }),
  );
  expect(result.intent?.rows).toHaveLength(101);
  expect(result.intent?.total).toBe("10100");
  expect(result.intent?.remaining).toBe("1900");
  expect(
    adapter.mock.calls
      .filter(([arg]) => arg.url.endsWith("/emis"))
      .map(([arg]) => arg.params),
  ).toEqual([
    { status: "PENDING", page: 0, pageSize: 100 },
    { status: "PENDING", page: 1, pageSize: 100 },
  ]);
});

it("recovers the historical mandate version even after a later change and uses a new key next time", async () => {
  const { bank, context, choose, service } = await setup();
  const initial = context();
  const { intent, proof } = await prepare(
    bank,
    initial,
    choose({ operation: "mandate", mode: undefined, count: undefined }),
  );
  bank.responses.push("drop", {
    data: { loanId, accountId: sourceId, servicingVersion: 1 },
  });
  const { unknown } = await executeServicing(initial, {
    intent,
    proof,
    stage: "final",
  });
  bank.version = 2;
  bank.mandate = accountId(3);
  const returning = context();
  expect((await checkServicing(returning, unknown)).status).toBe("ACTIVE");
  const result = await executeServicing(returning, {
    intent,
    stage: "lookup",
    recovery: true,
  });
  expect(result.receipt?.servicingVersion).toBe(1);
  expect(service.receipts.get(servicingScope(loanId)).intent.body).toEqual({
    accountId: sourceId,
  });
  const separate = context();
  const next = await prepare(
    bank,
    separate,
    choose({ operation: "mandate", mode: undefined, count: undefined }),
  );
  bank.responses.push({
    data: { loanId, accountId: sourceId, servicingVersion: 3 },
  });
  expect(
    (
      await executeServicing(separate, {
        intent: next.intent,
        proof: next.proof,
        stage: "final",
      })
    ).receipt?.servicingVersion,
  ).toBe(3);
  expect(bank.writes.at(-1).key).not.toBe(bank.writes[0].key);
});
