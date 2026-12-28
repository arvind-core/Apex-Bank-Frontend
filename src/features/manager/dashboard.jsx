import { useState } from "react";
import { Link } from "react-router";
import { formatInr } from "@/shared/format";
import { Button } from "@/shared/ui/button";
import { movementTypes } from "@/shared/http/manager-paths";
import { useBranch, branchPath } from "./branch-context";
import { useBranchQuery } from "./queries";
import {
  BankTime,
  DataTable,
  FilterBar,
  Pager,
  ReadView,
  WorkTable,
} from "./read-ui";
import { label, options, orderChoices, workLabels } from "./labels";

export function Position({ data }) {
  return (
    <section
      aria-label="Branch financial position"
      className="manager-position"
    >
      {[
        ["Branch funds", data.branchFunds],
        ["Customer deposit position", data.customerDepositPosition],
      ].map(([title, value]) => (
        <div className="manager-card" key={title}>
          <h2>{title}</h2>
          <strong>{formatInr(value)}</strong>
        </div>
      ))}
      <p className="muted">
        Financial position as of <BankTime value={data.financialPositionAt} />{" "}
        IST
      </p>
    </section>
  );
}

function MovementTable({ rows }) {
  return (
    <DataTable
      rows={rows}
      caption="Branch financial movements"
      empty="No financial movements"
      rowKey={(row) => row.transactionReference + "/" + row.positionType}
      columns={[
        {
          title: "Movement",
          render: (row) => (
            <>
              <strong>{label(row.movementType)}</strong>
              <small>{row.transactionReference}</small>
            </>
          ),
        },
        { title: "Position", render: (row) => label(row.positionType) },
        { title: "Direction", render: (row) => label(row.direction) },
        { title: "Amount", render: (row) => formatInr(row.amount) },
        {
          title: "Previous position",
          render: (row) => formatInr(row.previousPosition),
        },
        {
          title: "Resulting position",
          render: (row) => formatInr(row.resultingPosition),
        },
        {
          title: "Posted (IST)",
          render: (row) => <BankTime value={row.transactionAt} />,
        },
      ]}
    />
  );
}

export function BranchDashboard() {
  const query = useBranchQuery("dashboard");
  const { branchId } = useBranch();
  return (
    <ReadView query={query} busy="Loading branch dashboard…">
      {(data) => (
        <div className="manager-flow">
          <div className="manager-bar">
            <div>
              <h2>{data.branch.name}</h2>
              <p className="muted">
                {data.branch.branchCode} · {data.branch.ifsc} · Snapshot{" "}
                <BankTime value={data.asOf} /> IST
              </p>
            </div>
            <Button
              variant="secondary"
              onClick={query.refresh}
              disabled={query.isLoading}
            >
              Refresh dashboard
            </Button>
          </div>
          <Position data={data.financialPosition} />
          <Link to={branchPath(branchId, "funding-requests")}>
            Funding requests
          </Link>
          <section className="manager-flow" aria-label="Priority work">
            <div className="manager-bar">
              <h2>
                Priority work{" "}
                <span className="muted">· {data.totalPending} pending</span>
              </h2>
              {data.queueLink && (
                <Link to={data.queueLink}>View work queue</Link>
              )}
            </div>
            <ul className="manager-counts">
              {Object.entries(data.countsByType).map(([key, value]) => (
                <li key={key}>
                  {workLabels[key]} <strong>{value}</strong>
                </li>
              ))}
            </ul>
            <WorkTable rows={data.workQueue} />
          </section>
          <section className="manager-flow" aria-label="Branch ledger preview">
            <div className="manager-bar">
              <h2>Recent branch movements</h2>
              {data.movementLink && (
                <Link to={data.movementLink}>View financial movements</Link>
              )}
            </div>
            <MovementTable rows={data.recentMovements} />
          </section>
        </div>
      )}
    </ReadView>
  );
}

export function WorkQueue() {
  const [filter, setFilter] = useState({ page: 0 });
  const query = useBranchQuery("work-queue", undefined, filter);
  const totals = query.data;
  return (
    <div className="manager-flow">
      <div className="manager-bar">
        <label className="manager-field">
          Request type
          <select
            className="input"
            value={filter.type ?? ""}
            onChange={(event) => {
              const type = event.target.value;
              setFilter(type ? { page: 0, type } : { page: 0 });
            }}
          >
            <option value="">All request types</option>
            {Object.entries(workLabels).map(([key, title]) => (
              <option key={key} value={key}>
                {title}
              </option>
            ))}
          </select>
        </label>
        <Button variant="secondary" onClick={query.refresh}>
          Refresh queue
        </Button>
      </div>
      <ReadView query={query}>
        {(data) => (
          <>
            <p role="status">
              {data.totalPending} pending across the branch ·{" "}
              {data.totalElements} in this view
            </p>
            <ul className="manager-counts">
              {Object.entries(data.countsByType).map(([key, value]) => (
                <li key={key}>
                  {workLabels[key]} <strong>{value}</strong>
                </li>
              ))}
            </ul>
            <WorkTable rows={data.items} />
            <Pager
              data={totals}
              change={(page) => setFilter({ ...filter, page })}
            />
          </>
        )}
      </ReadView>
    </div>
  );
}

export function Movements() {
  const [filter, setFilter] = useState({ page: 0 });
  const query = useBranchQuery("financial-movements", undefined, filter);
  const position = useBranchQuery("financial-position");
  return (
    <div className="manager-flow">
      <div className="manager-bar">
        <Button
          variant="secondary"
          onClick={() => {
            query.refresh();
            position.refresh();
          }}
        >
          Refresh financial records
        </Button>
      </div>
      <ReadView query={position}>{(data) => <Position data={data} />}</ReadView>
      <FilterBar
        section="financial-movements"
        applied={filter}
        onApply={(params) => setFilter({ ...params, page: 0 })}
        fields={[
          {
            key: "movementType",
            title: "Movement type",
            choices: options(movementTypes),
          },
          { key: "from", title: "From (IST)", inputType: "date" },
          { key: "until", title: "Through (IST)", inputType: "date" },
          {
            key: "sort",
            title: "Order",
            choices: orderChoices("transactionAt"),
            initial: "transactionAt,desc",
          },
        ]}
      />
      <ReadView query={query}>
        {(data) => (
          <>
            <MovementTable rows={data.items} />
            <Pager
              data={data}
              change={(page) => setFilter({ ...filter, page })}
            />
          </>
        )}
      </ReadView>
    </div>
  );
}
