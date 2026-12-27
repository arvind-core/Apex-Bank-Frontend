import { describe, expect, it } from "vitest";
import {
  cardApi,
  cardId,
  cardDetail,
  challenge,
  debitCard,
  proofId,
  purchaseItem as wirePurchaseItem,
  purchaseReceipt as wirePurchaseReceipt,
  verifiedProof,
  sampleCvv,
  sampleNumber,
} from "../../../tests/card-data";
import { accountId, accountPage } from "../../../tests/customer-data";
import {
  parseCardAcknowledgment,
  parseCardChallenge,
  parseCardDetail,
  parseCardPage,
  parseCards,
  parseRevelation,
} from "./card-contract";
import { cardAllows, withinRetention } from "./card-actions";

const purchaseItem = (index, fields) => ({
  ...wirePurchaseItem(index),
  amount: "10.25",
  totalDebit: "10.25",
  ...fields,
});
const purchaseReceipt = () => ({
  ...wirePurchaseReceipt(),
  amount: "10.25",
  totalDebit: "10.25",
  balanceAfter: "89.75",
});

const id = cardId(101);
const account = accountId(1);
const started = { wall: 1000, mono: 100 };
const timing = { wall: 1100, mono: 200 };
const scope = { userId: accountId(88), cardId: id, accountId: account };
const active = { status: "ACTIVE", accountType: "SAVINGS", accountId: account };

describe("debit card response contracts", () => {
  it("validates masks, card ownership, booleans and current or historical usage without sorting", () => {
    const card = debitCard();
    const old = debitCard(99, 1, "REPLACED");
    expect(parseCards([card, old])).toEqual([card, old]);
    expect(parseCards([old, card])).toEqual([old, card]);
    expect(parseCards([card, card])).toBeNull();
    expect(parseCards([card, debitCard(102, 1, "BLOCKED")])).toBeNull();
    expect(parseCards([card, debitCard(102, 2, "BLOCKED")])).not.toBeNull();
    for (const fields of [
      { lastFour: "0102" },
      { maskedCardNumber: sampleNumber },
      { cardNumber: sampleNumber },
      { cvv: sampleCvv },
      { pinSet: true },
      { onlineEnabled: null },
      { status: "ACTIVATED" },
      { internationalTransactionLimit: "1e2" },
      { domesticMonthlyLimit: "-1" },
    ])
      expect(parseCards([{ ...card, ...fields }])).toBeNull();
    const detail = cardDetail(card);
    expect(parseCardDetail(detail, id)).toEqual(detail);
    expect(parseCardDetail(detail, old.cardId)).toBeNull();
    expect(parseCardDetail(card, id)).toBeNull();
    expect(
      parseCardDetail({ ...detail, cvvRevealAvailable: "false" }, id),
    ).toBeNull();
    const previous = cardDetail(old);
    expect(
      parseCardDetail(previous, old.cardId).monthlyUsage.domestic
        .remainingLimit,
    ).toBeUndefined();
    expect(
      parseCardDetail(
        { ...previous, monthlyUsage: detail.monthlyUsage },
        old.cardId,
      ),
    ).toBeNull();
  });

  it("validates pending pages without exposing a backend navigation path", () => {
    const item = {
      requestId: proofId,
      requestType: "DEBIT_CARD_LIMIT",
      status: "PENDING",
      summary: "Debit card limit request",
      cancellationAllowed: false,
      direction: null,
      maskedHint: "************0101",
      navigation: { cardId: id, detailPath: cardApi(id) },
      createdAt: "2026-12-20T00:00:00Z",
      validTill: "2026-12-22T00:00:00Z",
    };
    const parsed = parseCardPage(
      accountPage([item]),
      { page: 0 },
      undefined,
      true,
    );
    expect(parsed.items[0].cardId).toBe(id);
    expect(parsed.items[0]).not.toHaveProperty("navigation");
    expect(
      parseCardPage(
        accountPage([{ ...item, requestType: "CREDIT_CARD_LIMIT" }]),
        { page: 0 },
        undefined,
        true,
      ),
    ).toBeNull();
    expect(
      parseCardPage(
        accountPage([
          {
            ...item,
            navigation: {
              ...item.navigation,
              detailPath: "/api/v1/credit-cards/" + id,
            },
          },
        ]),
        { page: 0 },
        undefined,
        true,
      ),
    ).toBeNull();
  });

  it("checks receipt identity, reviewed fields, exact debit and domestic fee rules", () => {
    const actual = purchaseReceipt();
    const intent = {
      ...scope,
      operation: "purchases",
      body: {
        amount: "10.25",
        merchantName: "Sample Store",
        merchantCategory: "GENERAL",
        isInternational: false,
        onlinePurchase: false,
      },
    };
    expect(
      parseCardAcknowledgment({ data: actual, status: 200 }, intent),
    ).toEqual(actual);
    for (const fields of [
      { cardId: cardId(999) },
      { accountId: accountId(2) },
      { amount: "10.24" },
      { status: "FAILED" },
      { appliedFeeRate: 101 },
      { feeAmount: 1, totalDebit: 11.25 },
      { appliedFeeRate: 0.1 },
      { merchantName: "Other Store" },
      { transactionReference: "../danger" },
      { cvv: sampleCvv },
      { totalDebit: 10.26 },
    ])
      expect(
        parseCardAcknowledgment(
          { status: 200, data: { ...actual, ...fields } },
          intent,
        ),
      ).toBeNull();
    expect(
      parseCardAcknowledgment({ data: actual, status: 202 }, intent),
    ).toBeNull();
  });

  it("rejects inconsistent page counts, filter mismatches, duplicates and submillisecond reorderings", () => {
    const results = Array.from({ length: 20 }, (_, index) =>
      purchaseItem(20 - index),
    );
    const params = { page: 0, from: "2024-03-01", to: "2024-03-01" };
    const first = parseCardPage(accountPage(results, 0, 21), params);
    expect(first.items).toEqual(results);
    expect(
      parseCardPage(accountPage(results, 0, 21), {
        ...params,
        direction: "INCOMING",
      }),
    ).toBeNull();
    expect(
      parseCardPage(accountPage(results, 0, 21), {
        ...params,
        status: "FAILED",
      }),
    ).toBeNull();
    expect(
      parseCardPage(accountPage(results, 0, 21), {
        ...params,
        from: "2024-02-29",
        to: "2024-02-29",
      }),
    ).toBeNull();
    expect(
      parseCardPage(accountPage([results[0]], 1, 21), { ...params, page: 1 }, [
        first,
      ]),
    ).toBeNull();
    expect(
      parseCardPage(
        accountPage([purchaseItem(21)], 1, 22),
        { ...params, page: 1 },
        [first],
      ),
    ).toBeNull();
    expect(
      parseCardPage(
        accountPage(
          [purchaseItem(21, { transactionAt: "2024-02-29T18:30:00.000002Z" })],
          1,
          21,
        ),
        { ...params, page: 1 },
        [first],
      ),
    ).toBeNull();
    expect(
      parseCardPage(
        accountPage([purchaseItem(21)], 1, 21),
        { ...params, page: 1 },
        [first],
      ),
    ).not.toBeNull();
  });

  it("checks status-specific issuance and replacement identities and PIN empty success", () => {
    const issued = debitCard(102, 1, "ISSUED");
    expect(
      parseCardAcknowledgment(
        { status: 201, data: issued },
        { ...scope, operation: "replacement" },
      ),
    ).toEqual(issued);
    expect(
      parseCardAcknowledgment(
        { status: 200, data: issued },
        { ...scope, operation: "replacement" },
      ),
    ).toBeNull();
    expect(
      parseCardAcknowledgment(
        { status: 201, data: { ...issued, cardId: id } },
        { ...scope, operation: "replacement" },
      ),
    ).toBeNull();
    expect(
      parseCardAcknowledgment(
        { status: 201, data: { ...issued, onlineEnabled: true } },
        { ...scope, operation: "issue" },
      ),
    ).toBeNull();
    expect(
      parseCardAcknowledgment(
        { status: 200, data: null },
        { ...scope, operation: "pin" },
      ),
    ).toEqual({ status: "PIN_UPDATED" });
    expect(
      parseCardAcknowledgment(
        { status: 200, data: {} },
        { ...scope, operation: "pin" },
      ),
    ).toBeNull();
  });

  it.each([
    ["DOMESTIC_PER_TRANSACTION", "domesticTransactionLimit"],
    ["DOMESTIC_MONTHLY", "domesticMonthlyLimit"],
    ["INTERNATIONAL_PER_TRANSACTION", "internationalTransactionLimit"],
    ["INTERNATIONAL_MONTHLY", "internationalMonthlyLimit"],
  ])("validates effective and pending responses for %s", (limitType, field) => {
    const previous = debitCard();
    const request = {
      ...scope,
      customerId: scope.userId,
      requestId: proofId,
      previousLimit: previous[field],
      requestedLimit: previous[field] + 1,
      branchId: accountId(3),
      submittedBranchId: accountId(3),
      status: "PENDING",
      limitType,
      createdAt: "2026-12-20T00:00:00Z",
      validTill: "2026-12-22T00:00:00Z",
      approvedLimit: null,
      reviewedBy: null,
      reviewedBranchId: null,
      reviewedAt: null,
      reviewReason: null,
    };
    delete request.userId;
    const intent = {
      ...scope,
      operation: "limit-requests",
      body: { requestedLimit: String(request.requestedLimit), limitType },
    };
    const data = { status: "PENDING_MANAGER_REVIEW", card: previous, request };
    expect(parseCardAcknowledgment({ status: 201, data }, intent)).toEqual({
      status: "PENDING_MANAGER_REVIEW",
      requestId: proofId,
      validTill: request.validTill,
    });
    expect(parseCardAcknowledgment({ status: 200, data }, intent)).toBeNull();
    expect(
      parseCardAcknowledgment(
        {
          status: 201,
          data: { ...data, request: { ...request, previousLimit: 0 } },
        },
        intent,
      ),
    ).toBeNull();
    for (const status of ["APPLIED", "UNCHANGED"]) {
      expect(
        parseCardAcknowledgment(
          {
            status: 200,
            data: {
              card: { ...previous, [field]: request.requestedLimit },
              status,
              request: null,
            },
          },
          intent,
        ),
      ).toEqual({ status });
    }
  });
});

describe("verification and lifecycle", () => {
  it("accepts a bank-reused servicing proof only in the initiation response", () => {
    const response = { status: 202, data: verifiedProof(1000000) };
    expect(
      parseCardChallenge(response, "start", started, null, false, timing),
    ).toMatchObject({ verified: true, id: proofId });
    expect(
      parseCardChallenge(response, "start", started, null, true, timing),
    ).toBeNull();
    expect(
      parseCardChallenge(response, "verify", started, null, false, timing),
    ).toBeNull();
    expect(
      parseCardChallenge(
        { ...response, status: 200 },
        "start",
        started,
        null,
        false,
        timing,
      ),
    ).toBeNull();
  });

  it("honors a rotated code length without extending the pending deadline", () => {
    const data = challenge(1000000);
    const pending = parseCardChallenge(
      { status: 202, data },
      "start",
      started,
      null,
      true,
      timing,
    );
    const rotated = {
      ...data,
      codeLength: 4,
      serverTime: new Date(1001000).toISOString(),
    };
    const result = parseCardChallenge(
      { status: 202, data: rotated },
      "resend",
      started,
      pending,
      true,
      timing,
    );
    expect(result.codeLength).toBe(4);
    expect(result.end.mono).toBeLessThanOrEqual(pending.end.mono);
    expect(
      parseCardChallenge(
        { status: 200, data: verifiedProof(1001000) },
        "verify",
        started,
        pending,
        true,
        pending.end,
      ),
    ).toBeNull();
  });

  it("binds proof to its challenge, enforces HTTP phase and truncates a repeated pending deadline", () => {
    const issued = challenge(1000000, 1000);
    const pending = parseCardChallenge(
      { status: 202, data: issued },
      "start",
      started,
      null,
      true,
      timing,
    );
    expect(pending).toMatchObject({
      id: proofId,
      codeLength: 7,
      verified: false,
    });
    const verified = verifiedProof(1002000);
    expect(
      parseCardChallenge(
        { status: 200, data: verified },
        "verify",
        started,
        pending,
        true,
        timing,
      ),
    ).toMatchObject({ verified: true });
    expect(
      parseCardChallenge(
        { status: 200, data: verified },
        "resend",
        started,
        pending,
        true,
        timing,
      ),
    ).toMatchObject({ verified: true });
    expect(
      parseCardChallenge(
        { status: 202, data: verified },
        "resend",
        started,
        pending,
        true,
        timing,
      ),
    ).toBeNull();
    expect(
      parseCardChallenge(
        { status: 200, data: { ...verified, challengeId: id } },
        "verify",
        started,
        pending,
        true,
        timing,
      ),
    ).toBeNull();
    expect(
      parseCardChallenge(
        {
          status: 200,
          data: { ...verified, consumptionExpiresAt: issued.expiresAt },
        },
        "verify",
        started,
        pending,
        true,
        timing,
      ),
    ).toBeNull();
    expect(
      parseCardChallenge(
        { status: 202, data: { ...issued, expiresAt: verified.expiresAt } },
        "resend",
        started,
        pending,
        true,
        timing,
      ),
    ).toBeNull();
    expect(
      parseCardChallenge(
        { status: 202, data: issued },
        "start",
        started,
        null,
        true,
        { wall: 1000, mono: 180100 },
      ),
    ).toBeNull();
  });

  it("only accepts the selected field, exact digits, matching suffix and duration", () => {
    expect(
      parseRevelation(
        {
          status: 200,
          data: { cardNumber: sampleNumber, displayDurationSeconds: 30 },
        },
        "number-reveal",
        "0101",
      ),
    ).toBe(sampleNumber);
    expect(
      parseRevelation(
        { status: 200, data: { cvv: sampleCvv, displayDurationSeconds: 30 } },
        "cvv-reveal",
      ),
    ).toBe(sampleCvv);
    expect(
      parseRevelation(
        {
          status: 200,
          data: { cardNumber: sampleNumber, displayDurationSeconds: 30 },
        },
        "number-reveal",
        "0202",
      ),
    ).toBeNull();
    for (const data of [
      { cvv: 17, displayDurationSeconds: 30 },
      { cvv: sampleCvv, displayDurationSeconds: 31 },
      { cvv: sampleCvv, displayDurationSeconds: "30" },
      { cvv: sampleCvv, cardNumber: sampleNumber, displayDurationSeconds: 30 },
    ])
      expect(parseRevelation({ status: 200, data }, "cvv-reveal")).toBeNull();
  });

  it("uses effective status and bank expiry, and keeps security blocking independent of account eligibility", () => {
    const now = Date.now();
    const clock = { wall: now, mono: performance.now(), server: now };
    const card = { ...cardDetail(debitCard()), clock };
    const blocked = { ...card, status: "BLOCKED" };
    const expired = {
      ...card,
      clock: { ...clock, server: Date.parse(card.expiresAt) },
    };
    const suspended = { ...active, status: "SUSPENDED" };
    expect(cardAllows("block", card, suspended)).toBe(true);
    expect(cardAllows("block", blocked, null, {}, { reason: "STOLEN" })).toBe(
      true,
    );
    expect(cardAllows("purchases", blocked, active)).toBe(false);
    expect(cardAllows("pin", expired, active)).toBe(false);
    expect(cardAllows("unblock", blocked, suspended)).toBe(false);
    expect(cardAllows("number-reveal", card, active)).toBe(false);
    expect(
      cardAllows("cvv-reveal", { ...card, cvvRevealAvailable: true }, active),
    ).toBe(true);
    expect(
      cardAllows("replacement", card, active, [debitCard(102), card]),
    ).toBe(false);
    expect(
      cardAllows("issue", null, active, [
        { ...card, status: "PERMANENTLY_UNUSABLE" },
      ]),
    ).toBe(true);
    expect(
      withinRetention({ started }, { wall: 1000 + 86400000, mono: 200 }),
    ).toBe(false);
    expect(
      withinRetention({ started }, { wall: 2000, mono: 100 + 86400000 }),
    ).toBe(false);
  });
});
