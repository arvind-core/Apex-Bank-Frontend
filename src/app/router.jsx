import { lazy, Suspense } from "react";
import { createBrowserRouter } from "react-router";
import { Landing } from "@/features/public";
import { SignInEntry } from "@/features/auth";
import { RoleGate } from "./session-view";
import {
  Root,
  RoleLoading,
  FocusedWorkspace,
  MissingPage,
  RouteError,
} from "./route-views";

const customer = () => import("@/features/customer/index.js");
const manager = () => import("@/features/manager/index.js");
const admin = () => import("@/features/admin/index.js");
const defer = (load, component) =>
  lazy(async () => ({ default: (await load())[component] }));

const CustomerWorkspace = defer(customer, "CustomerWorkspace");
const ManagerWorkspace = defer(manager, "ManagerWorkspace");
const AdminWorkspace = defer(admin, "AdminWorkspace");
const CustomerDashboard = defer(customer, "Dashboard");
const ManagerDashboard = defer(manager, "Dashboard");
const WorkQueue = defer(manager, "WorkQueue");
const AdminDashboard = defer(admin, "Dashboard");

export function buildRoutes({ theme, session, assignmentSource }) {
  function roleRoute(role, audience, Workspace, pages) {
    return {
      path: role.toLowerCase(),
      element: (
        <RoleGate role={role} audience={audience} session={session}>
          {(identity) => (
            <Suspense fallback={<RoleLoading />}>
              <FocusedWorkspace>
                <Workspace
                  key={identity.userId}
                  identity={identity}
                  theme={theme}
                  onSignOut={session.signOut}
                  assignmentSource={assignmentSource}
                />
              </FocusedWorkspace>
            </Suspense>
          )}
        </RoleGate>
      ),
      children: pages,
    };
  }
  const page = (path, Component, title, documentTitle) => ({
    path,
    element: <Component />,
    handle: { title, documentTitle: `${documentTitle} | Apex Bank` },
  });
  return [
    {
      element: <Root session={session} />,
      errorElement: <RouteError />,
      children: [
        { index: true, element: <Landing theme={theme} /> },
        {
          path: "login",
          element: <SignInEntry theme={theme} />,
          handle: { documentTitle: "Customer sign in | Apex Bank" },
        },
        {
          path: "employee/login",
          element: <SignInEntry employee theme={theme} />,
          handle: { documentTitle: "Employee sign in | Apex Bank" },
        },
        roleRoute("CUSTOMER", "customer", CustomerWorkspace, [
          page(
            "dashboard",
            CustomerDashboard,
            "Dashboard",
            "Customer dashboard",
          ),
        ]),
        roleRoute("MANAGER", "employee", ManagerWorkspace, [
          page("dashboard", ManagerDashboard, "Dashboard", "Manager dashboard"),
          page(
            "branches/:branchId/dashboard",
            ManagerDashboard,
            "Branch dashboard",
            "Branch dashboard",
          ),
          page(
            "branches/:branchId/work-queue",
            WorkQueue,
            "Work queue",
            "Branch work queue",
          ),
        ]),
        roleRoute("ADMIN", "employee", AdminWorkspace, [
          page("dashboard", AdminDashboard, "Dashboard", "Admin dashboard"),
        ]),
        {
          path: "*",
          element: <MissingPage />,
          handle: { documentTitle: "Page not found | Apex Bank" },
        },
      ],
    },
  ];
}

export function createBankRouter(options) {
  return createBrowserRouter(buildRoutes(options));
}
