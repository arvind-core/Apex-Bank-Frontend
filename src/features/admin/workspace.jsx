import "./workspace.css";
import { useLayoutEffect, useState } from "react";
import { useSelector } from "react-redux";
import { NavLink, useLocation } from "react-router";
import { Building2, House, Landmark, ListChecks, Settings } from "lucide-react";
import { Workspace } from "@/shared/layouts/workspace";
import { MissingPage } from "@/app/route-views";
import {
  adminHome,
  financeHome,
  ledgerHome,
  activityHome,
  fundingHome,
  adminRoute,
  branchDirectory,
  managerDirectory,
  newEmployee,
  invitations,
  configurationHome,
  configurationHistory,
  productHome,
  auditHome,
  auditExportPage,
} from "@/shared/navigation/admin-paths";
import { StatePanel } from "@/shared/ui/feedback";
import { AdminContext } from "./context";
import { AdminBell } from "./notifications";

const items = [
  { label: "Dashboard", icon: House, to: adminHome },
  { label: "Organization", icon: Building2, to: branchDirectory, end: false },
  { label: "Finance", icon: Landmark, to: financeHome, end: false },
  {
    label: "Bank Configuration",
    icon: Settings,
    to: configurationHome,
    end: false,
  },
  { label: "Audit & Exports", icon: ListChecks, to: auditHome, end: false },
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
  const funding =
    pathname === fundingHome || pathname.startsWith(fundingHome + "/");
  const finance = funding || pathname.startsWith(financeHome);
  const products = pathname.startsWith(productHome);
  const configuration = products || pathname.startsWith(configurationHome);
  const audit = pathname.startsWith(auditHome);
  const navigation = items.map((item) =>
    (funding && item.to === financeHome) ||
    (personnel && item.to === branchDirectory) ||
    (products && item.to === configurationHome)
      ? { ...item, also: pathname }
      : item,
  );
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
          finance ? (
            <nav aria-label="Finance sections" className="admin-section-nav">
              <NavLink
                to={financeHome}
                end={
                  pathname !== financeHome &&
                  !pathname.startsWith(financeHome + "/branches/")
                }
              >
                Financial overview
              </NavLink>
              <NavLink to={ledgerHome}>Central Ledger</NavLink>
              <NavLink to={activityHome}>Financial activity</NavLink>
              <NavLink to={fundingHome}>Funding requests</NavLink>
            </nav>
          ) : configuration ? (
            <nav
              aria-label="Configuration sections"
              className="admin-section-nav"
            >
              <NavLink
                to={configurationHome}
                end={pathname === configurationHistory}
              >
                Policy catalog
              </NavLink>
              <NavLink to={configurationHistory}>Configuration history</NavLink>
              <NavLink to={productHome}>Loan products</NavLink>
            </nav>
          ) : audit ? (
            <nav aria-label="Audit sections" className="admin-section-nav">
              <NavLink
                to={auditHome}
                end={
                  pathname === auditExportPage ||
                  pathname.startsWith(auditHome + "/exports/")
                }
              >
                Audit search
              </NavLink>
              <NavLink to={auditExportPage}>Request CSV</NavLink>
            </nav>
          ) : (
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
          )
        }
        notifications={handle && <AdminBell key={handle.key} />}
        context={<span className="admin-role">Bank administration</span>}
        staffIdentity={identity}
      />
    </AdminContext.Provider>
  );
}
