import { describe, expect, it, vi } from "vitest";
import { createBankStore } from "@/app/store";
import { apiError } from "@/shared/http/errors";
import { debitCardApi, debitCardsApi } from "@/shared/http/card-paths";
import {
  access,
  customer,
  deferred,
  memoryTabs,
} from "../../../tests/fixtures";
import { accountDetail, accountId } from "../../../tests/customer-data";
import {
  cardDetail,
  cardId,
  challenge,
  otpCode,
  proofId,
  purchasePin,
  purchaseReceipt,
  sampleCvv,
  verifiedProof,
} from "../../../tests/card-data";
import { bankClock } from "./history-queries";
import { cardSession, createCardIntent, executeCardStep } from "./card-actions";
import { debitCard } from "../../../tests/card-data";

const id = cardId(101);
const account = { ...accountDetail(1), maskedAccountNumber: "****0001" };
const view = () => ({
  ...cardDetail(debitCard(), { cvvRevealAvailable: true }),
  clock: bankClock({ serverDate: new Date().toUTCString() }),
});

async function actions(handle) {
  const request = vi.fn(async ({ path, method = "GET", ...args }) => {
    if (path === "/auth/refresh")
      return { status: 200, data: access("card-test") };
    if (path === "/auth/me") return { status: 200, data: customer };
    if (path === "/auth/logout") return { status: 204 };
    if (method === "GET") {
      if (path === debitCardsApi) return { status: 200, data: [debitCard()] };
      if (path === debitCardApi(id))
        return {
          status: 200,
          data: cardDetail(debitCard(), { cvvRevealAvailable: true }),
        };
      if (path === "/accounts/" + accountId(1))
        return { status: 200, data: accountDetail(1) };
      if (path.endsWith("/transactions"))
        return {
          status: 200,
          data: {
            items: [],
            page: 0,
            pageSize: 20,
            totalElements: 0,
            totalPages: 0,
          },
        };
    }
    return handle({ path, method, ...args });
  });
  const { store, session } = createBankStore({ request, tabs: memoryTabs() });
  await session.restore("customer");
  const service = cardSession(session, customer);
  const dispatch = vi.spyOn(store, "dispatch");
  const revision = store.getState().auth.revision;
  const controller = new AbortController();
  const step = (intent, extra) =>
    executeCardStep({
      store,
      service,
      session,
      revision,
      identity: customer,
      guard: () => !controller.signal.aborted,
      signal: controller.signal,
      intent,
      stage: "start",
      ...extra,
    });
  return { service, step, dispatch, store, session, controller };
}
const intentFor = (operation, body) =>
  createCardIntent({
    operation,
    card: view(),
    account,
    userId: customer.userId,
    body,
  });
const purchaseBody = {
  amount: "10.25",
  merchantName: "Sample Store",
  merchantCategory: "GENERAL",
  isInternational: false,
  onlinePurchase: false,
};
const posted = {
  status: 200,
  data: {
    ...purchaseReceipt(),
    amount: "10.25",
    totalDebit: "10.25",
    balanceAfter: "89.75",
  },
};

describe("customer card action isolation and recovery", () => {
  it("allows one in-flight request per card and retains an acknowledged receipt across unrelated servicing", async () => {
    const entered = deferred();
    const release = deferred();
    const handle = vi.fn(async ({ path }) => {
      if (path.endsWith("/purchases")) {
        entered.resolve();
        await release.promise;
        return posted;
      }
      return { status: 200, data: { ...debitCard(), status: "BLOCKED" } };
    });
    const { service, step } = await actions(handle);
    const purchase = intentFor("purchases", purchaseBody);
    const operation = step(purchase, { secrets: { pin: purchasePin } });
    await entered.promise;
    const block = intentFor("block", { reason: "CUSTOMER_REQUEST" });
    expect(await step(block)).toMatchObject({
      message: expect.stringContaining("unresolved"),
    });
    expect(handle).toHaveBeenCalledTimes(1);
    release.resolve();
    expect(await operation).toEqual({ result: posted.data });
    expect(await step(block)).toMatchObject({ result: { status: "BLOCKED" } });
    expect(service.receipts.get(id).result).toEqual(posted.data);
  });

  it("retains frozen nonsecret intent and the bank key when local cancellation loses the response", async () => {
    const entered = deferred();
    const release = deferred();
    const handle = vi.fn(async () => {
      entered.resolve();
      return release.promise;
    });
    const { service, step, controller } = await actions(handle);
    const intent = intentFor("purchases", purchaseBody);
    const sending = step(intent, { secrets: { pin: purchasePin } });
    await entered.promise;
    controller.abort();
    release.resolve(posted);
    expect(await sending).toEqual({ unknown: true });
    const record = service.operations.get(id);
    expect(record).toMatchObject({
      stage: "unknown",
      intent: { body: purchaseBody, key: intent.key },
    });
    expect(Object.isFrozen(record.intent.body)).toBe(true);
    expect(JSON.stringify(record)).not.toContain('"pin"');
  });

  it("keeps PIN, OTP and proof out of dispatched values and customer-session records", async () => {
    const handle = vi
      .fn()
      .mockResolvedValueOnce({ data: challenge(), status: 202 })
      .mockResolvedValueOnce({ data: verifiedProof(), status: 200 })
      .mockResolvedValueOnce({ data: null, status: 200 });
    const { service, step, dispatch, store } = await actions(handle);
    const intent = intentFor("pin", { newPin: purchasePin });
    const pending = await step(intent, { secrets: { newPin: purchasePin } });
    const proof = await step(intent, {
      stage: "verify",
      proof: pending.proof,
      secrets: { code: otpCode },
    });
    const result = await step(intent, {
      stage: "final",
      proof: proof.proof,
      secrets: { newPin: purchasePin },
    });
    expect(result).toEqual({ result: { status: "PIN_UPDATED" } });
    const portable = JSON.stringify([
      store.getState(),
      dispatch.mock.calls,
      [...service.operations.values()],
    ]);
    for (const secret of [purchasePin, otpCode, proofId])
      expect(portable).not.toContain(secret);
  });

  it("returns a revealed field transiently and keeps neither credentials nor attempt metadata in session records", async () => {
    const handle = vi
      .fn()
      .mockResolvedValueOnce({ data: challenge(), status: 202 })
      .mockResolvedValueOnce({ data: verifiedProof(), status: 200 })
      .mockResolvedValueOnce({
        data: { cvv: sampleCvv, displayDurationSeconds: 30 },
        status: 200,
      });
    const { service, step, store, dispatch } = await actions(handle);
    const intent = intentFor("cvv-reveal", {});
    const pending = await step(intent);
    const verified = await step(intent, {
      stage: "verify",
      proof: pending.proof,
      secrets: { code: otpCode },
    });
    expect(
      (await step(intent, { stage: "final", proof: verified.proof })).value,
    ).toBe(sampleCvv);
    expect(service.operations.size).toBe(0);
    expect(service.receipts.size).toBe(0);
    const serialized = JSON.stringify([store.getState(), dispatch.mock.calls]);
    expect(serialized).not.toContain('"cvv":');
    expect(serialized).not.toContain(intent.requestId);
  });

  it("rejects a proof on a different attempt, a different field and a second final submission", async () => {
    const handle = vi
      .fn()
      .mockResolvedValueOnce({ status: 202, data: challenge() })
      .mockResolvedValueOnce({ status: 200, data: verifiedProof() })
      .mockResolvedValueOnce({
        status: 200,
        data: { cvv: sampleCvv, displayDurationSeconds: 30 },
      });
    const { step } = await actions(handle);
    const intent = intentFor("cvv-reveal", {});
    const pending = await step(intent);
    const verified = await step(intent, {
      stage: "verify",
      proof: pending.proof,
      secrets: { code: otpCode },
    });
    const final = { stage: "final", proof: verified.proof };
    for (const other of [
      intentFor("cvv-reveal", {}),
      intentFor("number-reveal", {}),
    ]) {
      expect(await step(other, final)).toMatchObject({
        message: expect.any(String),
      });
    }
    expect(handle).toHaveBeenCalledTimes(2);
    expect((await step(intent, final)).value).toBe(sampleCvv);
    expect(await step(intent, final)).toMatchObject({
      message: expect.any(String),
    });
    expect(handle).toHaveBeenCalledTimes(3);
  });

  it("rejects a PIN acknowledgment before verified final confirmation", async () => {
    const handle = vi.fn().mockResolvedValue({ status: 200, data: null });
    const { service, step } = await actions(handle);
    const intent = intentFor("pin", { newPin: purchasePin });
    expect(await step(intent, { secrets: { newPin: purchasePin } })).toEqual({
      unknown: true,
    });
    expect(service.operations.get(id)).toMatchObject({ stage: "unknown" });
  });

  it("refuses a replay outside bank retention without sending a new request", async () => {
    const handle = vi
      .fn()
      .mockResolvedValueOnce({ error: apiError("NETWORK") });
    const { service, step } = await actions(handle);
    const intent = intentFor("purchases", purchaseBody);
    expect(await step(intent, { secrets: { pin: purchasePin } })).toEqual({
      unknown: true,
    });
    const record = service.operations.get(id);
    record.started.wall -= 86400000;
    expect(
      await step(intent, { recovery: true, secrets: { pin: purchasePin } }),
    ).toMatchObject({ message: expect.any(String) });
    expect(handle).toHaveBeenCalledOnce();
    expect(service.operations.get(id).intent).toBe(intent);
  });

  it("permits a deliberate replay of a lost purchase and keeps the original key", async () => {
    const handle = vi
      .fn()
      .mockResolvedValueOnce({ error: apiError("NETWORK") })
      .mockResolvedValueOnce(posted);
    const { service, step } = await actions(handle);
    const purchase = intentFor("purchases", purchaseBody);
    expect(await step(purchase, { secrets: { pin: purchasePin } })).toEqual({
      unknown: true,
    });
    expect(
      await step(intentFor("purchases", purchaseBody), {
        secrets: { pin: purchasePin },
      }),
    ).toMatchObject({ message: expect.stringContaining("unresolved") });
    expect(
      await step(purchase, { recovery: true, secrets: { pin: purchasePin } }),
    ).toEqual({ result: posted.data });
    expect(handle).toHaveBeenCalledTimes(2);
    expect(
      handle.mock.calls.map(([{ headers }]) => headers["Idempotency-Key"]),
    ).toEqual([purchase.key, purchase.key]);
    expect(service.operations.get(id).stage).toBe("confirmed");
  });
});
