import { describe, expect, it } from "vitest";
import { formatInr } from "@/shared/format";
import { createTransport } from "@/shared/http/client";
import { safeReturnPath } from "@/app/paths";
import {
  accountDetail,
  accountId,
  accountPage,
  accountRow,
  emptyDashboard,
  fullDashboard,
  snapshotTime,
} from "../../../tests/customer-data";
import {
  parseAccountDetails,
  parseAccounts,
  parseDashboard,
} from "./contracts";

function dashboardResponse(body) {
  const transport = createTransport({
    request: async () => ({
      status: 200,
      data: body,
      headers: { "content-type": "application/json" },
    }),
  });
  return transport({ path: "/customers/me/dashboard" }, "synthetic");
}

describe("customer response adapters", () => {
  it("keeps exact raw wire amounts parsed by the real transport", async () => {
    const body = JSON.stringify(emptyDashboard()).replace(
      '"combinedActiveBalance":0',
      '"combinedActiveBalance":12345678901234567.89',
    );
    const result = await dashboardResponse(body);
    expect(formatInr(parseDashboard(result.data).combinedActiveBalance)).toBe(
      "₹12,34,56,78,90,12,34,567.89",
    );
  });

  it("treats null, omitted and zero as distinct", async () => {
    const { savings, current, creditCards, activeLoans } = parseDashboard(
      (await dashboardResponse(JSON.stringify(fullDashboard()))).data,
    );
    expect(savings).toMatchObject({ primary: true, balance: null });
    expect(current).toMatchObject({ primary: false, balance: 0 });
    expect(creditCards[1].nextUnpaidBill).toBeNull();
    expect(activeLoans[0].nextInstallment).toBeNull();
    expect(parseDashboard(emptyDashboard({ savings: undefined }))).toBeNull();
    expect(parseDashboard(emptyDashboard({ recentActivity: null }))).toBeNull();
  });

  it.each(["1.001", "12e1", "masked", null, 0.01, Number.MAX_SAFE_INTEGER + 1])(
    "rejects a malformed or lossy amount %s",
    (combinedActiveBalance) =>
      expect(
        parseDashboard(emptyDashboard({ combinedActiveBalance })),
      ).toBeNull(),
  );

  it("validates lifecycle data and masks a number before it can be cached", () => {
    const wire = accountDetail(1, { status: "CLOSED", closedAt: snapshotTime });
    const account = parseAccountDetails(wire, accountId(1));
    expect(account).toMatchObject({
      primary: true,
      maskedAccountNumber: "****0001",
      closedAt: snapshotTime,
      balance: 0,
    });
    expect(account).not.toHaveProperty("accountNumber");
    expect(account).not.toHaveProperty("suspendedUntil");
    expect(parseAccountDetails(wire, accountId(2))).toBeNull();
    for (const fields of [
      { status: "PENDING" },
      { accountNumber: "1234" },
      { accountNumber: "751204310001\n" },
      { closedAt: null },
      { createdAt: undefined },
      { isPrimaryForDefaultPhoneUpi: undefined, primary: true },
    ])
      expect(
        parseAccountDetails({ ...wire, ...fields }, accountId(1)),
      ).toBeNull();
  });

  it("validates requested page metadata and empty pages", () => {
    expect(parseAccounts(accountPage([]), 0, {})).toMatchObject({
      page: 0,
      totalPages: 0,
    });
    expect(parseAccounts(accountPage([], 1, 1), 1, {})).toMatchObject({
      page: 1,
      totalPages: 1,
    });
    const payload = accountPage([accountRow(1)]);
    expect(parseAccounts(payload, 1, {})).toBeNull();
    expect(parseAccounts(payload, 0, { status: "CLOSED" })).toBeNull();
    expect(parseAccounts({ ...payload, totalPages: 0 }, 0, {})).toBeNull();
    expect(parseAccounts({ ...payload, pageSize: 10 }, 0, {})).toBeNull();
  });

  it("only remembers exact account routes and canonical UUIDs for customers", () => {
    const root = "/customer/accounts";
    const detail = root + "/" + accountId(1);
    expect(safeReturnPath(root, "CUSTOMER")).toBe(root);
    expect(
      safeReturnPath(
        detail.toUpperCase().replace("/CUSTOMER/ACCOUNTS", root),
        "CUSTOMER",
      ),
    ).not.toBeNull();
    expect(safeReturnPath(detail, "ADMIN")).toBeNull();
    for (const path of [
      root + "/",
      detail + "/",
      detail + "/extra",
      detail + "?private=1",
      detail + "#balance",
      root + "/%2F" + accountId(1),
      root + "//" + accountId(1),
      root + "/bad-id",
      "https://example.test" + detail,
      "//example.test" + detail,
      root + "\\" + accountId(1),
    ])
      expect(safeReturnPath(path, "CUSTOMER")).toBeNull();
  });
});
