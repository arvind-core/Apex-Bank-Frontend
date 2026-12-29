import axios from "axios";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { Provider } from "react-redux";
import { createMemoryRouter, RouterProvider } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { buildRoutes } from "@/app/router";
import { createBankStore } from "@/app/store";
import { createTransport } from "@/shared/http/client";
import { Button } from "@/shared/ui/button";
import { Field, Input } from "@/shared/ui/form";
import { StatusBadge } from "@/shared/ui/feedback";
import { ConfirmDialog } from "@/shared/ui/overlay";
import { createTheme } from "@/shared/ui/theme-state";
import { access, deferred, manager, memoryTabs } from "./fixtures";
import {
  assignedPath,
  branches,
  north,
  scoped,
  snapshot,
} from "./manager-data";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function formFixture() {
  return z.object({
    name: z.string().min(2, "Enter at least two characters."),
  });
}
function TestForm({ onSubmit }) {
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm({
    resolver: zodResolver(formFixture()),
    defaultValues: { name: "" },
  });
  return (
    <form onSubmit={handleSubmit(onSubmit)}>
      <Field label="Name" help="Your display name" error={errors.name?.message}>
        <Input {...register("name")} />
      </Field>
      <Button type="submit">Save</Button>
    </form>
  );
}

describe("accessible primitives", () => {
  it("connects the Zod error and help to the registered input and submits only valid data", async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    render(<TestForm onSubmit={onSubmit} />);
    const input = screen.getByRole("textbox", { name: "Name" });
    expect(input).toHaveAccessibleDescription("Your display name");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Enter at least two characters.",
    );
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAccessibleDescription(
      "Your display name Enter at least two characters.",
    );
    expect(onSubmit).not.toHaveBeenCalled();
    await user.type(input, "Demo");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSubmit.mock.calls[0][0]).toEqual({ name: "Demo" });
  });

  it("restores focus after Escape and keeps a failed confirmation visible without duplicate submission", async () => {
    const result = deferred();
    const onConfirm = vi.fn(async () => {
      await result.promise;
      throw new Error("failed");
    });
    const user = userEvent.setup();
    render(
      <ConfirmDialog
        trigger={<Button>Review choice</Button>}
        title="Confirm change"
        description="Review before continuing."
        confirmLabel="Confirm"
        onConfirm={onConfirm}
      />,
    );
    const trigger = screen.getByRole("button", { name: "Review choice" });
    await user.click(trigger);
    expect(screen.getByRole("dialog")).toHaveAccessibleName("Confirm change");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() => expect(trigger).toHaveFocus());
    await user.click(trigger);
    await user.dblClick(screen.getByRole("button", { name: "Confirm" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    result.resolve();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The request could not be confirmed.",
    );
  });

  it("falls back for unknown statuses without displaying the backend value", () => {
    render(
      <>
        <StatusBadge status="ACTIVE" />
        <StatusBadge status="toString" />
      </>,
    );
    expect(screen.getByText("Active")).toBeVisible();
    expect(screen.getByText("Unknown status")).toBeVisible();
  });
});

function renderRoute(
  path,
  {
    assignmentSource,
    extend,
    identity = manager,
    bankReply,
    reactStrictMode,
  } = {},
) {
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const adapter = vi.fn(async ({ url }) => ({
    status: 200,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
    },
    data: JSON.stringify(
      bankReply?.(url) ?? (url.endsWith("/me") ? identity : access()),
    ),
  }));
  const { store, session } = createBankStore({
    request: createTransport(axios.create({ adapter })),
    tabs: memoryTabs(),
  });
  const theme = { get: () => "dark", set: vi.fn(), subscribe: () => () => {} };
  const routes = buildRoutes({ session, theme, assignmentSource });
  extend?.(routes[0].children);
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <Provider store={store}>
      <RouterProvider router={router} />
    </Provider>,
    { reactStrictMode },
  );
  return { adapter, router };
}

describe("guarded Manager branch routing", () => {
  it("loads the assigned branch dashboard once when StrictMode replays effects", async () => {
    const dashboard = scoped(north, "dashboard");
    const { adapter } = renderRoute(dashboard.slice("/api/v1".length), {
      reactStrictMode: true,
      bankReply: (url) =>
        ({
          [assignedPath]: { branches: [branches[0]] },
          [dashboard]: snapshot(north),
        })[url],
    });

    expect(
      await screen.findByRole("heading", { name: branches[0].name }),
    ).toBeVisible();
    expect(
      adapter.mock.calls.filter(([call]) => call.url === dashboard),
    ).toHaveLength(1);
  });

  it("cancels a delayed branch read when the URL changes and hides unverified branches", async () => {
    const slow = deferred();
    const branches = [
      { id: A, label: "Sample North branch" },
      { id: B, label: "Sample South branch" },
    ];
    const source = vi.fn(({ branchId }) =>
      branchId === A
        ? slow.promise
        : Promise.resolve({ status: "assigned", branches }),
    );
    const { adapter, router } = renderRoute(
      `/manager/branches/${A}/dashboard`,
      { assignmentSource: source },
    );
    expect(
      screen.queryByRole("navigation", { name: "Workspace navigation" }),
    ).not.toBeInTheDocument();
    expect(
      await screen.findByText("Checking branch assignments…", {
        selector: ".skeleton span",
      }),
    ).toBeVisible();
    const [first] = source.mock.calls[0];
    expect(first.branchId).toBe(A);
    expect(first.identity).toEqual(manager);
    expect(
      screen.queryByRole("link", { name: "Work queue" }),
    ).not.toBeInTheDocument();
    await act(() => router.navigate(`/manager/branches/${B}/dashboard`));
    expect(
      await screen.findByRole("heading", { name: "Priority work" }),
    ).toBeVisible();
    expect(first.signal.aborted).toBe(true);
    expect(screen.getByRole("combobox", { name: "Branch" })).toHaveValue(B);
    await act(async () => {
      slow.resolve({ status: "denied" });
    });
    expect(
      screen.queryByRole("heading", { name: "Branch access denied" }),
    ).not.toBeInTheDocument();
    const queue = screen.getByRole("link", { name: "View work queue" });
    await userEvent.click(queue);
    expect(
      await screen.findByRole("heading", { name: "Branch work queue" }),
    ).toBeVisible();
    const nav = screen.getByRole("navigation", {
      name: "Workspace navigation",
    });
    expect(
      within(nav).getByRole("link", { name: "Work queue" }),
    ).toHaveAttribute("aria-current", "page");
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Branch" }),
      A,
    );
    expect(
      await screen.findByRole("heading", { name: "Branch access denied" }),
    ).toBeVisible();
    expect(router.state.location.pathname).toBe(
      `/manager/branches/${A}/dashboard`,
    );
    expect(adapter.mock.calls.map(([config]) => config.url)).toEqual([
      "/api/v1/auth/employee/refresh",
      "/api/v1/auth/me",
    ]);
  });

  it("shows an explicit empty assignment state", async () => {
    renderRoute("/manager/dashboard", {
      assignmentSource: async () => ({ status: "empty" }),
    });
    expect(
      await screen.findByRole("heading", {
        name: "No verified branch assignments",
      }),
    ).toBeVisible();
    expect(screen.getByRole("combobox", { name: "Branch" })).toBeDisabled();
  });

  it("uses the root error boundary for failed route loads", async () => {
    renderRoute("/load-failure", {
      extend: (children) =>
        children.unshift({
          path: "load-failure",
          loader: () => {
            throw new Response("private failure fixture", { status: 500 });
          },
          hydrateFallbackElement: <p>Loading route…</p>,
        }),
    });
    expect(
      await screen.findByRole("heading", { name: "Unable to open this page" }),
    ).toBeVisible();
    expect(
      screen.queryByText("private failure fixture"),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Back to Apex Bank" }),
    ).toHaveAttribute("href", "/");
  });
});

describe("theme state", () => {
  it("handles invalid and blocked storage and listens to OS changes only in System mode", () => {
    const document = window.document.implementation.createHTMLDocument();
    const media = new EventTarget();
    media.matches = true;
    const browser = Object.assign(new EventTarget(), {
      matchMedia: () => media,
      document,
    });
    Object.defineProperty(browser, "localStorage", {
      get: () => {
        throw new Error("blocked");
      },
    });
    const theme = createTheme(browser);
    expect(document.documentElement.dataset.theme).toBe("dark");
    theme.set("system");
    expect(document.documentElement.dataset.theme).toBe("light");
    media.matches = false;
    media.dispatchEvent(new Event("change"));
    expect(document.documentElement.dataset.theme).toBe("dark");
    theme.set("light");
    media.dispatchEvent(new Event("change"));
    expect(document.documentElement.dataset.theme).toBe("light");
    theme.set("invalid");
    expect(document.documentElement.dataset.theme).toBe("dark");
    theme.dispose();
  });
});
