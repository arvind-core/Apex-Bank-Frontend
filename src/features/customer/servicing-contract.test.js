import { describe, expect, it, vi } from "vitest";
import { createTransport } from "@/shared/http/client";
import { isLoanRead } from "@/shared/http/loan-paths";
import { servicingReadPath } from "@/shared/http/servicing-paths";
import { safeReturnPath } from "@/app/paths";
import { loanId } from "../../../tests/loan-data";
import { accountId } from "../../../tests/customer-data";
import {
  issued,
  installment,
  dayDue,
  payment,
  servicingPage,
  servicingRoot,
  servicingRoute,
} from "../../../tests/servicing-data";
import {
  parseServicingDetail,
  parseServicingPage,
  quoteMatches,
  parseServicingReceipt,
} from "./servicing-contract";
import { repaymentPlan } from "./servicing-plan";

const method = "GET";
const transportFor = (body, status = 200) =>
  createTransport({
    request: vi.fn(async () => ({
      status,
      data: body,
      headers: {
        "content-type": "application/json",
        "cache-control": "no-store",
      },
    })),
  });
async function read(path, data) {
  const body = typeof data === "string" ? data : JSON.stringify(data);
  return transportFor(body)({ path, method }, "synthetic-bearer", "CUSTOMER");
}
const detail = (data) => parseServicingDetail("detail", data, { id: loanId });

describe("issued loan contracts through the exact wire decoder", () => {
  it("preserves scientific JSON and four-decimal rates with exact money", async () => {
    const raw = JSON.stringify(issued())
      .replace('"overdueFee":10', '"overdueFee":1E+1')
      .replace('"processingFee":12', '"processingFee":1.20e+1')
      .replace('"annualInterestRate":0', '"annualInterestRate":1.2345')
      .replace('"amount":100', '"amount":100.00');
    const { data } = await read(servicingRoot, raw);
    expect(detail(data)?.loan).toMatchObject({
      overdueFee: "10",
      annualInterestRate: "1.2345",
      processingFee: "12",
      nextEmi: { amount: "100" },
    });
    const closed = await read(servicingRoot, issued(dayDue, 3, true));
    expect(detail(closed.data)?.summary).toMatchObject({
      installmentsPaid: 3,
      installmentsRemaining: 0,
    });
  });

  it.each(['"10"', "10.001", "1e1000000", "true", "-0", "100000000000000000"])(
    "rejects invalid amount token %s",
    async (value) => {
      const raw = JSON.stringify(issued()).replace(
        '"overdueFee":10',
        '"overdueFee":' + value,
      );
      expect((await read(servicingRoot, raw)).error?.status).toBe(
        "INVALID_RESPONSE",
      );
    },
  );
  it.each([
    ['"productVersion":1', '"productVersion":9007199254740992'],
    ['"installmentsPaid":0', '"installmentsPaid":0.5'],
    ['"status":"ACTIVE"', '"status":123'],
    ['"totalPaid":0', '"totalPaid":0,"extra":17'],
    ['"totalPaid":0', '"totalPaid":null'],
  ])("rejects unknown or malformed numeric fields", async (before, after) => {
    const raw = JSON.stringify(issued()).replace(before, after);
    expect((await read(servicingRoot, raw)).error?.status).toBe(
      "INVALID_RESPONSE",
    );
  });
  it("rejects mismatched frozen terms and summary amounts independently", async () => {
    const { data } = await read(servicingRoot, issued());
    expect(
      detail({ ...data, loan: { ...data.loan, processingFee: "12.01" } }),
    ).toBeNull();
    expect(
      detail({ ...data, loan: { ...data.loan, loanId: accountId(100) } }),
    ).toBeNull();
    expect(
      detail({
        ...data,
        summary: { ...data.summary, outstandingAmount: "1212" },
      }),
    ).toBeNull();
    const quote = { loanId, servicingVersion: 0, ...data.summary.earlyClosure };
    expect(quoteMatches(detail(data), quote)).toBe(true);
    expect(quoteMatches(detail(data), { ...quote, closureFee: "0" })).toBe(
      false,
    );
  });
  it("preserves equal-time history order and validates attempted amounts and allocations", async () => {
    const second = payment({
      paymentReference: "FT-" + accountId(999),
      status: "FAILED",
      failureReason: "INSUFFICIENT_FUNDS",
      installments: [],
    });
    const path = servicingReadPath("payments", loanId);
    const { data } = await read(path, servicingPage([payment(), second]));
    const filters = { page: 0, pageSize: 20, fromDate: dayDue, toDate: dayDue };
    expect(parseServicingPage("payments", data, filters)?.content).toEqual(
      data.content,
    );
    expect(
      parseServicingPage(
        "payments",
        { ...data, content: [data.content[0], data.content[0]] },
        filters,
      ),
    ).toBeNull();
    expect(
      parseServicingPage(
        "payments",
        {
          ...data,
          content: [
            { ...data.content[1], installments: [installment(1).emiId] },
          ],
        },
        filters,
      ),
    ).toBeNull();
    expect(
      parseServicingPage("payments", { ...data, pageSize: 19 }, filters),
    ).toBeNull();
  });
  it("uses stored due dates, assessed charges and exact principal for the selected repayment", async () => {
    const asOf = "2024-03-01";
    const { data } = await read(servicingRoot, issued(asOf));
    const first = installment(1, asOf);
    const path = servicingReadPath("emi", loanId, first.emiId);
    const row = parseServicingDetail("emi", (await read(path, first)).data, {
      emiId: first.emiId,
    });
    expect(repaymentPlan(data.loan, [row], asOf, "DUE", 1)).toEqual({
      principal: "100",
      interest: "0",
      charges: "10",
      total: "110",
      remaining: "1100",
    });
    expect(repaymentPlan(data.loan, [row], asOf, "ADVANCE", 1)).toBeNull();
    expect(
      repaymentPlan(
        data.loan,
        [{ ...row, emiId: installment(2).emiId }],
        asOf,
        "DUE",
        1,
      ),
    ).toBeNull();
  });
  it("rejects receipt amount, status, timestamp and settlement mismatches", async () => {
    const model = issued();
    const price = {
      ...model.summary.earlyClosure,
      loanId,
      servicingVersion: 0,
    };
    const path = servicingRoot + "/early-closure";
    const raw = {
      status: "SUCCESS",
      loanId,
      paymentReference: payment().paymentReference,
      totalPaid: price.amount,
      closedAt: dayDue + "T08:02:00Z",
      settlement: price,
    };
    const request = {
      method: "POST",
      path,
      headers: { "Idempotency-Key": accountId(799) },
      body: {
        sourceAccountId: accountId(2),
        asOf: dayDue,
        servicingVersion: 0,
        verificationChallengeId: accountId(421),
      },
    };
    const response = await transportFor(JSON.stringify(raw))(
      request,
      "synthetic",
      "CUSTOMER",
    );
    const intent = {
      operation: "closure",
      id: loanId,
      total: "1212",
      price: response.data.settlement,
    };
    expect(
      parseServicingReceipt(
        response,
        intent,
        Date.parse(dayDue + "T08:00:00Z"),
      ),
    ).not.toBeNull();
    for (const change of [
      { totalPaid: "1212.01" },
      { status: "FAILED" },
      { closedAt: "2024-03-01T08:02:00Z" },
      { settlement: { ...intent.price, servicingVersion: 1 } },
    ]) {
      expect(
        parseServicingReceipt(
          { ...response, data: { ...response.data, ...change } },
          intent,
          0,
        ),
      ).toBeNull();
    }
  });
  it("limits filters, target paths and customer-only return navigation", async () => {
    const good = {
      path: "/loans",
      params: {
        page: 10000,
        pageSize: 100,
        fromDate: "0001-01-01",
        toDate: "9999-12-31",
      },
    };
    expect(isLoanRead(good)).toBe(true);
    for (const extra of [
      { page: 10001 },
      { pageSize: 0 },
      { sort: "desc" },
      { fromDate: "2024-02-30" },
    ])
      expect(
        isLoanRead({ ...good, params: { ...good.params, ...extra } }),
      ).toBe(false);
    for (const suffix of [
      "",
      "/emis",
      "/payments",
      "/emis/" + installment(1).emiId,
    ]) {
      expect(safeReturnPath(servicingRoute + suffix, "CUSTOMER")).toBe(
        servicingRoute + suffix,
      );
      expect(safeReturnPath(servicingRoute + suffix, "MANAGER")).toBeNull();
    }
    for (const suffix of [
      "/emis%2f" + installment(1).emiId,
      "/payments/x",
      "/emis?other=1",
      "/emis#top",
    ])
      expect(safeReturnPath(servicingRoute + suffix, "CUSTOMER")).toBeNull();
    await expect(
      transportFor("{}")({ path: servicingRoot }, "synthetic", "MANAGER"),
    ).rejects.toThrow();
  });
});
