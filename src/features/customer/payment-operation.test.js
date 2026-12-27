// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { createBankStore } from "@/app/store";
import { apiError } from "@/shared/http/errors";
import { safeReturnPath } from "@/app/paths";
import {
  accountDetail,
  accountId,
  accountPage,
  emptyDashboard,
} from "../../../tests/customer-data";
import {
  customer,
  admin,
  access,
  memoryTabs,
  deferred,
} from "../../../tests/fixtures";
import { createCustomerPayments } from "./payment-operation";
import { beneficiaryApi } from "./beneficiary-queries";
import { customerApi } from "./queries";

const sourceAccountId = accountId(1);
const quoteId = accountId(2);
const challengeId = accountId(3);
const route = Symbol();
const pin = "013794";
const code = "008794";
const recipient = {
  phoneNumber: "9500000100",
  accountHolderName: "Synthetic User",
};
const values = { amount: "9.99", remark: "", sourceAccountId };
const iso = (delay = 0) => new Date(Date.now() + delay).toISOString();
const quote = () => ({
  quoteId,
  principal: "9.99",
  fee: 0,
  totalDebit: "9.99",
  expiresAt: iso(60000),
  recipientName: recipient.accountHolderName,
});
const receipt = {
  transactionReference: "FT-" + accountId(8),
  transactionAt: iso(),
  status: "SUCCESS",
  transferMethod: "UPI",
  fees: 0,
  amount: "9.99",
  sourceAccountId,
  accountHolderName: recipient.accountHolderName,
};
const pending = () => ({
  status: "SECOND_FACTOR_REQUIRED",
  challengeId,
  serverTime: iso(),
  expiresAt: iso(30000),
  codeLength: 6,
  resendAvailableAt: iso(5000),
});
const proof = () => {
  const expiresAt = iso(30000);
  return {
    status: "VERIFIED",
    challengeId,
    serverTime: iso(),
    expiresAt,
    consumptionExpiresAt: expiresAt,
  };
};
const final = "/transfers/phone";
const ok = (data, status = 200) => ({ status, data });
const fail = (status, code, retryAt) => ({
  error: apiError(status, { code, message: "hidden" }),
  retryAt,
});
const close = [];
afterEach(() => {
  close.splice(0).forEach((fn) => fn());
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function setup(identity = customer) {
  const handlers = new Map();
  const tabs = memoryTabs();
  const request = vi.fn(async (args) => {
    if (args.path === "/auth/me") return ok(identity);
    if (args.path.endsWith("/refresh")) return ok(access());
    if (handlers.has(args.path)) return handlers.get(args.path)(args);
    if (args.path === "/accounts/" + sourceAccountId)
      return ok(accountDetail(1));
    if (args.path === "/customers/me/dashboard") return ok(emptyDashboard());
    if (args.path === "/transfers/verify-recipient")
      return ok({ transferMethod: "PHONE", verified: true, recipient });
    if (args.path === final + "/quote") return ok(quote());
    if (args.path === final) return ok(receipt, 201);
    return fail(403, "DENIED");
  });
  const { store, session } = createBankStore({ request, tabs });
  close.push(() => session.dispose());
  await session.restore(identity === customer ? "customer" : "employee");
  const service = createCustomerPayments();
  service.connect(store, identity, session.verifiedWorkSignal(identity));
  service.enter(route);
  const calls = (path) =>
    request.mock.calls
      .map(([args]) => args)
      .filter((args) => args.path === path);
  async function review() {
    service.choose("PHONE", route);
    await service.verify({ phoneNumber: recipient.phoneNumber });
    await service.quote(values);
    expect(service.get().stage).toBe("review");
  }
  return { service, session, store, tabs, calls, handlers, review };
}

it("allows only exact customer destinations", () => {
  for (const path of ["/customer/pay", "/customer/beneficiaries"]) {
    expect(safeReturnPath(path, "CUSTOMER")).toBe(path);
    for (const suffix of ["?id=1", "/", "#1"])
      expect(safeReturnPath(path + suffix, "CUSTOMER")).toBeNull();
    expect(safeReturnPath(path, "ADMIN")).toBeNull();
  }
});

it("refuses a payment endpoint even through a verified employee session", async () => {
  const { session, calls } = await setup(admin);
  expect(
    (
      await session.authorizedRequest({
        path: "/beneficiaries",
        params: { page: 0, pageSize: 20 },
      })
    ).error.status,
  ).toBe(403);
  expect(
    (
      await session.protectedWriteRequest(
        { identity: admin, audience: "employee" },
        { method: "POST", path: final, body: {} },
      )
    ).notDispatched,
  ).toBe(true);
  expect(calls(final)).toHaveLength(0);
  expect(calls("/beneficiaries")).toHaveLength(0);
});

it("retains a single frozen intent through OTP and clears credentials from the public view and cache", async () => {
  const { service, calls, handlers, store, review } = await setup();
  const key = vi.spyOn(crypto, "randomUUID");
  const gate = deferred();
  handlers.set(final, () => gate.promise);
  await review();
  const send = service.submit(pin);
  service.submit(pin);
  service.choose("UPI", route);
  expect(calls(final)).toHaveLength(1);
  expect(service.get().stage).toBe("submitting");
  gate.resolve(ok(pending(), 202));
  await send;
  expect(service.get().stage).toBe("otp");
  await service.submit(pin);
  expect(calls(final)).toHaveLength(1);
  handlers.set("/transfers/challenges/" + challengeId + "/verify", () =>
    ok(proof()),
  );
  await service.verifyCode(code);
  expect(service.get().stage).toBe("confirmed");
  await service.submit();
  expect(calls(final)).toHaveLength(1);
  handlers.set(final, () => ok(receipt, 201));
  await service.submit(pin);
  expect(service.get().stage).toBe("receipt");
  const [initial, complete] = calls(final);
  expect(complete.headers).toEqual(initial.headers);
  expect(complete.body).toEqual({
    ...initial.body,
    verificationChallengeId: challengeId,
  });
  expect(key).toHaveBeenCalledTimes(1);
  const exposed = JSON.stringify([store.getState().bankApi, service.get()]);
  for (const secret of [
    pin,
    code,
    quoteId,
    challengeId,
    initial.headers["Idempotency-Key"],
  ])
    expect(exposed.includes(secret)).toBe(false);
});

it("ignores late verification and quote after cancellation and fails closed on denied details", async () => {
  const { service, handlers, calls } = await setup();
  const delayed = deferred();
  handlers.set("/transfers/verify-recipient", () => delayed.promise);
  service.choose("PHONE", route);
  const attempt = service.verify(recipient);
  service.choose("UPI", route);
  delayed.resolve(ok({ transferMethod: "PHONE", verified: true, recipient }));
  await attempt;
  expect(service.get().recipient).toBeNull();
  handlers.delete("/transfers/verify-recipient");
  service.choose("PHONE", route);
  await service.verify(recipient);
  handlers.set("/accounts/" + sourceAccountId, () => fail(403, "DENIED"));
  await service.quote(values);
  expect(calls(final + "/quote")).toHaveLength(0);
  expect(service.get().stage).toBe("rejected");
});

it("uses a fresh quote after expiry and never replays beyond retention", async () => {
  vi.useFakeTimers({ toFake: ["Date", "performance"] });
  const { service, handlers, calls, review } = await setup();
  await review();
  vi.setSystemTime(Date.now() + 61000);
  service.check();
  expect(service.get().stage).toBe("expired");
  await service.submit(pin);
  expect(calls(final)).toHaveLength(0);
  await review();
  handlers.set(final, () => fail("NETWORK"));
  await service.submit(pin);
  expect(service.get().stage).toBe("unknown");
  vi.setSystemTime(Date.now() + 86400000);
  service.check();
  await service.submit(pin);
  expect(service.get().recoverable).toBe(false);
  expect(calls(final)).toHaveLength(1);
  service.leave(route);
});

it("retries after an expired quote only as the original ambiguous operation", async () => {
  const { service, handlers, calls, review } = await setup();
  await review();
  handlers.set(final, () => fail(503, "UNAVAILABLE", Date.now() + 60000));
  await service.submit(pin);
  service.leave(route);
  service.enter(route);
  await service.submit(pin);
  expect(calls(final)).toHaveLength(1);
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61000);
  handlers.delete(final);
  await service.submit("000012");
  expect(service.get().stage).toBe("receipt");
  expect(calls(final)[0].headers).toEqual(calls(final)[1].headers);
  expect(calls(final)[1].body).toEqual({
    ...calls(final)[0].body,
    upiPin: "000012",
  });
});

it("retires an unconfirmed OTP completion when the proof is lost on navigation", async () => {
  const { service, handlers, calls, review } = await setup();
  await review();
  handlers.set(final, () => ok(pending(), 202));
  await service.submit(pin);
  handlers.set("/transfers/challenges/" + challengeId + "/verify", () =>
    ok(proof()),
  );
  await service.verifyCode(code);
  handlers.set(final, () => fail("NETWORK"));
  await service.submit(pin);
  service.leave(route);
  service.enter(route);
  expect(service.get().recoverable).toBe(false);
  await service.submit(pin);
  expect(calls(final)).toHaveLength(2);
});

it("keeps the same intent after an interrupted resend even when the old code and quote expire", async () => {
  vi.useFakeTimers({ toFake: ["Date", "performance"] });
  const { service, handlers, calls, review } = await setup();
  await review();
  handlers.set(final, () => ok(pending(), 202));
  await service.submit(pin);
  vi.advanceTimersByTime(6000);
  handlers.set(final, () => fail("NETWORK"));
  await service.submit(pin);
  expect(calls(final)).toHaveLength(2);
  vi.setSystemTime(Date.now() + 65000);
  service.check();
  service.choose("ACCOUNT_IFSC", route);
  expect(service.get().stage).toBe("unknown");
  expect(service.get().recoverable).toBe(true);
  handlers.delete(final);
  await service.submit(pin);
  expect(service.get().stage).toBe("receipt");
  const [first, resend, retry] = calls(final);
  expect(retry.headers).toEqual(first.headers);
  expect(resend.headers).toEqual(first.headers);
  expect(retry.body).toEqual(first.body);
});

it("refreshes all loaded account pages with the original filter after a payment", async () => {
  const { service, store, handlers, calls, review } = await setup();
  const list = customerApi.endpoints.customerAccounts;
  const arg = { userId: customer.userId, status: "ACTIVE", version: 3 };
  handlers.set("/accounts", ({ params }) =>
    ok(
      accountPage(
        params.page === 0
          ? Array.from({ length: 20 }, (_, i) => accountDetail(i + 1))
          : [accountDetail(21)],
        params.page,
        21,
      ),
    ),
  );
  const subscription = store.dispatch(list.initiate(arg));
  await subscription;
  await store.dispatch(list.initiate(arg, { direction: "forward" }));
  await review();
  await service.submit(pin);
  expect(calls("/accounts").map((call) => call.params)).toEqual(
    [0, 1, 0, 1].map((page) => ({ page, pageSize: 20, status: "ACTIVE" })),
  );
  expect(list.select(arg)(store.getState()).data.pageParams).toEqual([0, 1]);
  subscription.unsubscribe();
});

it("terminates an unauthorized write without renewing or replaying it", async () => {
  const { service, handlers, calls, review, store } = await setup();
  await review();
  handlers.set(final, () => ({
    ...fail(401, "AUTHENTICATION_REQUIRED"),
    invalidBearer: true,
  }));
  await service.submit(pin);
  expect(calls(final)).toHaveLength(1);
  expect(calls("/auth/refresh")).toHaveLength(1);
  expect(store.getState().auth.status).toBe("signed-out");
  expect(service.get().recipient).toBeNull();
});

it("invalidates all pending work on session loss and suppresses a late receipt", async () => {
  const { service, handlers, tabs, review, calls } = await setup();
  const gate = deferred();
  await review();
  handlers.set(final, () => gate.promise);
  const send = service.submit(pin);
  tabs.invalidate(true);
  expect(calls(final)[0].signal.aborted).toBe(true);
  gate.resolve(ok(receipt, 201));
  await send;
  expect(service.get().stage).toBe("draft");
  expect(service.get().receipt).toBeNull();
});

it("preserves beneficiary read waits across eviction and discards a denied snapshot", async () => {
  const { store, handlers, calls } = await setup();
  const endpoint = beneficiaryApi.endpoints.customerBeneficiaries;
  const arg = { userId: customer.userId, page: 0 };
  const read = () =>
    store.dispatch(
      endpoint.initiate(arg, { forceRefetch: true, subscribe: false }),
    );
  handlers.set("/beneficiaries", () => ok(accountPage([])));
  await read();
  handlers.set("/beneficiaries", () =>
    fail(429, "RATE_LIMIT_EXCEEDED", Date.now() + 60000),
  );
  await read();
  store.dispatch(beneficiaryApi.util.resetApiState());
  await read();
  expect(calls("/beneficiaries")).toHaveLength(2);
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61000);
  handlers.set("/beneficiaries", () => ok(accountPage([])));
  await read();
  handlers.set("/beneficiaries", () => fail(403, "DENIED"));
  await read();
  expect(endpoint.select(arg)(store.getState()).data).toEqual({
    discarded: true,
  });
  await store.dispatch(endpoint.initiate({ ...arg, userId: admin.userId }));
  expect(calls("/beneficiaries")).toHaveLength(4);
});
