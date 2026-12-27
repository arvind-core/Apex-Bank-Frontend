// @vitest-environment jsdom
import { expect, it, vi, afterEach } from "vitest";
import { createBankStore } from "@/app/store";
import { bankBaseQuery } from "@/shared/http/api";
import { apiError } from "@/shared/http/errors";
import { statementFilePath, dayMs } from "@/shared/http/history-paths";
import {
  customer,
  manager,
  admin,
  access,
  memoryTabs,
  deferred,
} from "../../../tests/fixtures";
import {
  accountId,
  accountDetail,
  accountPage,
} from "../../../tests/customer-data";
import { createCustomerStatements } from "./statement-operation";
import { customerApi } from "./queries";

const id = accountId(1);
const body = {
  accountIds: [id],
  format: "CSV",
  from: "2024-02-29",
  until: "2024-03-01",
  direction: "OUTGOING",
};
const acceptance = {
  statementRequestId: accountId(9),
  format: "CSV",
  status: "REQUESTED",
  requestedAt: "2024-03-01T00:00:00Z",
};
const ok = (data, status = 200) => ({ data, status });
const fail = (status, code, extra) => ({
  error: apiError(status, { code }),
  ...extra,
});
const close = [];
afterEach(() => {
  close.splice(0).forEach((fn) => fn());
  vi.restoreAllMocks();
});
async function setup(role = customer) {
  const tabs = memoryTabs();
  const service = createCustomerStatements();
  const requests = new Map();
  const request = vi.fn(async (args) => {
    if (args.path.endsWith("/refresh")) return ok(access());
    if (args.path === "/auth/me") return ok(role);
    const handler = requests.get(args.method + " " + args.path);
    if (handler) return handler(args);
    if (args.path === "/accounts/" + id)
      return ok(accountDetail(1, { status: "CLOSED" }));
    if (args.path === "/statements" && args.method === "GET")
      return ok({ ...accountPage([]), pageSize: args.params.pageSize });
    if (args.path === "/statements" && args.method === "POST")
      return ok(acceptance, 202);
    return fail(403);
  });
  const { session, store } = createBankStore({ request, tabs });
  close.push(() => session.dispose());
  await session.restore(role === customer ? "customer" : "employee");
  service.connect(store, role, session.verifiedWorkSignal(role));
  const writes = () =>
    request.mock.calls
      .map(([args]) => args)
      .filter((a) => a.path === "/statements" && a.method === "POST");
  const controller = new AbortController();
  const submit = (input = { body }) => service.submit(input, controller.signal);
  return {
    request,
    session,
    store,
    tabs,
    service,
    requests,
    writes,
    submit,
    controller,
  };
}
it.each([manager, admin])(
  "rejects history, file and operational writes for $role",
  async (role) => {
    const { session, request, store, controller } = await setup(role);
    const args = { path: "/transactions/Ref", protected: true };
    const signal = controller.signal;
    expect((await session.authorizedRequest(args, signal)).error.status).toBe(
      403,
    );
    expect(
      (
        await session.statementFile(
          { path: statementFilePath(id), responseMedia: "PDF" },
          signal,
          () => true,
        )
      ).error.status,
    ).toBe(403);
    expect(
      (
        await bankBaseQuery(args, {
          getState: store.getState,
          extra: { session },
          signal,
        })
      ).error.status,
    ).toBe(403);
    expect(
      (
        await session.protectedWriteRequest(
          {
            identity: role,
            audience: "employee",
            prepareDispatch: () => true,
            beforeDispatch: () => true,
          },
          {
            path: "/statements",
            method: "POST",
            headers: { "Idempotency-Key": id },
            body,
          },
          signal,
        )
      ).notDispatched,
    ).toBe(true);
    expect(
      request.mock.calls.every(([args]) => args.path.startsWith("/auth/")),
    ).toBe(true);
  },
);
it("rejects generic writes and unguarded binary reads in the customer session", async () => {
  const { session, store, request, controller } = await setup();
  const signal = controller.signal;
  const file = { path: statementFilePath(id), responseMedia: "CSV" };
  const post = {
    path: "/statements",
    method: "POST",
    headers: { "Idempotency-Key": id },
    body,
  };
  expect((await session.authorizedRequest(file, signal)).error.status).toBe(
    403,
  );
  expect((await session.authorizedRequest(post, signal)).error.status).toBe(
    403,
  );
  expect(
    (
      await session.protectedWriteRequest(
        { identity: customer, audience: "customer" },
        post,
        signal,
      )
    ).notDispatched,
  ).toBe(true);
  for (const args of [
    file,
    { ...post, writeFor: { identity: customer, audience: "customer" } },
    { path: "/transactions/Ref" },
  ])
    expect(
      (
        await bankBaseQuery(args, {
          getState: store.getState,
          extra: { session },
          signal,
        })
      ).error,
    ).toBeTruthy();
  expect(
    request.mock.calls.every(([args]) => args.path.startsWith("/auth/")),
  ).toBe(true);
});
it("blocks a changed account authorization during preflight and a cancelled review", async () => {
  const { submit, requests, writes, controller, service } = await setup();
  requests.set("GET /accounts/" + id, () => fail(404));
  await submit();
  expect(service.get().error).toBeTruthy();
  expect(writes()).toHaveLength(0);
  const gate = deferred();
  requests.set("GET /accounts/" + id, () => gate.promise);
  const pending = submit();
  controller.abort();
  gate.resolve(ok(accountDetail(1)));
  await pending;
  expect(writes()).toHaveLength(0);
});
it("rejects writes after credential renewal has changed the preflight revision", async () => {
  const { submit, requests, writes, service } = await setup();
  let calls = 0;
  requests.set("GET /accounts/" + id, () =>
    ++calls === 1
      ? fail(401, "AUTHENTICATION_REQUIRED", { invalidBearer: true })
      : ok(accountDetail(1)),
  );
  await submit();
  expect(calls).toBe(2);
  expect(writes()).toHaveLength(0);
  expect(service.get().error).toBeTruthy();
});
it("retains the original request only through ambiguous outcomes, with a single dispatch", async () => {
  const { submit, requests, writes, service, store } = await setup();
  const pending = deferred();
  requests.set("POST /statements", () => pending.promise);
  const first = submit();
  await submit();
  await vi.waitFor(() => expect(writes()).toHaveLength(1));
  pending.resolve(ok({ ...acceptance, format: "PDF" }, 202));
  await first;
  expect(service.get().stage).toBe("unknown");
  const key = writes()[0].headers["Idempotency-Key"];
  expect(JSON.stringify(store.getState())).not.toContain(key);
  expect(JSON.stringify(service.get())).not.toContain(key);
  await submit({ body: { ...body, format: "PDF" } });
  expect(writes()).toHaveLength(1);
  requests.set("POST /statements", () => ok(acceptance, 202));
  await submit(null);
  expect(writes()[1].headers["Idempotency-Key"]).toBe(key);
  expect(writes()[1].body).toEqual(body);
  expect(service.get().receipt).toEqual(acceptance);
  await submit();
  expect(writes()[2].headers["Idempotency-Key"]).not.toBe(key);
});
it.each(["expiry", "conflict", "denial"])(
  "blocks unsafe replay after %s",
  async (outcome) => {
    const { submit, requests, writes, service } = await setup();
    requests.set("POST /statements", () => fail("NETWORK"));
    await submit();
    if (outcome === "expiry") {
      const start = Date.now();
      vi.spyOn(Date, "now").mockReturnValue(start + dayMs);
      service.check();
    } else {
      requests.set("POST /statements", () =>
        outcome === "conflict"
          ? fail(409, "IDEMPOTENCY_CONFLICT")
          : fail(403, "STATEMENT_ACCOUNT_NOT_ALLOWED"),
      );
      await submit(null);
    }
    expect(service.get().recoverable).toBe(false);
    const count = writes().length;
    await submit(null);
    await submit();
    expect(writes()).toHaveLength(count);
  },
);
it("clears private state and rejects a late receipt on identity loss", async () => {
  const { submit, requests, writes, service, tabs } = await setup();
  const gate = deferred();
  requests.set("POST /statements", () => gate.promise);
  const pending = submit();
  await vi.waitFor(() => expect(writes()).toHaveLength(1));
  tabs.invalidate(true);
  gate.resolve(ok(acceptance, 202));
  await pending;
  expect(service.get().stage).toBe("idle");
  expect(service.get().receipt).toBeNull();
});
it("respects waits across cache eviction and filter switches, and ignores late reads", async () => {
  const { store, requests, tabs } = await setup();
  const endpoint = customerApi.endpoints.customerHistory;
  const args = { userId: customer.userId, filters: {} };
  const handler = vi.fn(() =>
    fail(503, "UNAVAILABLE", { retryAt: Date.now() + 60000 }),
  );
  requests.set("GET /transactions", handler);
  const read = (arg) =>
    store.dispatch(endpoint.initiate(arg, { subscribe: false }));
  await read(args);
  store.dispatch(customerApi.util.resetApiState());
  expect(
    (await read({ ...args, filters: { direction: "OUTGOING" } })).error.status,
  ).toBe(503);
  expect(handler).toHaveBeenCalledTimes(1);
  const gate = deferred();
  requests.set("GET /transactions/Ref", () => gate.promise);
  const detail = store.dispatch(
    customerApi.endpoints.customerTransaction.initiate({
      userId: customer.userId,
      reference: "Ref",
    }),
  );
  tabs.invalidate(true);
  gate.resolve(
    ok({
      transactionReference: "Ref",
      amount: 100,
      fees: 0,
      status: "SUCCESS",
      transactionType: "ACCOUNT_INITIAL_FUNDING",
      transactionAt: acceptance.requestedAt,
      accountEffects: [],
    }),
  );
  await detail;
  expect(store.getState().bankApi.queries).toEqual({});
});
