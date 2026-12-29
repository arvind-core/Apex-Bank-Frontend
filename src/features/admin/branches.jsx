import { label } from "./labels";
import { useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { Link, useParams } from "react-router";
import { useDispatch } from "react-redux";
import { formatInr } from "@/shared/format";
import { initialFundingPath, organizeBody } from "@/shared/http/admin-paths";
import {
  branchDetails,
  branchReport,
  branchDirectory,
  branchHistory,
  decommissionStatus,
} from "@/shared/navigation/admin-paths";
import { Button } from "@/shared/ui/button";
import { Field, Input } from "@/shared/ui/form";
import { StatePanel } from "@/shared/ui/feedback";
import { ActionWorkspace } from "./actions";
import { useAdmin, useAdminJournal } from "./context";
import { BranchOverview, TargetPicker } from "./directory";
import { refreshOrganization, useAdminRead } from "./queries";
import { DataPairs, ReadView, Ref, Status, Time } from "./read-ui";

function OperationalFields({ register }) {
  return (
    <>
      <Field label="Branch name">
        <Input {...register("name")} required maxLength={150} />
      </Field>
      <Field label="Address">
        <Input {...register("address")} required maxLength={255} />
      </Field>
    </>
  );
}

function BranchCreateForm({ review, busy }) {
  const { register, handleSubmit } = useForm();
  const [manager, setManager] = useState(null);
  const allocation = useAdminRead(initialFundingPath);
  const preference = allocation.isError ? null : allocation.data;
  return (
    <>
      <TargetPicker selected={manager} choose={setManager} disabled={busy} />
      <form
        className="manager-card admin-flow"
        onSubmit={handleSubmit((values) =>
          review(
            "createBranch",
            organizeBody("createBranch", { ...values, managerId: manager?.id }),
          ),
        )}
      >
        <h2>Operational details</h2>
        <Field
          label="Branch code"
          help="Use up to 32 ASCII letters, digits, hyphens or underscores. Start with a letter or digit."
        >
          <Input {...register("branchCode")} required maxLength={32} />
        </Field>
        <OperationalFields register={register} />
        {preference?.state === "CONFIGURED" ? (
          <p>
            Configured initial Branch Funds {formatInr(preference.value)} · Bank
            configuration version {preference.version}
          </p>
        ) : (
          <p>
            The bank uses its configured allocation for initial Branch Funds.
          </p>
        )}
        <div>
          <Button type="submit" disabled={busy || !manager}>
            Review branch creation
          </Button>
        </div>
      </form>
    </>
  );
}

export function BranchCreate() {
  return (
    <section className="admin-flow">
      <h1>Create branch</h1>
      <Link to={branchDirectory}>Back to branches</Link>
      <ActionWorkspace>
        {(review, busy) => <BranchCreateForm {...{ review, busy }} />}
      </ActionWorkspace>
    </section>
  );
}

function EditDetails({ row, review, busy }) {
  const { register, handleSubmit } = useForm({
    defaultValues: { name: row.name, address: row.location.address },
  });
  function submit(values) {
    const all = organizeBody("patchBranch", values);
    const body = {};
    if (all.name !== row.name) body.name = all.name;
    if (all.location.address !== row.location.address)
      body.location = all.location;
    return review("patchBranch", body, row);
  }
  return (
    <form className="manager-card admin-flow" onSubmit={handleSubmit(submit)}>
      <h2>Edit operational details</h2>
      <OperationalFields register={register} />
      <div>
        <Button type="submit" disabled={busy}>
          Review detail changes
        </Button>
      </div>
    </form>
  );
}

function BranchChange({ branchId, review, busy, kind }) {
  const { register, handleSubmit } = useForm();
  const [selected, setSelected] = useState(null);
  const consolidate = kind === "decommission";
  return (
    <section className="manager-card admin-flow">
      <h2>{consolidate ? "Consolidate branch" : "Assign Manager"}</h2>
      <TargetPicker
        selected={selected}
        choose={setSelected}
        sourceId={consolidate ? branchId : undefined}
        disabled={busy}
      />
      <form
        className="admin-flow"
        onSubmit={handleSubmit(({ reason }) =>
          review(
            kind,
            organizeBody(kind, {
              reason,
              [consolidate ? "destinationBranchId" : "managerId"]: selected?.id,
            }),
          ),
        )}
      >
        <Field
          label="Reason"
          help={
            consolidate
              ? "Record the reason for consolidation."
              : "Use a reason suitable for customer-facing records."
          }
        >
          <textarea
            className="input"
            {...register("reason")}
            required
            maxLength={500}
            rows={3}
          />
        </Field>
        <div>
          <Button type="submit" disabled={busy || !selected}>
            {consolidate ? "Review consolidation" : "Review assignment"}
          </Button>
        </div>
      </form>
    </section>
  );
}

function BranchActions({ row, loading }) {
  const [kind, setKind] = useState(null);
  const reservations = useAdminJournal().filter(
    (entry) =>
      entry.reserved &&
      (entry.receipt.sourceBranchId === row.branchId ||
        entry.receipt.destinationBranchId === row.branchId),
  );
  return (
    <>
      {reservations.some(
        (entry) => entry.receipt.destinationBranchId === row.branchId,
      ) && (
        <StatePanel heading="Consolidation reservation">
          {reservations.map(({ receipt }) => (
            <Link
              key={receipt.operationId}
              to={decommissionStatus(
                receipt.sourceBranchId,
                receipt.operationId,
              )}
            >
              Track consolidation involving this branch
            </Link>
          ))}
        </StatePanel>
      )}
      <ActionWorkspace onEdit={() => setKind(null)}>
        {(review, busy) => (
          <>
            <div className="admin-links">
              <Button
                variant="secondary"
                aria-pressed={kind === "patchBranch"}
                disabled={loading}
                onClick={() => setKind("patchBranch")}
              >
                Edit details
              </Button>
              {row.status === "ACTIVE" && (
                <>
                  <Button
                    variant="secondary"
                    aria-pressed={kind === "assign"}
                    disabled={loading}
                    onClick={() => setKind("assign")}
                  >
                    Assign Manager
                  </Button>
                  <Button
                    variant="secondary"
                    aria-pressed={kind === "decommission"}
                    disabled={reservations.length > 0 || loading}
                    onClick={() => setKind("decommission")}
                  >
                    Consolidate branch
                  </Button>
                </>
              )}
            </div>
            {kind === "patchBranch" && (
              <EditDetails
                key={row.name + row.location.address}
                row={row}
                review={review}
                busy={busy || loading}
              />
            )}
            {["assign", "decommission"].includes(kind) &&
              row.status === "ACTIVE" && (
                <BranchChange
                  key={kind}
                  branchId={row.branchId}
                  kind={kind}
                  review={review}
                  busy={busy || loading}
                />
              )}
          </>
        )}
      </ActionWorkspace>
    </>
  );
}

export function BranchDetail() {
  const { branchId } = useParams();
  const query = useAdminRead(branchDetails(branchId));
  return (
    <section className="admin-flow">
      <h1>
        {query.data && !query.isError ? query.data.name : "Branch details"}
      </h1>
      <div className="admin-links">
        <Link to={branchDirectory}>Back to branches</Link>
        <Link to={branchHistory(branchId)}>Manager assignment history</Link>
        {query.data && !query.isError && (
          <Link to={branchReport(query.data.branchId)}>Financial report</Link>
        )}
        <Button variant="secondary" onClick={query.refresh}>
          Refresh branch
        </Button>
      </div>
      <ReadView query={query}>{(row) => <BranchOverview row={row} />}</ReadView>
      {query.data && !query.isError ? (
        <BranchActions row={query.data} loading={query.isFetching} />
      ) : (
        <ActionWorkspace>{() => null}</ActionWorkspace>
      )}
    </section>
  );
}

const terminal = ["BLOCKED", "FAILED", "COMPLETED"];

export function DecommissionStatus() {
  const { branchId, operationId } = useParams();
  const path = decommissionStatus(branchId, operationId);
  const query = useAdminRead(path);
  const dispatch = useDispatch();
  const { key } = useAdmin();
  const last = useRef(null);
  useEffect(() => {
    const operation = query.data;
    if (
      !operation ||
      !terminal.includes(operation.status) ||
      last.current === operation.status
    )
      return;
    last.current = operation.status;
    refreshOrganization(dispatch, key, { data: operation });
  }, [query.data, dispatch, key]);
  return (
    <section className="admin-flow">
      <h1>Branch consolidation status</h1>
      <div className="admin-links">
        <Link to={branchDetails(branchId)}>View current source branch</Link>
        <Button variant="secondary" onClick={query.refresh}>
          Refresh status
        </Button>
      </div>
      <ReadView query={query} heading="Consolidation status unavailable">
        {(operation) => (
          <section className="manager-card admin-flow">
            <DataPairs
              entries={[
                ["Operation reference", <Ref value={operation.operationId} />],
                [
                  "Source branch",
                  <Link to={branchDetails(branchId)}>
                    <Ref value={branchId} />
                  </Link>,
                ],
                [
                  "Destination branch",
                  <Link to={branchDetails(operation.destinationBranchId)}>
                    <Ref value={operation.destinationBranchId} />
                  </Link>,
                ],
                ["Current status", <Status value={operation.status} />],
                ["Scheduled time", <Time value={operation.scheduledAt} />],
                ["Requested", <Time value={operation.requestedAt} />],
                ["Last update", <Time value={operation.updatedAt} />],
                ["Attempts", operation.attempts],
                ["Outcome", operation.outcome && label(operation.outcome)],
                [
                  "Funds return event",
                  operation.fundsReturnEventId && (
                    <Ref value={operation.fundsReturnEventId} />
                  ),
                ],
                [
                  "Deposit relocation event",
                  operation.depositRelocationEventId && (
                    <Ref value={operation.depositRelocationEventId} />
                  ),
                ],
              ]}
            />
            <p>
              {operation.status === "COMPLETED"
                ? "The bank confirmed settlement, migration and source branch closure."
                : terminal.includes(operation.status)
                  ? "The bank ended this operation and released the branch reservation. Review the bank outcome and current branches before considering a corrected request."
                  : "The bank processes consolidation between 02:00 and 04:00 IST. A missed slot can be deferred."}
            </p>
          </section>
        )}
      </ReadView>
    </section>
  );
}
