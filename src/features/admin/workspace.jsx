import "./workspace.css";
import { useLayoutEffect, useState } from "react";
import { useSelector } from "react-redux";
import { NavLink, useLocation } from "react-router";
import { Building2, House, Landmark, ListChecks, Settings } from "lucide-react";
import { Workspace } from "@/shared/layouts/workspace";
import { MissingPage } from "@/app/route-views";
import {
  adminHome,
  adminRoute,
  branchDirectory,
  managerDirectory,
  newEmployee,
  invitations,
} from "@/shared/navigation/admin-paths";
import { StatePanel } from "@/shared/ui/feedback";
import { AdminContext } from "./context";
import { AdminBell } from "./notifications";

const items = [
  { label: "Dashboard", icon: House, to: adminHome },
  { label: "Organization", icon: Building2, to: branchDirectory, end: false },
  { label: "Finance", icon: Landmark },
  { label: "Bank Configuration", icon: Settings },
  { label: "Audit & Exports", icon: ListChecks },
];

export function AdminWorkspace({ session, identity, ...props }) {
  const { pathname, search, hash, key } = useLocation();
  const revision = useSelector((state) => state.auth.revision);
  if (!adminRoute(pathname) || search || hash) return <MissingPage />;
  return (
    <AdminScope
      key={key}
      revision={revision}
      {...props}
      identity={identity}
      session={session}
      pathname={pathname}
    />
  );
}

function AdminScope({ session, pathname, identity, revision, ...props }) {
  const [scopeState, setScopeState] = useState(null);
  const handle = scopeState?.revision === revision ? scopeState.handle : null;
  useLayoutEffect(() => {
    const browserRoute = window.location.pathname === pathname;
    const scope = session.admin.open(
      pathname,
      () =>
        !browserRoute ||
        (window.location.pathname === pathname &&
          !window.location.search &&
          !window.location.hash),
    );
    let mounted = true;
    queueMicrotask(() => {
      if (mounted) setScopeState({ revision, handle: scope });
    });
    return () => {
      mounted = false;
      scope?.close();
    };
  }, [session, pathname, revision]);
  const personnel =
    pathname === newEmployee ||
    pathname === invitations ||
    pathname === managerDirectory ||
    pathname.startsWith(managerDirectory + "/");
  const organization =
    personnel ||
    pathname === branchDirectory ||
    pathname.startsWith(branchDirectory + "/");
  const navigation = personnel
    ? items.map((item) =>
        item.to === branchDirectory ? { ...item, also: pathname } : item,
      )
    : items;
  // The employee password workflow owns its credential renewal. Keep its
  // outlet mounted while the organization and inbox permit scope is replaced.
  if (!handle && pathname !== "/admin/security")
    return (
      <main id="main" tabIndex={-1}>
        <StatePanel heading="Opening Admin workspace" />
      </main>
    );
  return (
    <AdminContext.Provider value={handle}>
      <Workspace
        {...props}
        density="admin"
        title="Admin workspace"
        home={adminHome}
        items={navigation}
        sectionNav={
          organization && (
            <nav
              aria-label="Organization sections"
              className="admin-section-nav"
            >
              <NavLink to={branchDirectory}>Branches</NavLink>
              {personnel && !pathname.startsWith(managerDirectory) ? (
                <NavLink to={managerDirectory} aria-current="page">
                  Personnel
                </NavLink>
              ) : (
                <NavLink to={managerDirectory}>Personnel</NavLink>
              )}
            </nav>
          )
        }
        notifications={handle && <AdminBell key={handle.key} />}
        context={<span className="admin-role">Bank administration</span>}
        staffIdentity={identity}
      />
    </AdminContext.Provider>
  );
}
