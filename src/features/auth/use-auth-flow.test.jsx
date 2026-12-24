import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useAuthFlow } from "./use-auth-flow";

const reference = "55555555-5555-4555-8555-555555555555";
const passwords = {
  currentPassword: "synthetic current password",
  newPassword: "synthetic replacement password",
};
const serverTime = "2026-12-15T09:00:00Z";
const pending = {
  status: 202,
  data: {
    status: "SECOND_FACTOR_REQUIRED",
    challengeId: reference,
    serverTime,
    expiresAt: "2026-12-15T09:05:00Z",
  },
};
const verified = (overrides = {}) => ({
  status: 202,
  data: {
    status: "VERIFIED",
    challengeId: reference,
    serverTime,
    consumptionExpiresAt: "2026-12-15T09:01:00Z",
    ...overrides,
  },
});

function workflow(audience, ...responses) {
  const session = {
    passwordChangeRequest: vi.fn(),
    completePasswordChange: vi.fn().mockResolvedValue({ status: 204 }),
    subscribeInvalidation: vi.fn(() => () => {}),
  };
  for (const response of responses)
    session.passwordChangeRequest.mockResolvedValueOnce(response);
  const hook = renderHook(() =>
    useAuthFlow({ flow: "change", audience, session }),
  );
  return { ...hook, session };
}

it.each(["initiation", "resend"])(
  "opens employee confirmation from a VERIFIED %s and waits for consent",
  async (phase) => {
    const responses = phase === "resend" ? [pending, verified()] : [verified()];
    const { result, session } = workflow("employee", ...responses);
    await act(() => result.current.initiate(passwords));
    if (phase === "resend") {
      expect(result.current.view.step).toBe("code");
      await act(() => result.current.resend());
    }
    expect(result.current.view).toMatchObject({
      step: "finish",
      proof: { id: reference },
    });
    expect(session.completePasswordChange).not.toHaveBeenCalled();
    await act(async () => {
      await Promise.all([result.current.finish(), result.current.finish()]);
    });
    expect(session.completePasswordChange).toHaveBeenCalledExactlyOnceWith(
      "employee",
      {
        path: "/auth/employee/change-password",
        body: { ...passwords, verificationChallengeId: reference },
      },
      expect.any(AbortSignal),
    );
    expect(result.current.view.step).toBe("done");
    expect(result.current.privateValues.current).toEqual({});
  },
);

it.each([
  ["bad UUID", { challengeId: "malformed" }],
  ["expired proof", { consumptionExpiresAt: serverTime }],
  ["bad deadline", { consumptionExpiresAt: "malformed" }],
  ["missing deadline", { consumptionExpiresAt: undefined }],
  ["missing server time", { serverTime: undefined }],
])("requires an employee restart for %s", async (_case, overrides) => {
  const clock = vi.spyOn(performance, "now").mockReturnValue(500.0002);
  try {
    const { result, session } = workflow("employee", verified(overrides));
    await act(() => result.current.initiate(passwords));
    expect(result.current.view).toMatchObject({
      step: "uncertain",
      error: expect.stringContaining("Start again"),
    });
    expect(result.current.view.proof).toBeUndefined();
    expect(result.current.privateValues.current).toEqual({});
    expect(session.completePasswordChange).not.toHaveBeenCalled();
  } finally {
    clock.mockRestore();
  }
});

it("rejects a different verified challenge returned during employee resend", async () => {
  const { result, session } = workflow(
    "employee",
    pending,
    verified({
      challengeId: "66666666-6666-4666-8666-666666666666",
    }),
  );
  await act(() => result.current.initiate(passwords));
  await act(() => result.current.resend());
  expect(result.current.view.step).toBe("uncertain");
  expect(result.current.privateValues.current).toEqual({});
  expect(session.completePasswordChange).not.toHaveBeenCalled();
});

it("keeps customer pending verification and does not accept 202 VERIFIED", async () => {
  const { result, session } = workflow(
    "customer",
    verified(),
    pending,
    verified(),
  );
  await act(() => result.current.initiate(passwords));
  expect(result.current.view.step).toBe("start");
  await act(() => result.current.initiate(passwords));
  expect(result.current.view.step).toBe("code");
  await act(() => result.current.resend());
  expect(result.current.view.step).toBe("code");
  expect(result.current.view.error).toBeTruthy();
  expect(session.completePasswordChange).not.toHaveBeenCalled();
});

it("discards transient passwords once the resumed proof expires", async () => {
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  try {
    const { result, session, unmount } = workflow(
      "employee",
      verified({
        consumptionExpiresAt: "2026-12-15T09:00:01Z",
      }),
    );
    await act(() => result.current.initiate(passwords));
    expect(result.current.privateValues.current.passwords).toEqual(passwords);
    act(() => vi.advanceTimersByTime(1000));
    expect(result.current.view).toMatchObject({
      step: "expired",
      error: expect.stringContaining("window has closed"),
    });
    expect(result.current.view.proof).toBeUndefined();
    expect(result.current.privateValues.current).toEqual({});
    await act(() => result.current.finish());
    expect(session.completePasswordChange).not.toHaveBeenCalled();
    unmount();
  } finally {
    vi.useRealTimers();
  }
});

it("clears an old workflow after its response is superseded", async () => {
  const { result, session } = workflow("employee", pending, {
    restart: true,
    error: { status: "CANCELLED" },
  });
  await act(() => result.current.initiate(passwords));
  await act(() => result.current.resend());
  expect(result.current.view.step).toBe("start");
  expect(result.current.privateValues.current).toEqual({});
  expect(session.completePasswordChange).not.toHaveBeenCalled();
});
