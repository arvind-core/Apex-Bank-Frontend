import { useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { Link, useParams } from "react-router";
import { Button } from "@/shared/ui/button";
import { useClock } from "@/shared/verification/clock";
import { useRetryReady } from "@/shared/http/use-retry-ready";
import {
  auditExport,
  auditRoles,
  auditSearch,
} from "@/shared/http/admin/audit";
import { isCanonicalUuid } from "@/shared/http/paths";
import {
  auditDetail,
  auditExportPage,
  auditExportStatus,
  auditHome,
  branchDetails,
  fundingDetail,
} from "@/shared/navigation/admin-paths";
import { useAdmin } from "../context";
import { BankOperation } from "../operation";
import { DateRange, FilterActions } from "../filter-fields";
import { dateFilters, toIndiaInput } from "../filter-dates";
import { InputField } from "../operation-fields";
import { putErrors } from "../operation-values";
import { useAdminRead } from "../queries";
import {
  DataPairs,
  DataTable,
  ErrorText,
  Pager,
  ReadView,
  Ref,
  Status,
  Time,
} from "../read-ui";

const filterLabels = {
  actorId: "Actor ID",
  branchId: "Branch ID",
  entityType: "Entity type",
  entityId: "Entity reference",
  action: "Action",
  role: "Actor role",
  sort: "Order",
  from: "From (inclusive)",
  to: "To (exclusive)",
};
const filterNames = Object.keys(filterLabels);
const defaultFilters = (filters) =>
  Object.fromEntries(
    filterNames.map((key) => [
      key,
      key === "from" || key === "to"
        ? toIndiaInput(filters[key])
        : (filters[key] ?? ""),
    ]),
  );
const roleLabel = (value) =>
  ({
    ADMIN: "Admin",
    MANAGER: "Manager",
    CUSTOMER: "Customer",
    SYSTEM: "System",
  })[value];
function filterPairs(filters) {
  return filterNames
    .filter((key) => filters[key] !== undefined)
    .map((key) => [
      filterLabels[key],
      key === "from" || key === "to" ? (
        <Time value={filters[key]} />
      ) : key === "role" ? (
        roleLabel(filters[key])
      ) : key === "sort" ? (
        filters[key] === "ASC" ? (
          "Oldest first"
        ) : (
          "Newest first"
        )
      ) : (
        <Ref value={filters[key]} />
      ),
    ]);
}

function AuditFiltersForm({ filters, apply, exporting = false, busy }) {
  const form = useForm({ defaultValues: defaultFilters(filters) });
  const schema = exporting ? auditExport : auditSearch;
  function submit(values) {
    const params = dateFilters(values);
    if (exporting) params.format = "CSV";
    const result = schema.safeParse(params);
    if (!result.success) {
      putErrors(form, result.error.issues);
      return;
    }
    return apply(result.data);
  }
  return (
    <form
      className="manager-card admin-flow"
      onSubmit={form.handleSubmit(submit)}
      noValidate
      aria-label={exporting ? "Audit CSV filters" : "Audit search filters"}
    >
      <div className="admin-input-grid">
        <InputField form={form} name="actorId" label={filterLabels.actorId} />
        <InputField
          form={form}
          name="role"
          label={filterLabels.role}
          options={[
            ["", "All roles"],
            ...auditRoles.map((role) => [role, roleLabel(role)]),
          ]}
        />
        <InputField
          form={form}
          name="branchId"
          label={filterLabels.branchId}
          help="Historical branch IDs are accepted."
        />
        <InputField
          form={form}
          name="entityType"
          label={filterLabels.entityType}
        />
        <InputField form={form} name="entityId" label={filterLabels.entityId} />
        <InputField form={form} name="action" label={filterLabels.action} />
        <DateRange form={form} required={exporting} />
        <InputField
          form={form}
          name="sort"
          label={filterLabels.sort}
          options={[
            ["", "Newest first"],
            ["ASC", "Oldest first"],
          ]}
        />
      </div>
      {exporting ? (
        <div className="admin-links">
          <Button type="submit" disabled={busy}>
            Review CSV export
          </Button>
        </div>
      ) : (
        <FilterActions
          reset={() => {
            form.reset(defaultFilters({}));
            apply({});
          }}
        />
      )}
    </form>
  );
}

const actor = (event) =>
  event.actorId ? <Ref value={event.actorId} /> : "System";
export function AuditSearch() {
  const handle = useAdmin();
  const [criteria, setCriteria] = useState(handle.appliedAudit);
  const [page, setPage] = useState(0);
  const query = useAdminRead(auditHome, { ...criteria, page, pageSize: 20 });
  const apply = (filters) => {
    handle.rememberAudit(filters);
    setCriteria(filters);
    setPage(0);
  };
  return (
    <div className="admin-flow admin-finance">
      <p>
        The bank matches all applied filters. Entity types, references and
        actions use exact case.
      </p>
      <AuditFiltersForm filters={criteria} apply={apply} />
      <section className="manager-card admin-flow">
        <h2>Applied search</h2>
        {Object.keys(criteria).length ? (
          <DataPairs entries={filterPairs(criteria)} />
        ) : (
          <p>All bank audit events, newest first.</p>
        )}
        <div className="admin-links">
          <Button variant="secondary" onClick={query.refresh}>
            Refresh search
          </Button>
          <Link to={auditExportPage}>Export this search as CSV</Link>
        </div>
      </section>
      <ReadView query={query} heading="Audit search unavailable">
        {(data) => (
          <>
            <p>
              {data.totalElements}{" "}
              {data.totalElements === 1 ? "event" : "events"}
            </p>
            <DataTable
              rows={data.items}
              caption="Bank audit events"
              empty="No audit events match"
              rowKey={(row) => row.auditLogId}
              columns={[
                {
                  title: "Time",
                  render: (row) => <Time value={row.createdAt} />,
                },
                {
                  title: "Action",
                  render: (row) => (
                    <Link to={auditDetail(row.auditLogId)}>
                      <Ref value={row.action} />
                    </Link>
                  ),
                },
                {
                  title: "Actor",
                  render: (row) => (
                    <>
                      {roleLabel(row.role ?? "SYSTEM")}
                      {row.actorId && <> · {actor(row)}</>}
                    </>
                  ),
                },
                {
                  title: "Entity",
                  render: (row) => (
                    <>
                      <Ref value={row.entityType} /> ·{" "}
                      <Ref value={row.entityId} />
                    </>
                  ),
                },
                {
                  title: "Branch ID",
                  render: (row) =>
                    row.branchId ? <Ref value={row.branchId} /> : "Unavailable",
                },
              ]}
            />
            <Pager maxPage={1000} data={data} change={setPage} />
          </>
        )}
      </ReadView>
    </div>
  );
}

function entityReference(event) {
  const id = event.entityId;
  if (isCanonicalUuid(id)) {
    if (event.entityType === "BRANCH")
      return (
        <Link to={branchDetails(id)}>
          <Ref value={id} />
        </Link>
      );
    if (event.entityType === "BRANCH_FUNDING_REQUEST")
      return (
        <Link to={fundingDetail(id)}>
          <Ref value={id} />
        </Link>
      );
  }
  return <Ref value={id} />;
}

export function AuditDetail() {
  const { auditLogId } = useParams();
  const query = useAdminRead(auditDetail(auditLogId));
  return (
    <div className="admin-flow admin-finance">
      <div className="admin-links">
        <Link to={auditHome}>Back to audit search</Link>
        <Button variant="secondary" onClick={query.refresh}>
          Refresh record
        </Button>
      </div>
      <ReadView query={query} heading="Audit record unavailable">
        {({ event, oldState, newState, reason }) => (
          <>
            <section className="manager-card admin-flow">
              <h2>Event details</h2>
              <DataPairs
                entries={[
                  ["Event ID", <Ref value={event.auditLogId} />],
                  ["Action", <Ref value={event.action} />],
                  ["Time", <Time value={event.createdAt} />],
                  ["Actor role", roleLabel(event.role ?? "SYSTEM")],
                  ["Actor", actor(event)],
                  [
                    "Branch ID",
                    event.branchId ? (
                      <Ref value={event.branchId} />
                    ) : (
                      "Unavailable"
                    ),
                  ],
                  ["Entity type", <Ref value={event.entityType} />],
                  ["Entity reference", entityReference(event)],
                ]}
              />
            </section>
            <section className="manager-card admin-flow">
              <h2>Recorded status</h2>
              <DataPairs
                entries={[
                  [
                    "Previous status",
                    oldState ? (
                      <Status value={oldState.status} />
                    ) : (
                      "Unavailable"
                    ),
                  ],
                  [
                    "New status",
                    newState ? (
                      <Status value={newState.status} />
                    ) : (
                      "Unavailable"
                    ),
                  ],
                  [
                    "Reason",
                    reason === "MANUAL_REVIEW_REQUIRED"
                      ? "Manual review required"
                      : "Unavailable",
                  ],
                ]}
              />
            </section>
          </>
        )}
      </ReadView>
    </div>
  );
}

export function AuditExportRequest() {
  const handle = useAdmin();
  return (
    <div className="admin-flow admin-finance">
      <Link to={auditHome}>Back to audit search</Link>
      <section className="manager-card admin-flow">
        <h2>Temporary audit CSV</h2>
        <p>
          The bank seals the selection at acceptance. The file contains audit
          metadata only and can include up to 5,000 rows and 5 MiB of UTF-8
          data. A selection with no events produces a header-only CSV.
        </p>
        <p>
          Only the requesting Admin can check status or download the CSV.
          Download access lasts 15 minutes from acceptance.
        </p>
      </section>
      <BankOperation
        review={({ intent: { body } }) => (
          <DataPairs entries={[["Format", "CSV"], ...filterPairs(body)]} />
        )}
        receipt={({ receipt }) => (
          <>
            <p>
              Export <Ref value={receipt.exportId} /> accepted. Status when
              confirmed was <Status value={receipt.status} />
            </p>
            <Link to={auditExportStatus(receipt.exportId)}>
              Open export status
            </Link>
          </>
        )}
      >
        {(begin, busy) => (
          <AuditFiltersForm
            exporting
            filters={handle.appliedAudit}
            apply={(body) => begin("auditExport", body)}
            busy={busy}
          />
        )}
      </BankOperation>
    </div>
  );
}

function useStatusRefresh(query, retryAt, expired) {
  const { data, refresh, isFetching, isError, error } = query;
  const refreshed = useRef(null);
  useEffect(() => {
    let timer;
    const wait = () => Math.max(0, (retryAt ?? 0) - Date.now());
    function schedule(onFocus = false) {
      clearTimeout(timer);
      if (document.visibilityState !== "visible" || isFetching || !data) return;
      if (data.status === "EXPIRED" || data.status === "FAILED") return;
      if (isError) {
        if (
          !expired &&
          data.status === "PENDING" &&
          retryAt &&
          [429, 503].includes(error?.status)
        )
          timer = setTimeout(refresh, Math.max(4000, wait()));
        return;
      }
      if (expired) {
        if (refreshed.current === data.expiresAt) return;
        timer = setTimeout(() => {
          refreshed.current = data.expiresAt;
          refresh();
        }, wait());
      } else if (data.status === "PENDING" || onFocus) {
        timer = setTimeout(refresh, Math.max(onFocus ? 0 : 4000, wait()));
      }
    }
    const onFocus = () => schedule(true);
    schedule();
    document.addEventListener("visibilitychange", onFocus);
    window.addEventListener("focus", onFocus);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onFocus);
      window.removeEventListener("focus", onFocus);
    };
  }, [data, error, expired, isError, isFetching, refresh, retryAt]);
}

export function AuditExportStatus() {
  const { exportId } = useParams();
  const handle = useAdmin();
  const query = useAdminRead(auditExportStatus(exportId));
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState(null);
  const [authorized, setAuthorized] = useState(false);
  const data = query.data;
  const deadline = data?.deadline;
  const clock = useClock(deadline?.mono, deadline?.wall, 1000);
  const remaining = deadline
    ? Math.min(deadline.mono - clock.mono, deadline.wall - clock.wall)
    : 0;
  const expired = Boolean(
    deadline &&
    (remaining <= 0 ||
      (clock.mono >= deadline.startedMono && clock.wall < deadline.started)),
  );
  const retryAt = handle.exportRetryAt();
  const retryReady = useRetryReady(retryAt);
  useStatusRefresh(query, retryAt, expired);
  async function download() {
    setDownloading(true);
    setError(null);
    setAuthorized(false);
    try {
      const result = await handle.download();
      setError(result.error ?? null);
      setAuthorized(Boolean(result.data));
      if (result.error && [404, 409, 410, 422].includes(result.error.status))
        query.refresh();
    } finally {
      setDownloading(false);
    }
  }
  const refresh = () => {
    if (retryReady && !downloading) query.refresh();
  };
  return (
    <div className="admin-flow admin-finance">
      <div className="admin-links">
        <Link to={auditHome}>Back to audit search</Link>
        <Button
          variant="secondary"
          disabled={query.isFetching || downloading || !retryReady}
          onClick={refresh}
        >
          Refresh export status
        </Button>
      </div>
      {!retryReady && (
        <p role="status">The bank requests a pause before refreshing.</p>
      )}
      <ReadView
        query={{ ...query, refresh }}
        heading="Export status unconfirmed"
      >
        {(job) => (
          <section className="manager-card admin-flow">
            <h2>Current export status</h2>
            <DataPairs
              entries={[
                ["Export ID", <Ref value={job.exportId} />],
                ["Bank status", <Status value={job.status} />],
                [
                  "Expires",
                  job.expiresAt ? (
                    <Time value={job.expiresAt} />
                  ) : (
                    "Unavailable after expiry"
                  ),
                ],
              ]}
            />
            {!expired && job.status === "PENDING" && (
              <p role="status">The bank is preparing the sealed selection.</p>
            )}
            {job.status === "FAILED" && (
              <p role="status">
                {job.failureCode === "CSV_LIMIT_EXCEEDED"
                  ? "The selection exceeds a CSV limit. Request a narrower selection."
                  : "The bank exhausted its processing attempts for this export."}
              </p>
            )}
            {(job.status === "EXPIRED" || expired) && (
              <p role="status">The download access window has ended.</p>
            )}
            {job.status === "READY" && !expired && (
              <>
                <p>
                  {Math.ceil(remaining / 1000)} seconds of access remaining.
                </p>
                <div>
                  <Button
                    disabled={query.isFetching || downloading || !retryReady}
                    onClick={download}
                  >
                    Download audit CSV
                  </Button>
                </div>
              </>
            )}
          </section>
        )}
      </ReadView>
      <ErrorText error={error} />
      {authorized && (
        <p role="status">
          The bank authorized the CSV and your browser received the download
          request.
        </p>
      )}
    </div>
  );
}
