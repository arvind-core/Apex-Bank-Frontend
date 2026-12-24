import { describe, expect, it } from "vitest";
import { canonicalId } from "./commands";
import { codeSchema, password, schemas } from "./validation";
import { describeError, readChallenge } from "./challenge";

const id = "55555555-5555-4555-8555-555555555555";
const code = "001234";
const ok = (data) => ({ status: 200, data });
const error = (status) => ({ error: { status } });

describe("form and OTP validation", () => {
  it("preserves password bytes, validates Unicode code points and validates real dates and phone prefixes", () => {
    expect(password("customer").parse(" 🏦".repeat(6))).toBe(" 🏦".repeat(6));
    expect(password("employee").safeParse(" ".repeat(18)).success).toBe(false);
    expect(
      password("customer").safeParse("a".repeat(12) + "\uD800").success,
    ).toBe(false);
    expect(
      schemas.login.safeParse({ loginId: "Bank", password: " " }).success,
    ).toBe(true);
    const person = {
      fullName: "Sample Person",
      nickname: "",
      dateOfBirth: "2000-02-29",
      phoneNumber: "6123456789",
      email: "demo@example.test",
    };
    expect(schemas.identity.safeParse(person).success).toBe(true);
    for (const field of [
      { phoneNumber: "5123456789" },
      { dateOfBirth: "2001-02-29" },
      { dateOfBirth: "9999-12-31" },
    ]) {
      expect(schemas.identity.safeParse({ ...person, ...field }).success).toBe(
        false,
      );
    }
    expect(
      schemas.address.parse({
        line1: "Example road",
        line2: "",
        city: "City",
        state: "Region",
        postalCode: "00 AB",
        country: "in",
      }).postalCode,
    ).toBe("00 AB");
    expect(canonicalId.test(id)).toBe(true);
  });

  it("keeps legacy codes flexible, verifies purpose and preserves the original deadline across resend", () => {
    expect(codeSchema().parse({ code: "001234567890" }).code).toBe(
      "001234567890",
    );
    expect(codeSchema(8).safeParse({ code }).success).toBe(false);
    expect(codeSchema().safeParse({ code: "００１２" }).success).toBe(false);
    const base = { challengeId: id, status: "SECOND_FACTOR_REQUIRED" };
    const legacy = readChallenge(ok(base), 200, base.status, { received: 500 });
    expect(legacy).toMatchObject({
      expires: null,
      resend: null,
      length: undefined,
    });
    const data = {
      ...base,
      codeLength: 8,
      serverTime: "2025-02-03T08:00:00Z",
      expiresAt: "2025-02-03T08:04:00Z",
      resendAvailableAt: "2025-02-03T08:00:30Z",
    };
    const initial = readChallenge(ok(data), 200, base.status, {
      received: 500,
    });
    expect(initial).toMatchObject({
      expires: 240500,
      resend: 30500,
      length: 8,
    });
    const resent = readChallenge(
      ok({
        ...data,
        status: "RESENT",
        codeLength: 10,
        resendOutcome: "REQUESTED",
      }),
      200,
      "RESENT",
      { previous: initial, received: 505 },
    );
    expect(resent).toMatchObject({
      expires: 240500,
      length: 10,
      outcome: "REQUESTED",
    });
    expect(
      readChallenge(
        ok({ ...data, status: "VERIFIED", purpose: "FORGOT_USER_ID" }),
        200,
        "VERIFIED",
        { purpose: "FORGOT_PASSWORD" },
      ),
    ).toBeNull();
    expect(
      readChallenge(
        ok({
          ...data,
          status: "VERIFIED",
          consumptionExpiresAt: "2025-02-03T08:01:00Z",
        }),
        200,
        "VERIFIED",
        { previous: initial, proof: true, received: 500 },
      ).expires,
    ).toBe(60500);
    expect(describeError(error(429))).toContain("Too many attempts");
    expect(describeError(error(503))).toContain("temporarily unavailable");
  });
});

it("preserves the exact server deadline boundary with a fractional monotonic clock", () => {
  const received = 500.0002;
  const serverTime = "2026-12-15T09:00:00Z";
  const response = ok({
    status: "VERIFIED",
    challengeId: id,
    serverTime,
    consumptionExpiresAt: serverTime,
  });
  expect(
    readChallenge(response, 200, "VERIFIED", { proof: true, received }).expires,
  ).toBe(received);
});
