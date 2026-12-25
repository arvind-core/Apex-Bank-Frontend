import { StrictMode, useSyncExternalStore } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { accountDetail, accountId } from "../../../tests/customer-data";
import { otp } from "../../../tests/lifecycle-data";
import { customer } from "../../../tests/fixtures";
import { AccountControls } from "./account-controls";
import { parseAccountDetails } from "./contracts";
import { createCustomerLifecycle } from "./lifecycle-operation";
import { CustomerContext } from "./workspace-context";

const id = accountId(1);
const account = (fields) => parseAccountDetails(accountDetail(1, fields), id);
const button = (name) => screen.getByRole("button", { name, exact: true });

function LiveControls({ owner, details, fresh }) {
  const snapshot = useSyncExternalStore(owner.subscribe, owner.get);
  return (
    <AccountControls
      accountId={id}
      account={details}
      fresh={fresh}
      snapshot={snapshot}
    />
  );
}

function controls(owner, details, fresh = true) {
  return (
    <StrictMode>
      <CustomerContext.Provider value={{ lifecycle: owner }}>
        <LiveControls owner={owner} details={details} fresh={fresh} />
      </CustomerContext.Provider>
    </StrictMode>
  );
}

function idleOwner() {
  const lifecycle = createCustomerLifecycle();
  lifecycle.connect({}, customer, new AbortController().signal);
  return lifecycle;
}

it("links validation to the custom duration, preserves it for editing, and cancels without a write", async () => {
  const person = userEvent.setup();
  const owner = idleOwner();
  const send = vi.spyOn(owner, "sendCode");
  render(controls(owner, account()));
  await person.click(button("Suspend account"));
  expect(
    screen.getByRole("heading", { name: "Choose suspension duration" }),
  ).toHaveFocus();
  expect(screen.queryByRole("radio", { checked: true })).toBeNull();
  await person.click(button("Review suspension"));
  expect(
    screen.getByRole("group", { name: "Suspension duration" }),
  ).toHaveAccessibleDescription("Choose a suspension duration.");
  await person.click(screen.getByRole("radio", { name: "Custom" }));
  await person.selectOptions(screen.getByLabelText("Unit"), "days");
  const duration = screen.getByRole("textbox", { name: "Whole days" });
  await person.type(duration, "91{enter}");
  expect(duration).toHaveAccessibleDescription(
    "1–90 days Enter a whole number from 1 to 90.",
  );
  await person.clear(duration);
  await person.type(duration, "90{enter}");
  expect(
    screen.getByRole("heading", { name: "Review account change" }),
  ).toHaveFocus();
  expect(screen.getByText("2160 hours (90 days)")).toBeVisible();
  await person.click(button("Edit duration"));
  expect(screen.getByRole("textbox", { name: "Whole days" })).toHaveValue("90");
  await person.click(button("Cancel"));
  expect(button("Suspend account")).toBeVisible();
  expect(send).not.toHaveBeenCalled();
});

it("retains read guidance for missing deadlines, stale details and closed accounts", () => {
  const owner = idleOwner();
  const { rerender } = render(
    controls(owner, account({ status: "SUSPENDED" })),
  );
  expect(screen.getByText(/bank’s deadline/)).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "Reactivate account" }),
  ).toBeNull();
  rerender(controls(owner, account(), false));
  expect(screen.getByText(/check available actions/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Suspend account" })).toBeNull();
  rerender(controls(owner, account({ status: "CLOSED" })));
  expect(
    screen.getByText("Closed accounts remain available to view."),
  ).toBeVisible();
  expect(
    screen.queryByRole("button", { name: /reactivate|suspend/i }),
  ).toBeNull();
});

it("clears the code after verification and never calls confirmation from the OTP form", async () => {
  const person = userEvent.setup();
  const view = {
    kind: "otp",
    expires: performance.now() + 90_000,
    length: 6,
    operation: "SUSPEND",
  };
  const snapshot = { views: new Map([[id, view]]), retryAt: 0 };
  const verifyCode = vi.fn();
  const confirm = vi.fn();
  const owner = {
    get: () => snapshot,
    subscribe: () => () => {},
    leave: vi.fn(),
    observe: vi.fn(),
    verifyCode,
    confirm,
  };
  render(controls(owner, account()));
  const code = screen.getByRole("textbox", { name: "Email verification code" });
  await person.type(code, otp);
  expect(verifyCode).not.toHaveBeenCalled();
  await person.keyboard("{Enter}");
  expect(verifyCode).toHaveBeenCalledExactlyOnceWith(id, otp);
  expect(code).toHaveValue("");
  expect(confirm).not.toHaveBeenCalled();
});
