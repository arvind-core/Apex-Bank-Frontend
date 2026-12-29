import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { Provider } from "react-redux";
import { createMemoryRouter, RouterProvider } from "react-router";
import { expect, it, vi } from "vitest";
import { buildRoutes } from "@/app/router";
import { createBankStore } from "@/app/store";
import {
  accountPage,
  createdAccount,
  openingBranches,
  openingTypes,
} from "./customer-data";
import { access, admin, customer, deferred, memoryTabs } from "./fixtures";
import { readAdminJson } from "@/shared/http/admin-response";
import { bank } from "./admin-finance-data";

const openingPath = "/customer/accounts/open";

function renderOpening(identity = customer) {
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const sent = deferred();
  const result = deferred();
  const request = vi.fn(({ path, method }) => {
    if (path === "/auth/refresh" || path === "/auth/employee/refresh")
      return { status: 200, data: access() };
    if (path === "/auth/me") return { status: 200, data: identity };
    if (path === "/notifications/unread-count" && identity.role === "ADMIN")
      return { status: 200, data: { count: 0 } };
    if (
      path === "/admin/dashboard/financial-summary" &&
      identity.role === "ADMIN"
    )
      return {
        status: 200,
        data: readAdminJson(JSON.stringify(bank), "bankSummary"),
      };
    if (path === "/account-types") return { status: 200, data: openingTypes() };
    if (path === "/branches")
      return { status: 200, data: { items: openingBranches } };
    if (path === "/accounts" && method === "GET")
      return { status: 200, data: accountPage([]) };
    if (path === "/accounts" && method === "POST") {
      sent.resolve();
      return result.promise;
    }
    throw new Error("Unexpected request");
  });
  const { store, session } = createBankStore({ request, tabs: memoryTabs() });
  const theme = { get: () => "dark", set: vi.fn(), subscribe: () => () => {} };
  const routes = buildRoutes({ session, theme });
  const router = createMemoryRouter(routes, {
    initialEntries: [
      identity.role === "CUSTOMER" ? openingPath : "/admin/dashboard",
    ],
  });
  render(
    <StrictMode>
      <Provider store={store}>
        <RouterProvider router={router} />
      </Provider>
    </StrictMode>,
  );
  return {
    router,
    session,
    sent,
    result,
    request,
    writes: () =>
      request.mock.calls
        .map(([request]) => request)
        .filter(
          ({ path, method }) => path === "/accounts" && method === "POST",
        ),
  };
}

it("shows explicit review and preserves one in-flight opening across StrictMode and route remounts", async () => {
  // Measure the opening flow after the lazy workspace module is available.
  await import("@/features/customer/index.js");
  const app = renderOpening();
  const user = userEvent.setup();
  const main = () => within(screen.getByRole("main"));
  const type = await screen.findByRole("radio", { name: /^Savings Account/ });
  const branch = await screen.findByRole("radio", {
    name: /^Sample Central Branch/,
  });
  expect(type).not.toBeChecked();
  expect(branch).not.toBeChecked();
  await user.click(type);
  await user.click(branch);
  const next = main().getByRole("button", { name: "Review selection" });
  next.focus();
  await user.keyboard("{Enter>3/}");
  expect(
    await screen.findByRole("heading", { name: "Review account opening" }),
  ).toHaveFocus();
  expect(app.writes()).toHaveLength(0);
  await user.click(main().getByRole("button", { name: "Edit" }));
  expect(screen.getByRole("heading", { name: "Open account" })).toHaveFocus();
  expect(
    screen.getByRole("radio", { name: /^Sample Central Branch/ }),
  ).toBeChecked();
  await user.click(main().getByRole("button", { name: "Review selection" }));
  const confirm = await screen.findByRole("button", {
    name: "Open account",
    exact: true,
  });
  await user.dblClick(confirm);
  await app.sent.promise;
  expect(app.writes()).toHaveLength(1);
  await user.click(main().getByRole("link", { name: "Back to accounts" }));
  await screen.findByRole("heading", { name: "Accounts", level: 1 });
  await user.click(
    main().getByRole("link", { name: "Continue account opening" }),
  );
  expect(
    await screen.findByRole("heading", { name: "Opening account" }),
  ).toHaveFocus();
  await act(() => app.router.navigate("/"));
  await act(async () =>
    app.result.resolve({ status: 201, data: createdAccount() }),
  );
  expect(app.router.state.location.pathname).toBe("/");
  await act(() => app.router.navigate(openingPath));
  expect(
    await screen.findByRole("heading", { name: "Account opened" }),
  ).toHaveFocus();
  expect(main().getByText("Ending in 0001")).toBeInTheDocument();
  expect(main().getByText("Amount hidden")).toBeInTheDocument();
  expect(document.body.innerHTML).not.toContain(createdAccount().accountNumber);
  expect(app.writes()).toHaveLength(1);
  expect(
    app.request.mock.calls.some(([{ path }]) => path === "/accounts/open"),
  ).toBe(false);
  await act(() => app.session.dispose());
});

it("never mounts the opening flow for an already verified employee", async () => {
  const app = renderOpening(admin);
  await screen.findByRole("heading", { name: "Admin dashboard" });
  await screen.findByRole("button", { name: "Notifications, 0 unread" });
  await act(() => app.router.navigate(openingPath));
  expect(
    await screen.findByRole("heading", { name: "Access forbidden" }),
  ).toBeVisible();
  expect(app.request.mock.calls.map(([{ path }]) => path)).toEqual([
    "/auth/employee/refresh",
    "/auth/me",
    "/notifications/unread-count",
    "/admin/dashboard/financial-summary",
  ]);
  await act(() => app.session.dispose());
});
