import "./workspace.css";
import { Building2, House, ListChecks } from "lucide-react";
import { useNavigate, useParams } from "react-router";
import { Workspace } from "@/shared/layouts/workspace";
import {
  BranchContext,
  branchPath,
  hasAssignment,
  useScopedBranch,
} from "./branch-context";

export function ManagerWorkspace({
  identity,
  assignmentSource,
  generation,
  ...props
}) {
  const { branchId } = useParams();
  const navigate = useNavigate();
  const result = useScopedBranch({
    identity,
    generation,
    branchId,
    source: assignmentSource,
  });
  const assigned = hasAssignment(result, branchId);
  const items = [
    { label: "Dashboard", icon: House, to: "/manager/dashboard" },
    {
      label: "Branch dashboard",
      icon: Building2,
      to: assigned ? branchPath(branchId) : undefined,
    },
    {
      label: "Work queue",
      icon: ListChecks,
      to: assigned ? branchPath(branchId, "work-queue") : undefined,
    },
  ];
  const selector = (
    <label className="branch-selector">
      Branch
      <select
        className="input"
        value={assigned ? branchId : ""}
        disabled={result.status !== "assigned"}
        onChange={(event) =>
          navigate(
            event.target.value
              ? branchPath(event.target.value)
              : "/manager/dashboard",
          )
        }
      >
        <option value="">
          {result.status === "pending"
            ? "Checking assignments…"
            : result.status === "assigned"
              ? "Select a branch"
              : "No verified assignment"}
        </option>
        {result.status === "assigned" &&
          result.branches.map(({ id, label }) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
      </select>
    </label>
  );
  return (
    <BranchContext.Provider value={{ branchId, assigned, result }}>
      <Workspace
        {...props}
        density="manager"
        title="Manager workspace"
        home="/manager/dashboard"
        items={items}
        identity={identity}
        context={selector}
      />
    </BranchContext.Provider>
  );
}
