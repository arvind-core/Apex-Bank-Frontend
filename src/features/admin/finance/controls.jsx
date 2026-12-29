import { useState } from "react";
import { Link } from "react-router";
import { Button } from "@/shared/ui/button";
import { formatBankDate } from "@/shared/format";
import { branches } from "@/shared/http/admin-paths";
import { branchReport } from "@/shared/navigation/admin-paths";
import { useAdmin } from "../context";
import { useFinanceRead } from "../queries";
import { Pager, ReadView, Time } from "../read-ui";
import { label } from "../labels";

const branchName = (row) =>
  row.branchCode + " · " + row.name + " · " + label(row.status);

function BranchPicker({ selected, choose }) {
  const [page, setPage] = useState(0);
  const query = useFinanceRead(branches, { page, pageSize: 100 });
  return (
    <div className="admin-flow">
      <ReadView query={query} heading="Branch directory unavailable">
        {(data) => (
          <>
            <label className="admin-field">
              Branch
              <select
                className="input"
                value={selected?.branchId ?? ""}
                onChange={(event) =>
                  choose(
                    data.items.find(
                      (row) => row.branchId === event.target.value,
                    ),
                  )
                }
              >
                <option value="">All branches</option>
                {selected &&
                  !data.items.some(
                    (row) => row.branchId === selected.branchId,
                  ) && (
                    <option value={selected.branchId}>
                      {branchName(selected)}
                    </option>
                  )}
                {data.items.map((row) => (
                  <option key={row.branchId} value={row.branchId}>
                    {branchName(row)}
                  </option>
                ))}
              </select>
            </label>
            {data.totalPages > 1 && (
              <Pager data={data} change={setPage} maxPage={2147483647} />
            )}
          </>
        )}
      </ReadView>
    </div>
  );
}

export function BranchReports() {
  const [branch, choose] = useState();
  return (
    <section className="manager-card admin-flow">
      <h2>Branch financial reports</h2>
      <BranchPicker selected={branch} choose={choose} />
      {branch && (
        <Link to={branchReport(branch.branchId)}>View branch report</Link>
      )}
    </section>
  );
}

export function Snapshot({ data }) {
  return (
    <p className="muted">
      Reporting period {formatBankDate(data.window.from)} to{" "}
      {formatBankDate(data.window.until)} inclusive (IST) · As of{" "}
      <Time value={data.asOf} />
    </p>
  );
}

export function FinanceFilters({
  schema,
  params,
  apply,
  fields = [],
  paired = false,
  branches = false,
}) {
  const handle = useAdmin();
  const [selected, choose] = useState();
  const [error, setError] = useState(false);
  const [reset, setReset] = useState(0);
  function submit(event) {
    event.preventDefault();
    const values = Object.fromEntries(
      Array.from(new FormData(event.currentTarget)).filter(
        ([, value]) => value,
      ),
    );
    if (values.pageSize) values.pageSize = Number(values.pageSize);
    if (selected) values.branchId = selected.branchId;
    if (!schema.safeParse(values).success) {
      setError(true);
      return;
    }
    setError(false);
    if (paired)
      handle.setPeriod(
        values.from ? { from: values.from, until: values.until } : {},
      );
    apply(values);
  }
  function resetDates() {
    const rest = { ...params };
    delete rest.from;
    delete rest.until;
    handle.setPeriod({});
    apply(rest);
    setError(false);
    setReset(reset + 1);
  }
  return (
    <form
      className="admin-flow"
      aria-label="Financial filters"
      onSubmit={submit}
    >
      {branches && <BranchPicker selected={selected} choose={choose} />}
      <div className="manager-filters" key={reset}>
        {fields.map(({ key, title, options, initial }) => (
          <label key={key}>
            {title}
            <select
              className="input"
              name={key}
              defaultValue={params[key] ?? initial ?? ""}
            >
              {!initial && <option value="">All</option>}
              {options.map(([value, name]) => (
                <option value={value} key={value}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        ))}
        <label>
          From
          <input
            className="input"
            type="date"
            name="from"
            defaultValue={params.from}
          />
        </label>
        <label>
          Through
          <input
            className="input"
            type="date"
            name={paired ? "until" : "to"}
            defaultValue={paired ? params.until : params.to}
          />
        </label>
        <Button type="submit">
          {fields.length ? "Apply filters" : "Apply period"}
        </Button>
        {paired && (
          <Button variant="secondary" type="button" onClick={resetDates}>
            Reset period
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="feedback-error">
          {paired
            ? "Choose both dates in order, up to 366 days inclusive, or clear both."
            : "Check the filter values and date order."}
        </p>
      )}
    </form>
  );
}

export function FinanceList({
  path,
  schema,
  fields,
  initial = {},
  paired = false,
  branches = false,
  children,
}) {
  const handle = useAdmin();
  const [params, setParams] = useState({
    page: 0,
    pageSize: 20,
    ...initial,
    ...(paired && handle.period),
  });
  const query = useFinanceRead(path, params);
  const change = (page) => setParams({ ...params, page });
  return (
    <>
      <FinanceFilters
        {...{ schema, fields, paired, branches, params }}
        apply={(values) => setParams({ page: 0, pageSize: 20, ...values })}
      />
      <div className="admin-links">
        <Button
          variant="secondary"
          onClick={query.refresh}
          disabled={query.isFetching}
        >
          Refresh records
        </Button>
        {!paired && (
          <span className="muted">
            Dates use the bank’s business time zone.
          </span>
        )}
      </div>
      <ReadView query={query}>
        {(data) => (
          <>
            {paired && <Snapshot data={data} />}
            <p role="status">
              {data.totalElements} records ·{" "}
              {params.status
                ? label(params.status) + " · "
                : branches
                  ? "All statuses · "
                  : ""}
              {params.transactionType || params.type
                ? label(params.transactionType ?? params.type) + " · "
                : ""}
              {params.branchId
                ? "Branch " + params.branchId + " · "
                : branches
                  ? "All branches · "
                  : ""}
              {params.sort?.endsWith("asc") ? "Oldest first" : "Newest first"}
              {!paired &&
                (params.from || params.to) &&
                " · " +
                  (params.from ?? "Earliest") +
                  " to " +
                  (params.to ?? "Latest")}
            </p>
            {data.page > 0 && !data.items.length ? (
              <div className="admin-links">
                <p>This page is outside the current results.</p>
                <Button variant="secondary" onClick={() => change(0)}>
                  First page
                </Button>
              </div>
            ) : (
              children(data.items)
            )}
            <Pager
              data={data}
              change={change}
              maxPage={paired || branches ? 1000 : 2147483647}
            />
          </>
        )}
      </ReadView>
    </>
  );
}
