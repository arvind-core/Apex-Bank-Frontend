import { useState } from "react";
import { Link } from "react-router";
import { Button } from "@/shared/ui/button";
import { Skeleton, StatePanel } from "@/shared/ui/feedback";
import { formatBankDate } from "@/shared/format";
import { managerFilters, pageLimit } from "@/shared/http/manager-paths";
import { label, workLabels } from "./labels";

export function BankTime({ value }) {
  return value ? (
    <time dateTime={value}>{formatBankDate(value, { seconds: true })}</time>
  ) : (
    "—"
  );
}

export function ReadView({
  query,
  busy = "Loading branch records…",
  inbox = false,
  children,
}) {
  if (query.isError)
    return (
      <StatePanel
        error
        heading={
          query.error.status === 404
            ? inbox
              ? "Notification unavailable"
              : "Record unavailable"
            : inbox
              ? "Could not load notifications"
              : "Could not load branch records"
        }
        action={
          <Button variant="secondary" onClick={query.refresh}>
            Check again
          </Button>
        }
      >
        {query.error.status === 404
          ? inbox
            ? "This notification has expired or is unavailable."
            : "This record is no longer available in the selected branch."
          : query.error.message}
      </StatePanel>
    );
  if (!query.data) return <Skeleton label={busy} />;
  return children(query.data);
}

export function DataTable({ columns, rows, rowKey, empty, caption }) {
  if (!rows.length) return <StatePanel heading={empty} />;
  return (
    <table className="manager-table">
      <caption className="sr-only">{caption}</caption>
      <thead>
        <tr>
          {columns.map(({ title }) => (
            <th key={title} scope="col">
              {title}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, index) => (
          <tr key={rowKey(row, index)}>
            {columns.map(({ title, render }) => (
              <td key={title}>
                <span aria-hidden="true" className="manager-mobile-label">
                  {title}
                </span>
                <div>{render(row)}</div>
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function DataPairs({ entries }) {
  return (
    <dl className="manager-pairs">
      {entries
        .filter(([, value]) => value !== null && value !== undefined)
        .map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
    </dl>
  );
}

export function WorkTable({ rows, caption = "Pending work" }) {
  return (
    <DataTable
      rows={rows}
      caption={caption}
      empty="No pending work"
      rowKey={(row) => row.type + row.requestId}
      columns={[
        {
          title: "Request",
          render: (row) => (
            <>
              <strong>{workLabels[row.type]}</strong>
              <small>{row.requestId}</small>
            </>
          ),
        },
        ...(rows.some((row) => row.customerId)
          ? [{ title: "Customer reference", render: (row) => row.customerId }]
          : []),
        { title: "Status", render: (row) => label(row.status) },
        ...(rows.some((row) => row.createdAt)
          ? [
              {
                title: "Submitted",
                render: (row) => <BankTime value={row.createdAt} />,
              },
              {
                title: "Valid until",
                render: (row) => <BankTime value={row.validTill} />,
              },
            ]
          : []),
        {
          title: "Details",
          render: (row) =>
            row.detail ? (
              <Link to={row.detail}>
                Review {workLabels[row.type].toLowerCase()}
              </Link>
            ) : (
              "Details unavailable"
            ),
        },
      ]}
    />
  );
}

export function Pager({ data, change, section, maxPage = pageLimit(section) }) {
  if (!data.totalPages && !data.hasNext && data.page === 0) return null;
  return (
    <nav aria-label="Pagination" className="manager-pager">
      <Button
        variant="secondary"
        disabled={data.page === 0}
        onClick={() => change(data.page - 1)}
      >
        Previous
      </Button>
      <span aria-live="polite">
        Page {data.page + 1}
        {data.totalElements !== undefined && ` · ${data.totalElements} records`}
      </span>
      <Button
        variant="secondary"
        disabled={
          data.page >= maxPage ||
          !(data.hasNext ?? data.page + 1 < data.totalPages)
        }
        onClick={() => change(data.page + 1)}
      >
        Next
      </Button>
    </nav>
  );
}

export function FilterBar({
  section,
  fields,
  applied,
  onApply,
  validate = (params) => managerFilters(section, params),
}) {
  const [error, setError] = useState(false);
  function apply(event) {
    event.preventDefault();
    const params = {};
    for (const [key, value] of new FormData(event.currentTarget)) {
      const field = fields.find((item) => item.key === key);
      const trimmed = field.preserveWhitespace ? value : value.trim();
      const normalized =
        field.normalize && trimmed ? field.normalize(trimmed) : trimmed;
      if (normalized !== "" && normalized !== undefined)
        params[key] = normalized;
    }
    if (!validate(params)) {
      setError(true);
      return;
    }
    setError(false);
    onApply(params);
  }
  return (
    <form
      onSubmit={apply}
      className="manager-filters"
      aria-label="Filter records"
    >
      {fields.map(({ key, title, choices, inputType = "text", initial }) => (
        <label key={key}>
          {title}
          {choices ? (
            <select
              className="input"
              name={key}
              defaultValue={applied[key] ?? initial ?? ""}
            >
              {!initial && <option value="">All</option>}
              {choices.map(([value, name]) => (
                <option key={value} value={value}>
                  {name}
                </option>
              ))}
            </select>
          ) : (
            <input
              className="input"
              name={key}
              type={inputType}
              defaultValue={applied[key] ?? ""}
            />
          )}
        </label>
      ))}
      <Button type="submit">
        {section === "customers" ? "Search" : "Apply filters"}
      </Button>
      {error && (
        <p role="alert" className="feedback-error">
          Check the filters, references and date range.
        </p>
      )}
    </form>
  );
}
