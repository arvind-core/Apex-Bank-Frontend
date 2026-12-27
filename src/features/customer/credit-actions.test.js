import { expect, it, vi, describe } from "vitest";
import { createBankStore } from "@/app/store";
import { apiError } from "@/shared/http/errors";
import {
  access,
  customer,
  memoryTabs,
  deferred,
} from "../../../tests/fixtures";
import {
  accountDetail,
  accountId,
  openingBranches,
} from "../../../tests/customer-data";
import {
  challenge,
  verifiedProof,
  otpCode,
  purchasePin,
  cardId,
  proofId,
} from "../../../tests/card-data";
import {
  card,
  api,
  owner,
  creditView,
  statement,
  purchase,
  purchaseResult,
  payment,
  paymentResult,
  reward,
  pageOf,
  applicationView,
  application,
} from "../../../tests/credit-data";
import {
  creditDraft,
  creditEvidence,
  creditSession,
  executeCreditStep,
  freezeCredit,
} from "./credit-actions";
import { bankClock } from "./history-queries";

async function setup() {
  const bank = {
    card: creditView(),
    account: accountDetail(1),
    cycles: [statement()],
    branches: openingBranches,
    rewards: reward,
    serverDate: "Tue, 01 Jan 2030 00:00:00 GMT",
  };
  const send = vi.fn();
  const request = vi.fn(async (args) => {
    const { path, method, params } = args;
    if (path === "/auth/refresh") return { status: 200, data: access() };
    if (path === "/auth/me") return { status: 200, data: customer };
    if (path === "/auth/logout") return { status: 204 };
    if (method !== "GET") return send(args);
    const reads = {
      [api]: bank.card,
      ["/accounts/" + accountId(1)]: bank.account,
      "/customers/me": { customerId: owner },
      "/branches": { items: bank.branches },
      [api + "/rewards"]: bank.rewards,
      [api + "/automatic-payment-account"]: {
        accountId: bank.card.automaticPaymentAccountId,
      },
      [api + "/billing-cycles"]:
        params &&
        pageOf(
          bank.cycles.slice(
            params.page * params.pageSize,
            (params.page + 1) * params.pageSize,
          ),
          params.page,
          params.pageSize,
          bank.cycles.length,
        ),
      [api + "/transactions"]: pageOf([]),
      [api + "/payments"]: pageOf([]),
      "/credit-card-applications": pageOf([]),
    };
    return { status: 200, data: reads[path], serverDate: bank.serverDate };
  });
  const { store, session } = createBankStore({ request, tabs: memoryTabs() });
  await session.restore("customer");
  const service = creditSession(session, customer);
  const controller = new AbortController();
  const signal = controller.signal;
  const revision = store.getState().auth.revision;
  const draft = (operation, body) =>
    creditDraft({
      operation,
      body,
      userId: customer.userId,
      cardId: operation === "apply" ? undefined : card,
      accountId: accountId(1),
    });
  const prepare = async (operation, body) => {
    const input = draft(operation, body);
    const data = await creditEvidence(store, input, signal);
    return data && freezeCredit(input, data);
  };
  const step = (intent, extra = {}) =>
    executeCreditStep({
      store,
      session,
      identity: customer,
      service,
      revision,
      signal,
      guard: () => !signal.aborted,
      intent,
      stage: "start",
      ...extra,
    });
  return {
    bank,
    service,
    prepare,
    step,
    request,
    send,
    controller,
    store,
    session,
    draft,
  };
}
const pin = { pin: purchasePin };
const verify = { stage: "verify", secrets: { code: otpCode } };
const pending = { status: 202, data: challenge() };
const confirmed = { status: 200, data: verifiedProof() };
const pay = { ...payment, amount: "20" };
const purchaseBody = { ...purchase, amount: "10.25" };
const error = (status, code) => ({ error: apiError(status, { code }) });
describe("credit challenge and recovery", () => {
  it("binds verification to one operation, intent and revision, and consumes proof once", async () => {
    const { step, prepare, send, store } = await setup();
    const intent = await prepare("purchases", purchaseBody);
    const other = await prepare("purchases", purchaseBody);
    send
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce(confirmed)
      .mockResolvedValueOnce({ status: 200, data: purchaseResult });
    const { proof } = await step(intent, { secrets: pin });
    await step(other, { ...verify, proof });
    await step(intent, { ...verify, proof, revision: 100 });
    expect(send).toHaveBeenCalledTimes(1);
    const verified = await step(intent, { ...verify, proof });
    const final = { stage: "final", proof: verified.proof, secrets: pin };
    expect(send).toHaveBeenCalledTimes(2);
    expect((await step(intent, final)).result).toEqual(purchaseResult);
    await step(intent, final);
    expect(send).toHaveBeenCalledTimes(3);
    const requests = send.mock.calls.map(([arg]) => arg);
    expect(requests[0].headers).toEqual({ "Idempotency-Key": intent.key });
    expect(requests[1]).toMatchObject({
      path: api + "/challenges/PURCHASE/" + proofId + "/verify",
      body: { code: otpCode },
    });
    expect(requests[1].headers).toBeUndefined();
    expect(requests[2].body).toEqual({
      ...purchaseBody,
      ...pin,
      verificationChallengeId: proofId,
    });
    expect(requests[2].headers).toEqual(requests[0].headers);
    const cache = JSON.stringify(store.getState());
    for (const value of [otpCode, proofId, purchasePin])
      expect(cache.includes(value)).toBe(false);
  });
  it("prevents double submission and retains ambiguous writes across a cancelled response", async () => {
    const { step, prepare, send, controller, service } = await setup();
    const intent = await prepare("purchases", purchaseBody);
    const pending = deferred();
    send.mockReturnValue(pending.promise);
    const first = step(intent, { secrets: pin });
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    await step(intent, { secrets: pin });
    expect(send).toHaveBeenCalledOnce();
    controller.abort();
    pending.resolve({ status: 200, data: purchaseResult });
    await first;
    expect(service.operations.get(card).stage).toBe("unknown");
    expect(service.receipts.size).toBe(0);
  });
  it.each([
    error(409, "IDEMPOTENCY_CONFLICT"),
    error(403, "INVALID_CREDIT_CARD_PIN"),
    error(404, "CARD_NOT_FOUND"),
    error(409, "OTHER"),
    error(503, "OTP_UNAVAILABLE"),
    { status: 200, data: { ...purchaseResult, cardId: owner } },
  ])(
    "keeps an unconfirmed purchase on inconclusive retry %#",
    async (refusal) => {
      const { prepare, step, service, send } = await setup();
      const intent = await prepare("purchases", purchaseBody);
      send
        .mockResolvedValueOnce(error("NETWORK"))
        .mockResolvedValueOnce(refusal);
      await step(intent, { secrets: pin });
      await step(intent, { recovery: true, secrets: pin });
      expect(service.operations.get(card)).toMatchObject({
        stage: "unknown",
        intent,
      });
      expect(service.receipts.size).toBe(0);
    },
  );
  it("retains a prior genuine receipt and a separate card lock after a definitive refusal", async () => {
    const { step, prepare, service, send } = await setup();
    const other = cardId(300);
    service.operations.set(other, { stage: "unknown" });
    const intent = await prepare("purchases", purchaseBody);
    send
      .mockResolvedValueOnce({ status: 200, data: purchaseResult })
      .mockResolvedValueOnce(error("NETWORK"))
      .mockResolvedValueOnce(error(422, "INSUFFICIENT_AVAILABLE_CREDIT"));
    await step(intent, { secrets: pin });
    const next = await prepare("purchases", purchaseBody);
    await step(next, { secrets: pin });
    await step(next, { secrets: pin, recovery: true });
    expect(service.operations.has(card)).toBe(false);
    expect(service.operations.get(other).stage).toBe("unknown");
    expect(service.receipts.get(card).result).toEqual(purchaseResult);
  });
  it("rejects a retry at the exact one-day boundary", async () => {
    const { step, prepare, service, send } = await setup();
    const intent = await prepare("purchases", purchaseBody);
    send.mockResolvedValueOnce(error("NETWORK"));
    await step(intent, { secrets: pin });
    service.operations.get(card).started.mono -= 86400000;
    await step(intent, { secrets: pin, recovery: true });
    expect(send).toHaveBeenCalledOnce();
  });
  it("replays a retained payment when the original debt was already settled", async () => {
    const { bank, step, prepare, send } = await setup();
    const intent = await prepare("payments", pay);
    send
      .mockResolvedValueOnce(error("NETWORK"))
      .mockResolvedValueOnce({ status: 200, data: paymentResult });
    await step(intent);
    bank.card = creditView({
      status: "CLOSED",
      availableCredit: 1000,
      outstandingAmount: 0,
    });
    bank.cycles = [
      statement({ status: "PAID", paidAmount: 100, remainingAmount: 0 }),
    ];
    expect((await step(intent, { recovery: true })).result).toEqual(
      paymentResult,
    );
    expect(send.mock.calls[0][0].headers).toEqual(
      send.mock.calls[1][0].headers,
    );
  });
  it("blocks conflicting applications and reuses the original branch and key", async () => {
    const { step, prepare, service, send, bank } = await setup();
    const body = { branchId: bank.account.branch.branchId };
    const first = await prepare("apply", body);
    send.mockResolvedValueOnce(error("NETWORK")).mockResolvedValueOnce({
      status: 201,
      data: applicationView(),
      location: "/api/v1/credit-card-applications/" + application,
    });
    await step(first);
    await step(await prepare("apply", body));
    expect(send).toHaveBeenCalledOnce();
    expect(service.operations.get("applications").stage).toBe("unknown");
    await step(first, { recovery: true });
    expect(service.receipts.get("applications").result).toEqual(
      applicationView(),
    );
  });
  it("rejects a changed control before verification and a missing account date for suspension", async () => {
    const { step, prepare, bank, send } = await setup();
    const intent = await prepare("purchases", purchaseBody);
    send.mockResolvedValueOnce(pending);
    const { proof } = await step(intent, { secrets: pin });
    bank.card.onlineEnabled = false;
    await step(intent, { ...verify, proof });
    expect(send).toHaveBeenCalledOnce();
    bank.account = {
      ...bank.account,
      status: "SUSPENDED",
      suspendedUntil: "2030-01-01T00:00:00.000001Z",
    };
    expect(await prepare("payments", pay)).toBeNull();
    bank.account.suspendedUntil = "2030-01-01T00:00:00Z";
    expect(await prepare("payments", pay)).toBeTruthy();
    bank.serverDate = undefined;
    expect(await prepare("payments", pay)).toBeNull();
  });
  it("respects the bank cooldown on both PIN and purchases", async () => {
    const { step, prepare, send } = await setup();
    const intent = await prepare("purchases", purchaseBody);
    send.mockResolvedValueOnce({
      ...error(429, "PIN_OPERATION_BLOCKED"),
      retryAt: Date.now() + 60000,
    });
    await step(intent, { secrets: pin });
    await step(await prepare("setPin", {}), {
      secrets: { newPin: purchasePin },
    });
    expect(send).toHaveBeenCalledOnce();
  });
  it("recognizes a non-dispatched rejection without creating an unknown record", async () => {
    const { session, step, prepare, service } = await setup();
    const intent = await prepare("purchases", purchaseBody);
    vi.spyOn(session, "customerCardWrite").mockResolvedValue({
      ...error("CANCELLED"),
      notDispatched: true,
    });
    await step(intent, { secrets: pin });
    expect(service.operations.has(card)).toBe(false);
  });
  it("uses complete billing evidence beyond the first page", async () => {
    const { bank, prepare } = await setup();
    bank.cycles = Array.from({ length: 101 }, (_, i) =>
      statement({
        cycleId: cardId(500 - i),
        status: "PAID",
        paidAmount: 100,
        remainingAmount: 0,
      }),
    );
    bank.cycles[100] = statement();
    expect((await prepare("payments", pay)).billed).toBe("10000");
    expect(await prepare("payments", { ...pay, amount: "100.01" })).toBeNull();
  });
  it("requires a verified final for mandatory actions and scrubs session state on logout", async () => {
    const { step, prepare, send, service, session } = await setup();
    const intent = await prepare("block", {});
    send.mockResolvedValueOnce({
      status: 200,
      data: creditView({ status: "BLOCKED" }),
    });
    expect((await step(intent)).unknown).toBe(true);
    expect(service.receipts.size).toBe(0);
    await session.signOut();
    expect(service.operations.size).toBe(0);
  });
  it("rejects missing verification on an expired card while allowing obligations", async () => {
    const { bank, prepare } = await setup();
    bank.card = creditView({
      expiresAt: "2025-01-01T00:00:00Z",
      status: "EXPIRED",
    });
    expect(await prepare("purchases", purchaseBody)).toBeNull();
    expect(await prepare("payments", pay)).toBeTruthy();
    expect(bankClock({ serverDate: bank.serverDate }).server).toBe(
      Date.parse(bank.serverDate),
    );
  });
});
