// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { createTransport } from "@/shared/http/client";
import { bankBaseQuery } from "@/shared/http/api";
import { apiError } from "@/shared/http/errors";
import { createBankStore } from "@/app/store";
import { safeReturnPath } from "@/app/paths";
import {
  cardWritePath,
  cardWriteSpec,
  cardTransactionsApi,
  debitCardApi,
  debitCardsApi,
  isCardApi,
  isCardRead,
  pendingCardsApi,
} from "@/shared/http/card-paths";
import { access, admin, customer, deferred, memoryTabs } from "./fixtures";
import {
  cardId,
  cardRoute,
  proofId,
  sampleCvv,
  otpCode,
  purchasePin,
} from "./card-data";
import { accountId } from "./customer-data";

const id = cardId(101);
const key = { "Idempotency-Key": cardId(301) };
const issue = {
  path: debitCardsApi,
  method: "POST",
  headers: key,
  body: { accountId: accountId(1) },
};
const body = {
  amount: "10.25",
  merchantName: "Sample Shop",
  merchantCategory: "GENERAL",
  isInternational: false,
  onlinePurchase: false,
  pin: purchasePin,
};
const purchase = {
  path: cardWritePath(id, "purchases"),
  method: "POST",
  body,
  headers: key,
};
const readCard = {
  path: debitCardApi(id),
  replay: "safe-read",
  protected: true,
};
const disclose = {
  path: cardWritePath(id, "cvv-reveal"),
  method: "POST",
  body: { requestId: cardId(302), verificationChallengeId: proofId },
};

describe("card API request contracts", () => {
  it.each([
    ["/debit-cards", "POST", { accountId: accountId(1) }, key],
    [cardWritePath(id, "activate"), "POST", {}],
    [cardWritePath(id, "pin"), "PUT", { newPin: "012345678901" }],
    [
      cardWritePath(id, "pin"),
      "PUT",
      {
        currentPin: purchasePin,
        newPin: "0012",
        verificationChallengeId: proofId,
      },
    ],
    [cardWritePath(id, "block"), "POST", { reason: "CUSTOMER_REQUEST" }],
    [cardWritePath(id, "block"), "POST", { reason: "SUSPECTED_FRAUD" }],
    [cardWritePath(id, "block"), "POST", { reason: "LOST" }],
    [cardWritePath(id, "block"), "POST", { reason: "STOLEN" }],
    [cardWritePath(id, "unblock"), "POST", {}],
    [cardWritePath(id, "controls"), "PATCH", { internationalEnabled: false }],
    [
      cardWritePath(id, "controls"),
      "PATCH",
      { internationalEnabled: false, onlineEnabled: true },
    ],
    [
      cardWritePath(id, "limit-requests"),
      "POST",
      { limitType: "INTERNATIONAL_MONTHLY", requestedLimit: "0" },
      key,
    ],
    [cardWritePath(id, "replacement"), "POST", {}, key],
    [cardWritePath(id, "purchases"), "POST", body, key],
    [cardWritePath(id, "number-reveal"), "POST", { requestId: cardId(301) }],
    [disclose.path, "POST", disclose.body],
    ...[
      "activate",
      "pin",
      "block",
      "unblock",
      "controls",
      "limit-requests",
      "replacement",
      "purchases",
      "number-reveal",
      "cvv-reveal",
    ].map((name) => [
      cardWritePath(id, name, proofId),
      "POST",
      { code: otpCode },
    ]),
  ])(
    "allows the declared method and shape for %s",
    (path, method, body, headers) => {
      expect(path).toBeTruthy();
      expect(cardWriteSpec({ path, method, body, headers })).not.toBeNull();
      expect(
        cardWriteSpec({ path, method: "DELETE", body, headers }),
      ).toBeNull();
      expect(
        cardWriteSpec({
          path,
          method,
          body: { ...body, otp: otpCode },
          headers,
        }),
      ).toBeNull();
      expect(
        cardWriteSpec({
          path,
          method,
          body,
          headers: { ...headers, Accept: "application/json" },
        }),
      ).toBeNull();
      expect(
        cardWriteSpec({ path, method, body, headers, params: {} }),
      ).toBeNull();
      expect(
        cardWriteSpec({ path, method, body, headers, responseMedia: "jpeg" }),
      ).toBeNull();
    },
  );

  it("clasps the full endpoint namespace and rejects bypass through generic shapes", async () => {
    const request = vi.fn();
    const transport = createTransport({ request });
    for (const path of [
      "/debit-cards/",
      "/debit-cards//invalid",
      "/debit-cards/%2f",
      "/debit-cards/..",
      "/Debit-Cards",
      "/api/v1/debit-cards",
      debitCardsApi + "?x=1",
      debitCardsApi + "/" + id + "/extra",
      pendingCardsApi + "/fake",
    ]) {
      expect(isCardApi(path)).toBe(true);
      expect(isCardRead({ path })).toBe(false);
      await expect(
        transport({ path }, "synthetic", "CUSTOMER"),
      ).rejects.toBeInstanceOf(TypeError);
    }
    for (const role of ["MANAGER", "ADMIN", undefined])
      await expect(
        transport(readCard, "synthetic", role),
      ).rejects.toBeInstanceOf(TypeError);
    await expect(transport(issue, null, "CUSTOMER")).rejects.toBeInstanceOf(
      TypeError,
    );
    expect(request).not.toHaveBeenCalled();
  });

  it("requires bounded, exact reads and strict keyed writes", () => {
    const path = cardTransactionsApi(id);
    const params = {
      page: 0,
      pageSize: 20,
      from: "2024-02-29",
      to: "2024-03-01",
      status: "FAILED",
      direction: "INCOMING",
    };
    expect(isCardRead({ path, params })).toBe(true);
    expect(
      isCardRead({ path, params: { ...params, from: "2025-02-29" } }),
    ).toBe(false);
    expect(isCardRead({ path, params: { ...params, page: "0" } })).toBe(false);
    expect(isCardRead({ path, params: { ...params, accountId: id } })).toBe(
      false,
    );
    expect(isCardRead({ path, params, body: {} })).toBe(false);
    expect(
      isCardRead({
        path: pendingCardsApi,
        params: {
          requestType: "DEBIT_CARD_LIMIT",
          status: "PENDING",
          page: 1000,
          pageSize: 20,
        },
      }),
    ).toBe(true);
    expect(
      isCardRead({
        path: pendingCardsApi,
        params: {
          requestType: "CREDIT_CARD_LIMIT",
          status: "PENDING",
          page: 0,
          pageSize: 20,
        },
      }),
    ).toBe(false);
    expect(
      cardWriteSpec({
        ...issue,
        headers: { "idempotency-key": key["Idempotency-Key"] },
      }),
    ).toBeNull();
    expect(cardWriteSpec({ ...disclose, headers: key })).toBeNull();
    for (const amount of [
      "1e2",
      "10.255",
      "00.1",
      "0",
      10.25,
      "100000000000000000.00",
    ]) {
      expect(
        cardWriteSpec({ ...purchase, body: { ...body, amount } }),
      ).toBeNull();
    }
    expect(
      cardWriteSpec({
        ...purchase,
        body: { ...body, isInternational: "false" },
      }),
    ).toBeNull();
    expect(
      cardWriteSpec({ ...purchase, body: { ...body, merchantName: "X\nY" } }),
    ).toBeNull();
    expect(
      cardWriteSpec({ ...purchase, body: { ...body, merchantName: "\uD800" } }),
    ).toBeNull();
  });

  it("rejects numeric tokens masquerading as credential strings and unexpected card media", async () => {
    const headers = {
      "cache-control": "no-store",
      "content-type": "application/json",
    };
    const request = vi.fn();
    const transport = createTransport({ request });
    for (const data of [
      '{"cardNumber":9007199254740992,"displayDurationSeconds":30}',
      '{"cvv":1.23,"displayDurationSeconds":30}',
      '{"cvv":"017","displayDurationSeconds":30.0}',
    ]) {
      request.mockResolvedValue({ status: 200, headers, data });
      const response = await transport(disclose, "synthetic", "CUSTOMER");
      expect(response.error?.code).toBe("INVALID_RESPONSE");
    }
    request.mockResolvedValue({
      status: 200,
      headers: { ...headers, "content-type": "application/problem+json" },
      data: "[]",
    });
    expect(
      (await transport({ path: debitCardsApi }, "synthetic", "CUSTOMER")).error
        ?.code,
    ).toBe("INVALID_RESPONSE");
  });

  it("serializes exact numeric tokens and requires no-store, media and empty PIN success", async () => {
    const headers = {
      "cache-control": "no-store",
      "content-type": "application/json",
    };
    const request = vi.fn();
    const transport = createTransport({ request });
    request.mockResolvedValue({
      data: '{"amount":99999999999999999.99}',
      status: 200,
      headers,
    });
    const amount = "99999999999999999.99";
    expect(
      await transport(
        { ...purchase, body: { ...body, amount } },
        "synthetic",
        "CUSTOMER",
      ),
    ).toMatchObject({
      status: 200,
      data: { amount },
    });
    expect(request.mock.calls[0][0].data).toContain('"amount":' + amount);
    expect(request.mock.calls[0][0].fetchOptions).toEqual({
      cache: "no-store",
      redirect: "error",
    });
    request.mockResolvedValue({
      data: '{"amount":"10.25"}',
      status: 200,
      headers,
    });
    expect(
      (await transport(purchase, "synthetic", "CUSTOMER")).error.code,
    ).toBe("INVALID_RESPONSE");
    request.mockResolvedValue({ data: "", status: 200, headers });
    const pin = {
      path: cardWritePath(id, "pin"),
      method: "PUT",
      body: { newPin: purchasePin },
    };
    expect(await transport(pin, "synthetic", "CUSTOMER")).toEqual({
      data: null,
      status: 200,
    });
    request.mockResolvedValue({ data: "{}", status: 200, headers });
    expect((await transport(pin, "synthetic", "CUSTOMER")).error.code).toBe(
      "INVALID_RESPONSE",
    );
    request.mockResolvedValue({
      data: '{"cvv":"017","displayDurationSeconds":30}',
      status: 200,
      headers: { ...headers, "cache-control": "private" },
    });
    expect(
      (await transport(disclose, "synthetic", "CUSTOMER")).error.code,
    ).toBe("INVALID_RESPONSE");
    request.mockResolvedValue({
      data: '{"code":"CARD_REVEAL_UNAVAILABLE","message":"synthetic secret","details":{"cvv":"017"}}',
      status: 503,
      headers,
    });
    const error = await transport(disclose, "synthetic", "CUSTOMER");
    expect(error.error.code).toBe("CARD_REVEAL_UNAVAILABLE");
    expect(JSON.stringify(error)).not.toContain(sampleCvv);
    expect(JSON.stringify(error)).not.toContain("synthetic secret");
  });
});

function sessionHarness(role, handler) {
  let count = 0;
  const request = vi.fn(async (args, token) => {
    if (args.path.endsWith("/refresh"))
      return { status: 200, data: access("candidate-" + ++count) };
    if (args.path === "/auth/me") return { status: 200, data: role };
    if (args.path.endsWith("/logout")) return { status: 204, data: null };
    return handler(args, token);
  });
  return { ...createBankStore({ request, tabs: memoryTabs() }), request };
}

describe("card route, role and session boundaries", () => {
  it("only allows exact card routes for customer return", () => {
    for (const path of [
      "/customer/cards",
      cardRoute(id),
      cardRoute(id) + "/transactions",
    ]) {
      expect(safeReturnPath(path, "CUSTOMER")).toBe(path);
      expect(safeReturnPath(path, "MANAGER")).toBeNull();
    }
    for (const value of [
      cardRoute(id) + "/",
      cardRoute(id) + "?x=1",
      cardRoute(id) + "#pin",
      cardRoute(id) + "/extra",
      "/customer/cards/debit/%2f",
      "//www.example.com/customer/cards",
      cardRoute(id).toUpperCase(),
    ]) {
      expect(safeReturnPath(value, "CUSTOMER")).toBeNull();
    }
  });

  it("blocks generic card writes, employee reads, anonymous reads and Redux credential submissions", async () => {
    const { store, session, request } = sessionHarness(admin, vi.fn());
    const signal = new AbortController().signal;
    const ctx = {
      signal,
      getState: store.getState,
      extra: { session, request },
    };
    expect((await bankBaseQuery(readCard, ctx)).error.status).toBe(403);
    await session.restore("employee");
    expect((await session.authorizedRequest(readCard)).error.status).toBe(403);
    expect(
      (await bankBaseQuery({ ...disclose, protected: true }, ctx)).error.status,
    ).toBe(403);
    expect(
      (
        await session.customerCardWrite(
          { identity: admin, revision: 1, guard: () => true },
          disclose,
          signal,
        )
      ).notDispatched,
    ).toBe(true);
    expect(request.mock.calls.map(([args]) => args.path)).toEqual([
      "/auth/employee/refresh",
      "/auth/me",
    ]);

    const owned = sessionHarness(customer, vi.fn());
    await owned.session.restore("customer");
    expect(
      (
        await owned.session.protectedWriteRequest(
          { identity: customer, audience: "customer" },
          issue,
          signal,
        )
      ).notDispatched,
    ).toBe(true);
    expect(owned.request).toHaveBeenCalledTimes(2);
  });

  it("renews and repeats one safe read, and never retries a write with an invalid bearer", async () => {
    const invalid = {
      error: apiError(401, { code: "AUTHENTICATION_REQUIRED" }),
      invalidBearer: true,
    };
    const { store, session, request } = sessionHarness(
      customer,
      (args, token) =>
        args.method === "POST" || token === "candidate-1"
          ? invalid
          : { data: {}, status: 200 },
    );
    await session.restore("customer");
    expect(await session.authorizedRequest(readCard)).toMatchObject({
      status: 200,
    });
    const auth = store.getState().auth;
    expect(auth.revision).toBe(2);
    expect(
      await session.customerCardWrite(
        { identity: customer, revision: auth.revision, guard: () => true },
        disclose,
        new AbortController().signal,
      ),
    ).toMatchObject({ error: { status: 401 } });
    expect(
      request.mock.calls.filter(([args]) => args.path === readCard.path),
    ).toHaveLength(2);
    expect(
      request.mock.calls.filter(([args]) => args.path === disclose.path),
    ).toHaveLength(1);
    expect(
      request.mock.calls.filter(([args]) => args.path.endsWith("/refresh")),
    ).toHaveLength(2);
  });

  it("discards a late protected response after local cancellation or session invalidation", async () => {
    const late = deferred();
    const { session, store } = sessionHarness(customer, () => late.promise);
    await session.restore("customer");
    const controller = new AbortController();
    const operation = session.customerCardWrite(
      {
        identity: customer,
        revision: store.getState().auth.revision,
        guard: () => true,
      },
      disclose,
      controller.signal,
    );
    controller.abort();
    await session.signOut();
    late.resolve({
      data: { cvv: sampleCvv, displayDurationSeconds: 30 },
      status: 200,
    });
    expect(await operation).toMatchObject({ error: { status: "CANCELLED" } });
    expect(JSON.stringify(store.getState())).not.toContain(sampleCvv);
  });
});
