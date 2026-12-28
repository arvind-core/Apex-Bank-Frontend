import "./workspace.css";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useSelector } from "react-redux";
import {
  Activity,
  Building2,
  ClipboardCheck,
  House,
  ListChecks,
  Users,
  Wallet,
} from "lucide-react";
import { useLocation, useNavigate, useParams } from "react-router";
import { Workspace } from "@/shared/layouts/workspace";
import {
  branchPath,
  isManagerBranchPath,
  managerHome,
  managerSections,
} from "@/shared/navigation/manager-paths";
import { ManagerBell } from "./notifications";
import { BranchContext, useTestAssignments } from "./branch-context";
import { useAssignments } from "./queries";

const fallback = { status: "pending", branches: [] };
const defaultSubscribe = () => () => {};
const defaultSnapshot = () => fallback;
const icons = {
  dashboard: Building2,
  "work-queue": ListChecks,
  customers: Users,
  "customer-activity": Activity,
  "financial-movements": Wallet,
};

export function ManagerWorkspace({
  identity,
  assignmentSource,
  session,
  ...props
}) {
  const revision = useSelector((state) => state.auth.revision);
  const { branchId } = useParams();
  const { pathname, search, hash } = useLocation();
  const showScope = branchId !== undefined || pathname === managerHome;
  const inbox = pathname.startsWith("/manager/notifications");
  const malformed =
    branchId !== undefined &&
    (!isManagerBranchPath(pathname) || !!search || !!hash);
  return (
    <ScopedWorkspace
      key={`${revision}:${branchId}:${malformed}:${showScope}`}
      {...{
        identity,
        assignmentSource,
        session,
        revision,
        branchId,
        malformed,
        showScope,
        inbox,
      }}
      {...props}
    />
  );
}

function ScopedWorkspace({
  identity,
  assignmentSource,
  session,
  revision,
  branchId,
  malformed,
  showScope,
  inbox,
  ...props
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const latest = useRef(location.pathname);
  useLayoutEffect(() => {
    latest.current = location.pathname;
  }, [location.pathname]);
  const [handle, setHandle] = useState(null);
  useLayoutEffect(() => {
    if (assignmentSource || malformed || !(showScope || inbox)) return;
    const onBrowserRoute = window.location.pathname === latest.current;
    const scope = session.manager.open(branchId, () =>
      onBrowserRoute
        ? window.location.pathname +
          window.location.search +
          window.location.hash
        : latest.current,
    );
    setHandle(scope);
    return () => scope?.close();
  }, [assignmentSource, branchId, malformed, session, showScope, inbox]);
  const query = useAssignments(handle);
  const snapshot = useSyncExternalStore(
    handle?.subscribe ?? defaultSubscribe,
    handle?.snapshot ?? defaultSnapshot,
  );
  const seam = useTestAssignments({
    identity,
    generation: revision,
    branchId,
    source: assignmentSource,
  });
  const result = malformed
    ? { status: "malformed", branches: [] }
    : assignmentSource
      ? seam
      : snapshot;
  const selected =
    result.status === "assigned" &&
    result.branches.find((item) => item.branchId === branchId);
  const soleBranch =
    result.status === "assigned" && result.branches.length === 1
      ? result.branches[0].branchId
      : null;
  useEffect(() => {
    if (!assignmentSource && location.pathname === managerHome && soleBranch)
      navigate(branchPath(soleBranch), { replace: true });
  }, [assignmentSource, location.pathname, navigate, soleBranch]);
  useEffect(() => {
    if (!handle) return;
    const refresh = () => {
      if (
        ["assigned", "unavailable", "denied"].includes(handle.snapshot().status)
      )
        void handle.revalidate();
    };
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
    };
  }, [handle]);
  const items = [
    { label: "Dashboard", icon: House, to: managerHome },
    ...Object.entries(managerSections).map(([page, label]) => ({
      label,
      icon: icons[page] ?? ClipboardCheck,
      to: selected ? branchPath(branchId, page) : undefined,
      end: false,
    })),
  ];
  const selector = (
    <label className="branch-selector">
      Branch
      <select
        className="input"
        value={selected ? branchId : ""}
        disabled={!result.branches.length}
        onChange={(event) => {
          const next = event.target.value;
          if (next === branchId) return;
          handle?.close();
          navigate(next ? branchPath(next) : managerHome);
        }}
      >
        <option value="">
          {result.status === "pending"
            ? "Checking assignments…"
            : result.branches.length
              ? "Select a branch"
              : "No verified assignment"}
        </option>
        {result.branches.map((item) => (
          <option
            key={item.branchId}
            value={item.branchId}
            disabled={result.status === "denied" && item.branchId === branchId}
          >
            {[item.name, item.branchCode, item.ifsc]
              .filter(Boolean)
              .join(" · ")}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <BranchContext.Provider
      value={{ branchId, selected, result, handle, retry: query.refresh }}
    >
      <Workspace
        {...props}
        density="manager"
        title="Manager workspace"
        home={managerHome}
        items={items}
        identity={identity}
        notifications={handle && <ManagerBell key={result.noticeScope} />}
        context={showScope ? selector : undefined}
      />
    </BranchContext.Provider>
  );
}
