// @vitest-environment node
import axios, { AxiosError, CanceledError } from "axios";
import { ESLint } from "eslint";
import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import dev from "../vite.dev.config";
import prod from "../vite.config";
import { createLivenessProbe } from "@/app/liveness";
import { safeReturnPath } from "@/app/paths";
import { formatBankDate, formatInr } from "@/shared/format";
import { createTransport } from "@/shared/http/client";

describe("frontend infrastructure", () => {
  it("binds strict loopback ports and confines dev proxying to the authorized paths", () => {
    expect(dev.server).toMatchObject({
      host: "127.0.0.1",
      port: 8080,
      strictPort: true,
    });
    expect(prod.server?.proxy).toBeUndefined();
    expect(prod.preview).toEqual({
      host: "127.0.0.1",
      port: 4173,
      strictPort: true,
    });
    const patterns = Object.keys(dev.server.proxy).map(
      (key) => new RegExp(key),
    );
    for (const url of [
      "/api/v1",
      "/api/v1/auth/me",
      "/api/v1?x=y",
      "/actuator/health/liveness",
    ]) {
      expect(patterns.filter((regex) => regex.test(url))).toHaveLength(1);
    }
    for (const url of [
      "/api/v10",
      "/api/v1bad",
      "/actuator/health",
      "/actuator/health/liveness/extra",
      "/actuator/health/liveness?test=1",
    ]) {
      expect(patterns.some((regex) => regex.test(url))).toBe(false);
    }
    for (const options of Object.values(dev.server.proxy)) {
      expect(options).toEqual({
        target: "http://[::1]:8080",
        changeOrigin: false,
        xfwd: false,
      });
    }
  });

  it("configures CI for pushes to all branches and pull requests to main", async () => {
    const workflow = parse(
      await readFile(".github/workflows/frontend-ci.yml", "utf8"),
    );
    expect(workflow.on).toEqual({
      push: { branches: ["**"] },
      pull_request: { branches: ["main"] },
    });
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(workflow.concurrency).toEqual({
      group:
        "${{ github.workflow }}-${{ github.event_name }}-${{ github.ref }}",
      "cancel-in-progress": true,
    });
    const job = workflow.jobs.verify;
    expect(Object.keys(workflow.jobs)).toEqual(["verify"]);
    expect(job["timeout-minutes"]).toBe(15);
    expect(job.steps.slice(0, 2).map(({ uses }) => uses)).toEqual([
      expect.stringMatching(/^actions\/checkout@[0-9a-f]{40}$/),
      expect.stringMatching(/^actions\/setup-node@[0-9a-f]{40}$/),
    ]);
    expect(job.steps[0].with["persist-credentials"]).toBe(false);
    expect(job.steps[1].with).toMatchObject({
      "node-version-file": ".nvmrc",
      "cache-dependency-path": "package-lock.json",
    });
    expect(job.steps.slice(2).map(({ run }) => run)).toEqual([
      "npm ci",
      "npx playwright install --with-deps chromium",
      "npm run verify",
    ]);
  });

  it("allows feature public and internal imports and rejects deep alias and relative imports", async () => {
    const lint = new ESLint();
    const filePath = "src/features/public/boundary.js";
    const messageIds = async (code) =>
      (await lint.lintText(code, { filePath }))[0].messages.map(
        ({ messageId }) => messageId,
      );
    expect(
      await messageIds(
        "import '../manager'; import '@/features/admin/index.js'; import './content';",
      ),
    ).toEqual([]);
    expect(
      await messageIds(
        "import '../manager/pages'; export * from '@/features/admin/dashboard'; import('../customer/dashboard');",
      ),
    ).toEqual(["private", "private", "private"]);
  });

  it("keeps liveness one-shot, asynchronous, and isolated from failures and blocked storage", async () => {
    const fetch = vi.fn().mockRejectedValue(new Error("offline"));
    const backing = new Map();
    const sessionStorage = {
      getItem: (key) => backing.get(key),
      setItem: (key, value) => backing.set(key, value),
    };
    const probe = createLivenessProbe({ fetch, sessionStorage });
    probe();
    probe();
    createLivenessProbe({ fetch, sessionStorage })();
    expect(fetch).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(fetch).toHaveBeenCalledExactlyOnceWith("/actuator/health/liveness", {
      credentials: "omit",
      cache: "no-store",
    });
    const blocked = createLivenessProbe({
      fetch,
      get sessionStorage() {
        throw new Error("blocked");
      },
    });
    blocked();
    blocked();
    await Promise.resolve();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("preserves Indian grouping and paise, distinguishes zero and masked, and rejects unsafe numeric inputs", () => {
    expect(formatInr(0)).toBe("₹0.00");
    expect(formatInr("-12504.6")).toBe("-₹12,504.60");
    expect(formatInr("12345678901234567.89")).toBe(
      "₹12,34,56,78,90,12,34,567.89",
    );
    expect(formatInr(Number.MAX_SAFE_INTEGER + 1)).toBe("Unavailable");
    expect(formatInr(0.01)).toBe("Unavailable");
    expect(formatInr()).toBe("Unavailable");
    expect(formatInr("masked")).toBe("₹ ••••••");
  });

  it("keeps calendar-only dates and uses India time for instants near midnight", () => {
    expect(formatBankDate("2026-12-24")).toBe("24 Dec 2026");
    expect(formatBankDate("2026-12-24T20:00:00Z")).toContain("25 Dec 2026");
    expect(formatBankDate("2026-02-30")).toBe("Unavailable");
    expect(formatBankDate("2026-12-24T20:00:00")).toBe("Unavailable");
    expect(formatBankDate(null)).toBe("Unavailable");
  });

  it("restricts return routes to the verified role and discards query strings, hashes and external destinations", () => {
    const branch =
      "/manager/branches/11111111-1111-4111-8111-111111111111/work-queue";
    expect(safeReturnPath(branch, "MANAGER")).toBe(branch);
    expect(safeReturnPath("/customer/dashboard", "CUSTOMER")).toBe(
      "/customer/dashboard",
    );
    const opening = "/customer/accounts/open";
    expect(safeReturnPath(opening, "CUSTOMER")).toBe(opening);
    expect(safeReturnPath(opening, "MANAGER")).toBeNull();
    expect(safeReturnPath(opening, "ADMIN")).toBeNull();
    for (const path of [
      opening + "/",
      opening + "?type=SAVINGS",
      opening + "#review",
      "/customer/accounts/%6fpen",
      "/customer/accounts/OPEN",
      "https://example.test" + opening,
    ]) {
      expect(safeReturnPath(path, "CUSTOMER")).toBeNull();
    }
    for (const path of [
      branch + "?private=value",
      branch + "#p",
      "//example.test",
      "/employee/login",
      "/admin/dashboard",
      "/manager/branches/private/work-queue",
    ]) {
      expect(safeReturnPath(path, "MANAGER")).toBeNull();
    }
  });
});

describe("Axios transport", () => {
  const makeResponse = (status, data, headers = {}) => ({
    status,
    data,
    headers: { "content-type": "application/json", ...headers },
  });

  it("uses canonical headers, empty session bodies, credentials and caller abort signals", async () => {
    const adapter = vi.fn().mockResolvedValue(makeResponse(204, ""));
    const request = createTransport(axios.create({ adapter }));
    const signal = new AbortController().signal;
    await request(
      {
        path: "/auth/employee/logout",
        method: "POST",
        headers: { Authorization: "external", "x-apexbank-session": 5 },
        signal,
      },
      "candidate",
    );
    const [config] = adapter.mock.lastCall;
    expect(config).toMatchObject({
      url: "/api/v1/auth/employee/logout",
      method: "post",
      withCredentials: true,
      signal,
    });
    expect(config.data).toBeUndefined();
    expect(config.headers.toJSON().Authorization).toBeUndefined();
    expect(config.headers.get("X-ApexBank-Session")).toBe("1");
    await request(
      {
        path: "/auth/me",
        headers: { authorization: "untrusted", "X-ApexBank-Session": "0" },
      },
      "verified",
    );
    expect(adapter.mock.lastCall[0]).toMatchObject({
      url: "/api/v1/auth/me",
      withCredentials: false,
    });
    expect(adapter.mock.lastCall[0].headers.get("Authorization")).toBe(
      "Bearer verified",
    );
    expect(
      adapter.mock.lastCall[0].headers.toJSON()["X-ApexBank-Session"],
    ).toBeUndefined();
    await expect(
      request({ path: "/auth/refresh", method: "POST", body: {} }),
    ).rejects.toThrow();
    for (const path of [
      "//other.test",
      "https://other.test",
      "/auth%2frefresh",
      "/x/../auth/refresh",
      "/foo\\bar",
      "/auth/me?secret=1",
    ]) {
      await expect(request({ path })).rejects.toThrow();
    }
    expect(adapter).toHaveBeenCalledTimes(2);
  });

  it("distinguishes pending, empty, HTML, cancellation and network failure and retains unsafe JSON numbers as strings", async () => {
    const adapter = vi
      .fn()
      .mockResolvedValueOnce(
        makeResponse(202, '{"status":"PENDING","amount":12345678901234567.89}'),
      )
      .mockResolvedValueOnce(makeResponse(204, ""))
      .mockResolvedValueOnce(
        makeResponse(200, "<html></html>", { "content-type": "text/html" }),
      )
      .mockResolvedValueOnce(makeResponse(200, "<html></html>"))
      .mockResolvedValueOnce(makeResponse(200, '{"amount":01}'))
      .mockRejectedValueOnce(new CanceledError())
      .mockRejectedValueOnce(new AxiosError("offline"));
    const request = createTransport(axios.create({ adapter }));
    const read = () => request({ path: "/resource" });
    expect(await read()).toEqual({
      status: 202,
      pending: true,
      data: { status: "PENDING", amount: "12345678901234567.89" },
    });
    expect(await read()).toEqual({ status: 204, pending: false, data: null });
    expect((await read()).error.status).toBe("INVALID_RESPONSE");
    expect((await read()).error.status).toBe("INVALID_RESPONSE");
    expect((await read()).error.status).toBe("INVALID_RESPONSE");
    expect((await read()).error.status).toBe("CANCELLED");
    expect((await read()).error.status).toBe("NETWORK");
  });

  it("retains the exact amount token through decoding and INR display", async () => {
    const adapter = vi.fn().mockResolvedValue(
      makeResponse(
        200,
        `{
      "page":2,"total":7,"amounts":[
        {"amount":1000000000000000.01},
        {"amount":1000000000000000.99},
        {"amount":-1000000000000000.01},
        {"amount":1000000000000000},
        {"amount":1000000000000000.00},
        {"amount":12504.60},
        {"amount":9007199254740993},
        {"amount":99999999999999999.99},
        {"amount":0.01}
      ],
      "nested":{"values":[1e3,2E-3,1.001,"001.00","1e3",0]}
    }`,
      ),
    );
    const request = createTransport(axios.create({ adapter }));
    const { data } = await request({ path: "/resource" });
    expect(data).toMatchObject({
      page: 2,
      total: 7,
      nested: { values: ["1e3", "2E-3", "1.001", "001.00", "1e3", 0] },
    });
    const expected = [
      ["1000000000000000.01", "₹1,00,00,00,00,00,00,000.01"],
      ["1000000000000000.99", "₹1,00,00,00,00,00,00,000.99"],
      ["-1000000000000000.01", "-₹1,00,00,00,00,00,00,000.01"],
      [1000000000000000, "₹1,00,00,00,00,00,00,000.00"],
      ["1000000000000000.00", "₹1,00,00,00,00,00,00,000.00"],
      ["12504.60", "₹12,504.60"],
      ["9007199254740993", "₹9,00,71,99,25,47,40,993.00"],
      ["99999999999999999.99", "₹99,99,99,99,99,99,99,999.99"],
      ["0.01", "₹0.01"],
    ];
    expect(data.amounts.map(({ amount }) => amount)).toEqual(
      expected.map(([amount]) => amount),
    );
    for (const [index, [original, formatted]] of expected.entries()) {
      const actual = formatInr(data.amounts[index].amount);
      expect(actual).toBe(formatInr(String(original)));
      expect(actual).toBe(formatted);
    }
    for (const value of data.nested.values.slice(0, 3)) {
      expect(formatInr(value)).toBe("Unavailable");
    }
  });

  it("fails closed for numeric payloads without reviver source and keeps string-only identity responses", async () => {
    const parse = JSON.parse;
    vi.spyOn(JSON, "parse").mockImplementation((input, reviver) =>
      typeof reviver === "function"
        ? parse(input, function (key, value) {
            return reviver.call(this, key, value);
          })
        : parse(input),
    );
    const adapter = vi
      .fn()
      .mockResolvedValueOnce(
        makeResponse(200, '{"amount":1000000000000000.01}'),
      )
      .mockResolvedValueOnce(makeResponse(200, '{"page":1}'))
      .mockResolvedValueOnce(
        makeResponse(
          200,
          '{"userId":"1234","role":"CUSTOMER","status":"ACTIVE"}',
        ),
      );
    const request = createTransport(axios.create({ adapter }));
    expect((await request({ path: "/resource" })).error.status).toBe(
      "INVALID_RESPONSE",
    );
    expect((await request({ path: "/resource" })).error.status).toBe(
      "INVALID_RESPONSE",
    );
    expect((await request({ path: "/auth/me" })).data).toEqual({
      userId: "1234",
      role: "CUSTOMER",
      status: "ACTIVE",
    });
  });

  it.each([400, 401, 403, 404, 409, 422, 429, 500, 503])(
    "normalizes HTTP %s without HTML or private detail keys",
    async (status) => {
      const adapter = vi.fn().mockResolvedValue(
        makeResponse(
          status,
          JSON.stringify({
            code: "VALIDATION_FAILED",
            message: "<html>wrong</html>",
            traceId: "test-trace",
            details: { reason: "invalid-state", accessToken: "discard" },
            fieldErrors: [
              { field: "name", code: "REQUIRED", message: "Enter a name." },
            ],
          }),
          { "retry-after": "4" },
        ),
      );
      const request = createTransport(axios.create({ adapter }));
      const result = await request({ path: "/resource" });
      expect(result.error).toMatchObject({
        status,
        code: "VALIDATION_FAILED",
        traceId: "test-trace",
        details: { reason: "invalid-state" },
        fieldErrors: [
          { field: "name", code: "REQUIRED", message: "Enter a name." },
        ],
      });
      expect(result.error.message).not.toContain("<html>");
      expect(result.retryAt).toBeGreaterThan(Date.now());
    },
  );
});

it("requires the bearer challenge and backend auth code before treating a 401 as renewable", async () => {
  const adapter = vi.fn(async ({ url }) => ({
    status: 401,
    data: JSON.stringify({
      code: url.endsWith("/auth-expired")
        ? "AUTHENTICATION_REQUIRED"
        : "OTP_REQUIRED",
    }),
    headers: {
      "content-type": "application/json",
      "www-authenticate": 'Bearer error="invalid_token"',
    },
  }));
  const request = createTransport(axios.create({ adapter }));
  expect((await request({ path: "/auth-expired" })).invalidBearer).toBe(true);
  expect((await request({ path: "/feature-error" })).invalidBearer).toBe(false);
});
