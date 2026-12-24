import { Link } from "react-router";
import { Button } from "@/shared/ui/button";
import { Skeleton, StatePanel } from "@/shared/ui/feedback";
import { branchPath, useBranch } from "./branch-context";

function BranchMessage({ branchId, status }) {
  if (status === "pending")
    return <Skeleton label="Checking branch assignments…" />;
  if (status === "unavailable")
    return (
      <StatePanel error heading="Branch assignments unavailable">
        Try returning to the Manager dashboard.
      </StatePanel>
    );
  if (status === "denied" || (branchId && status === "assigned"))
    return (
      <StatePanel
        error
        heading="Branch access denied"
        action={
          <Button asChild variant="secondary">
            <Link to="/manager/dashboard">Manager dashboard</Link>
          </Button>
        }
      >
        Access requires a verified assignment for this branch.
      </StatePanel>
    );
  return (
    <StatePanel
      heading={
        status === "assigned"
          ? "Select a branch"
          : "No verified branch assignments"
      }
    >
      {status === "assigned"
        ? "Use the branch selector to open an assigned workspace."
        : "A verified assignment is required to open branch information."}
    </StatePanel>
  );
}

export function Dashboard() {
  const { branchId, assigned, result } = useBranch();
  return (
    <>
      <h1>{branchId ? "Branch dashboard" : "Manager dashboard"}</h1>
      {assigned ? (
        <div className="workspace-regions manager-regions">
          <StatePanel
            heading="Priority work"
            action={
              <Button asChild variant="secondary">
                <Link to={branchPath(branchId, "work-queue")}>
                  View work queue
                </Link>
              </Button>
            }
          >
            Up to three priority requests will appear when branch work is
            available.
          </StatePanel>
          <StatePanel heading="Branch movements">
            Branch ledger activity is currently unavailable.
          </StatePanel>
        </div>
      ) : (
        <BranchMessage branchId={branchId} status={result.status} />
      )}
    </>
  );
}

export function WorkQueue() {
  const { branchId, assigned, result } = useBranch();
  return (
    <>
      <h1>Branch work queue</h1>
      {assigned ? (
        <StatePanel heading="Branch work">
          Branch work items are currently unavailable.
        </StatePanel>
      ) : (
        <BranchMessage branchId={branchId} status={result.status} />
      )}
    </>
  );
}
