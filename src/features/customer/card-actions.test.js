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
import {
  cardAllows,
  cardSession,
  createCardIntent,
  executeCardStep,
} from "./card-actions";
import { debitCard } from "../../../tests/card-data";

const id = cardId(101);
const account = { ...accountDetail(1), maskedAccountNumber: "****0001" };
const view = () => ({
  ...cardDetail(debitCard(), { cvvRevealAvailable: true }),
  clock: bankClock({ serverDate: new Date().toUTCString() }),
});

async function actions(handle, bank = {}) {
  const request = vi.fn(async ({ path, method = "GET", ...args }) => {
    if (path === "/auth/refresh")
      return { status: 200, data: access("card-test") };
    if (path === "/auth/me") return { status: 200, data: customer };
    if (path === "/auth/logout") return { status: 204 };
    if (method === "GET") {
      if (path === debitCardsApi)
        return { status: 200, data: bank.cards ?? [debitCard()] };
      if (path === debitCardApi(id))
        return {
          status: 200,
          data: cardDetail(bank.cards?.[0] ?? debitCard(), {
            cvvRevealAvailable: true,
          }),
        };
      if (path === "/accounts/" + accountId(1))
        return bank.accountResponse ?? { status: 200, data: accountDetail(1) };
      if (
        path.endsWith("/transactions") ||
        path === "/customers/me/pending-requests"
      )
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

const serverDate = "Tue, 01 Jan 2030 00:00:00 GMT";
const elapsed = {
  ...account,
  status: "SUSPENDED",
  suspendedUntil: "2030-01-01T00:00:00Z",
  lifecycleClock: { ...bankClock({ serverDate }), serverConfirmed: true },
};

describe("card eligibility at the bank's account read", () => {
  const ready = {
    ...view(),
    numberRevealAvailable: true,
    onlineEnabled: true,
    internationalEnabled: true,
  };
  it.each([
    ["issue", null, []],
    ["activate", { ...ready, status: "ISSUED", activated: false }],
    ["unblock", { ...ready, status: "BLOCKED" }],
    ["pin", ready],
    ["controls", ready],
    ["replacement", ready, [ready]],
    ["limit-requests", ready],
    ["purchases", ready],
    ["number-reveal", ready],
    ["cvv-reveal", ready],
  ])(
    "uses effective eligibility for %s and preserves action-specific gates",
    (operation, card, list) => {
      const allows = (linked) => cardAllows(operation, card, linked, list);
      expect(allows(account)).toBe(true);
      expect(allows(elapsed)).toBe(true);
      expect(allows({ ...elapsed, accountType: "CURRENT" })).toBe(true);
      expect(
        allows({ ...elapsed, suspendedUntil: "2029-12-31T23:59:59.999999Z" }),
      ).toBe(true);
      for (const fields of [
        { suspendedUntil: "2030-01-01T00:00:00.000001Z" },
        { suspendedUntil: "2030-01-01T00:00:01Z" },
        { suspendedUntil: undefined },
        { suspendedUntil: "invalid" },
        { lifecycleClock: undefined },
        {
          lifecycleClock: { ...elapsed.lifecycleClock, serverConfirmed: false },
        },
        { accountType: "OTHER" },
        { status: "CLOSED" },
        { status: "CLOSURE_COOLING" },
        { discarded: true },
        { accountId: undefined },
      ])
        expect(allows({ ...elapsed, ...fields })).toBe(false);
      expect(allows(null)).toBe(false);
      if (card)
        expect(allows({ ...elapsed, accountId: accountId(2) })).toBe(false);
    },
  );

  it("keeps blocking and lost or stolen reporting independent of account eligibility", () => {
    for (const linked of [
      null,
      { ...account, status: "CLOSED" },
      { ...elapsed, suspendedUntil: "2031-01-01T00:00:00Z" },
    ]) {
      expect(cardAllows("block", ready, linked)).toBe(true);
      for (const reason of ["LOST", "STOLEN"]) {
        expect(
          cardAllows("block", { ...ready, status: "BLOCKED" }, linked, [], {
            reason,
          }),
        ).toBe(true);
      }
    }
    expect(cardAllows("issue", null, elapsed, [ready])).toBe(false);
    expect(
      cardAllows("replacement", ready, elapsed, [debitCard(102), ready]),
    ).toBe(false);
    expect(
      cardAllows("purchases", { ...ready, onlineEnabled: false }, elapsed, [], {
        onlinePurchase: true,
      }),
    ).toBe(false);
    expect(
      cardAllows(
        "purchases",
        { ...ready, internationalEnabled: false },
        elapsed,
        [],
        { isInternational: true },
      ),
    ).toBe(false);
    expect(
      cardAllows(
        "number-reveal",
        { ...ready, numberRevealAvailable: false },
        elapsed,
      ),
    ).toBe(false);
    expect(
      cardAllows(
        "cvv-reveal",
        { ...ready, cvvRevealAvailable: undefined },
        elapsed,
      ),
    ).toBe(false);
    expect(
      cardAllows("cvv-reveal", { ...ready, activated: false }, elapsed),
    ).toBe(false);
  });

  it.each([undefined, "invalid", "2030-01-01T00:00:00Z"])(
    "does not use the local clock for eligibility without a trusted HTTP Date (%s)",
    async (date) => {
      const handle = vi.fn();
      const { step } = await actions(handle, {
        accountResponse: {
          status: 200,
          data: accountDetail(1, {
            status: "SUSPENDED",
            suspendedUntil: "2024-01-01T00:00:00Z",
          }),
          serverDate: date,
        },
      });
      expect(await step(intentFor("cvv-reveal", {}))).toMatchObject({
        message: expect.any(String),
      });
      expect(handle).not.toHaveBeenCalled();
    },
  );
});

describe("customer card action isolation and recovery", () => {
  it.each([
    ["purchases", "start", 409, "CARD_MONTHLY_LIMIT_EXCEEDED"],
    ["purchases", "start", 409, "CARD_ONLINE_DISABLED"],
    ["purchases", "start", 409, "CARD_INTERNATIONAL_DISABLED"],
    ["purchases", "final", 409, "CARD_TRANSACTION_LIMIT_EXCEEDED"],
    ["purchases", "final", 409, "CARD_MONTHLY_LIMIT_EXCEEDED"],
    ["purchases", "final", 409, "CARD_ONLINE_DISABLED"],
    ["purchases", "final", 409, "CARD_INTERNATIONAL_DISABLED"],
    ["issue", "start", 409, "CARD_ALREADY_ISSUED"],
    ["limit-requests", "start", 422, "INVALID_CARD_LIMIT"],
    ["limit-requests", "final", 422, "INVALID_CARD_LIMIT"],
    ["limit-requests", "final", 409, "ACTIVE_LIMIT_REQUEST_EXISTS"],
    ["replacement", "final", 409, "CARD_REPLACEMENT_NOT_ELIGIBLE"],
  ])(
    "retires a declined %s replay at %s on %i %s",
    async (operation, stage, status, code) => {
      const purchase = operation === "purchases";
      const card = debitCard(101, 1, "ACTIVE", {
        onlineEnabled: true,
        internationalEnabled: true,
      });
      const bank = { cards: operation === "issue" ? [] : [card] };
      const handle = vi
        .fn()
        .mockResolvedValueOnce({ error: apiError("NETWORK") });
      if (stage === "final") {
        handle
          .mockResolvedValueOnce({ status: 202, data: challenge() })
          .mockResolvedValueOnce({ status: 200, data: verifiedProof() });
      }
      handle.mockResolvedValueOnce({ error: apiError(status, { code }) });
      const { service, step } = await actions(handle, bank);
      const body = purchase
        ? { ...purchaseBody, onlinePurchase: true, isInternational: true }
        : operation === "issue"
          ? { accountId: account.accountId }
          : operation === "limit-requests"
            ? { requestedLimit: "60000", limitType: "DOMESTIC_PER_TRANSACTION" }
            : {};
      const intent = createCardIntent({
        operation,
        account,
        userId: customer.userId,
        body,
        card: operation === "issue" ? null : { ...view(), ...card },
      });
      const secrets = purchase ? { pin: purchasePin } : {};
      expect(await step(intent, { secrets })).toEqual({ unknown: true });
      const retry = { recovery: true, secrets };
      let result = await step(intent, retry);
      if (stage === "final") {
        const verified = await step(intent, {
          stage: "verify",
          recovery: true,
          proof: result.proof,
          secrets: { code: otpCode },
        });
        result = await step(intent, { ...retry, stage, proof: verified.proof });
      }
      expect(result.message).toContain("no successful result");
      expect(service.operations.has(intent.scope)).toBe(false);
      expect(service.receipts.has(intent.scope)).toBe(false);
      const writes = handle.mock.calls
        .map(([request]) => request)
        .filter(({ headers }) => headers);
      expect(writes).toHaveLength(stage === "final" ? 3 : 2);
      for (const write of writes) {
        expect(write.headers["Idempotency-Key"]).toBe(intent.key);
        expect(write.body).toMatchObject(body);
      }
    },
  );

  it.each([
    ["network", { error: apiError("NETWORK") }],
    ["cancelled", { error: apiError("CANCELLED") }],
    ["generic conflict", { error: apiError(409) }],
    [
      "idempotency conflict",
      { error: apiError(409, { code: "IDEMPOTENCY_CONFLICT" }) },
    ],
    ["access", { error: apiError(403, { code: "ACCESS_DENIED" }) }],
    ["missing", { error: apiError(404, { code: "CARD_NOT_FOUND" }) }],
    ["state", { error: apiError(409, { code: "CARD_STATE_CHANGED" }) }],
    ["validation", { error: apiError(400, { code: "VALIDATION_FAILED" }) }],
    [
      "wrong status",
      { error: apiError(422, { code: "CARD_TRANSACTION_LIMIT_EXCEEDED" }) },
    ],
    [
      "wrong purchase mode",
      { error: apiError(409, { code: "CARD_ONLINE_DISABLED" }) },
    ],
    ["PIN lock", { error: apiError(429, { code: "PIN_OPERATION_BLOCKED" }) }],
    ["OTP", { error: apiError(409, { code: "CHALLENGE_EXPIRED" }) }],
    ["outage", { error: apiError(503) }],
    ["malformed", { status: 200, data: {} }],
    [
      "wrong account",
      { status: 200, data: { ...posted.data, accountId: accountId(2) } },
    ],
    [
      "wrong card",
      { status: 200, data: { ...posted.data, cardId: cardId(102) } },
    ],
  ])(
    "keeps the original purchase and retention start on %s",
    async (_, response) => {
      // Exercise a clock sample whose decimal digits include the synthetic PIN.
      vi.spyOn(performance, "now").mockReturnValue(1112.410137);
      const handle = vi
        .fn()
        .mockResolvedValueOnce({ error: apiError("NETWORK") })
        .mockResolvedValueOnce(response);
      const { service, step } = await actions(handle);
      const intent = intentFor("purchases", purchaseBody);
      const secrets = { pin: purchasePin };
      await step(intent, { secrets });
      const original = service.operations.get(id);
      await step(intent, { secrets, recovery: true });
      const retained = service.operations.get(id);
      expect(retained).toStrictEqual({
        stage: "unknown",
        intent,
        started: original.started,
      });
      expect(retained.intent).toBe(intent);
      expect(retained.intent.body).toStrictEqual(purchaseBody);
      expect(retained.started).toBe(original.started);
      expect(service.receipts.size).toBe(0);
      expect(handle).toHaveBeenCalledTimes(2);
      expect(JSON.stringify(retained)).not.toContain(
        JSON.stringify(purchasePin),
      );
    },
  );

  it.each(["verify", "resend"])(
    "never resolves a purchase from a %s rejection",
    async (stage) => {
      const handle = vi
        .fn()
        .mockResolvedValueOnce({ error: apiError("NETWORK") })
        .mockResolvedValueOnce({
          status: 202,
          data: challenge(Date.now(), -1000),
        })
        .mockResolvedValueOnce({
          error: apiError(409, { code: "CARD_TRANSACTION_LIMIT_EXCEEDED" }),
        });
      const { step, service } = await actions(handle);
      const intent = intentFor("purchases", purchaseBody);
      const secrets = { pin: purchasePin };
      await step(intent, { secrets });
      const original = service.operations.get(id);
      const { proof } = await step(intent, { secrets, recovery: true });
      await step(intent, {
        stage,
        proof,
        recovery: true,
        secrets: stage === "verify" ? { code: otpCode } : secrets,
      });
      expect(handle).toHaveBeenCalledTimes(3);
      expect(service.operations.get(id)).toBe(original);
    },
  );

  it("never treats a pre-dispatch failure or an expired in-flight retry as a conclusive refusal", async () => {
    const refusal = {
      error: apiError(409, { code: "CARD_TRANSACTION_LIMIT_EXCEEDED" }),
    };
    const entered = deferred();
    const release = deferred();
    const handle = vi
      .fn()
      .mockResolvedValueOnce({ error: apiError("NETWORK") })
      .mockResolvedValueOnce({ ...refusal, notDispatched: true })
      .mockImplementationOnce(async () => {
        entered.resolve();
        await release.promise;
        return refusal;
      });
    const { step, service } = await actions(handle);
    const intent = intentFor("purchases", purchaseBody);
    const secrets = { pin: purchasePin };
    await step(intent, { secrets });
    const original = service.operations.get(id);
    await step(intent, { recovery: true, secrets });
    expect(service.operations.get(id)).toBe(original);
    const sending = step(intent, { recovery: true, secrets });
    await entered.promise;
    original.started.mono -= 86400000;
    release.resolve();
    await sending;
    expect(service.operations.get(id)).toBe(original);
  });

  it("clears the verified session on a retry authentication failure without exposing recovery to a new session", async () => {
    const handle = vi
      .fn()
      .mockResolvedValueOnce({ error: apiError("NETWORK") })
      .mockResolvedValueOnce({
        error: apiError(401, { code: "AUTHENTICATION_REQUIRED" }),
      });
    const { step, service, session } = await actions(handle);
    const intent = intentFor("purchases", purchaseBody);
    const secrets = { pin: purchasePin };
    await step(intent, { secrets });
    await step(intent, { secrets, recovery: true });
    expect(service.operations.get(id).stage).toBe("unknown");
    expect(cardSession(session, customer)).toBeNull();
    expect(
      await session.acceptSignIn("customer", async () => ({
        status: 200,
        data: {
          ...access("new-session"),
          status: "AUTHENTICATED",
          user: customer,
        },
      })),
    ).toBe(true);
    expect(cardSession(session, customer).operations.has(id)).toBe(false);
    await step(intent, { secrets, recovery: true });
    expect(handle).toHaveBeenCalledTimes(2);
  });

  it.each(["verify", "resend", "final"])(
    "stops a stale purchase proof at %s when the bank changes the applicable limit",
    async (stage) => {
      const bank = {};
      const handle = vi
        .fn()
        .mockResolvedValueOnce({
          status: 202,
          data: challenge(Date.now(), -1000),
        })
        .mockResolvedValueOnce({ status: 200, data: verifiedProof() });
      const { step } = await actions(handle, bank);
      const intent = intentFor("purchases", purchaseBody);
      const secrets = { pin: purchasePin };
      let { proof } = await step(intent, { secrets });
      if (stage === "final") {
        ({ proof } = await step(intent, {
          stage: "verify",
          proof,
          secrets: { code: otpCode },
        }));
      }
      bank.cards = [
        debitCard(101, 1, "ACTIVE", { domesticTransactionLimit: 5 }),
      ];
      const result = await step(intent, {
        stage,
        proof,
        secrets: stage === "verify" ? { code: otpCode } : secrets,
      });
      expect(result.message).toContain("review again");
      expect(handle).toHaveBeenCalledTimes(stage === "final" ? 2 : 1);
    },
  );

  it("retains an earlier receipt, an unrelated lock and the original key through a throttled retry", async () => {
    const handle = vi
      .fn()
      .mockResolvedValueOnce(posted)
      .mockResolvedValueOnce({ error: apiError("NETWORK") })
      .mockResolvedValueOnce({
        error: apiError(429),
        retryAt: Date.now() + 60000,
      })
      .mockResolvedValueOnce({
        error: apiError(409, { code: "CARD_TRANSACTION_LIMIT_EXCEEDED" }),
      });
    const { service, step } = await actions(handle);
    const secrets = { pin: purchasePin };
    await step(intentFor("purchases", purchaseBody), { secrets });
    const prior = service.receipts.get(id);
    const other = { stage: "unknown" };
    service.operations.set(cardId(102), other);
    const intent = intentFor("purchases", purchaseBody);
    await step(intent, { secrets });
    const retry = { recovery: true, secrets };
    await step(intent, retry);
    expect((await step(intent, retry)).message).toContain("wait");
    expect(handle).toHaveBeenCalledTimes(3);
    expect(service.operations.get(id).intent).toBe(intent);
    service.waits.clear();
    await step(intent, retry);
    expect(service.operations.has(id)).toBe(false);
    expect(service.receipts.get(id)).toBe(prior);
    expect(service.operations.get(cardId(102))).toBe(other);
  });

  it("keeps the unresolved purchase when evidence fails, dispatch is skipped or the session ends", async () => {
    const handle = vi
      .fn()
      .mockResolvedValueOnce({ error: apiError("NETWORK") });
    const bank = {};
    const { service, step, session } = await actions(handle, bank);
    const intent = intentFor("purchases", purchaseBody);
    const secrets = { pin: purchasePin };
    await step(intent, { secrets });
    const original = service.operations.get(id);
    const retry = { recovery: true, secrets };
    for (const response of [
      { error: apiError(503) },
      { status: 200, data: accountDetail(2) },
    ]) {
      bank.accountResponse = response;
      await step(intent, retry);
      expect(service.operations.get(id)).toBe(original);
    }
    bank.accountResponse = undefined;
    await step(intent, { ...retry, revision: -1 });
    expect(service.operations.get(id)).toBe(original);
    expect(handle).toHaveBeenCalledOnce();
    await session.signOut();
    expect(cardSession(session, customer)).toBeNull();
    await step(intent, retry);
    expect(handle).toHaveBeenCalledOnce();
  });

  it("releases only the refused purchase after a same-key retry exceeds the new limit", async () => {
    const bank = {};
    const handle = vi
      .fn()
      .mockResolvedValueOnce({ error: apiError("NETWORK") })
      .mockResolvedValueOnce({
        error: apiError(409, { code: "CARD_TRANSACTION_LIMIT_EXCEEDED" }),
      });
    const { service, step } = await actions(handle, bank);
    const intent = intentFor("purchases", purchaseBody);
    const secrets = { pin: purchasePin };
    expect(await step(intent, { secrets })).toEqual({ unknown: true });
    bank.cards = [debitCard(101, 1, "ACTIVE", { domesticTransactionLimit: 5 })];
    const result = await step(intent, { secrets, recovery: true });
    expect(result.message).toContain("per-transaction limit");
    expect(handle).toHaveBeenCalledTimes(2);
    const wire = handle.mock.calls.map(([{ path, method, body, headers }]) => ({
      path,
      method,
      body,
      headers,
    }));
    expect(wire[1]).toEqual(wire[0]);
    expect(service.receipts.has(id)).toBe(false);
    expect(service.operations.has(id)).toBe(false);
  });

  it("starts protected verification on a bank-confirmed elapsed suspension", async () => {
    const serverDate = new Date().toUTCString();
    const suspended = accountDetail(1, {
      status: "SUSPENDED",
      suspendedUntil: new Date(Date.parse(serverDate) - 60000).toISOString(),
    });
    const bank = {
      accountResponse: { status: 200, data: suspended, serverDate },
    };
    const handle = vi
      .fn()
      .mockResolvedValue({ status: 202, data: challenge() });
    const { step } = await actions(handle, bank);
    const intent = createCardIntent({
      operation: "cvv-reveal",
      userId: customer.userId,
      card: view(),
      body: {},
      account: {
        ...suspended,
        lifecycleClock: { ...bankClock({ serverDate }), serverConfirmed: true },
      },
    });
    expect(await step(intent)).toMatchObject({ proof: { verified: false } });
    expect(handle).toHaveBeenCalledOnce();
  });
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
