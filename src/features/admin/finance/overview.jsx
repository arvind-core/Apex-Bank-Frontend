import { useState } from "react";
import { Link, useParams } from "react-router";
import { Button } from "@/shared/ui/button";
import {
  bankSummary,
  branchSummary,
  reportDates,
} from "@/shared/http/admin-finance-paths";
import {
  branchDetails,
  financeHome,
  activityHome,
  ledgerHome,
  fundingHome,
} from "@/shared/navigation/admin-paths";
import { useAdmin } from "../context";
import { useFinanceRead } from "../queries";
import { DataTable, DataPairs, ReadView, Status, Time } from "../read-ui";
import { label } from "../labels";
import { money } from "./display";
import { Snapshot, FinanceFilters, BranchReports } from "./controls";

function Positions({ data }) {
  const { branchCounts: counts } = data;
  const positions = data.branchTotals ?? data.positions;
  return (
    <section className="admin-flow manager-card">
      <h2>Current positions</h2>
      <p className="muted">
        As of <Time value={data.asOf} /> · Independent of the reporting period
      </p>
      {counts ? (
        <p>
          {counts.total} branches · {counts.active} active · {counts.inactive}{" "}
          inactive · {counts.closed} closed
        </p>
      ) : (
        <p>
          {data.branchCode} · {data.ifsc} · <Status value={data.status} />
        </p>
      )}
      <div className="manager-position">
        {counts && (
          <div>
            Central Ledger<strong>{money(data.centralLedgerBalance)}</strong>
          </div>
        )}
        <div>
          {counts ? "Total Branch Funds" : "Branch Funds"}
          <strong>{money(positions.branchFunds)}</strong>
        </div>
        <div>
          Customer Deposit Position
          <strong>{money(positions.customerDepositPosition)}</strong>
        </div>
      </div>
      <p className="muted">
        Customer deposits are separate from Branch Funds.{" "}
        {counts && "Totals include every branch status."}
      </p>
    </section>
  );
}

function Posted({ data }) {
  const a = data.activity;
  const { loanDisbursements: d, loanRepayments: r } = a;
  const rows = [
    ["Loan disbursements · principal", d],
    ["Loan repayments · total debit", r],
    ["Credit card payments", a.creditCardPayments],
    ["Credit card credit settlements", a.creditCardCreditSettlements],
    ["Initial branch allocations", a.initialBranchAllocations],
    ["Approved additional funding", a.approvedAdditionalFunding],
    ["Returned Branch Funds", a.returnedFunds],
  ];
  if (data.bankOnly)
    rows.push([
      "Central capital injections",
      data.bankOnly.centralFundInjections,
    ]);
  return (
    <section className="admin-flow manager-card">
      <h2>Posted activity</h2>
      <Snapshot data={data} />
      <p>
        Successful events only.{" "}
        {data.bankOnly && "Includes historical activity at closed branches."}
      </p>
      <DataTable
        caption="Posted events by type"
        rows={rows}
        rowKey={([name]) => name}
        columns={[
          { title: "Event", render: ([name]) => name },
          { title: "Count", render: ([, row]) => row.count },
          { title: "Amount", render: ([, row]) => money(row.amount) },
        ]}
      />
      <div className="workspace-regions">
        <div className="admin-flow">
          <h3>Loan disbursements</h3>
          <p>
            Recorded at the lending branch. Processing fees are withheld from
            principal.
          </p>
          <DataPairs
            entries={[
              ["Net proceeds credited", money(d.creditedNetProceeds)],
              ["Processing fees", money(d.processingFees)],
            ]}
          />
        </div>
        <div className="admin-flow">
          <h3>Loan repayments</h3>
          <p>
            Recorded at the servicing branch. Early closures are included in the
            repayment total.
          </p>
          <DataPairs
            entries={[
              ["Principal", money(r.principal)],
              ["Interest", money(r.interest)],
              ["Charges", money(r.charges)],
              [
                "Early closures",
                r.earlyClosures.count + " · " + money(r.earlyClosures.amount),
              ],
            ]}
          />
        </div>
      </div>
    </section>
  );
}

function Movements({ data }) {
  return (
    <section className="admin-flow manager-card">
      <h2>Branch position movements</h2>
      <p>
        Counts reflect individual movements. A transfer can affect two branches.
        Loan repayments can decrease deposits at the payer’s branch and increase
        funds at the servicing branch.
      </p>
      <DataTable
        caption="Gross movements during the reporting period"
        rows={data.movements}
        empty="No movements in this period"
        rowKey={(row) => row.transactionType + row.positionType + row.direction}
        columns={[
          { title: "Transaction", render: (row) => label(row.transactionType) },
          {
            title: "Position",
            render: (row) =>
              row.positionType === "BRANCH_FUNDS"
                ? "Branch Funds"
                : "Customer Deposit Position",
          },
          { title: "Direction", render: (row) => label(row.direction) },
          { title: "Movements", render: (row) => row.count },
          { title: "Amount", render: (row) => money(row.amount) },
        ]}
      />
    </section>
  );
}

export function FinancialOverview({ dashboard = false }) {
  const { branchId } = useParams();
  const handle = useAdmin();
  const [params, apply] = useState(handle.period);
  const query = useFinanceRead(
    branchId ? branchSummary(branchId) : bankSummary,
    params,
  );
  return (
    <div className="admin-flow admin-finance">
      {!dashboard && (
        <h1>{branchId ? "Branch financial report" : "Financial overview"}</h1>
      )}
      <div className="admin-links">
        {dashboard && <Link to={financeHome}>Financial overview</Link>}
        {branchId && query.data && !query.isError && (
          <Link to={branchDetails(query.data.branchId)}>Branch details</Link>
        )}
        <Link to={ledgerHome}>Central Ledger</Link>
        <Link to={activityHome}>Financial activity</Link>
        <Link to={fundingHome}>Funding requests</Link>
        <Button
          variant="secondary"
          disabled={query.isFetching}
          onClick={query.refresh}
        >
          Refresh report
        </Button>
      </div>
      <FinanceFilters paired schema={reportDates} {...{ params, apply }} />
      <ReadView
        query={query}
        heading="Financial report unavailable"
        loading="Loading financial report…"
      >
        {(data) => (
          <>
            <Positions data={data} />
            <Posted data={data} />
            <Movements data={data} />
          </>
        )}
      </ReadView>
      {!dashboard && !branchId && <BranchReports />}
    </div>
  );
}
