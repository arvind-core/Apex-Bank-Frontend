import { it, expect, vi, afterEach } from "vitest";
import { createBankStore } from "@/app/store";
import { createTransport } from "@/shared/http/client";
import {
  access,
  customer,
  deferred,
  memoryTabs,
} from "../../../tests/fixtures";
import {
  accountDetail,
  accountId,
  accountPage,
} from "../../../tests/customer-data";
import {
  challenge,
  verifiedProof,
  proofId,
  otpCode,
} from "../../../tests/card-data";
import {
  applicationId,
  productId,
  branchId,
  offer,
  offerId,
  loanId,
  answered,
  product,
  preview,
  pending,
  page,
} from "../../../tests/loan-data";
import {
  loanSession,
  loanIntent,
  executeLoan,
  loanReceipt,
  withinRetention,
  checkLoan,
} from "./loan-actions";
import { freshLoan, readLoanAccount, loanApi } from "./loan-queries";
import { parsePreview } from "./loan-contract";

const detail = "/loan-applications/" + applicationId;
const productPath = "/loan-products/" + productId;
const date = "Wed, 31 Jan 2024 00:00:00 GMT";
const userId = customer.userId;
const sessions = [];
afterEach(() => {
  for (const session of sessions.splice(0)) session.dispose();
  vi.restoreAllMocks();
});
async function setup() {
  const bank = {
    application: offer,
    product,
    date,
    account: accountDetail(1, {
      branch: { ...accountDetail(1).branch, branchId },
    }),
    closure: { ...accountPage([]), pageSize: 1 },
    writes: [],
    responses: [],
    pages: page([]),
  };
  const adapter = vi.fn(async (args) => {
    const path = args.url.slice(7);
    let result;
    if (args.method === "GET") {
      const reads = {
        [detail]: bank.application,
        [productPath]: bank.product,
        "/loan-applications": bank.pages,
        ["/accounts/" + accountId(1)]: bank.account,
        "/account-closure-requests": bank.closure,
      };
      result = { data: reads[path] };
    } else {
      bank.writes.push(args);
      result = await bank.responses.shift();
    }
    const { status = 200, data, location, headers } = result;
    return {
      status,
      headers: {
        "cache-control": "no-store",
        "content-type": "application/json",
        date: bank.date,
        location,
        ...headers,
      },
      data: JSON.stringify(data),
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
  const service = loanSession(session, customer);
  const controller = new AbortController();
  const signal = controller.signal;
  const read = async (operation = "accept", consent = true) => {
    const apply = operation === "apply";
    const { data } = await freshLoan(
      store,
      userId,
      apply ? productId : applicationId,
      apply,
      signal,
    );
    const account = ["accept", "apply", "change"].includes(operation)
      ? await readLoanAccount(store, userId, accountId(1), signal, consent)
      : undefined;
    return loanIntent({
      userId,
      operation,
      account,
      consent: account ? consent : undefined,
      ...(apply
        ? {
            product: data,
            preview: parsePreview(
              {
                ...preview,
                annualInterestRate: "0",
                grossAmount: "1200",
                processingFee: "12",
                netProceeds: "1188",
                regularEmi: "100",
                finalEmi: "100",
                totalInterest: "0",
                totalInstallmentsPayable: "1200",
              },
              data,
              { amount: "1200", tenureMonths: 12 },
            ),
          }
        : { application: data }),
    });
  };
  const run = (intent, stage = "final", proof, code, recovery = false) =>
    executeLoan({
      session,
      identity: customer,
      service,
      store,
      intent,
      stage,
      proof,
      code,
      signal,
      guard: () => !signal.aborted,
      recovery,
    });
  const start = async (intent) => {
    bank.responses.push({ status: 202, data: challenge() });
    return (await run(intent, "start")).proof;
  };
  const verify = async (intent) => {
    const proof = await start(intent);
    bank.responses.push({ data: verifiedProof() });
    return (await run(intent, "verify", proof, otpCode)).proof;
  };
  return {
    session,
    store,
    service,
    bank,
    request,
    controller,
    signal,
    read,
    run,
    start,
    verify,
    transport,
  };
}
it("keeps the original key, proof and code out of the store and prevents a competing decline", async () => {
  const { read, run, bank, store, service, verify } = await setup();
  const intent = await read(),
    decline = await read("decline");
  const proof = await verify(intent);
  const gate = deferred();
  bank.responses.push(gate.promise);
  const sending = run(intent, "final", proof);
  expect((await run(decline)).stale).toBe(true);
  await vi.waitFor(() => expect(bank.writes).toHaveLength(3));
  const cache = JSON.stringify(store.getState().bankApi);
  for (const secret of [intent.key, proofId, otpCode])
    expect(cache).not.toContain(secret);
  expect(bank.writes.map((w) => w.headers.get("Idempotency-Key"))).toEqual([
    intent.key,
    intent.key,
    intent.key,
  ]);
  expect(bank.writes[1].data).toEqual({
    offerId,
    accountId: accountId(1),
    automaticEmiConsent: true,
    code: otpCode,
  });
  gate.resolve({ data: answered("DISBURSED") });
  expect((await sending).receipt.loanId).toBe(loanId);
  expect(service.records.has(intent.scope)).toBe(false);
});
it("requires a matching, live challenge and keeps code and consumption windows separate", async () => {
  const { read, run, bank, start } = await setup();
  const intent = await read();
  const pending = await start(intent);
  bank.responses.push({ data: { ...verifiedProof(), challengeId: loanId } });
  expect((await run(intent, "verify", pending, otpCode)).stale).toBe(true);
  const first = await start(intent);
  bank.responses.push({ data: verifiedProof() });
  const proof = (await run(intent, "verify", first, otpCode)).proof;
  expect(proof.expiry).not.toBe(first.expiry);
  const other = await read();
  expect((await run(other, "final", proof)).stale).toBe(true);
  expect((await run(intent, "final", { ...proof })).stale).toBe(true);
  expect(bank.writes).toHaveLength(4);
});
it("handles a retained verified stage and honors retry delays", async () => {
  const { read, run, bank } = await setup();
  const intent = await read();
  bank.responses.push({ status: 202, data: verifiedProof() });
  const { proof } = await run(intent, "start");
  expect(proof.verified).toBe(true);
  bank.responses.push({
    status: 429,
    data: { code: "RATE_LIMITED" },
    headers: { "retry-after": "60" },
  });
  const denied = await run(intent, "final", proof);
  expect(denied.unknown).toBeTruthy();
  expect((await run(intent, "final", proof, undefined, true)).keep).toBe(true);
  expect(bank.writes).toHaveLength(2);
});
it.each([
  [400, "INVALID_OTP", true],
  [409, "OTP_ATTEMPTS_EXCEEDED", false],
  [409, "CHALLENGE_EXPIRED", false],
  [503, "OTP_RATE_LIMIT_UNAVAILABLE", false],
  [503, "OTP_POLICY_UNAVAILABLE", false],
])("handles verification refusal %s %s", async (status, code, keep) => {
  const { read, run, bank, start } = await setup();
  const intent = await read();
  const proof = await start(intent);
  bank.responses.push({ status, data: { code, message: "private" } });
  const result = await run(intent, "verify", proof, otpCode);
  expect(result.keep).toBe(keep);
  expect(result.message).not.toContain("private");
  expect(bank.writes).toHaveLength(2);
});
it("does not dispatch after a changed mandate, deadline or account", async () => {
  const { bank, read, run, verify } = await setup();
  const intent = await read();
  const proof = await verify(intent);
  for (const changed of [
    { branchId: loanId },
    { review: { ...offer.review, offerId: loanId } },
    { status: "DECLINED" },
    { mandateVerifiedAt: null },
    { productVersion: 2 },
  ]) {
    bank.application = { ...offer, ...changed };
    expect((await run(intent, "final", proof)).stale).toBe(true);
  }
  bank.application = offer;
  bank.account = {
    ...bank.account,
    status: "SUSPENDED",
    suspendedUntil: "2024-02-02T00:00:00Z",
  };
  expect((await run(intent, "final", proof)).stale).toBe(true);
  bank.account = accountDetail(1, {
    branch: { ...accountDetail(1).branch, branchId },
  });
  bank.date = undefined;
  expect((await run(intent, "final", proof)).stale).toBe(true);
  expect(bank.writes).toHaveLength(2);
});
it("rejects mismatched offer receipts and preserves an earlier receipt on an uncertain conflict", async () => {
  const { bank, read, run, verify, service, signal, store } = await setup();
  const intent = await read();
  const proof = await verify(intent);
  const earlier = { receipt: pending };
  service.receipts.set(intent.scope, earlier);
  bank.responses.push({ data: answered("DISBURSED", { loanId: null }) });
  const { unknown } = await run(intent, "final", proof);
  expect(unknown).toBeTruthy();
  expect(service.receipts.get(intent.scope)).toBe(earlier);
  expect((await run(await read("decline"))).stale).toBe(true);
  bank.application = answered("DISBURSED");
  expect(await checkLoan(store, unknown, signal)).toEqual({
    status: "DISBURSED",
  });
  bank.responses.push({
    status: 409,
    data: { code: "LOAN_OFFER_ALREADY_DECIDED" },
  });
  const result = await run(intent, "final", proof, undefined, true);
  expect(result.unknown.started).toBe(unknown.started);
  expect(service.receipts.get(intent.scope)).toBe(earlier);
  expect(bank.writes).toHaveLength(4);
});
it("rejects wrong success status, location, terms and branch for a new application", async () => {
  const { read, transport } = await setup();
  const intent = await read("apply", false);
  const receipt = { status: 201, location: "/api/v1" + detail };
  const response = async (data) => {
    const wire = createTransport({
      request: async () => ({
        ...receipt,
        headers: {
          "cache-control": "no-store",
          "content-type": "application/json",
          location: receipt.location,
        },
        data: JSON.stringify(data),
      }),
    });
    return wire(
      {
        path: "/loan-applications",
        method: "POST",
        body: intent.body,
        headers: { "Idempotency-Key": intent.key },
      },
      "token",
      "CUSTOMER",
    );
  };
  const result = await response(pending);
  expect(loanReceipt(result, intent)).toBeTruthy();
  for (const bad of [
    { status: 200 },
    { location: "https://other.example" + detail },
    { location: "/api/v1" + detail + "/" },
  ])
    expect(loanReceipt({ ...result, ...bad }, intent)).toBeNull();
  for (const bad of [
    { branchId: loanId },
    { productVersion: 2 },
    { requestedAmount: 999 },
    { terms: { ...pending.terms, processingFeeRate: 2 } },
  ])
    expect(
      loanReceipt(await response({ ...pending, ...bad }), intent),
    ).toBeNull();
  await expect(
    transport({ path: detail, method: "GET" }, "t", "MANAGER"),
  ).rejects.toThrow();
});
it("distinguishes retention boundaries for cancellation and other decisions", () => {
  const started = { wall: 1, mono: 2 };
  for (const operation of ["cancel", "apply", "accept", "decline", "change"]) {
    const record = { started, intent: { operation } };
    const duration = (operation === "cancel" ? 1 : 91) * 86400000;
    expect(
      withinRetention(record, { wall: duration, mono: duration + 1 }),
    ).toBe(true);
    expect(
      withinRetention(record, { wall: duration + 1, mono: duration + 1 }),
    ).toBe(false);
    expect(
      withinRetention(record, { wall: duration, mono: duration + 2 }),
    ).toBe(false);
  }
});
it("drops an interrupted proof on sign-out and blocks reads for another identity", async () => {
  const { read, run, bank, service, session, store, request } = await setup();
  const intent = await read();
  const gate = deferred();
  bank.responses.push(gate.promise);
  const sending = run(intent, "start");
  await vi.waitFor(() => expect(bank.writes).toHaveLength(1));
  await session.signOut();
  gate.resolve({ data: challenge(), status: 202 });
  expect((await sending).proof).toBeUndefined();
  expect(service.records.size).toBe(0);
  const before = request.mock.calls.length;
  const query = await store.dispatch(
    loanApi.endpoints.loanDetail.initiate({
      userId: loanId,
      products: false,
      id: applicationId,
    }),
  );
  expect(query.error.status).toBe(401);
  expect(request.mock.calls).toHaveLength(before);
});

it("keeps product scopes independent and recognizes an active application refusal", async () => {
  const { read, run, bank, service, signal, store } = await setup();
  const first = await read("apply", false);
  const gate = deferred();
  bank.responses.push(gate.promise);
  const sending = run(first);
  await vi.waitFor(() => expect(bank.writes).toHaveLength(1));
  expect((await run(first)).stale).toBe(true);
  const other = await read("decline");
  bank.responses.push({ data: answered("DECLINED") });
  expect((await run(other)).receipt.status).toBe("DECLINED");
  gate.resolve({
    status: 409,
    data: { code: "ACTIVE_LOAN_APPLICATION_EXISTS" },
  });
  expect((await sending).code).toBe("ACTIVE_LOAN_APPLICATION_EXISTS");
  expect(service.records.size).toBe(0);
  expect(bank.writes).toHaveLength(2);
  const newProduct = { ...first.product, productId: loanId };
  const second = loanIntent({
    userId,
    operation: "apply",
    product: newProduct,
    preview: { ...first.preview, productId: loanId },
    account: first.account,
    consent: false,
  });
  expect(second.scope).not.toBe(first.scope);
  expect(second.key).not.toBe(first.key);
  expect(await checkLoan(store, { intent: first }, signal)).toEqual({
    checked: true,
  });
});

it("blocks cancellation with false permission or a competing decision", async () => {
  const { read, run, bank } = await setup();
  bank.application = { ...pending, cancellationAllowed: false };
  expect(await read("cancel")).toBeNull();
  bank.application = pending;
  const intent = await read("cancel");
  bank.application = offer;
  expect((await run(intent)).stale).toBe(true);
  expect(bank.writes).toHaveLength(0);
});

it("uses the same challenge family and key on a deliberate resend", async () => {
  const { read, run, bank } = await setup();
  const intent = await read();
  const initial = challenge(Date.now(), 60000);
  bank.responses.push({ status: 202, data: initial });
  const { proof } = await run(intent, "start");
  expect((await run(intent, "start", proof)).stale).toBe(true);
  const now = Date.now();
  bank.responses.push({ status: 202, data: challenge(now) });
  const fresh = (await run(intent, "start")).proof;
  bank.responses.push({
    status: 202,
    data: { ...challenge(now), resendOutcome: "REQUESTED" },
  });
  const result = await run(intent, "start", fresh);
  expect(result.proof.id).toBe(proofId);
  expect(bank.writes).toHaveLength(3);
  expect(
    bank.writes.every(
      (w) =>
        w.url.endsWith("/offer-acceptance/challenges") &&
        w.headers.get("Idempotency-Key") === intent.key,
    ),
  ).toBe(true);
});

it("rejects expired code and proof separately without sending a final command", async () => {
  const { read, run, bank, verify, start } = await setup();
  const intent = await read();
  const code = await start(intent);
  const proof = await verify(intent);
  const now = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(now + 200000);
  expect((await run(intent, "verify", code, otpCode)).stale).toBe(true);
  expect((await run(intent, "final", proof)).stale).toBe(true);
  expect(bank.writes).toHaveLength(3);
});

it("distinguishes lost ownership and authentication from a verification refusal", async () => {
  const { read, run, bank, verify, session } = await setup();
  const intent = await read();
  const proof = await verify(intent);
  bank.account = accountDetail(2);
  expect((await run(intent, "final", proof)).stale).toBe(true);
  expect(bank.writes).toHaveLength(2);
  bank.account = accountDetail(1, {
    branch: { ...accountDetail(1).branch, branchId },
  });
  bank.responses.push({
    status: 403,
    data: { code: "STRONG_AUTHENTICATION_REQUIRED" },
  });
  expect((await run(intent, "final", proof)).code).toBe(
    "STRONG_AUTHENTICATION_REQUIRED",
  );
  expect(session.verifiedWorkSignal(customer)).toBeTruthy();
});
