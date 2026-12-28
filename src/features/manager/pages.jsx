import { Link, useLocation, useParams } from "react-router";
import { Button } from "@/shared/ui/button";
import { Skeleton, StatePanel } from "@/shared/ui/feedback";
import {
  branchPath,
  managerDetails,
  managerHome,
  managerSections,
} from "@/shared/navigation/manager-paths";
import { useBranch } from "./branch-context";
import { BranchDashboard, Movements, WorkQueue } from "./dashboard";
import { Customers, CustomerDetail, CustomerActivity } from "./customers";
import { isProduct } from "@/shared/http/manager-paths";
import { ProductList, ProductDetail } from "./products";
import { ReviewList, ReviewDetail } from "./reviews";

function BranchMessage() {
  const { result, branchId, retry } = useBranch();
  if (result.status === "pending")
    return <Skeleton label="Checking branch assignments…" />;
  if (result.status === "unavailable")
    return (
      <StatePanel
        error
        heading="Branch assignments unavailable"
        action={
          <Button variant="secondary" onClick={retry}>
            Check assignments again
          </Button>
        }
      >
        The assigned branches could not be verified.
      </StatePanel>
    );
  if (
    result.status === "malformed" ||
    (branchId && result.branches.length > 0) ||
    result.status === "denied"
  )
    return (
      <StatePanel
        error
        heading={
          result.status === "malformed"
            ? "Invalid branch address"
            : "Branch access denied"
        }
        action={<Link to={managerHome}>Return to Manager dashboard</Link>}
      >
        Access requires a current assignment to the selected branch.
      </StatePanel>
    );
  if (!result.branches.length)
    return (
      <StatePanel heading="No verified branch assignments">
        The bank has no active branches assigned to this Manager.
      </StatePanel>
    );
  return (
    <StatePanel heading="Select a branch">
      Use the branch selector to open an assigned workspace.
    </StatePanel>
  );
}

export function Dashboard() {
  return (
    <>
      <h1>Manager dashboard</h1>
      <BranchMessage />
    </>
  );
}

const pages = {
  dashboard: BranchDashboard,
  "work-queue": WorkQueue,
  "financial-movements": Movements,
  customers: Customers,
  "customer-activity": CustomerActivity,
};

export function ManagerBranchPage() {
  const { pathname, key } = useLocation();
  const { resourceId } = useParams();
  const { selected, branchId, handle } = useBranch();
  const section = pathname.split("/")[4];
  const title =
    (resourceId ? managerDetails[section] : managerSections[section]) ??
    "Branch workspace";
  const Page = isProduct(section)
    ? resourceId
      ? ProductDetail
      : ProductList
    : resourceId
      ? section === "customers"
        ? CustomerDetail
        : ReviewDetail
      : (pages[section] ?? ReviewList);
  return (
    <>
      <h1>{section === "work-queue" ? "Branch work queue" : title}</h1>
      {!selected ? (
        <BranchMessage />
      ) : handle ? (
        <Page key={key} {...{ section, resourceId }} />
      ) : (
        section === "dashboard" && (
          <section aria-label="Priority work">
            <h2>Priority work</h2>
            <Link to={branchPath(branchId, "work-queue")}>View work queue</Link>
          </section>
        )
      )}
    </>
  );
}
