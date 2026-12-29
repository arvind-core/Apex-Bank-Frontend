import { Link } from "react-router";
import { Button } from "@/shared/ui/button";
import {
  financialActivity,
  ledgerPosition,
  ledgerMovements,
  ledgerTypes,
  transactionTypes,
  activityFilters,
  ledgerFilters,
} from "@/shared/http/admin-finance-paths";
import {
  branchReport,
  decommissionStatus,
  fundingDetail,
  injectCapital,
  ledgerHome,
} from "@/shared/navigation/admin-paths";
import { useFinanceRead } from "../queries";
import { DataTable, ReadView, Ref, Status, Time } from "../read-ui";
import { choices, label } from "../labels";
import { orderField, sizeField, money } from "./display";
import { FinanceList } from "./controls";

function Participants({ row }) {
  if (row.branchAttribution === "BANK_ONLY") return "Bank only";
  if (row.branchAttribution === "UNAVAILABLE") return "Attribution unavailable";
  return (
    <>
      {row.branchIds.map((id) => (
        <div key={id}>
          <Link to={branchReport(id)}>
            <Ref value={id} />
          </Link>
          {id === row.servicingBranchId && <small>Servicing branch</small>}
        </div>
      ))}
    </>
  );
}
function Related({ row }) {
  const {
    fundingRequestId,
    decommissionSourceBranchId,
    decommissionOperationId,
  } = row;
  return (
    <>
      {fundingRequestId && (
        <Link to={fundingDetail(fundingRequestId)}>Funding request</Link>
      )}
      {decommissionOperationId && (
        <Link
          to={decommissionStatus(
            decommissionSourceBranchId,
            decommissionOperationId,
          )}
        >
          Consolidation status
        </Link>
      )}
      {row.status === "SUCCESS" &&
        ledgerTypes.includes(row.transactionType) && (
          <div>
            <Link to={ledgerHome}>Central Ledger history</Link>
          </div>
        )}
    </>
  );
}
const activityFields = [
  {
    key: "status",
    title: "Status",
    initial: "SUCCESS",
    options: [
      ["SUCCESS", "Successful"],
      ["FAILED", "Failed"],
    ],
  },
  {
    key: "transactionType",
    title: "Transaction type",
    options: choices(transactionTypes),
  },
  orderField("transactionAt"),
  sizeField,
];
const activityColumns = [
  {
    title: "Transaction",
    render: (row) => (
      <>
        <strong>{label(row.transactionType)}</strong>
        <small>{label(row.kind)}</small>
        <small>
          <Ref value={row.transactionReference} />
        </small>
      </>
    ),
  },
  { title: "Time", render: (row) => <Time value={row.transactionAt} /> },
  {
    title: "Amount",
    render: (row) => (
      <>
        <Status value={row.status} />
        <small>{row.status === "FAILED" ? "Attempted" : "Posted"}</small>
        {money(row.amount)}
      </>
    ),
  },
  {
    title: "Recorded branch participants",
    render: (row) => <Participants row={row} />,
  },
  { title: "Related records", render: (row) => <Related row={row} /> },
];
export function FinancialActivity() {
  return (
    <section className="admin-flow admin-finance">
      <h1>Financial activity</h1>
      <p>
        Branch filters include all recorded participants, including closed
        branches. Failed events show attempted amounts without a posting.
      </p>
      <FinanceList
        path={financialActivity}
        paired
        branches
        initial={{ status: "SUCCESS" }}
        schema={activityFilters}
        fields={activityFields}
      >
        {(rows) => (
          <DataTable
            caption="Bank-wide transactions"
            rows={rows}
            rowKey={(row) => row.transactionReference}
            columns={activityColumns}
            empty="No matching financial events"
          />
        )}
      </FinanceList>
    </section>
  );
}

export function Position({ query }) {
  return (
    <section className="manager-card admin-flow">
      <div className="manager-bar">
        <h2>Current Central Ledger position</h2>
        <Button
          variant="secondary"
          disabled={query.isFetching}
          onClick={query.refresh}
        >
          Refresh position
        </Button>
      </div>
      <ReadView query={query} heading="Central Ledger position unavailable">
        {(data) => (
          <div className="manager-position">
            <div>
              Available funding<strong>{money(data.balance)}</strong>
            </div>
            <div>
              Last position update
              <p>
                <Time value={data.positionAt} />
              </p>
            </div>
          </div>
        )}
      </ReadView>
    </section>
  );
}
const movementFields = [
  { key: "type", title: "Movement type", options: choices(ledgerTypes) },
  orderField("transactionAt"),
  sizeField,
];
const movementColumns = [
  {
    title: "Movement",
    render: (row) => (
      <>
        <strong>{label(row.movementType)}</strong>
        <small>
          <Ref value={row.transactionReference} />
        </small>
        <small>
          <Time value={row.transactionAt} />
        </small>
      </>
    ),
  },
  {
    title: "Change",
    render: (row) => (
      <>
        <Status value={row.direction} />
        <p>{money(row.amount)}</p>
      </>
    ),
  },
  { title: "Previous balance", render: (row) => money(row.previousBalance) },
  { title: "Resulting balance", render: (row) => money(row.resultingBalance) },
  { title: "Reason", render: (row) => row.reason ?? "—" },
];

export function CentralLedger() {
  const query = useFinanceRead(ledgerPosition);
  return (
    <section className="admin-flow admin-finance">
      <div className="manager-bar">
        <h1>Central Ledger</h1>
        <Button asChild>
          <Link to={injectCapital}>Inject capital</Link>
        </Button>
      </div>
      <Position query={query} />
      <h2>Movement history</h2>
      <p>
        Posted movements show the original balances. Match the transaction
        reference with financial activity.
      </p>
      <FinanceList
        path={ledgerMovements}
        schema={ledgerFilters}
        fields={movementFields}
      >
        {(rows) => (
          <DataTable
            caption="Central Ledger movements"
            rows={rows}
            rowKey={(row) => row.transactionReference}
            columns={movementColumns}
            empty="No matching ledger movements"
          />
        )}
      </FinanceList>
    </section>
  );
}
