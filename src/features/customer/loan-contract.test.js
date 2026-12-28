import { describe, it, expect, vi } from "vitest";
import axios from "axios";
import { createTransport } from "@/shared/http/client";
import {
  isLoanRead,
  loanWriteSpec,
  loanCommandPath,
} from "@/shared/http/loan-paths";
import {
  parsePreview,
  parseProduct,
  parseLoanPage,
  parseApplication,
  loanFilters,
} from "./loan-contract";
import {
  productId,
  applicationId,
  offerId,
  loanId,
  challengeId,
  branchId,
  createdAt,
  terms,
  product,
  preview,
  pending,
  offer,
  answered,
  page,
  mandate,
} from "../../../tests/loan-data";
import { accountId } from "../../../tests/customer-data";
const headers = {
  "cache-control": "no-store",
  "content-type": "application/json",
};
const path = "/loan-products/" + productId;
const detail = "/loan-applications/" + applicationId;
async function decode(value, url = path, options = {}) {
  const request = createTransport(
    axios.create({
      adapter: async () => ({
        headers,
        status: 200,
        data: typeof value === "string" ? value : JSON.stringify(value),
      }),
    }),
  );
  return (await request({ path: url, ...options }, "verified", "CUSTOMER"))
    .data;
}
const checkProduct = async (value) =>
  parseProduct(await decode(value), productId);
const checkApplication = async (value) =>
  parseApplication(await decode(value, detail), applicationId);
const checkPreview = async (v = preview, t = terms) =>
  parsePreview(
    await decode(v, path + "/emi-preview", {
      method: "POST",
      body: { amount: String(v.grossAmount), tenureMonths: v.tenureMonths },
    }),
    await checkProduct({ ...product, terms: t }),
    { amount: String(v.grossAmount), tenureMonths: v.tenureMonths },
  );

describe("Loan response evidence", () => {
  it.each(["10", "10.00", "1E+1", "1.0e+1", "100000e-4"])(
    "preserves %s as an exact rate",
    async (token) => {
      const raw = JSON.stringify(product).replace(
        '"annualInterestRate":0',
        '"annualInterestRate":' + token,
      );
      expect((await checkProduct(raw)).terms.annualInterestRate).toBe("10");
    },
  );
  it.each([
    '"10"',
    "null",
    "true",
    "[]",
    "-0",
    "-1",
    "1e999999",
    "1e-9999",
    "10.00001",
    "60.00000000000000001",
    "1e-5",
    "1" + "0".repeat(130) + "e-130",
  ])("rejects %s", async (token) => {
    expect(
      await checkProduct(
        JSON.stringify(product).replace(
          '"annualInterestRate":0',
          '"annualInterestRate":' + token,
        ),
      ),
    ).toBeNull();
  });
  it("checks bounds, provenance, identifiers and pagination", async () => {
    for (const invalid of [
      { version: 1.1 },
      { version: 9007199254740992 },
      { active: false },
      { productId: loanId },
      { terms: { ...terms, maximumAmount: 0 } },
      {
        terms: { ...terms, minimumTenureMonths: 360, maximumTenureMonths: 359 },
      },
      { terms: { ...terms, minimumAge: 101 } },
      { terms: { ...terms, processingFeeRate: 10.001 } },
      { terms: { ...terms, overdueFee: 10000.01 } },
    ])
      expect(await checkProduct({ ...product, ...invalid })).toBeNull();
    const params = { page: 0, pageSize: 20 };
    for (const bad of [
      { page: 1 },
      { pageSize: 1 },
      { hasNext: true },
      { hasNext: 0 },
      { content: [product, product] },
      { totalPages: 1 },
    ])
      expect(
        parseLoanPage(
          await decode({ ...page([product]), ...bad }, "/loan-products"),
          true,
          params,
        ),
      ).toBeNull();
    expect(
      parseLoanPage(await decode(page([]), "/loan-products"), true, params)
        .content,
    ).toEqual([]);
  });
  it("validates fee rounding, exact amortization, the last installment and leap February", async () => {
    expect(await checkPreview()).toMatchObject({ netProceeds: "1188" });
    const small = {
      ...preview,
      grossAmount: 1.5,
      processingFee: 0.02,
      netProceeds: 1.48,
      tenureMonths: 1,
      regularEmi: 1.5,
      finalEmi: 1.5,
      totalInstallmentsPayable: 1.5,
    };
    expect(await checkPreview(small)).toBeTruthy();
    expect(
      await checkPreview({ ...small, processingFee: 0.01, netProceeds: 1.49 }),
    ).toBeNull();
    expect(
      await checkPreview({
        ...preview,
        grossAmount: 1200.01,
        netProceeds: 1188.01,
        finalEmi: 100.01,
        totalInstallmentsPayable: 1200.01,
      }),
    ).toBeTruthy();
    expect(
      await checkPreview({
        ...preview,
        grossAmount: 36000,
        processingFee: 360,
        netProceeds: 35640,
        tenureMonths: 360,
        totalInstallmentsPayable: 36000,
      }),
    ).toBeTruthy();
    expect(
      await checkPreview(
        {
          ...small,
          annualInterestRate: 12.3456,
          regularEmi: 1.52,
          finalEmi: 1.52,
          totalInterest: 0.02,
          totalInstallmentsPayable: 1.52,
        },
        { ...terms, annualInterestRate: 12.3456 },
      ),
    ).toBeTruthy();
    for (const bad of [
      { firstDueDate: "2024-02-28" },
      { assumedDisbursementDate: "2024-02-30" },
      { netProceeds: 1189 },
      { regularEmi: 99, finalEmi: 111 },
      { totalInterest: 1 },
      { productVersion: 2 },
      { totalInstallmentsPayable: 1212 },
      { annualInterestRate: 1 },
    ])
      expect(await checkPreview({ ...preview, ...bad })).toBeNull();
  });
  it("distinguishes direct, revised, expired and invalid states", async () => {
    for (const valid of [
      pending,
      offer,
      answered("DISBURSED"),
      answered("ACCEPTED_AWAITING_FUNDS", { replacementRequired: true }),
      answered("DECLINED"),
      answered("EXPIRED"),
      { ...offer, status: "EXPIRED" },
      { ...pending, status: "CANCELLED", cancellationAllowed: false },
      {
        ...pending,
        status: "REJECTED",
        cancellationAllowed: false,
        review: {
          decision: "REJECT",
          reason: "Eligibility",
          reviewedAt: createdAt,
        },
      },
      {
        ...pending,
        ...mandate,
        status: "DISBURSED",
        loanId,
        cancellationAllowed: false,
        review: {
          decision: "APPROVE",
          approvedAmount: 1200,
          reviewedAt: createdAt,
        },
      },
    ])
      expect(await checkApplication(valid)).toBeTruthy();
    for (const bad of [
      { ...pending, cancellationAllowed: undefined },
      { ...pending, replacementRequired: undefined },
      { ...offer, proposedEmiAccountId: accountId(9) },
      { ...offer, review: { ...offer.review, approvedAmount: 1200 } },
      { ...offer, review: { ...offer.review, decision: "OTHER" } },
      {
        ...offer,
        review: {
          ...offer.review,
          offerAmounts: { ...offer.review.offerAmounts, netProceeds: 600 },
        },
      },
      answered("DISBURSED", { loanId: null }),
      { ...offer, loanId },
      { ...offer, cancellationAllowed: true },
    ])
      expect(await checkApplication(bad)).toBeNull();
  });
  it("uses exclusive IST dates and the exact allowed parameters", () => {
    expect(loanFilters({ from: "2024-02-29", to: "2024-02-29" })).toEqual({
      createdFrom: "2024-02-28T18:30:00.000Z",
      createdTo: "2024-02-29T18:30:00.000Z",
    });
    for (const bad of [
      { to: "2023-02-29" },
      { from: "2025-01-01", to: "2024-01-01" },
      { to: "9999-12-31" },
    ])
      expect(loanFilters(bad)).toBeNull();
    for (const sort of [
      "createdAt,asc",
      "createdAt,desc",
      "validTill,asc",
      "validTill,desc",
    ])
      expect(isLoanRead({ path: "/loan-applications", params: { sort } })).toBe(
        true,
      );
    for (const params of [
      { page: 10001 },
      { pageSize: 101 },
      { status: ["EXPIRED"] },
      { sort: "id,desc" },
      { loanProductId: "bad" },
      { branchId },
      { search: "x" },
    ])
      expect(isLoanRead({ path: "/loan-applications", params })).toBe(false);
  });
  it("rejects unexpected commands and encodes only validated unquoted amounts", async () => {
    const request = vi.fn(async () => ({ status: 200, data: "{}", headers }));
    const send = createTransport({ request });
    const body = {
      loanProductId: productId,
      branchId,
      requestedAmount: "1200.00",
      requestedTenureMonths: 12,
      previewedProductVersion: 1,
    };
    const args = {
      method: "POST",
      path: "/loan-applications",
      body,
      headers: { "Idempotency-Key": challengeId },
    };
    for (const bad of [
      { params: {} },
      { headers: {} },
      { body: { ...body, requestedAmount: "1e3" } },
      { body: { ...body, automaticEmiConsent: false } },
      { body: { ...body, requestedAmount: "1.123" } },
      { body: { ...body, requestedAmount: "NaN" } },
      { body: { ...body, requestedAmount: "-1" } },
      { path: detail + "/disbursement" },
      { path: detail + "/cancellation", body: null },
    ])
      expect(loanWriteSpec({ ...args, ...bad })).toBeNull();
    await expect(send(args, "verified", "ADMIN")).rejects.toThrow();
    await send(args, "verified", "CUSTOMER");
    expect(request.mock.calls[0][0].data).toContain(
      '"requestedAmount":1200.00',
    );
    expect(
      loanCommandPath("accept", applicationId, "verify", challengeId),
    ).toBe(detail + "/offer-acceptance/challenges/" + challengeId + "/verify");
    expect(
      loanWriteSpec({
        ...args,
        path: detail + "/offer-acceptance",
        body: { decision: "DECLINE", offerId },
      }),
    ).toBeTruthy();
  });
});

it("validates order, cursor continuity and tie direction without trusting repeated pages", async () => {
  const list = "/loan-applications";
  const items = Array.from({ length: 20 }, (_, i) => ({
    ...pending,
    applicationId: accountId(i + 1),
  }));
  for (const sort of [
    "createdAt,asc",
    "createdAt,desc",
    "validTill,asc",
    "validTill,desc",
  ]) {
    const descending = sort.endsWith("desc");
    const content = descending ? [...items].reverse() : items;
    const first = await decode(page(content, 0, true), list);
    const params = { page: 0, pageSize: 20, sort };
    const parsed = parseLoanPage(first, false, params);
    expect(parsed.content).toHaveLength(20);
    expect(
      parseLoanPage(
        { ...first, content: [...first.content].reverse() },
        false,
        params,
      ),
    ).toBeNull();
    const next = { ...params, page: 1 };
    expect(
      parseLoanPage({ ...first, page: 1 }, false, next, [parsed]),
    ).toBeNull();
    const later = await decode(
      page([{ ...pending, applicationId: accountId(descending ? 0 : 21) }], 1),
      list,
    );
    expect(parseLoanPage(later, false, next, [parsed]).content).toHaveLength(1);
    expect(
      parseLoanPage(later, false, { ...next, status: "EXPIRED" }, [parsed]),
    ).toBeNull();
  }
});

it("rejects quoted, unsafe and fractional page counters and versions in raw JSON", async () => {
  const params = { page: 0, pageSize: 20 };
  for (const token of [
    '"0"',
    "1e-999",
    "0.001",
    "9007199254740993",
    "1e1000",
    "false",
  ]) {
    const raw = JSON.stringify(page([])).replace('"page":0', '"page":' + token);
    expect(
      parseLoanPage(await decode(raw, "/loan-products"), true, params),
    ).toBeNull();
  }
  for (const token of [
    '"1"',
    "1.00000000000000001",
    "1e-15",
    "9223372036854775807",
  ]) {
    expect(
      await checkProduct(
        JSON.stringify(product).replace('"version":1', '"version":' + token),
      ),
    ).toBeNull();
  }
});
