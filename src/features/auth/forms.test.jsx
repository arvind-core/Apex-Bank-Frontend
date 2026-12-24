import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { CodeForm } from "./forms";

const challenge = {
  id: "55555555-5555-4555-8555-555555555555",
  length: 8,
  expires: null,
  resend: null,
};

it("accepts a full pasted code with leading zeroes and requires a deliberate submit", async () => {
  const verify = vi.fn();
  const user = userEvent.setup();
  render(
    <CodeForm
      challenge={challenge}
      onVerify={verify}
      onResend={vi.fn()}
      rotation={0}
    />,
  );
  const input = screen.getByRole("textbox", { name: "Verification code" });
  expect(input).toHaveAttribute("inputmode", "numeric");
  expect(input).toHaveAttribute("autocomplete", "one-time-code");
  await user.click(input);
  await user.paste("00012345");
  expect(input).toHaveValue("00012345");
  expect(verify).not.toHaveBeenCalled();
  await user.keyboard("{Enter}");
  await waitFor(() =>
    expect(verify).toHaveBeenCalledExactlyOnceWith("00012345"),
  );
});

it("opens resend at the cooldown boundary, closes verification at expiry and cleans up its timer", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  try {
    const { unmount } = render(
      <CodeForm
        challenge={{ ...challenge, resend: 1000, expires: 2000 }}
        onVerify={vi.fn()}
        onResend={vi.fn()}
        rotation={0}
      />,
    );
    const resend = screen.getByRole("button", { name: "Request another code" });
    const verify = screen.getByRole("button", { name: "Verify code" });
    expect(resend).toBeDisabled();
    act(() => vi.advanceTimersByTime(999));
    expect(resend).toBeDisabled();
    act(() => vi.advanceTimersByTime(1));
    expect(resend).toBeEnabled();
    expect(verify).toBeEnabled();
    act(() => vi.advanceTimersByTime(1000));
    expect(resend).toBeDisabled();
    expect(verify).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent("no longer usable");
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
