import { errorMessage, label } from "./labels";
import { Link } from "react-router";
import {
  BankTime,
  DataPairs,
  DataTable,
  FilterBar,
  Pager,
} from "@/features/manager";
import { Button } from "@/shared/ui/button";
import { Skeleton, StatePanel } from "@/shared/ui/feedback";
import { branchDetails, managerDetails } from "@/shared/navigation/admin-paths";

export { DataPairs, DataTable, FilterBar, Pager };
export const Status = ({ value }) => (
  <span className="admin-status">{label(value)}</span>
);
export const Time = ({ value }) =>
  value ? (
    <>
      <BankTime value={value} /> IST
    </>
  ) : (
    "—"
  );
export const Ref = ({ value }) => (
  <span className="admin-reference">{value}</span>
);
export const ManagerLink = ({ item }) =>
  item ? (
    <Link to={managerDetails(item.managerId)}>
      {item.fullName} · {item.employeeNumber}
    </Link>
  ) : (
    "No current Manager"
  );
export const BranchLink = ({ item }) => (
  <Link to={branchDetails(item.branchId)}>
    {item.branchCode} · {item.name}
  </Link>
);

export const ErrorText = ({ error }) =>
  error && error.code !== "CANCELLED" ? (
    <p role="alert" className="feedback-error">
      {errorMessage(error)}
    </p>
  ) : null;

export function ReadView({
  query,
  heading = "Bank record unavailable",
  loading = "Loading bank records…",
  children,
}) {
  if (query.isError)
    return (
      <StatePanel
        heading={heading}
        error
        action={
          <Button
            variant="secondary"
            disabled={query.retryDisabled}
            onClick={query.refresh}
          >
            Check again
          </Button>
        }
      >
        {errorMessage(query.error)}
      </StatePanel>
    );
  if (!query.data) return <Skeleton label={loading} />;
  return (
    <>
      {query.isFetching && <p role="status">Refreshing bank records…</p>}
      {children(query.data)}
    </>
  );
}
