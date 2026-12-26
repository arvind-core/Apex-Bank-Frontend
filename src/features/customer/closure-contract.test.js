import { expect, it } from "vitest";
import {
  closureReason,
  eligibleForClosure,
  isVisible,
  parseClosure,
  parseClosurePage,
} from "./closure-contract";

const accountId = "10000000-0000-4000-8000-000000000001";
const requestId = "10000000-0000-4000-8000-000000000002";
const row = {
  accountId,
  requestId,
  customerId: "10000000-0000-4000-8000-000000000003",
  status: "PENDING",
  createdAt: "2026-12-26T00:00:00.123456Z",
  validTill: "2026-12-27T00:00:00Z",
  reason: "<private>   text",
};

it("checks exact zero without INR formatting or rounding", () => {
  for (const balance of [0, "0", "0.00", "-0.0"])
    expect(eligibleForClosure({ status: "ACTIVE", balance })).toBe(true);
  for (const balance of [
    undefined,
    "masked",
    "0.01",
    0.01,
    "1e-1000",
    "0.000",
    "0\n",
    "000000000000000000000000000001.00",
    "900719925474099306.01",
    null,
  ])
    expect(eligibleForClosure({ status: "ACTIVE", balance })).toBe(false);
  for (const status of ["SUSPENDED", "CLOSURE_COOLING", "CLOSED"])
    expect(eligibleForClosure({ status, balance: 0 })).toBe(false);
});

it("matches Java blank, strip, UTF-16 lengths and ISO control checks", () => {
  for (const value of ["", " \u2003\t", " ".repeat(501)])
    expect(closureReason.parse(value)).toBe("");
  expect(closureReason.parse(" \u2000 a   <b> \u3000")).toBe("a   <b>");
  expect(closureReason.parse("\u00a0")).toBe("\u00a0");
  expect(closureReason.parse("💳".repeat(250))).toHaveLength(500);
  for (const value of [
    "💳".repeat(250) + " ",
    " x\n",
    "x\ty",
    "x\u007f",
    "x\u0085",
    "x\u0000",
  ])
    expect(closureReason.safeParse(value).success).toBe(false);
});

it("validates current decisions, IDs, scope and instants before stripping internal fields", () => {
  const reviewedBy = row.customerId;
  const reviewedAt = "2026-12-26T00:00:00.123457Z";
  expect(parseClosure(row, { accountId, requestId })).not.toHaveProperty(
    "reason",
  );
  expect(parseClosure(row, { accountId }, true).reason).toBe(row.reason);
  for (const status of ["APPROVED", "REJECTED"]) {
    const parsed = parseClosure(
      {
        ...row,
        reason: undefined,
        status,
        reviewedBy,
        reviewedAt,
        reviewReason: "Decision",
      },
      { accountId },
      true,
    );
    expect(parsed).toMatchObject({
      status,
      reviewedAt,
      reviewReason: "Decision",
    });
    expect(parsed).not.toHaveProperty("reviewedBy");
    expect(parsed).not.toHaveProperty("customerId");
  }
  for (const invalid of [
    { requestId: undefined },
    { requestId: "12" },
    { accountId: requestId },
    { reviewedAt },
    { reviewedBy },
    { reviewReason: "x" },
    { status: "APPROVED", reviewedAt },
    { status: "REJECTED", reviewedBy },
    { validTill: row.createdAt },
    { validTill: "2026-02-30T00:00:00Z" },
    { createdAt: "bad" },
    { status: "CANCELLED" },
    { reason: null },
  ])
    expect(
      parseClosure({ ...row, ...invalid }, { accountId, requestId }),
    ).toBeNull();
});

it("requires coherent counts and filter scope, including empty pages after deletion", () => {
  const page = {
    items: [row],
    page: 0,
    pageSize: 1,
    totalElements: 1,
    totalPages: 1,
  };
  expect(
    parseClosurePage(page, { accountId, status: "PENDING" }, 0, 1, true)?.items,
  ).toHaveLength(1);
  expect(
    parseClosurePage({ ...page, page: 1, items: [] }, { accountId }, 1, 1)
      ?.items,
  ).toEqual([]);
  expect(
    parseClosurePage(
      { ...page, items: [], totalElements: 0, totalPages: 0 },
      { accountId },
      0,
      1,
      true,
    )?.totalElements,
  ).toBe(0);
  expect(
    parseClosurePage(page, { accountId, status: "APPROVED" }, 0, 1),
  ).toBeNull();
  for (const change of [
    { items: [] },
    { page: -1 },
    { pageSize: 2 },
    { totalPages: 2 },
    { totalElements: Number.MAX_SAFE_INTEGER + 1 },
    { totalElements: 2, totalPages: 2 },
  ])
    expect(
      parseClosurePage({ ...page, ...change }, { accountId }, 0, 1, true),
    ).toBeNull();
  expect(
    parseClosurePage(
      { ...page, pageSize: 20, totalElements: 2, items: [row, row] },
      { accountId },
      0,
      20,
    ),
  ).toBeNull();
});

it("treats the bank deadline as exclusive under local skew and either elapsed clock", () => {
  const clock = {
    server: Date.parse(row.validTill) - 500,
    mono: 10,
    wall: 7_200_000,
  };
  expect(isVisible(row, clock, { mono: 509, wall: 7_200_499 })).toBe(true);
  expect(isVisible(row, clock, { mono: 510, wall: 0 })).toBe(false);
  expect(isVisible(row, clock, { mono: 10, wall: 7_200_500 })).toBe(false);
});
