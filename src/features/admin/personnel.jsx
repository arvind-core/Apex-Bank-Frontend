import { useState } from "react";
import { useForm } from "react-hook-form";
import { Link, useParams } from "react-router";
import {
  deactivationEligible,
  reactivationCandidate,
} from "@/app/session/admin";
import { organizeBody } from "@/shared/http/admin-paths";
import { useAdmin } from "./context";
import {
  managerDetails,
  managerDirectory,
  managerHistory,
} from "@/shared/navigation/admin-paths";
import { Button } from "@/shared/ui/button";
import { Field, Input } from "@/shared/ui/form";
import { ActionWorkspace } from "./actions";
import { ManagerOverview } from "./directory";
import { useAdminRead } from "./queries";
import { ReadView } from "./read-ui";

function LifecycleForm({ kind, row, review, busy }) {
  const { register, handleSubmit } = useForm();
  const reissue = kind === "REISSUE_INVITATION";
  const reactivate = kind === "REACTIVATE_MANAGER";
  return (
    <form
      className="manager-card admin-flow"
      onSubmit={handleSubmit(({ reason }) =>
        review(kind, organizeBody(kind, { reason, employeeId: row.managerId })),
      )}
    >
      <h2>
        {reissue
          ? "Pending invitation"
          : reactivate
            ? "Manager re-enrollment"
            : "Deactivation schedule"}
      </h2>
      {reissue ? (
        <p>
          Proceed if this employee is awaiting credentials. The bank verifies
          the pending invitation before authorizing its replacement.
        </p>
      ) : (
        <Field label="Reason">
          <textarea
            className="input"
            {...register("reason")}
            required
            maxLength={500}
            rows={3}
          />
        </Field>
      )}
      <div>
        <Button type="submit" disabled={busy}>
          {reissue
            ? "Review invitation replacement"
            : reactivate
              ? "Review re-enrollment"
              : "Review deactivation"}
        </Button>
      </div>
    </form>
  );
}

function ManagerActions({ row, loading }) {
  const [kind, setKind] = useState(null);
  const canSchedule = deactivationEligible(row);
  const canCheckReenrollment = reactivationCandidate(row);
  return (
    <ActionWorkspace onEdit={() => setKind(null)}>
      {(review, busy) => (
        <>
          <div className="admin-links">
            {canSchedule && (
              <Button
                variant="secondary"
                aria-pressed={kind === "deactivate"}
                disabled={loading}
                onClick={() => setKind("deactivate")}
              >
                Schedule deactivation
              </Button>
            )}
            {canCheckReenrollment && (
              <>
                <Button
                  variant="secondary"
                  aria-pressed={kind === "REACTIVATE_MANAGER"}
                  disabled={loading}
                  onClick={() => setKind("REACTIVATE_MANAGER")}
                >
                  Review re-enrollment eligibility
                </Button>
                <Button
                  variant="secondary"
                  aria-pressed={kind === "REISSUE_INVITATION"}
                  disabled={loading}
                  onClick={() => setKind("REISSUE_INVITATION")}
                >
                  Review invitation eligibility
                </Button>
              </>
            )}
          </div>
          {kind &&
            ((kind === "deactivate" && canSchedule) ||
              (kind !== "deactivate" && canCheckReenrollment)) && (
              <LifecycleForm
                key={kind}
                row={row}
                kind={kind}
                review={review}
                busy={busy || loading}
              />
            )}
        </>
      )}
    </ActionWorkspace>
  );
}

export function ManagerDetail() {
  const { managerId } = useParams();
  const query = useAdminRead(managerDetails(managerId));
  return (
    <section className="admin-flow">
      <h1>
        {query.data && !query.isError ? query.data.fullName : "Manager details"}
      </h1>
      <div className="admin-links">
        <Link to={managerDirectory}>Back to Managers</Link>
        <Link to={managerHistory(managerId)}>Branch assignment history</Link>
        <Button variant="secondary" onClick={query.refresh}>
          Refresh Manager
        </Button>
      </div>
      <ReadView query={query}>
        {(row) => <ManagerOverview row={row} />}
      </ReadView>
      {query.data && !query.isError ? (
        <ManagerActions row={query.data} loading={query.isFetching} />
      ) : (
        <ActionWorkspace>{() => null}</ActionWorkspace>
      )}
    </section>
  );
}

function ProvisionForm({ kind, review, busy }) {
  const { register, handleSubmit } = useForm();
  const admin = kind === "CREATE_ADMIN";
  return (
    <form
      className="manager-card admin-flow"
      onSubmit={handleSubmit((values) =>
        review(kind, organizeBody(kind, values)),
      )}
    >
      <h2>{admin ? "Additional Admin" : "Manager"}</h2>
      <Field label="Public login ID">
        <Input
          {...register("loginId")}
          required
          maxLength={64}
          autoComplete="off"
        />
      </Field>
      <Field label="Employee number">
        <Input {...register("employeeNumber")} required maxLength={32} />
      </Field>
      <Field label="Full name">
        <Input {...register("fullName")} required maxLength={150} />
      </Field>
      <Field label="Employee email">
        <Input
          {...register("email")}
          required
          maxLength={254}
          inputMode="email"
        />
      </Field>
      <div>
        <Button type="submit" disabled={busy}>
          {admin ? "Review Admin creation" : "Review Manager creation"}
        </Button>
      </div>
    </form>
  );
}

export function ProvisionEmployee() {
  const [kind, setKind] = useState(null);
  return (
    <section className="admin-flow">
      <h1>Provision employee</h1>
      <Link to={managerDirectory}>Back to Managers</Link>
      <ActionWorkspace onEdit={() => setKind(null)}>
        {(review, busy) => (
          <>
            <div className="admin-links">
              <Button
                variant="secondary"
                aria-pressed={kind === "CREATE_MANAGER"}
                disabled={busy}
                onClick={() => setKind("CREATE_MANAGER")}
              >
                New Manager
              </Button>
              <Button
                variant="secondary"
                aria-pressed={kind === "CREATE_ADMIN"}
                disabled={busy}
                onClick={() => setKind("CREATE_ADMIN")}
              >
                New additional Admin
              </Button>
            </div>
            {kind && <ProvisionForm key={kind} {...{ kind, busy, review }} />}
          </>
        )}
      </ActionWorkspace>
    </section>
  );
}

function InvitationForm({ initial, review, busy }) {
  const { register, handleSubmit } = useForm({
    defaultValues: { employeeId: initial ?? "" },
  });
  return (
    <form
      className="manager-card admin-flow"
      onSubmit={handleSubmit(({ employeeId }) =>
        review("REISSUE_INVITATION", { employeeId }),
      )}
    >
      <h2>Replace a pending invitation</h2>
      <Field
        label="Employee reference"
        help="Enter the employee UUID from a Manager record or a provisioning receipt."
      >
        <Input
          {...register("employeeId")}
          required
          maxLength={36}
          autoComplete="off"
        />
      </Field>
      <div>
        <Button type="submit" disabled={busy}>
          Review invitation replacement
        </Button>
      </div>
    </form>
  );
}

export function EmployeeInvitations() {
  const { invitationEmployee } = useAdmin();
  return (
    <section className="admin-flow">
      <h1>Employee invitations</h1>
      <Link to={managerDirectory}>Back to Managers</Link>
      <ActionWorkspace>
        {(review, busy) => (
          <InvitationForm initial={invitationEmployee} {...{ review, busy }} />
        )}
      </ActionWorkspace>
    </section>
  );
}
