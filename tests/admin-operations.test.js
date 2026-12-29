import axios from "axios";
import { describe, expect, it, vi } from "vitest";
import { createBankStore } from "@/app/store";
import { safeReturnPath } from "@/app/paths";
import { adminIntent, adminRequest } from "@/shared/http/admin-paths";
import { adminResponse, readAdminJson } from "@/shared/http/admin-response";
import { createTransport } from "@/shared/http/client";
import {
  auditCsvHeader,
  auditExport,
  auditSearch,
  readAuditCsv,
} from "@/shared/http/admin/audit";
import {
  configurationBody,
  configurationJson,
  policyValue,
} from "@/shared/http/admin/configuration";
import { instantNanos } from "@/shared/http/admin/exact";
import { productCreate, productEdit } from "@/shared/http/admin/products";
import {
  auditDetail,
  auditExportPage,
  auditExportStatus,
  auditHome,
  configurationCategories,
  configurationCategory,
  configurationHistory,
  configurationSetting,
  newProduct,
  productDetail,
  productHome,
} from "@/shared/navigation/admin-paths";
import { admin, customer, manager, memoryTabs, deferred } from "./fixtures";
import {
  actorId,
  auditEvent,
  auditId,
  catalog,
  changedAt,
  csvBody,
  exportFilters,
  exportId,
  historicalBranch,
  patchReceipt,
  policyView,
  productId,
  productRecord,
  termValues,
  wireValues,
} from "./admin-operations-data";

const prefix = "/api/v1";
const date = "2026-12-29T08:00:00Z";
const initial = configurationSetting("initialTrustScore");
const otp = configurationSetting("customerOtpPolicy");
const debit = configurationSetting("debitCardPolicy");
const loan = productDetail(productId);
const job = auditExportStatus(exportId);
const reason = "Set values for simulation";
const headers = {
  "cache-control": "no-store",
  "content-type": "application/json",
};
const csvHeaders = {
  "cache-control": "no-store",
  "content-type": "text/csv;charset=UTF-8",
  "content-disposition": 'attachment; filename="audit-logs.csv"',
  "x-content-type-options": "nosniff",
};
const envelope = (data, status = 200, extra = {}) => ({
  status,
  headers: { ...headers, ...extra },
  data: JSON.stringify(data),
});
function parse(args, wire, context, extra) {
  const spec = adminRequest(args);
  if (!spec) throw new TypeError("Fixture request does not match the router");
  return adminResponse(
    spec,
    args,
    {
      status: spec.status,
      data: readAdminJson(JSON.stringify(wire), spec.kind),
      ...extra,
    },
    context,
  );
}
const get = (key, wire = policyView(key)) =>
  parse({ path: configurationSetting(key), policyView: true }, wire);

async function sessionFixture(handler, options = {}) {
  const response = (token) => ({
    accessToken: "synthetic-admin-" + token,
    tokenType: "Bearer",
    expiresAt: new Date(now() + 300000).toISOString(),
  });
  let actor = options.actor ?? admin;
  let count = 0;
  let path;
  const now = options.now ?? Date.now;
  const adapter = vi.fn(async (call) => {
    if (call.url.endsWith("/refresh"))
      return (
        options.refresh?.(++count, response) ?? envelope(response(++count))
      );
    if (call.url.endsWith("/auth/me")) return envelope(actor);
    if (call.url.endsWith("/logout")) return envelope(null, 204);
    return handler(call);
  });
  const transport = createTransport(axios.create({ adapter }));
  const request = options.intercept
    ? (...args) => options.intercept(transport, ...args)
    : transport;
  const { session, store } = createBankStore({
    request,
    now,
    tabs: memoryTabs(),
  });
  await session.restore(actor.role === "CUSTOMER" ? "customer" : "employee");
  return {
    session,
    store,
    request,
    adapter,
    open(route) {
      path = route;
      return session.admin.open(route, () => path === route);
    },
    writes: () =>
      adapter.mock.calls
        .map(([call]) => call)
        .filter(({ method }) => method === "post" || method === "patch")
        .filter(({ url }) => url.startsWith(prefix + "/admin/")),
    async signIn(next) {
      actor = next;
      return session.acceptSignIn("employee", () =>
        Promise.resolve({
          status: 200,
          data: { ...response(44), status: "AUTHENTICATED", user: next },
        }),
      );
    },
  };
}

const ready = (expiresAt = "2026-12-29T08:15:00Z") => ({
  exportId,
  status: "READY",
  expiresAt,
  failureCode: null,
});
const accept = (status) => ({ exportId, status, statusPath: prefix + job });

describe("configuration catalog and exact policy values", () => {
  it("validates ordered catalog categories, all PolicyViews and complete writes from backend source", () => {
    expect(parse({ path: configurationCategories }, catalog)).toEqual(catalog);
    expect(
      parse({ path: configurationCategories }, catalog.slice().reverse()),
    ).toBeUndefined();
    for (const { category } of catalog) {
      const views = Object.keys(wireValues)
        .map((key) => policyView(key))
        .filter((row) => row.category === category);
      expect(
        parse({ path: configurationCategory(category) + "/settings" }, views),
      ).toHaveLength(views.length);
      for (const { settingKey, affectsFutureOperationsOnly } of views) {
        const result = get(settingKey);
        expect(result).toMatchObject({
          settingKey,
          affectsFutureOperationsOnly,
          version: 12,
        });
        expect(policyValue(settingKey).safeParse(result.value).success).toBe(
          true,
        );
        const body = { value: result.value, expectedVersion: 12, reason };
        const intent = adminIntent(
          configurationSetting(settingKey),
          "configUpdate",
          body,
        );
        expect(intent.keyed).toBe(
          !["debitCardPolicy", "creditCardPolicy"].includes(settingKey),
        );
        const args = {
          path: intent.path,
          method: "PATCH",
          body,
          ...(intent.keyed && { headers: { "Idempotency-Key": actorId } }),
        };
        expect(
          parse(args, patchReceipt(settingKey, wireValues[settingKey], 13), {
            current: result,
          }),
        ).toMatchObject({ version: 13, value: result.value });
        expect(
          parse(args, policyView(settingKey, { version: 13 }), {
            current: result,
          }),
        ).toBeNull();
        expect(
          parse(args, patchReceipt(settingKey, wireValues[settingKey], 14), {
            current: result,
          }),
        ).toBeNull();
      }
    }
  });

  it("rejects extra, duplicate, wrong-type and reordered fields, flags and mixed policy versions", () => {
    const key = "branchFundingPolicy";
    const wire = policyView(key);
    for (const patch of [
      { configurable: false },
      { affectsFutureOperationsOnly: false },
      { category: "accounts" },
      { fields: [...wire.fields, wire.fields[0]] },
      { fields: [wire.fields[1], wire.fields[0]] },
      { fields: [{ ...wire.fields[0], minimum: 1 }, wire.fields[1]] },
      {
        fields: [
          { ...wire.fields[0], maximum: "99999999999999999.99" },
          wire.fields[1],
        ],
      },
      {
        fields: [
          { ...wire.fields[0], path: "__proto__.minimum" },
          wire.fields[1],
        ],
      },
      { fields: [{ ...wire.fields[0], options: ["A"] }, wire.fields[1]] },
      { rules: ["Unrecognized unsafe rule"] },
      { inputType: "DECIMAL" },
      { version: JSON.rawJSON("9007199254740992") },
      { value: { ...wireValues[key], privateReason: "Private" } },
    ])
      expect(get(key, { ...wire, ...patch })).toBeNull();
    expect(
      parse({ path: configurationCategory("branch-funding") + "/settings" }, [
        wire,
        policyView("initialBranchFunding", { version: 13 }),
      ]),
    ).toBeNull();
  });

  it("preserves policy partial and null values, integral weights, exponents and huge exact money", () => {
    for (const state of ["UNCONFIGURED", "INVALID"]) {
      expect(
        get(
          "debitCardPolicy",
          policyView("debitCardPolicy", { state, value: null }),
        ),
      ).toMatchObject({ state, value: null });
    }
    const policy = "openingFundingPolicy";
    const partial = {
      state: "PARTIAL",
      value: {
        savings: null,
        current: JSON.rawJSON("9.999999999999999999e16"),
      },
    };
    expect(get(policy, policyView(policy, partial))).toMatchObject({
      state: "PARTIAL",
      value: { savings: null, current: "99999999999999999.99" },
    });
    expect(
      get(policy, policyView(policy, { ...partial, state: "CONFIGURED" })),
    ).toBeNull();
    const scalar = "initialBranchFunding";
    const row = get(
      scalar,
      policyView(scalar, {
        value: JSON.rawJSON("9.999999999999999999e+16"),
        version: 0,
      }),
    );
    expect(
      configurationJson(scalar, {
        value: row.value,
        expectedVersion: 0,
        reason,
      }),
    ).toBe(
      '{"value":99999999999999999.99,"expectedVersion":0,"reason":"Set values for simulation"}',
    );
    const transfer = get("transferPolicy");
    expect(transfer.value).toMatchObject({
      dailyCount: null,
      accountIfsc: { maximum: null, fee: "5.00" },
    });
    expect(
      JSON.parse(
        configurationJson("transferPolicy", {
          value: transfer.value,
          expectedVersion: 12,
          reason,
        }),
      ).value.dailyCount,
    ).toBeNull();
    expect(get("trustScorePolicy").value.installmentMissed).toBe(-100);
    expect(get("debitCardPolicy").value).toMatchObject({
      requirePurchaseOtp: true,
      limitRequestValidityHours: null,
      internationalPurchaseFeeRate: "0.0000",
    });
    expect(
      get(
        "creditCardPolicy",
        policyView("creditCardPolicy", {
          value: { ...wireValues.creditCardPolicy, rewards: null },
        }),
      ).value.rewards,
    ).toBeNull();
  });

  it("enforces domain-specific rules and scalar units", () => {
    const invalid = [
      ["branchFundingPolicy", "maximum", "0.00"],
      ["trustScorePolicy", "statementMinimumMissed", -101],
      ["trustScorePolicy", "installmentPaidOnTime", -1],
      ["customerOtpPolicy", "resendCooldownSeconds", 300],
      ["loanValidityPolicy", "applicationValidityDays", 91],
      ["branchTransferValidityPolicy", "validityDays", 0],
      ["profileChangeValidityPolicy", "validityDays", 91],
      ["scheduledPaymentPolicy", "minimumLeadSeconds", 86401],
      ["openingFundingPolicy", "savings", null],
      ["accountClosurePolicy", "coolingDays", 0],
      ["transferPolicy", "accountIfsc", { maximum: "0.01", fee: "0.00" }],
      ["transferPolicy", "dailyCount", 0],
      [
        "debitCardPolicy",
        "domesticMonthly",
        { minimum: "0.00", defaultAmount: "50.00", maximum: "100.00" },
      ],
      ["creditCardPolicy", "maximumAge", 17],
      [
        "creditCardPolicy",
        "rewards",
        {
          expiryDays: 1,
          inrPerPoint: "99999999999999999.99",
          pointsPerRupee: { DEFAULT: "10.0000" },
        },
      ],
      [
        "creditCardPolicy",
        "rewards",
        {
          expiryDays: 1,
          inrPerPoint: "0.25",
          pointsPerRupee: { __PROTO__: "1.0000", foo: "1.0000" },
        },
      ],
    ];
    for (const [key, field, value] of invalid)
      expect(
        policyValue(key).safeParse({ ...get(key).value, [field]: value })
          .success,
        key + "." + field,
      ).toBe(false);
    for (const [key, value] of [
      ["initialTrustScore", 0],
      ["authenticationCleanupHourIst", 24],
      ["authenticationCleanupIntervalDays", 31],
      ["requestCleanupHourIst", -1],
      ["requestCleanupIntervalDays", 0],
      ["managerDeactivationGraceDays", 14],
      ["moneyRequestValidityHours", 2147483648],
      ["maxBeneficiaries", 0],
      ["maxCustomUpisPerAccount", 1.25],
      ["statementGenerationHourIst", 6],
      ["statementRequestRetentionDays", 1],
      ["notificationRetentionDays", 366],
      ["notificationCleanupIntervalHours", 169],
    ])
      expect(policyValue(key).safeParse(value).success, key).toBe(false);
    for (const bad of ["", "a\nb", "a\u200bb", "🚀".repeat(501), " leading"])
      expect(
        configurationBody("initialTrustScore").safeParse({
          value: 48,
          expectedVersion: 0,
          reason: bad,
        }).success,
      ).toBe(false);
    expect(
      configurationBody("loanValidityPolicy").safeParse({
        value: wireValues.loanValidityPolicy,
        expectedVersion: 0,
        reason,
      }).success,
    ).toBe(false);
  });

  it("uses the bank's reason length rule for each policy and its history", () => {
    const typedReason = "🚀".repeat(500);
    const legacyReason = "🚀".repeat(250);
    const typed = configurationBody("initialTrustScore");
    const legacy = configurationBody("branchFundingPolicy");
    const typedBody = { value: 48, expectedVersion: 12, reason: typedReason };
    const legacyBody = {
      value: { minimum: "10.00", maximum: "25.00" },
      expectedVersion: 12,
      reason: legacyReason,
    };
    expect(typed.safeParse(typedBody).success).toBe(true);
    expect(
      typed.safeParse({ ...typedBody, reason: typedReason + "x" }).success,
    ).toBe(false);
    expect(legacy.safeParse(legacyBody).success).toBe(true);
    expect(
      legacy.safeParse({ ...legacyBody, reason: legacyReason + "x" }).success,
    ).toBe(false);

    const args = { path: configurationHistory };
    const typedRow = {
      settingKey: "initialTrustScore",
      version: 13,
      actorId,
      previousValue: 47,
      value: 48,
      reason: typedReason,
      changedAt,
    };
    const legacyRow = {
      ...typedRow,
      settingKey: "branchFundingPolicy",
      version: 12,
      previousValue: null,
      value: { minimum: 10.0, maximum: 25.0 },
      reason: legacyReason,
    };
    expect(parse(args, [typedRow, legacyRow])).toMatchObject([
      { reason: typedReason },
      { reason: legacyReason },
    ]);
    expect(
      parse(args, [{ ...typedRow, reason: typedReason + "x" }]),
    ).toBeNull();
    expect(
      parse(args, [{ ...legacyRow, reason: legacyReason + "x" }]),
    ).toBeNull();
  });

  it("validates descending filtered history including 100 rows, nullable migrations and exclusive cursors", () => {
    const key = "openingFundingPolicy";
    const previousValue = { savings: null, current: 900 };
    const change = {
      settingKey: key,
      actorId,
      previousValue,
      value: wireValues[key],
      changedAt,
      reason,
    };
    const rows = Array.from({ length: 100 }, (_, index) => ({
      ...change,
      version: 110 - index,
    }));
    const args = {
      path: configurationHistory,
      params: {
        settingKey: key,
        category: "accounts",
        actorId,
        from: "2026-12-29T13:30:00+05:30",
      },
    };
    expect(parse(args, rows)).toHaveLength(100);
    expect(
      parse({ ...args, params: { ...args.params, beforeVersion: 11 } }, []),
    ).toEqual([]);
    expect(
      parse({ ...args, params: { ...args.params, beforeVersion: 11 } }, [
        { ...change, version: 10 },
      ])[0].previousValue,
    ).toEqual({ savings: null, current: "900.00" });
    for (const reply of [
      [rows[0], rows[0]],
      [rows[1], rows[0]],
      [...rows, { ...change, version: 10 }],
      [{ ...rows[0], actorId: null }],
    ])
      expect(parse(args, reply)).toBeNull();
    expect(
      parse({ path: configurationHistory }, [
        { ...change, version: 1, actorId: null, previousValue: null },
      ])[0],
    ).toMatchObject({ actorId: null, previousValue: null });
    expect(
      parse({ ...args, params: { settingKey: key, category: "loans" } }, []),
    ).toEqual([]);
  });
});

describe("reviewed Admin writes and recovery", () => {
  const review = async (handle, path, value) => {
    const { data: basis } = await handle.read({ path });
    return handle.review(
      "configUpdate",
      { value, expectedVersion: basis.version, reason },
      basis,
    );
  };
  const wireSetting = (path) => path.split("/").at(-1);

  it("requires a new review when another policy advances the global version", async () => {
    let version = 12;
    const env = await sessionFixture((call) =>
      envelope(policyView(wireSetting(call.url), { version })),
    );
    const handle = env.open(initial);
    expect(await handle.read({ path: otp })).toHaveProperty(
      "error.status",
      403,
    );
    expect(await review(handle, initial, 47)).toHaveProperty(
      "error.code",
      "ADMIN_NO_CHANGE",
    );
    const { data: ref } = await review(handle, initial, 48);
    version++;
    expect(await handle.submit(ref)).toHaveProperty(
      "error.code",
      "ADMIN_REVIEW_CHANGED",
    );
    expect(env.writes()).toHaveLength(0);
    expect(handle.getSnapshot()).toEqual([]);
    expect(await review(handle, initial, 48)).toHaveProperty("data");
  });

  it("locks other settings through navigation, ignores duplicate confirm and recovers with the original key past the old version", async () => {
    let version = 12;
    const sent = deferred();
    const response = deferred();
    let count = 0;
    const env = await sessionFixture((call) => {
      if (call.method === "get")
        return envelope(policyView(wireSetting(call.url), { version }));
      if (++count === 1) {
        sent.resolve();
        return response.promise;
      }
      return envelope(patchReceipt("initialTrustScore", 48, 13));
    });
    let handle = env.open(initial);
    const { data: ref } = await review(handle, initial, 48);
    const submitting = handle.submit(ref);
    await sent.promise;
    expect(await handle.submit(ref)).toHaveProperty("error.code", "CANCELLED");
    const other = env.open(otp);
    version = 18;
    expect(other.configurationLock()).toBe(initial);
    expect(
      await review(other, otp, {
        ...wireValues.customerOtpPolicy,
        maxAttempts: 4,
      }),
    ).toHaveProperty("error.code", "ADMIN_ACTION_OPEN");
    response.resolve(envelope({ invalid: true }));
    await submitting;
    handle = env.open(initial);
    expect(handle.recoverable(ref)).toBe(true);
    const receipt = await handle.submit(ref, true);
    expect(receipt.data).toMatchObject({ version: 13, value: 48 });
    expect((await handle.read({ path: initial })).data.version).toBe(18);
    const writes = env.writes();
    expect(writes).toHaveLength(2);
    expect(writes[0].data).toBe(writes[1].data);
    expect(writes[0].headers.get("Idempotency-Key")).toBe(
      writes[1].headers.get("Idempotency-Key"),
    );
  });

  it("keeps a lost legacy card change locked without a key or recovery replay", async () => {
    const env = await sessionFixture((call) =>
      call.method === "get"
        ? envelope(policyView(wireSetting(call.url)))
        : Promise.reject(new Error("interrupted")),
    );
    const handle = env.open(debit);
    const basis = (await handle.read({ path: debit })).data;
    const { data: ref } = await review(handle, debit, {
      ...basis.value,
      pinLength: 8,
    });
    expect(await handle.submit(ref)).toHaveProperty("error.code", "NETWORK");
    expect(handle.recoverable(ref)).toBe(false);
    expect(await handle.submit(ref, true)).toHaveProperty(
      "error.code",
      "CANCELLED",
    );
    expect(env.writes()[0].headers.has("Idempotency-Key")).toBe(false);
    expect(await handle.reconcile(ref)).toHaveProperty(
      "data.value.pinLength",
      4,
    );
    expect(env.open(initial).configurationLock()).toBe(debit);
  });

  it("releases the first validated stale response but preserves the same error after an ambiguous dispatch", async () => {
    let status = "rejected";
    const env = await sessionFixture((call) => {
      if (call.method === "get")
        return envelope(policyView("initialTrustScore"));
      return status === "mismatch"
        ? envelope(patchReceipt("initialTrustScore", 49, 13))
        : envelope({ code: "CONFIGURATION_VERSION_CONFLICT" }, 409);
    });
    const handle = env.open(initial);
    const first = await review(handle, initial, 48);
    expect(await handle.submit(first.data)).toHaveProperty(
      "error.code",
      "CONFIGURATION_VERSION_CONFLICT",
    );
    expect(handle.getSnapshot()).toEqual([]);
    status = "mismatch";
    const second = await review(handle, initial, 48);
    expect(await handle.submit(second.data)).toHaveProperty(
      "error.code",
      "INVALID_RESPONSE",
    );
    status = "rejected";
    expect(await handle.submit(second.data, true)).toHaveProperty(
      "error.code",
      "CONFIGURATION_VERSION_CONFLICT",
    );
    expect(handle.getSnapshot()[0]).toMatchObject({ status: "unconfirmed" });
  });

  it("keeps the journal across recoverable renewal and expires replay while retaining the lock", async () => {
    let wall = Date.now();
    const env = await sessionFixture(
      (call) =>
        call.method === "patch"
          ? envelope({ code: "INTERNAL_ERROR" }, 500)
          : envelope(policyView(wireSetting(call.url))),
      {
        now: () => wall,
        refresh: (turn, response) =>
          turn === 2
            ? envelope({ code: "RATE_LIMIT_EXCEEDED" }, 429)
            : envelope(response(turn)),
      },
    );
    let handle = env.open(initial);
    const { data: ref } = await review(handle, initial, 48);
    await handle.submit(ref);
    wall += 300001;
    await handle.read({ path: initial });
    expect(env.store.getState().auth).toMatchObject({
      status: "unavailable",
      recoverable: true,
    });
    await env.session.retry();
    handle = env.open(initial);
    expect(handle.recoverable(ref)).toBe(true);
    wall += 86400000;
    expect(handle.recoverable(ref)).toBe(false);
    expect(env.open(otp).configurationLock()).toBe(initial);
    await env.session.signOut();
    await env.signIn(admin);
    expect(env.open(initial).getSnapshot()).toEqual([]);
  });

  it("rejects forged permits, aliases, Customer and Manager access", async () => {
    for (const route of [
      initial,
      newProduct,
      loan,
      auditHome,
      auditDetail(auditId),
      auditExportPage,
      job,
    ]) {
      expect(safeReturnPath(route, "ADMIN")).toBe(route);
      expect(safeReturnPath(route, "MANAGER")).toBeNull();
      expect(safeReturnPath(route, "CUSTOMER")).toBeNull();
      expect(safeReturnPath(route + "%2f", "ADMIN")).toBeNull();
    }
    for (const role of [customer, manager, admin]) {
      const env = await sessionFixture(() => envelope({}), { actor: role });
      if (role !== admin) expect(env.open(job)).toBeNull();
      await expect(
        env.request(
          { path: job + "/download", responseMedia: "audit-csv" },
          "synthetic-admin-1",
          role.role,
        ),
      ).rejects.toThrow();
    }
    expect(
      adminRequest({ path: job + "/download", responseMedia: "CSV" }),
    ).toBeNull();
    expect(
      adminRequest({ path: job + "%2fdownload", responseMedia: "audit-csv" }),
    ).toBeNull();
    expect(
      adminRequest({
        path: job + "/download",
        responseMedia: "audit-csv",
        params: {},
      }),
    ).toBeNull();
  });
});

describe("loan product receipts and concurrency", () => {
  const terms = {
    ...termValues,
    minimumAmount: "2000.01",
    maximumAmount: "150000.00",
    annualInterestRate: "7.1234",
    processingFeeRate: "0.0000",
    earlyClosureFeeRate: "0.0000",
    overdueFee: "0.00",
  };
  const creation = {
    ...terms,
    code: productRecord.code,
    name: productRecord.name,
    description: "",
    active: false,
  };
  it("preserves bank order and validates pagination, unique codes, exact terms and canonical Location", () => {
    expect(
      parse(
        { path: productHome, params: { page: 1, pageSize: 1, active: false } },
        { content: [productRecord], page: 1, pageSize: 1, hasNext: true },
      ),
    ).toMatchObject({ hasNext: true });
    expect(
      parse(
        { path: productHome, params: { active: true } },
        { content: [productRecord], page: 0, pageSize: 20, hasNext: false },
      ),
    ).toBeNull();
    expect(
      parse(
        { path: productHome },
        {
          content: [productRecord, productRecord],
          page: 0,
          pageSize: 20,
          hasNext: false,
        },
      ),
    ).toBeNull();
    const alternative = {
      ...productRecord,
      productId: exportId,
      code: "SIM_EDU",
    };
    const ordered = [alternative, productRecord];
    expect(
      parse(
        { path: productHome },
        {
          content: ordered,
          page: 0,
          pageSize: 20,
          hasNext: false,
        },
      ).content.map(({ code }) => code),
    ).toEqual(ordered.map(({ code }) => code));
    expect(
      parse(
        { path: productHome },
        {
          content: [
            { ...alternative, code: productRecord.code },
            productRecord,
          ],
          page: 0,
          pageSize: 20,
          hasNext: false,
        },
      ),
    ).toBeNull();

    expect(
      parse(
        { path: loan },
        {
          ...productRecord,
          terms: { ...termValues, annualInterestRate: 60.0001 },
        },
      ),
    ).toBeNull();
    expect(
      adminIntent(loan, "productUpdate", {
        active: true,
        code: "REWRITE",
        expectedVersion: 1,
      }),
    ).toBeNull();
    const args = {
      path: productHome,
      method: "POST",
      headers: { "Idempotency-Key": actorId },
      body: creation,
    };
    expect(
      parse(args, productRecord, {}, { location: prefix + loan }),
    ).toMatchObject({ version: 1 });
    expect(
      parse(args, productRecord, {}, { location: "https://example.com" }),
    ).toBeNull();
    expect(parse(args, { ...productRecord, version: 2 }, {})).toBeNull();
    for (const patch of [
      { minimumAmount: "100.001" },
      { minimumAmount: "0.99" },
      { maximumAmount: "10000000.01" },
      { maximumTenureMonths: 1 },
      { minimumAge: 17 },
      { maximumAge: 101 },
      { minimumTrustScore: 0 },
      { annualInterestRate: "60.0001" },
      { processingFeeRate: "10.0001" },
      { overdueFee: "10000.01" },
    ])
      expect(
        productEdit.safeParse({
          ...terms,
          name: creation.name,
          description: "",
          active: false,
          ...patch,
        }).success,
      ).toBe(false);
    expect(productCreate.safeParse(creation).success).toBe(true);
  });

  it("recovers changed-only product edits with a historical receipt after the current product advances", async () => {
    let current = productRecord;
    let count = 0;
    const historical = { ...productRecord, active: true, version: 2 };
    const env = await sessionFixture((call) =>
      call.method === "get"
        ? envelope(current)
        : ++count === 1
          ? Promise.reject(new Error("lost"))
          : envelope(historical),
    );
    let handle = env.open(loan);
    const basis = (await handle.read({ path: loan })).data;
    const { data: ref } = await handle.review(
      "productUpdate",
      { active: true, expectedVersion: 1 },
      basis,
    );
    expect(await handle.submit(ref)).toHaveProperty("error.code", "NETWORK");
    current = { ...historical, name: "Changed later", version: 3 };
    handle = env.open(loan);
    expect(
      await handle.review(
        "productUpdate",
        { active: false, expectedVersion: 3 },
        (await handle.read({ path: loan })).data,
      ),
    ).toHaveProperty("error.code", "ADMIN_ACTION_OPEN");
    expect(await handle.submit(ref, true)).toHaveProperty("data.version", 2);
    const writes = env.writes();
    expect(writes.map(({ data }) => data)).toEqual([
      '{"active":true,"expectedVersion":1}',
      '{"active":true,"expectedVersion":1}',
    ]);
    expect(writes[0].headers.get("Idempotency-Key")).toBe(
      writes[1].headers.get("Idempotency-Key"),
    );
  });

  it("locks an unconfirmed create by permanent code and uses a fresh key after a definite duplicate", async () => {
    let count = 0;
    const env = await sessionFixture(() => {
      if (++count === 1)
        return envelope({ code: "LOAN_PRODUCT_CODE_EXISTS" }, 409);
      if (count === 2) return envelope({ ...productRecord, version: 2 }, 201);
      return envelope(productRecord, 201, { location: prefix + loan });
    });
    let handle = env.open(newProduct);
    const first = await handle.review("productCreate", creation);
    expect(await handle.submit(first.data)).toHaveProperty(
      "error.code",
      "LOAN_PRODUCT_CODE_EXISTS",
    );
    const second = await handle.review("productCreate", creation);
    expect(await handle.submit(second.data)).toHaveProperty(
      "error.code",
      "INVALID_RESPONSE",
    );
    handle = env.open(newProduct);
    expect(await handle.review("productCreate", creation)).toHaveProperty(
      "error.code",
      "ADMIN_ACTION_OPEN",
    );
    expect(await handle.submit(second.data, true)).toHaveProperty(
      "data.productId",
      productId,
    );
    expect(env.writes()[0].headers.get("Idempotency-Key")).not.toBe(
      env.writes()[1].headers.get("Idempotency-Key"),
    );
    expect(env.writes()[1].headers.get("Idempotency-Key")).toBe(
      env.writes()[2].headers.get("Idempotency-Key"),
    );
  });
});

describe("audit read and export boundaries", () => {
  const filters = {
    page: 0,
    pageSize: 1,
    sort: "DESC",
    role: "SYSTEM",
    branchId: historicalBranch,
    entityId: "Case-sensitive:1",
    from: "2026-12-29T13:30:00.123455999+05:30",
    to: "2026-12-29T08:00:00.123456001Z",
  };
  const events = {
    items: [auditEvent],
    page: 0,
    pageSize: 1,
    totalElements: 1,
    totalPages: 1,
  };

  it("checks exact combined filters, opaque references, system nulls, ties and sanitized reasons", () => {
    expect(parse({ path: auditHome, params: filters }, events)).toEqual(events);
    expect(instantNanos(filters.to) - instantNanos(filters.from)).toBe(2n);
    for (const patch of [
      { entityId: "case-sensitive:1" },
      { actorId },
      { branchId: null },
      { extra: "private" },
    ])
      expect(
        parse(
          { path: auditHome, params: filters },
          { ...events, items: [{ ...auditEvent, ...patch }] },
        ),
      ).toBeNull();
    for (const bad of [
      { role: "SYSTEM", actorId },
      { action: "bad\0text" },
      { to: "2026-12-29T12:00:00+18:01" },
      { to: "0000-01-01T00:00:00Z" },
      { to: "2026-02-29T00:00:00Z" },
      { to: "2026-12-29T12:00" },
      { page: 1001 },
    ])
      expect(auditSearch.safeParse(bad).success).toBe(false);
    const tie = { ...auditEvent, auditLogId: exportId };
    const args = {
      path: auditHome,
      params: { page: 0, pageSize: 2, sort: "DESC" },
    };
    const pair = { page: 0, pageSize: 2, totalElements: 2, totalPages: 1 };
    expect(parse(args, { ...pair, items: [tie, auditEvent] })).toMatchObject(
      pair,
    );
    expect(parse(args, { ...pair, items: [auditEvent, tie] })).toBeNull();
    expect(parse(args, { ...pair, items: [tie, tie] })).toBeNull();
    const detail = { path: auditDetail(auditId) };
    expect(
      parse(detail, {
        event: auditEvent,
        oldState: { status: "ACTIVE" },
        newState: { status: "CLOSED" },
      }),
    ).toBeTruthy();
    expect(
      parse(detail, {
        event: auditEvent,
        oldState: { status: "ACTIVE", secret: "private" },
      }),
    ).toBeNull();
    expect(
      parse(detail, { event: auditEvent, reason: "MANUAL_REVIEW_REQUIRED" }),
    ).toBeNull();
    expect(
      parse(detail, { event: auditEvent, reason: "Private text" }),
    ).toBeNull();
    expect(
      parse(detail, {
        event: {
          ...auditEvent,
          entityType: "BRANCH_DECOMMISSION",
          action: "BRANCH_DECOMMISSION_FAILED",
        },
        reason: "MANUAL_REVIEW_REQUIRED",
      }),
    ).toBeTruthy();
  });

  it("validates exact export range, state, ownership projection and the fixed Location", () => {
    expect(auditExport.safeParse(exportFilters).success).toBe(true);
    for (const body of [
      { ...exportFilters, page: 0 },
      { ...exportFilters, to: undefined },
      { ...exportFilters, format: "PDF" },
      { ...exportFilters, from: "2026-11-29T12:59:59.999999999+05:30" },
      { ...exportFilters, actorId: null },
    ])
      expect(auditExport.safeParse(body).success).toBe(false);
    expect(
      auditExport.safeParse({
        ...exportFilters,
        from: "2026-11-29T13:00:00+05:30",
      }).success,
    ).toBe(true);
    const args = {
      path: auditExportPage,
      method: "POST",
      body: exportFilters,
      headers: { "Idempotency-Key": actorId },
    };
    for (const status of ["PENDING", "READY", "FAILED", "EXPIRED"])
      expect(
        parse(args, accept(status), {}, { location: prefix + job }),
      ).toEqual(accept(status));
    expect(
      parse(args, { ...accept("READY"), statusPath: "https://example.com" }),
    ).toBeNull();
    expect(
      parse(
        args,
        accept("READY"),
        {},
        { location: prefix + auditExportStatus(auditId) },
      ),
    ).toBeNull();
    const status = { path: job };
    for (const code of ["RETRIES_EXHAUSTED", "CSV_LIMIT_EXCEEDED"])
      expect(
        parse(status, { ...ready(), status: "FAILED", failureCode: code }),
      ).toBeTruthy();
    expect(parse(status, { ...ready(null), status: "EXPIRED" })).toMatchObject({
      expiresAt: null,
    });
    expect(parse(status, ready(null))).toBeNull();
    expect(parse(status, { ...ready(), failureCode: "private" })).toBeNull();
    expect(parse(status, { ...ready(), exportId: auditId })).toBeNull();
  });

  it("accepts header-only and original escaped CSV bytes, and rejects invalid media, size, header and formula cells", async () => {
    const response = (body, headers = csvHeaders) => ({
      status: 200,
      headers,
      data: new Blob([body]),
    });
    for (const text of [csvBody, auditCsvHeader]) {
      const result = await readAuditCsv(response(text));
      expect(await result.data.text()).toBe(text);
    }
    for (const invalid of [
      response("<html>"),
      response(auditCsvHeader + "<script>"),
      response(csvBody.replace("'=1", "=1")),
      response(csvBody, { ...csvHeaders, "cache-control": "public" }),
      response(csvBody, { ...csvHeaders, "x-content-type-options": "" }),
      response(csvBody, {
        ...csvHeaders,
        "content-disposition": 'attachment; filename="other.csv"',
      }),
      response(csvBody, { ...csvHeaders, "content-type": "text/html" }),
      response(csvBody, { ...csvHeaders, "content-length": "1" }),
      response(new Uint8Array([0xff])),
      response("x".repeat(5 * 1024 * 1024 + 1)),
    ])
      expect(await readAuditCsv(invalid)).toHaveProperty(
        "error.code",
        "INVALID_RESPONSE",
      );
  });

  it("replays a lost export acceptance with the exact filters and key, accepts current expiry, and disallows automatic downloads", async () => {
    let count = 0;
    const env = await sessionFixture((call) => {
      if (call.method === "post")
        return ++count === 1
          ? Promise.reject(new Error("lost"))
          : envelope(accept("EXPIRED"), 202, { location: prefix + job });
      return envelope({ ...ready(null), status: "EXPIRED" });
    });
    let handle = env.open(auditExportPage);
    const { data: ref } = await handle.review("auditExport", exportFilters);
    expect(await handle.submit(ref)).toHaveProperty("error.code", "NETWORK");
    handle = env.open(auditExportPage);
    expect(await handle.review("auditExport", exportFilters)).toHaveProperty(
      "error.code",
      "ADMIN_ACTION_OPEN",
    );
    expect(await handle.submit(ref, true)).toHaveProperty(
      "data.status",
      "EXPIRED",
    );
    const writes = env.writes();
    expect(writes[0].data).toBe(writes[1].data);
    expect(writes[0].headers.get("Idempotency-Key")).toBe(
      writes[1].headers.get("Idempotency-Key"),
    );
    handle = env.open(job);
    expect(await handle.read({ path: job })).toHaveProperty(
      "data.expiresAt",
      null,
    );
    expect(await handle.download()).toHaveProperty("error.code", "CANCELLED");
    expect(
      env.adapter.mock.calls.some(([call]) => call.url.endsWith("/download")),
    ).toBe(false);
  });

  it.each([409, 410, 422, 404])(
    "handles protected CSV HTTP %s using sanitized JSON and saves no bytes",
    async (status) => {
      const code = {
        409: "AUDIT_EXPORT_NOT_READY",
        410: "AUDIT_EXPORT_EXPIRED",
        422: "AUDIT_EXPORT_CSV_LIMIT",
        404: "AUDIT_EXPORT_NOT_FOUND",
      }[status];
      const env = await sessionFixture(
        (call) => {
          if (call.url.endsWith("/download"))
            return {
              status,
              headers,
              data: new Blob([JSON.stringify({ code, message: "private" })]),
            };
          return envelope(ready(), 200, { date: new Date(date).toUTCString() });
        },
        { now: () => Date.parse(date) },
      );
      const handle = env.open(job);
      expect(await handle.read({ path: job })).toHaveProperty(
        "data.status",
        "READY",
      );
      expect(await handle.download()).toHaveProperty("error.code", code);
      expect(await handle.download()).not.toHaveProperty("data");
    },
  );

  it("prevents late delivery after leaving the route and prevents using a consumed permit", async () => {
    const sent = deferred();
    const response = deferred();
    const env = await sessionFixture(
      (call) => {
        if (call.url.endsWith("/download")) {
          sent.resolve(call);
          return response.promise;
        }
        return envelope(ready(), 200, { date: new Date(date).toUTCString() });
      },
      {
        now: () => Date.parse(date),
        intercept: async (transport, input, ...rest) => {
          const result = await transport(input, ...rest);
          if (input.responseMedia === "audit-csv")
            await expect(transport(input, ...rest)).rejects.toThrow();
          return result;
        },
      },
    );
    const handle = env.open(job);
    await handle.read({ path: job });
    const result = handle.download();
    expect(await sent.promise).toMatchObject({
      responseType: "blob",
      maxContentLength: 5 * 1024 * 1024,
      fetchOptions: { redirect: "error" },
    });
    env.open(auditHome);
    response.resolve({
      status: 200,
      headers: csvHeaders,
      data: new Blob([csvBody]),
    });
    expect(await result).toHaveProperty("error.code", "CANCELLED");
    expect(
      env.adapter.mock.calls.filter(([call]) => call.url.endsWith("/download")),
    ).toHaveLength(1);
  });
});
