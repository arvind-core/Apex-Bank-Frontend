import { describe, expect, it } from "vitest";
import {
  accountDetail,
  accountId,
  openingBranches,
} from "../../../tests/customer-data";
import {
  beforeDeadline,
  canCancelTransfer,
  parseTransfer,
  parseTransferPage,
  transferReason,
  transferVisible,
} from "./branch-transfer-contract";
import { parseAccountDetails } from "./contracts";

const account = accountId(1);
const requestId = accountId(100);
const scope = { accountId: account, requestId };
const branch = ({ branchId, branchCode }) => ({ branchId, branchCode });
const created = "2027-01-01T12:00:00.000000001Z";
const validTill = "2027-01-02T12:00:00Z";
const approved = "2027-01-01T12:00:00.000000002Z";
const second = "2027-01-01T12:00:00.000000003Z";
const scheduled = "2027-01-03T20:30:00Z";
const pending = {
  requestId,
  accountId: account,
  currentBranch: branch(openingBranches[0]),
  destinationBranch: branch(openingBranches[1]),
  status: "PENDING_CURRENT_BRANCH_APPROVAL",
  createdAt: created,
  validTill,
  cancellationAllowed: true,
};
const next = { sourceApprovedAt: approved };
const migration = {
  ...next,
  destinationApprovedAt: second,
  scheduledAt: scheduled,
};
const resolved = "2027-01-03T20:30:01Z";
const sampleClock = { server: Date.parse(validTill), wall: 1000, mono: 1000 };

describe("branch transfer response", () => {
  it.each([
    ["PENDING_CURRENT_BRANCH_APPROVAL", {}, true],
    ["PENDING_DESTINATION_BRANCH_APPROVAL", next, true],
    ["SCHEDULED", migration, false],
    ["PROCESSING", migration, false],
    [
      "COMPLETED",
      { ...migration, resolvedAt: resolved, outcome: "RELOCATED" },
      false,
    ],
    [
      "FAILED",
      { ...migration, resolvedAt: resolved, outcome: "INELIGIBLE" },
      false,
    ],
    [
      "REJECTED",
      {
        resolvedAt: second,
        outcome: "SOURCE_REJECTED",
        rejectionReason: "<strong>Plain text</strong>",
      },
      false,
    ],
    [
      "REJECTED",
      { ...next, resolvedAt: second, outcome: "DESTINATION_REJECTED" },
      false,
    ],
    [
      "CANCELLED",
      { resolvedAt: second, outcome: "CANCELLED_BY_CUSTOMER" },
      false,
    ],
    [
      "CANCELLED",
      { ...next, resolvedAt: second, outcome: "CANCELLED_BY_CUSTOMER" },
      false,
    ],
  ])(
    "accepts %s with the projected evidence",
    (status, fields, cancellationAllowed) => {
      const row = { ...pending, ...fields, status, cancellationAllowed };
      expect(
        parseTransfer(
          { ...row, reviewedBy: accountId(42), detailPath: "/wrong" },
          scope,
        ),
      ).toEqual(row);
      expect(
        transferVisible(row, sampleClock, { wall: 1001, mono: 1001 }),
      ).toBe(!status.startsWith("PENDING_"));
    },
  );

  it.each([
    { accountId: accountId(2) },
    { requestId: accountId(101) },
    { destinationBranch: pending.currentBranch },
    { currentBranch: { branchId: "missing", branchCode: "DEMO-01" } },
    { status: "EXPIRED" },
    { status: "APPROVED" },
    { validTill: created },
    { validTill: "2027-02-30T12:00:00Z" },
    { reason: null },
    { sourceApprovedAt: approved },
    { status: "PENDING_DESTINATION_BRANCH_APPROVAL" },
    { status: "SCHEDULED", ...migration },
    {
      status: "PROCESSING",
      cancellationAllowed: false,
      ...migration,
      destinationApprovedAt: created,
    },
    {
      status: "CANCELLED",
      cancellationAllowed: false,
      resolvedAt: resolved,
      outcome: "CANCELLED_BY_CUSTOMER",
    },
    {
      status: "REJECTED",
      cancellationAllowed: false,
      ...next,
      resolvedAt: second,
      outcome: "SOURCE_REJECTED",
    },
  ])("rejects incompatible or unscoped evidence %j", (patch) => {
    expect(parseTransfer({ ...pending, ...patch }, scope)).toBeNull();
  });

  it("keeps false permission distinct from expiry and checks both elapsed clocks", () => {
    const row = parseTransfer(
      { ...pending, cancellationAllowed: false },
      scope,
    );
    expect(row.cancellationAllowed).toBe(false);
    expect(canCancelTransfer(row, sampleClock, { wall: 999, mono: 999 })).toBe(
      false,
    );
    expect(
      canCancelTransfer(pending, sampleClock, { wall: 999, mono: 999 }),
    ).toBe(true);
    expect(
      canCancelTransfer(pending, sampleClock, { wall: 1000, mono: 999 }),
    ).toBe(false);
    expect(
      canCancelTransfer(pending, sampleClock, { wall: 999, mono: 1001 }),
    ).toBe(false);
    expect(
      beforeDeadline("2027-01-02T12:00:00.000001Z", sampleClock, {
        wall: 1000,
        mono: 1000,
      }),
    ).toBe(true);
  });

  it("checks filtered pages, pagination bounds and duplicate or competing rows", () => {
    const listScope = { accountId: account };
    const page = {
      items: [pending],
      page: 0,
      pageSize: 1,
      totalElements: 1,
      totalPages: 1,
    };
    expect(parseTransferPage(page, listScope, 0, 1, true)).toEqual(page);
    expect(
      parseTransferPage(page, { ...listScope, status: "SCHEDULED" }, 0, 1),
    ).toBeNull();
    expect(
      parseTransferPage({ ...page, totalPages: 2 }, listScope, 0, 1),
    ).toBeNull();
    expect(
      parseTransferPage(
        { ...page, totalPages: 2, totalElements: 2 },
        listScope,
        0,
        1,
        true,
      ),
    ).toBeNull();
    const last = {
      items: [],
      page: 10_000,
      pageSize: 100,
      totalElements: 0,
      totalPages: 0,
    };
    expect(parseTransferPage(last, listScope, 10_000, 100)).toEqual(last);
    expect(parseTransferPage(last, listScope, 10_001, 100)).toBeNull();
    expect(parseTransferPage(last, listScope, 10_000, 101)).toBeNull();
    for (const second of [pending, { ...pending, requestId: accountId(101) }]) {
      expect(
        parseTransferPage(
          { ...page, items: [pending, second], totalElements: 2, pageSize: 20 },
          listScope,
          0,
          20,
        ),
      ).toBeNull();
    }
  });

  it("preserves only valid branch IDs in account detail while keeping other routing usable", () => {
    const fixture = accountDetail(1);
    expect(parseAccountDetails(fixture, account).branch).toEqual(
      fixture.branch,
    );
    const broken = {
      ...fixture,
      branch: { ...fixture.branch, branchId: "bad" },
    };
    expect(parseAccountDetails(broken, account).branch).toMatchObject({
      ifsc: fixture.branch.ifsc,
      branchId: undefined,
    });
  });
});

describe("transfer reason", () => {
  it.each([
    ["", ""],
    [" \u2000 ", ""],
    [" a   b ", "a   b"],
    [" \u00a0 ", "\u00a0"],
    [" a ", "a"],
    ["😀".repeat(250), "😀".repeat(250)],
    ["a".repeat(500), "a".repeat(500)],
  ])("normalizes valid UTF-16 input", (raw, normalized) => {
    expect(transferReason.parse(raw)).toBe(normalized);
  });
  it.each([
    "\n ",
    "a\r",
    "\t",
    "\u0000",
    "\u007f",
    "\u009f",
    " ".repeat(501),
    "😀".repeat(250) + "a",
    "x".repeat(10_000),
  ])("rejects raw controls or excess length", (raw) => {
    expect(transferReason.safeParse(raw).success).toBe(false);
  });
});
