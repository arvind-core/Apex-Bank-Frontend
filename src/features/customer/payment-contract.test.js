import { it, expect, vi } from "vitest";
import axios from "axios";
import { createTransport } from "@/shared/http/client";
import {
  isPaymentWrite,
  isPaymentRead,
  paymentPath,
  paymentJson,
} from "@/shared/http/payment-paths";
import { parseReceipt } from "@/shared/http/payment-receipt";
import { accountId } from "../../../tests/customer-data";
import {
  paymentInput,
  recipientSchemas,
  instruction,
  parseQuote,
  parsePaymentChallenge,
  parseBeneficiaryVerification,
  parseVerification,
  matchReceipt,
  parseBeneficiaries,
  parseBeneficiary,
  nicknameInput,
} from "./payment-contract";

const sourceAccountId = accountId(1);
const quoteId = accountId(2);
const challengeId = accountId(3);
const account = { accountNumber: "000123456789", ifsc: "APEX0123456" };
const recipient = { ...account, accountHolderName: "Example Person" };
const values = {
  sourceAccountId,
  amount: "000.25",
  remark: "  Test payment  ",
};
const amount = "0.25";
const now = Date.parse("2026-10-01T00:00:00Z");
const started = { wall: now, mono: 100 };
const iso = (time) => new Date(now + time).toISOString();
const quote = {
  quoteId,
  principal: amount,
  fee: "0.01",
  totalDebit: "0.26",
  recipientName: recipient.accountHolderName,
  expiresAt: iso(10000),
};
const pending = {
  status: "SECOND_FACTOR_REQUIRED",
  challengeId,
  serverTime: iso(0),
  expiresAt: iso(5000),
  resendAvailableAt: iso(1000),
  codeLength: 6,
};
const proof = {
  status: "VERIFIED",
  challengeId,
  serverTime: iso(2000),
  expiresAt: iso(6000),
  consumptionExpiresAt: iso(6000),
};
const item = {
  beneficiaryId: accountId(5),
  recipient,
  status: "USABLE",
  usableAt: iso(0),
};
const page = {
  items: [item],
  page: 0,
  pageSize: 20,
  totalPages: 1,
  totalElements: 1,
};
const receipt = {
  transactionReference: "FT-" + accountId(6),
  status: "SUCCESS",
  transferMethod: "ACCOUNT_IFSC",
  sourceAccountId,
  amount,
  fees: quote.fee,
  transactionAt: iso(1000),
  remark: "Test payment",
  destinationAccountNumber: account.accountNumber,
  destinationIfsc: account.ifsc,
  accountHolderName: recipient.accountHolderName,
};
const body = instruction("ACCOUNT_IFSC", recipient, values);
const request = {
  method: "POST",
  path: "/transfers/account-ifsc",
  body: { ...body, quoteId },
  headers: { "Idempotency-Key": accountId(10) },
};

it.each([
  [
    "ACCOUNT_IFSC",
    account,
    "account-ifsc",
    {
      destinationAccountNumber: account.accountNumber,
      destinationIfsc: account.ifsc,
    },
  ],
  [
    "ACCOUNT_IFSC",
    { beneficiaryId: item.beneficiaryId },
    "account-ifsc",
    { beneficiaryId: item.beneficiaryId },
  ],
  [
    "UPI",
    { upiAddress: "test@bank" },
    "upi",
    { destinationUpiAddress: "test@bank" },
  ],
  [
    "PHONE",
    { phoneNumber: "9500000012" },
    "phone",
    { destinationPhoneNumber: "9500000012" },
  ],
  [
    "OWN_ACCOUNT",
    { destinationAccountId: accountId(7) },
    "own-account",
    { destinationAccountId: accountId(7) },
  ],
])(
  "limits %s to the correct quote and final payload",
  (method, recipient, route, destination) => {
    const path = paymentPath(method);
    expect(path).toBe("/transfers/" + route);
    const body = instruction(method, recipient, values);
    expect(body).toEqual({
      sourceAccountId,
      amount,
      remark: "Test payment",
      ...destination,
    });
    const args = { method: "POST", path: path + "/quote", body };
    expect(isPaymentWrite(args)).toBe(true);
    const final = {
      ...request,
      path,
      body: {
        ...body,
        quoteId,
        ...(["UPI", "PHONE"].includes(method) && { upiPin: "002684" }),
      },
    };
    expect(isPaymentWrite(final)).toBe(true);
    for (const extra of [
      { upiPin: "002684" },
      { verificationChallengeId: challengeId },
      { quoteId },
      { fee: 1 },
      { status: "SUCCESS" },
    ])
      expect(isPaymentWrite({ ...args, body: { ...body, ...extra } })).toBe(
        false,
      );
    expect(isPaymentWrite({ ...final, params: { page: 0 } })).toBe(false);
    expect(isPaymentWrite({ ...final, path: path + "/" })).toBe(false);
    expect(
      isPaymentWrite({
        ...final,
        headers: { ...final.headers, Authorization: "secret" },
      }),
    ).toBe(false);
  },
);

it("normalizes identifiers without dropping leading zeros or accepting non-ASCII addresses", () => {
  expect(
    recipientSchemas.ACCOUNT_IFSC.parse({ ...account, ifsc: "apex0123456" }),
  ).toEqual(account);
  expect(recipientSchemas.UPI.parse({ upiAddress: "ABC_2@BANK-DEMO" })).toEqual(
    { upiAddress: "abc_2@bank-demo" },
  );
  expect(
    recipientSchemas.UPI.safeParse({ upiAddress: "Kelvin@bank" }).success,
  ).toBe(false);
  expect(
    recipientSchemas.PHONE.safeParse({ phoneNumber: "5500000012" }).success,
  ).toBe(false);
  expect(
    instruction(
      "OWN_ACCOUNT",
      { destinationAccountId: sourceAccountId },
      values,
    ),
  ).toBeNull();
  expect(
    isPaymentWrite({
      ...request,
      body: { ...request.body, beneficiaryId: item.beneficiaryId },
    }),
  ).toBe(false);
  expect(
    isPaymentRead({
      path: "/beneficiaries",
      params: { page: 0, pageSize: 20 },
    }),
  ).toBe(true);
  expect(
    isPaymentRead({
      path: "/beneficiaries",
      params: { page: 0, pageSize: 20, other: 1 },
    }),
  ).toBe(false);
  expect(isPaymentRead({ path: "/beneficiaries/invalid" })).toBe(false);
});

it.each([
  "0",
  "-1",
  "0.00",
  "0.001",
  "1e4",
  "+1",
  "1,000",
  "NaN",
  "Infinity",
  " 1",
  "1.",
  "100000000000000000",
])("rejects invalid INR %s", (amount) => {
  expect(paymentInput.safeParse({ ...values, amount }).success).toBe(false);
});

it("serializes the full NUMERIC(19,2) range without floating point or injection", () => {
  for (const amount of [
    "99999999999999999.99",
    "9007199254740993.01",
    "0.01",
    "1.10",
  ]) {
    const input = paymentInput.parse({ ...values, amount });
    expect(paymentJson(input)).toContain('"amount":' + amount + ",");
  }
  expect(paymentInput.safeParse({ ...values, remark: "Hello\n" }).success).toBe(
    false,
  );
  expect(
    paymentInput.safeParse({ ...values, remark: "x".repeat(501) }).success,
  ).toBe(false);
  expect(nicknameInput.parse({ nickname: "  Friend  " })).toEqual({
    nickname: "Friend",
  });
  for (const nickname of [" ", "x".repeat(81), "a\u0085b"])
    expect(nicknameInput.safeParse({ nickname }).success).toBe(false);
});

it("binds verification to the exact echo and strips unrelated data", () => {
  const data = {
    transferMethod: "PHONE",
    verified: true,
    recipient: {
      ...recipient,
      phoneNumber: "9500000012",
      profilePhoto: {
        available: true,
        url: "https://other.invalid",
        expiresAt: iso(5000),
        updatedAt: iso(0),
      },
    },
  };
  const verify = (phoneNumber) =>
    parseVerification({ status: 200, data }, "PHONE", { phoneNumber });
  expect(verify("9500000012")).toEqual({
    recipient: {
      phoneNumber: "9500000012",
      accountHolderName: recipient.accountHolderName,
    },
    photo: null,
  });
  expect(verify("9500000013")).toBeNull();
});

it("checks quote status, paise, holder, server time and elapsed deadlines", () => {
  const parse = (data, status = 200, clock = started) =>
    parseQuote(
      { status, data, serverDate: new Date(now).toUTCString() },
      body,
      recipient,
      started,
      clock,
    );
  expect(parse(quote).end.mono).toBe(10100);
  for (const patch of [
    { principal: 1 },
    { fee: -1 },
    { totalDebit: "0.25" },
    { recipientName: "Other" },
    { expiresAt: iso(0) },
    { quoteId: "invalid" },
  ])
    expect(parse({ ...quote, ...patch })).toBeNull();
  expect(parse(quote, 201)).toBeNull();
  expect(parse(quote, 200, { ...started, mono: 10100 })).toBeNull();
  expect(parse(quote, 200, { ...started, wall: now + 10000 })).toBeNull();
});

it("requires a bound verified proof and distinguishes beneficiary verification from OTP approval", () => {
  vi.useFakeTimers({ now });
  try {
    const start = { wall: now, mono: performance.now() };
    const challenge = parsePaymentChallenge(
      { status: 202, data: pending },
      start,
    );
    expect(challenge.verified).toBe(false);
    const verify = (data) =>
      parsePaymentChallenge({ status: 200, data }, start, challenge, true);
    expect(verify(proof).verified).toBe(true);
    for (const patch of [
      { challengeId: accountId(4) },
      { consumptionExpiresAt: iso(2000) },
      { status: "SECOND_FACTOR_REQUIRED" },
      { codeLength: 6 },
    ])
      expect(verify({ ...proof, ...patch })).toBeNull();
    const data = {
      ...pending,
      ...recipient,
      status: "VERIFIED",
      verificationId: challengeId,
    };
    expect(
      parseBeneficiaryVerification({ status: 200, data }, account, start)
        .challenge.verified,
    ).toBe(false);
    expect(
      parseBeneficiaryVerification(
        { status: 200, data: { ...data, verificationId: accountId(5) } },
        account,
        start,
      ),
    ).toBeNull();
    vi.advanceTimersByTime(6000);
    expect(verify(proof)).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it("rejects stale or malformed beneficiary details, duplicates and inconsistent pagination", () => {
  expect(parseBeneficiaries(page, 0).items).toHaveLength(1);
  expect(parseBeneficiary(item, accountId(4))).toBeNull();
  for (const fields of [
    { status: "ACTIVE" },
    { usableAt: "invalid" },
    { nickname: " " },
    { status: "COOLING", nickname: "friend" },
  ])
    expect(parseBeneficiary({ ...item, ...fields })).toBeNull();
  for (const fields of [
    { page: 1 },
    { pageSize: 1 },
    { totalPages: 2 },
    { totalElements: 2, items: [item, item] },
  ])
    expect(parseBeneficiaries({ ...page, ...fields }, 0)).toBeNull();
});

it("correlates only finalized financial results, including phone on the UPI rail", () => {
  const review = { method: "ACCOUNT_IFSC", recipient, body, quote };
  expect(matchReceipt({ status: 201, data: receipt }, review)).toEqual(receipt);
  const failed = {
    ...receipt,
    status: "FAILED",
    fees: 0,
    failureReason: "INSUFFICIENT_FUNDS",
  };
  expect(matchReceipt({ status: 409, data: failed }, review)).toEqual(failed);
  expect(parseReceipt({ ...failed, fees: "0.01" }, 409)).toBeNull();
  expect(parseReceipt(failed, 201)).toBeNull();
  for (const patch of [
    { fees: 0 },
    { amount: 1 },
    { sourceAccountId: accountId(3) },
    { destinationIfsc: "APEX0000001" },
    { transactionReference: "x" },
    { accountHolderName: "Other" },
  ])
    expect(
      matchReceipt({ status: 201, data: { ...receipt, ...patch } }, review),
    ).toBeNull();
  const rest = { ...receipt };
  delete rest.destinationIfsc;
  delete rest.destinationAccountNumber;
  expect(
    matchReceipt(
      { status: 201, data: { ...rest, transferMethod: "UPI" } },
      { ...review, method: "PHONE" },
    ).transferMethod,
  ).toBe("UPI");
  expect(parseReceipt({ ...receipt, transferMethod: "UPI" }, 201)).toBeNull();
});

it("only passes a sanitized failed receipt through exact transfer POSTs", async () => {
  const failed = {
    ...receipt,
    status: "FAILED",
    fees: 0,
    failureReason: "INSUFFICIENT_FUNDS",
    amount: 1,
    secret: "hidden",
  };
  const adapter = vi.fn(async (config) => ({
    config,
    headers: { "content-type": "application/json" },
    status: 409,
    data: JSON.stringify(failed),
  }));
  const transport = createTransport(axios.create({ adapter }));
  const send = (args) => transport(args, "verified");
  const result = await send(request);
  expect(result.status).toBe(409);
  expect(result.data.secret).toBeUndefined();
  const config = adapter.mock.lastCall[0];
  expect(config.fetchOptions).toEqual({ redirect: "error", cache: "no-store" });
  expect(config.data).toContain('"amount":0.25');
  expect(config.withCredentials).toBe(false);
  expect(
    (await send({ path: "/unrelated", method: "POST" })).error.status,
  ).toBe(409);
  expect(
    (await send({ path: request.path + "/quote", method: "POST", body })).error
      .status,
  ).toBe(409);
  await expect(
    send({ ...request, path: "/transfers/unknown" }),
  ).rejects.toThrow();
  await expect(transport(request)).rejects.toThrow();
  adapter.mockImplementation(async (config) => ({
    config,
    headers: { "content-type": "application/json" },
    status: 409,
    data: JSON.stringify({
      code: "PAYMENT_QUOTE_REVIEW_REQUIRED",
      message: "hidden",
    }),
  }));
  expect((await send(request)).error.code).toBe(
    "PAYMENT_QUOTE_REVIEW_REQUIRED",
  );
  adapter.mockImplementation(async (config) => ({
    config,
    headers: { "content-type": "application/json" },
    status: 409,
    data: JSON.stringify({ ...failed, amount: "1.00" }),
  }));
  expect((await send(request)).error.status).toBe("INVALID_RESPONSE");
});
