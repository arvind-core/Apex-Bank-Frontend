import { expect, it, vi, describe } from "vitest";
import { safeReturnPath } from "@/app/paths";
import { cardWriteSpec, isCardRead } from "@/shared/http/card-paths";
import {
  creditWritePath,
  creditWrites,
  creditReadPath,
} from "@/shared/http/credit-paths";
import { createTransport } from "@/shared/http/client";
import {
  parseCreditRead,
  parseCreditPage,
  parseCreditReceipt,
} from "./credit-contract";
import {
  creditAllows,
  creditDraft,
  freezeCredit,
  creditRefusal,
} from "./credit-actions";
import {
  cardId,
  proofId,
  otpCode,
  purchasePin,
} from "../../../tests/card-data";
import { accountId } from "../../../tests/customer-data";
import {
  card,
  api,
  route,
  owner,
  application,
  limit,
  cycle,
  time,
  creditView,
  statement,
  limitView,
  applicationView,
  purchase,
  purchaseResult,
  payment,
  paymentResult,
  reward,
  redemption,
  settlement,
  settlementResult,
  pageOf,
} from "../../../tests/credit-data";

const key = { "Idempotency-Key": cardId(123) };
const pin = { newPin: purchasePin };
const applicationBody = { branchId: applicationView().branchId };
const headers = {
  "cache-control": "no-store",
  "content-type": "application/json",
};
const params = { page: 0, pageSize: 20 };
const requests = [
  ["apply", "POST", "/credit-card-applications", applicationBody],
  ["activate", "POST", "activate", {}],
  ["block", "POST", "block", {}],
  ["unblock", "POST", "unblock", {}],
  ["setPin", "PUT", "pin", pin],
  ["changePin", "PUT", "pin", { ...pin, currentPin: "0345" }],
  ["controls", "PATCH", "controls", { onlineEnabled: false }],
  [
    "purchases",
    "POST",
    "purchases",
    { ...purchase, amount: "10.25", pin: purchasePin },
  ],
  [
    "limit-requests",
    "POST",
    "limit-requests",
    { requestedLimit: "1500", reason: "Travel" },
  ],
  ["payments", "POST", "payments", { ...payment, amount: "20.00" }],
  ["autopay", "PUT", "automatic-payment-account", { accountId: null }],
  ["redeem", "POST", "rewards/redemptions", { points: 20 }],
  [
    "settle",
    "POST",
    "credit-balance-settlements",
    { ...settlement, amount: "5" },
  ],
  ["closure", "POST", "closure", undefined],
  ["cvv-reveal", "POST", "cvv-reveal", { requestId: cardId(99) }],
  ["number-reveal", "POST", "number-reveal", { requestId: cardId(98) }],
];
describe("credit gateway", () => {
  it.each(requests)(
    "limits %s to the exact request and method",
    async (operation, method, endpoint, body) => {
      const spec = creditWrites[operation];
      const cardId = operation === "apply" ? undefined : card;
      const path = creditWritePath(cardId, operation);
      expect(path).toBe(
        operation === "apply" ? endpoint : api + "/" + endpoint,
      );
      const args = {
        path,
        method,
        body,
        headers: spec.keyed ? key : undefined,
      };
      expect(cardWriteSpec(args)?.operation).toBe(operation);
      for (const bad of [
        { method: "DELETE" },
        { params: {} },
        { headers: spec.keyed ? undefined : key },
        { body: { ...body, extra: 1 } },
        { path: path + "/" },
        { path: "/manager" + path },
      ])
        expect(cardWriteSpec({ ...args, ...bad })).toBeNull();
      if (spec.action || spec.reveal) {
        const verify = creditWritePath(cardId, operation, proofId);
        expect(verify).toBe(
          api +
            "/" +
            (spec.reveal
              ? operation + "/challenges"
              : "challenges/" + spec.action) +
            "/" +
            proofId +
            "/verify",
        );
        expect(
          cardWriteSpec({
            path: verify,
            method: "POST",
            body: { code: otpCode },
          })?.operation,
        ).toBe(operation);
        expect(
          cardWriteSpec({
            path: verify,
            method: "POST",
            body: { code: otpCode },
            headers: key,
          }),
        ).toBeNull();
        expect(
          cardWriteSpec({
            ...args,
            body: { ...body, verificationChallengeId: proofId },
          })?.operation,
        ).toBe(operation);
      }
      const request = vi.fn(async () => ({ status: 200, headers, data: "{}" }));
      const transport = createTransport({ request });
      await expect(transport(args, "synthetic", "MANAGER")).rejects.toThrow();
      await transport(args, "synthetic", "CUSTOMER");
      const wire = request.mock.calls[0][0];
      expect(wire.url).toBe("/api/v1" + path);
      expect(wire.method).toBe(method);
      expect(wire.data).toBe(
        body === undefined
          ? undefined
          : JSON.stringify(body).replace(
              /("(?:amount|requestedLimit)":)"(\d+(?:\.\d+)?)"/,
              "$1$2",
            ),
      );
    },
  );
  it.each([
    ["/credit-cards"],
    [api],
    ["/credit-card-applications", params],
    ["/credit-card-applications/" + application],
    [api + "/limit-requests", params],
    [api + "/limit-requests/" + limit],
    [api + "/transactions", params],
    [api + "/payments", params],
    [api + "/billing-cycles", params],
    [api + "/billing-cycles/" + cycle],
    [api + "/automatic-payment-account"],
    [api + "/rewards"],
    [api + "/rewards/history", params],
  ])("guards %s", (path, params) => {
    expect(isCardRead({ path, params })).toBe(true);
    expect(isCardRead({ path, params: { ...params, unknown: 1 } })).toBe(false);
    expect(isCardRead({ path: path.toUpperCase(), params })).toBe(false);
    expect(isCardRead({ path, params, headers: key })).toBe(false);
  });
  it("rejects invalid filters and unsafe return paths", () => {
    for (const bad of [
      { page: -1 },
      { pageSize: 101 },
      { from: "2025-02-29" },
      { status: "PENDING" },
      { merchantCategory: "other" },
      { to: "2025-01-01", from: "2025-02-01" },
    ])
      expect(
        isCardRead({
          path: api + "/transactions",
          params: { ...params, ...bad },
        }),
      ).toBe(false);
    for (const path of [
      route,
      route + "/payments",
      route + "/rewards",
      route + "/billing-cycles/" + cycle,
      route + "/limit-requests/" + limit,
      "/customer/cards/applications/" + application,
    ]) {
      expect(safeReturnPath(path, "CUSTOMER")).toBe(path);
      expect(safeReturnPath(path, "ADMIN")).toBeNull();
      for (const suffix of ["/", "?x=1", "#pin", "/extra"])
        expect(safeReturnPath(path + suffix, "CUSTOMER")).toBeNull();
    }
  });
  it("preserves exact numeric tokens and rejects quoted money", async () => {
    const request = vi.fn(async () => ({
      status: 200,
      headers,
      data: '{"amount":99999999999999999.99}',
    }));
    const transport = createTransport({ request });
    const send = () => transport({ path: api }, "synthetic", "CUSTOMER");
    expect((await send()).data.amount).toBe("99999999999999999.99");
    request.mockResolvedValue({
      status: 200,
      headers,
      data: '{"amount":"11.99"}',
    });
    expect((await send()).error.status).toBe("INVALID_RESPONSE");
  });
});
describe("bank evidence", () => {
  it("validates independent credit card fields and scope", () => {
    const arg = { kind: "card", cardId: card };
    expect(parseCreditRead(creditView(), arg)).toEqual(creditView());
    for (const bad of [
      { accountId: accountId(1) },
      { cardNumber: "0000000000000101" },
      { cvv: "123" },
      { lastFour: "0110" },
      { availableCredit: 901 },
      { creditBalance: -1 },
      { creditLimit: "1.001" },
      { cardId: cycle },
      { onlineEnabled: 0 },
    ])
      expect(parseCreditRead(creditView(bad), arg)).toBeNull();
    expect(
      parseCreditRead([creditView(), creditView()], { kind: "cards" }),
    ).toBeNull();
  });
  it.each([
    ["applications", application, applicationView()],
    ["limit-requests", limit, limitView()],
    ["billing-cycles", cycle, statement()],
  ])("checks %s detail and count invariants", (kind, id, v) => {
    const arg = {
      kind,
      cardId: kind === "applications" ? undefined : card,
      customerId: owner,
    };
    expect(parseCreditRead(v, { ...arg, id })).toEqual(v);
    expect(parseCreditRead(v, { ...arg, id: cardId(500) })).toBeNull();
    expect(parseCreditPage(pageOf([v]), arg, params)).toBeTruthy();
    expect(parseCreditPage(pageOf([v, v]), arg, params)).toBeNull();
    expect(
      parseCreditPage({ ...pageOf([v]), totalPages: 2 }, arg, params),
    ).toBeNull();
    if (kind !== "billing-cycles")
      expect(
        parseCreditPage(pageOf([{ ...v, customerId: cycle }]), arg, params),
      ).toBeNull();
    expect(creditReadPath({ ...arg, id })).toContain(id);
  });
  it("checks inclusive IST history, failed records and page ordering", () => {
    const row = {
      ...payment,
      transactionReference: paymentResult.transactionReference,
      transactionAt: time,
      status: "FAILED",
      failureCode: "INSUFFICIENT_FUNDS",
      paymentMethod: "CREDIT_CARD_MANUAL_PAYMENT",
    };
    const arg = { kind: "payments", cardId: card };
    const query = {
      page: 0,
      pageSize: 1,
      from: "2025-05-05",
      to: "2025-05-05",
      status: "FAILED",
    };
    const first = pageOf([row], 0, 1, 2);
    expect(parseCreditPage(first, arg, query)).toBeTruthy();
    const second = pageOf(
      [
        {
          ...row,
          transactionReference: "FT-" + cardId(100),
          transactionAt: "2025-05-05T07:00:00Z",
        },
      ],
      1,
      1,
      2,
    );
    expect(
      parseCreditPage(second, arg, { ...query, page: 1 }, [first]),
    ).toBeTruthy();
    expect(
      parseCreditPage(second, arg, { ...query, page: 1 }, [
        { ...first, totalElements: 3 },
      ]),
    ).toBeNull();
    expect(
      parseCreditPage(first, arg, {
        ...query,
        from: "2025-05-06",
        to: "2025-05-06",
      }),
    ).toBeNull();
    expect(
      parseCreditPage(
        pageOf([{ ...row, failureCode: null }], 0, 1, 2),
        arg,
        query,
      ),
    ).toBeNull();
  });
  it.each(["ISSUED", "ACTIVE", "BLOCKED", "EXPIRED", "CLOSED"])(
    "gates %s by type of action",
    (status) => {
      const view = creditView({
        status,
        clock: {
          server: Date.now(),
          wall: Date.now(),
          mono: performance.now(),
        },
        cvvRevealAvailable: true,
      });
      for (const op of ["payments", "settle", "autopay", "redeem", "closure"])
        expect(creditAllows(op, view)).toBe(status !== "CLOSED");
      for (const op of [
        "setPin",
        "changePin",
        "purchases",
        "block",
        "controls",
        "limit-requests",
        "cvv-reveal",
      ])
        expect(creditAllows(op, view)).toBe(status === "ACTIVE");
      expect(creditAllows("number-reveal", view)).toBe(false);
      expect(creditAllows("activate", view)).toBe(status === "ISSUED");
      expect(creditAllows("unblock", view)).toBe(status === "BLOCKED");
    },
  );
  it("keeps a nonsecret immutable purchase and refuses unreviewed changes", () => {
    const draft = creditDraft({
      operation: "purchases",
      cardId: card,
      userId: owner,
      body: { ...purchase, amount: "10.25", pin: purchasePin },
    });
    const view = creditView({
      clock: { server: Date.now(), wall: Date.now(), mono: performance.now() },
    });
    const intent = freezeCredit(draft, { card: view });
    expect(intent.body.pin).toBeUndefined();
    expect(Object.isFrozen(intent.body)).toBe(true);
    expect(
      creditRefusal(intent, "start", {
        status: 422,
        code: "INSUFFICIENT_AVAILABLE_CREDIT",
      }),
    ).toBe(true);
    for (const code of [
      "IDEMPOTENCY_CONFLICT",
      "CARD_ONLINE_DISABLED",
      "INVALID_CREDIT_CARD_PIN",
      "CARD_POLICY_CHANGED",
    ])
      expect(creditRefusal(intent, "start", { status: 409, code })).toBe(false);
    expect(
      creditRefusal(intent, "verify", {
        status: 422,
        code: "INSUFFICIENT_AVAILABLE_CREDIT",
      }),
    ).toBe(false);
  });
});
describe("confirmed credit receipts", () => {
  const receipt = (operation, body, data, status = 200, location) =>
    parseCreditReceipt(
      { status, data, location },
      { operation, cardId: card, customerId: owner, lastFour: "0101", body },
    );
  it.each([
    ["purchases", purchase, purchaseResult],
    ["payments", payment, paymentResult],
    ["redeem", { points: 20 }, redemption],
    ["settle", settlement, settlementResult],
    ["closure", {}, { cardId: card, status: "CLOSED" }],
    ["autopay", { accountId: null }, { accountId: null }],
    ["block", {}, creditView({ status: "BLOCKED" })],
  ])("requires a typed %s acknowledgement", (op, body, data) => {
    expect(receipt(op, body, data)).toEqual(data);
    expect(receipt(op, body, data, 201)).toBeNull();
    expect(receipt(op, body, { ...data, unexpected: true })).toBeNull();
  });
  it("validates Location, branch, and distinct limit outcomes", () => {
    const location = "/api/v1/credit-card-applications/" + application;
    expect(
      receipt("apply", applicationBody, applicationView(), 201, location),
    ).toBeTruthy();
    expect(
      receipt("apply", applicationBody, applicationView(), 201, location + "/"),
    ).toBeNull();
    const body = { requestedLimit: 1500 };
    const data = { creditLimit: 1000, request: limitView() };
    expect(receipt("limit-requests", body, data, 201)).toBeTruthy();
    expect(receipt("limit-requests", body, data, 200)).toBeNull();
    expect(
      receipt("limit-requests", body, { creditLimit: 1500, request: null }),
    ).toBeTruthy();
    expect(
      receipt("limit-requests", { ...body, reason: "Travel" }, data, 201),
    ).toBeNull();
  });
  it("rejects mismatched fees, charges, allocations, points and accounts", () => {
    for (const change of [
      { amount: 10 },
      { feeAmount: 1 },
      { creditBalanceAppliedAmount: 20 },
      { merchantCategory: "OTHER" },
      { cardId: cycle },
    ])
      expect(
        receipt("purchases", purchase, { ...purchaseResult, ...change }),
      ).toBeNull();
    for (const change of [
      { sourceAccountId: cycle },
      { status: "FAILED" },
      { allocations: [{ billingCycleId: cycle, amount: 19.99 }] },
      {
        allocations: [
          { billingCycleId: cycle, amount: 10 },
          { billingCycleId: cycle, amount: 10 },
        ],
      },
    ])
      expect(
        receipt("payments", payment, { ...paymentResult, ...change }),
      ).toBeNull();
    expect(receipt("redeem", { points: 10 }, redemption)).toBeNull();
    expect(
      receipt("settle", { ...settlement, amount: 1 }, settlementResult),
    ).toBeNull();
    expect(parseCreditRead(reward, { kind: "rewards", cardId: card })).toEqual(
      reward,
    );
  });
});
