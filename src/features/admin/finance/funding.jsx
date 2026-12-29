import { Link, useParams } from "react-router";
import { Button } from "@/shared/ui/button";
import {
  fundingStatuses,
  fundingFilters,
} from "@/shared/http/admin-finance-paths";
import {
  fundingHome,
  fundingDetail,
  branchDetails,
  branchReport,
  managerDetails,
} from "@/shared/navigation/admin-paths";
import { useFinanceRead } from "../queries";
import {
  DataTable,
  DataPairs,
  ReadView,
  Ref,
  Status,
  Time,
  BranchLink,
  ManagerLink,
} from "../read-ui";
import { choices } from "../labels";
import { orderField, sizeField, money } from "./display";
import { FinanceList } from "./controls";
import { Decision } from "./actions";

const fields = [
  { key: "status", title: "Status", options: choices(fundingStatuses) },
  orderField("createdAt"),
  sizeField,
];
const columns = [
  {
    title: "Request",
    render: (row) => (
      <>
        <Link to={fundingDetail(row.requestId)}>
          {money(row.requestedAmount)}
        </Link>
        <small>
          <Time value={row.createdAt} />
        </small>
        <small>
          <Ref value={row.requestId} />
        </small>
      </>
    ),
  },
  { title: "Status", render: (row) => <Status value={row.status} /> },
  {
    title: "Branch",
    render: (row) => (
      <Link to={branchDetails(row.branchId)}>
        <Ref value={row.branchId} />
      </Link>
    ),
  },
  {
    title: "Requesting Manager",
    render: (row) => (
      <Link to={managerDetails(row.requestingManagerId)}>
        <Ref value={row.requestingManagerId} />
      </Link>
    ),
  },
  { title: "Reason", render: (row) => row.reason ?? "—" },
];

export function FundingDirectory() {
  return (
    <section className="admin-flow admin-finance">
      <h1>Funding requests</h1>
      <p>
        Pending requests stay with the branch until an Admin decides, including
        after a Manager change.
      </p>
      <FinanceList
        path={fundingHome}
        branches
        initial={{ status: "PENDING" }}
        schema={fundingFilters}
        fields={fields}
      >
        {(rows) => (
          <DataTable
            rows={rows}
            rowKey={(row) => row.requestId}
            columns={columns}
            caption="Branch funding requests"
            empty="No matching funding requests"
          />
        )}
      </FinanceList>
    </section>
  );
}

function OriginalManager({ id }) {
  const query = useFinanceRead(managerDetails(id));
  return (
    <div className="admin-flow">
      <h3>Original requesting Manager</h3>
      <Link to={managerDetails(id)}>
        <Ref value={id} />
      </Link>
      <ReadView query={query} heading="Manager record unavailable">
        {(row) => (
          <p>
            <ManagerLink item={row} /> · <Status value={row.employeeStatus} />
          </p>
        )}
      </ReadView>
    </div>
  );
}

function RequestRecord({ row, branch }) {
  return (
    <section className="admin-flow manager-card">
      <h2>Current request</h2>
      <DataPairs
        entries={[
          ["Request reference", <Ref value={row.requestId} />],
          ["Status", <Status value={row.status} />],
          ["Requested", money(row.requestedAmount)],
          ["Submitted", <Time value={row.createdAt} />],
          ["Request policy version", row.requestPolicyVersion],
          ["Request reason", row.reason ?? "—"],
          ["Approved amount", row.approvedAmount && money(row.approvedAmount)],
          ["Decision policy version", row.decisionPolicyVersion],
          ["Decision reason", row.decisionReason],
          ["Decided", row.decidedAt && <Time value={row.decidedAt} />],
          [
            "Deciding Admin account",
            row.decidedBy && <Ref value={row.decidedBy} />,
          ],
          [
            "Transaction reference",
            row.transactionReference && (
              <Ref value={row.transactionReference} />
            ),
          ],
        ]}
      />
      <div className="workspace-regions">
        <div className="admin-flow">
          <h3>Branch</h3>
          <Link to={branchDetails(row.branchId)}>
            <Ref value={row.branchId} />
          </Link>
          <ReadView query={branch} heading="Branch record unavailable">
            {(item) => (
              <>
                <p>
                  <BranchLink item={item} /> · <Status value={item.status} />
                </p>
                <Link to={branchReport(item.branchId)}>Financial report</Link>
              </>
            )}
          </ReadView>
        </div>
        <OriginalManager id={row.requestingManagerId} />
      </div>
    </section>
  );
}

export function FundingDetail() {
  const { requestId } = useParams();
  const query = useFinanceRead(fundingDetail(requestId));
  const current = query.isError ? null : query.data;
  const branch = useFinanceRead(
    current ? branchDetails(current.branchId) : null,
  );
  return (
    <section className="admin-flow admin-finance">
      <h1>Funding request</h1>
      <div className="admin-links">
        <Link to={fundingHome}>Back to funding requests</Link>
        <Button
          variant="secondary"
          disabled={query.isFetching}
          onClick={query.refresh}
        >
          Refresh request
        </Button>
      </div>
      <ReadView query={query} heading="Funding request unavailable">
        {(row) => <RequestRecord row={row} branch={branch} />}
      </ReadView>
      <Decision
        request={current}
        branch={branch.isError ? null : branch.data}
        loading={query.isFetching || branch.isFetching}
      />
    </section>
  );
}
