import { StrictMode } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { Provider } from "react-redux";
import { expect, it, vi } from "vitest";
import { createBankStore } from "@/app/store";
import { safeReturnPath } from "@/app/paths";
import { createTransport } from "@/shared/http/client";
import {
  access,
  customer,
  memoryTabs,
  deferred,
} from "../../../tests/fixtures";
import {
  pending,
  applicationId,
  productId,
  loanId,
} from "../../../tests/loan-data";
import { Loans } from "./loans-page";
import { CustomerContext } from "./workspace-context";

const path = "/customer/loans/applications/" + applicationId;
it("permits only canonical customer loan returns", () => {
  const product = "/customer/loans/products/" + productId;
  for (const url of [
    "/customer/loans",
    "/customer/loans/products",
    "/customer/loans/portfolio",
    "/customer/loans/" + loanId,
    path,
    product,
  ]) {
    expect(safeReturnPath(url, "CUSTOMER")).toBe(url);
    expect(safeReturnPath(url, "MANAGER")).toBeNull();
  }
  for (const url of [
    path + "/extra",
    path + "%2F",
    path + "?account=1",
    path + "#x",
    "https://other.example" + path,
    "/customer/loans/portfolio/" + productId,
    product.toUpperCase(),
  ])
    expect(safeReturnPath(url, "CUSTOMER")).toBeNull();
});

it("guards the final confirmation through StrictMode and remounts", async () => {
  const gate = deferred();
  const wire = vi.fn(async (args) => {
    if (args.method === "POST") await gate.promise;
    return {
      status: 200,
      headers: {
        "cache-control": "no-store",
        "content-type": "application/json",
        date: "Wed, 31 Jan 2024 00:00:00 GMT",
      },
      data: JSON.stringify(
        args.method === "POST"
          ? { ...pending, status: "CANCELLED", cancellationAllowed: false }
          : pending,
      ),
    };
  });
  const transport = createTransport({ request: wire });
  const { session, store } = createBankStore({
    tabs: memoryTabs(),
    request: (args, ...rest) => {
      if (args.path === "/auth/refresh") return { status: 200, data: access() };
      if (args.path === "/auth/me") return { status: 200, data: customer };
      return transport(args, ...rest);
    },
  });
  await session.restore("customer");
  const renderPage = () =>
    render(
      <StrictMode>
        <Provider store={store}>
          <CustomerContext.Provider
            value={{
              session,
              identity: customer,
              userId: customer.userId,
              revealed: false,
            }}
          >
            <MemoryRouter initialEntries={[path]}>
              <Loans />
            </MemoryRouter>
          </CustomerContext.Provider>
        </Provider>
      </StrictMode>,
    );
  const user = userEvent.setup();
  const first = renderPage();
  await user.click(
    await screen.findByRole("button", { name: "Cancel application" }),
  );
  const confirm = screen.getByRole("button", { name: "Confirm cancellation" });
  await user.dblClick(confirm);
  await vi.waitFor(() =>
    expect(
      wire.mock.calls.filter(([args]) => args.method === "POST"),
    ).toHaveLength(1),
  );
  first.unmount();
  renderPage();
  await screen.findByText("Pending review");
  expect(
    screen.queryByRole("button", { name: "Cancel application" }),
  ).toBeNull();
  gate.resolve();
  expect(await screen.findByText("Application cancelled")).toBeVisible();
  expect(
    wire.mock.calls.filter(([args]) => args.method === "POST"),
  ).toHaveLength(1);
  session.dispose();
});
