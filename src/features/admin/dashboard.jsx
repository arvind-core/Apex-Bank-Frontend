import { FinancialOverview } from "./finance/overview";
import { Link } from "react-router";
import {
  adminInbox,
  branchDirectory,
  invitations,
  managerDirectory,
  newEmployee,
} from "@/shared/navigation/admin-paths";
import { Button } from "@/shared/ui/button";

export function Dashboard() {
  return (
    <div className="admin-flow">
      <h1>Admin dashboard</h1>
      <FinancialOverview dashboard />
      <div className="workspace-regions">
        <section className="manager-card admin-flow">
          <h2>Organization</h2>
          <p>
            View branches, review Manager assignments and track branch
            consolidation.
          </p>
          <div className="manager-bar">
            <Button asChild>
              <Link to={branchDirectory}>Branch directory</Link>
            </Button>
            <Button asChild variant="secondary">
              <Link to={managerDirectory}>Manager directory</Link>
            </Button>
          </div>
        </section>
        <section className="manager-card admin-flow">
          <h2>Employee access</h2>
          <p>
            Provision a Manager or Admin and manage pending employee
            invitations.
          </p>
          <div className="manager-bar">
            <Button asChild variant="secondary">
              <Link to={newEmployee}>Provision employee</Link>
            </Button>
            <Button asChild variant="secondary">
              <Link to={invitations}>Manage invitations</Link>
            </Button>
          </div>
        </section>
        <section className="manager-card admin-flow">
          <h2>Notifications</h2>
          <Link to={adminInbox}>Open your inbox</Link>
        </section>
      </div>
    </div>
  );
}
