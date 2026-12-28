import { choices, label } from "./labels";
import { useState } from "react";
import { Link, useParams } from "react-router";
import {
  assignmentFilters,
  assignmentStatuses,
  branchFilters,
  branchSorts,
  branchStatuses,
  employeeStatuses,
  historySorts,
  managerFilters,
  managerSorts,
  normalizeAdminSearch,
} from "@/shared/http/admin-paths";
import {
  branchDetails,
  branchDirectory,
  branchHistory,
  invitations,
  managerDetails,
  managerDirectory,
  managerHistory,
  newBranch,
  newEmployee,
} from "@/shared/navigation/admin-paths";
import { formatInr } from "@/shared/format";
import { Button } from "@/shared/ui/button";
import { StatePanel } from "@/shared/ui/feedback";
import { assignmentEligible } from "@/app/session/admin";
import { useAdminRead } from "./queries";
import {
  BranchLink,
  DataPairs,
  DataTable,
  FilterBar,
  ManagerLink,
  Pager,
  ReadView,
  Ref,
  Status,
  Time,
} from "./read-ui";

const defaultPage = { page: 0, pageSize: 20 };
const titles = {
  branchCode: "Branch code",
  name: "Branch name",
  status: "Status",
  createdAt: "Created",
  updatedAt: "Updated",
  employeeNumber: "Employee number",
  fullName: "Full name",
  userId: "Public login ID",
  assignedAt: "Assigned",
  endedAt: "Ended",
};
const sortField = (fields, initial) => ({
  key: "sort",
  title: "Sort by",
  initial,
  choices: fields.flatMap((field) => [
    [field + ",asc", titles[field] + " (ascending)"],
    [field + ",desc", titles[field] + " (descending)"],
  ]),
});
const branchFields = [
  {
    key: "q",
    title: "Search branch code or name",
    preserveWhitespace: true,
    normalize: normalizeAdminSearch,
  },
  { key: "status", title: "Branch status", choices: choices(branchStatuses) },
  sortField(branchSorts, "branchCode,asc"),
];
const managerFields = [
  {
    key: "q",
    title: "Search employee number, name or login ID",
    preserveWhitespace: true,
    normalize: normalizeAdminSearch,
  },
  {
    key: "status",
    title: "Employee status",
    choices: choices(employeeStatuses),
  },
  {
    key: "assignment",
    title: "Branch assignment",
    choices: choices(["ASSIGNED", "UNASSIGNED"]),
  },
  sortField(managerSorts, "employeeNumber,asc"),
];
const historyFields = [
  {
    key: "status",
    title: "Assignment status",
    choices: choices(assignmentStatuses),
  },
  sortField(historySorts, "assignedAt,desc"),
];

function Records({ path, fields, schema, children, size = 20, initial = {} }) {
  const [params, setParams] = useState({
    ...defaultPage,
    pageSize: size,
    ...initial,
  });
  const query = useAdminRead(path, params);
  return (
    <div className="admin-flow">
      <FilterBar
        fields={fields}
        applied={params}
        validate={(values) => schema.safeParse(values).success}
        onApply={(values) => setParams({ page: 0, pageSize: size, ...values })}
      />
      <ReadView query={query}>
        {(data) => (
          <>
            {children(data.items, query.isFetching)}
            <Pager
              data={data}
              change={(page) => setParams({ ...params, page })}
              maxPage={2147483647}
            />
          </>
        )}
      </ReadView>
    </div>
  );
}

const branchColumns = [
  {
    title: "Branch",
    render: (row) => (
      <>
        <BranchLink item={row} />
        <small>
          {row.ifsc} · {row.location.address}
        </small>
      </>
    ),
  },
  { title: "Status", render: (row) => <Status value={row.status} /> },
  {
    title: "Current Manager",
    render: (row) => <ManagerLink item={row.currentManager} />,
  },
  { title: "Branch Funds", render: (row) => formatInr(row.branchFunds) },
  {
    title: "Customer Deposit Position",
    render: (row) => formatInr(row.customerDepositPosition),
  },
  {
    title: "Financial position time",
    render: (row) => <Time value={row.financialPositionAt} />,
  },
  { title: "Created", render: (row) => <Time value={row.createdAt} /> },
  { title: "Updated", render: (row) => <Time value={row.updatedAt} /> },
];

export function BranchDirectory() {
  return (
    <section className="admin-flow">
      <div className="manager-bar">
        <h1>Branches</h1>
        <Button asChild>
          <Link to={newBranch}>Create branch</Link>
        </Button>
      </div>
      <Records
        path={branchDirectory}
        fields={branchFields}
        schema={branchFilters}
      >
        {(items) => (
          <DataTable
            rows={items}
            columns={branchColumns}
            rowKey={(row) => row.branchId}
            empty="No matching branches"
            caption="Branch directory"
          />
        )}
      </Records>
    </section>
  );
}

function CurrentBranches({ items }) {
  return items.length ? (
    <ul className="admin-current-branches">
      {items.map((item) => (
        <li key={item.branchId}>
          <BranchLink item={item} />
        </li>
      ))}
    </ul>
  ) : (
    "No active assignments"
  );
}

const managerColumns = [
  {
    title: "Manager",
    render: (row) => (
      <>
        <ManagerLink item={row} />
        <small>Login ID {row.userId}</small>
      </>
    ),
  },
  {
    title: "Employee status",
    render: (row) => (
      <>
        <Status value={row.employeeStatus} />
        {row.deactivationDeadline && (
          <small>
            Deadline <Time value={row.deactivationDeadline} />
          </small>
        )}
      </>
    ),
  },
  {
    title: "Account status",
    render: (row) => <Status value={row.accountStatus} />,
  },
  {
    title: "Current branches",
    render: (row) => (
      <>
        <span>{row.assignmentCount} active</span>
        <CurrentBranches items={row.currentBranches} />
      </>
    ),
  },
  { title: "Created", render: (row) => <Time value={row.createdAt} /> },
];

export function ManagerDirectory() {
  return (
    <section className="admin-flow">
      <div className="manager-bar">
        <h1>Managers</h1>
        <div className="admin-links">
          <Button asChild>
            <Link to={newEmployee}>Provision employee</Link>
          </Button>
          <Link to={invitations}>Manage invitations</Link>
        </div>
      </div>
      <Records
        path={managerDirectory}
        fields={managerFields}
        schema={managerFilters}
      >
        {(items) => (
          <DataTable
            rows={items}
            columns={managerColumns}
            rowKey={(row) => row.managerId}
            empty="No matching Managers"
            caption="Manager directory"
          />
        )}
      </Records>
    </section>
  );
}

export function BranchOverview({ row }) {
  const assignment = useAdminRead(branchDetails(row.branchId) + "/manager");
  return (
    <section className="manager-card admin-flow">
      <h2>Branch record</h2>
      <DataPairs
        entries={[
          ["Branch reference", <Ref value={row.branchId} />],
          ["Branch code", row.branchCode],
          ["IFSC", row.ifsc],
          ["Address", row.location.address],
          ["Status", <Status value={row.status} />],
          ["Branch Funds", formatInr(row.branchFunds)],
          ["Customer Deposit Position", formatInr(row.customerDepositPosition)],
          ["Financial position time", <Time value={row.financialPositionAt} />],
          ["Created", <Time value={row.createdAt} />],
          ["Updated", <Time value={row.updatedAt} />],
        ]}
      />
      <ReadView
        query={assignment}
        heading="Current assignment unavailable"
        loading="Loading current assignment…"
      >
        {(data) => (
          <DataPairs
            entries={[
              ["Current Manager", <ManagerLink item={data.currentManager} />],
            ]}
          />
        )}
      </ReadView>
    </section>
  );
}

export function ManagerOverview({ row }) {
  return (
    <section className="manager-card admin-flow">
      <h2>Employee record</h2>
      <DataPairs
        entries={[
          ["Employee reference", <Ref value={row.managerId} />],
          ["Employee number", row.employeeNumber],
          ["Public login ID", row.userId],
          ["Email", row.email],
          ["Employee status", <Status value={row.employeeStatus} />],
          ["Account status", <Status value={row.accountStatus} />],
          [
            "Grace-period deadline",
            row.deactivationDeadline && (
              <Time value={row.deactivationDeadline} />
            ),
          ],
          ["Active assignments", row.assignmentCount],
          ["Created", <Time value={row.createdAt} />],
          ["Updated", <Time value={row.updatedAt} />],
        ]}
      />
      <h3>Current branches</h3>
      <CurrentBranches items={row.currentBranches} />
    </section>
  );
}

export function AssignmentHistory({ manager = false }) {
  const { managerId, branchId } = useParams();
  const path = manager ? managerHistory(managerId) : branchHistory(branchId);
  const details = manager ? managerDetails(managerId) : branchDetails(branchId);
  const columns = [
    {
      title: "Assignment reference",
      render: (row) => <Ref value={row.assignmentId} />,
    },
    manager
      ? {
          title: "Branch",
          render: (row) => (
            <>
              <BranchLink item={row.branch} />
              <small>{label(row.branch.status)}</small>
            </>
          ),
        }
      : {
          title: "Manager",
          render: (row) => (
            <>
              <ManagerLink item={row.manager} />
              <small>{label(row.manager.employeeStatus)}</small>
            </>
          ),
        },
    {
      title: "Assignment status",
      render: (row) => <Status value={row.status} />,
    },
    { title: "Assigned", render: (row) => <Time value={row.assignedAt} /> },
    { title: "Ended", render: (row) => <Time value={row.endedAt} /> },
  ];
  return (
    <section className="admin-flow">
      <h1>
        {manager ? "Branch assignment history" : "Manager assignment history"}
      </h1>
      <Link to={details}>{manager ? "Back to Manager" : "Back to branch"}</Link>
      <Records path={path} fields={historyFields} schema={assignmentFilters}>
        {(items) => (
          <DataTable
            rows={items}
            columns={columns}
            rowKey={(row) => row.assignmentId}
            empty="No matching assignments"
            caption="Assignment history"
          />
        )}
      </Records>
    </section>
  );
}
export const ManagerAssignmentHistory = () => <AssignmentHistory manager />;

export function TargetPicker({ choose, selected, sourceId, disabled }) {
  const selectingBranch = Boolean(sourceId);
  const path = selectingBranch ? branchDirectory : managerDirectory;
  return (
    <section className="admin-flow">
      <h3>
        {selectingBranch ? "Find the destination branch" : "Find a Manager"}
      </h3>
      <Records
        path={path}
        fields={selectingBranch ? branchFields : managerFields}
        schema={selectingBranch ? branchFilters : managerFilters}
        size={10}
        initial={selectingBranch ? { status: "ACTIVE" } : undefined}
      >
        {(items, loading) =>
          items.length ? (
            <fieldset className="admin-choice" disabled={disabled || loading}>
              <legend>
                {selectingBranch ? "Destination branch" : "Manager"}
              </legend>
              {items.map((item) => {
                const id = selectingBranch ? item.branchId : item.managerId;
                const eligible = selectingBranch
                  ? id !== sourceId &&
                    item.status === "ACTIVE" &&
                    Boolean(item.currentManager)
                  : assignmentEligible(item);
                return (
                  <label key={id}>
                    <input
                      type="radio"
                      checked={selected?.id === id}
                      name="target"
                      disabled={!eligible}
                      onChange={() =>
                        choose({
                          id,
                          label: selectingBranch
                            ? item.branchCode + " · " + item.name
                            : item.fullName + " · " + item.employeeNumber,
                        })
                      }
                    />
                    <span>
                      {selectingBranch
                        ? item.branchCode + " · " + item.name
                        : item.fullName +
                          " · " +
                          item.employeeNumber +
                          " · " +
                          item.assignmentCount +
                          " active assignments"}
                      {!eligible && " · Unavailable for selection"}
                    </span>
                  </label>
                );
              })}
            </fieldset>
          ) : (
            <StatePanel
              heading={
                selectingBranch
                  ? "No matching branches"
                  : "No matching Managers"
              }
            />
          )
        }
      </Records>
      {selected && <p role="status">Selected {selected.label}</p>}
    </section>
  );
}
