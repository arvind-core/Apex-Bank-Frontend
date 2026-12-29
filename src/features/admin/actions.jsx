import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { useDispatch } from "react-redux";
import { formatInr } from "@/shared/format";
import { Button } from "@/shared/ui/button";
import { Field, Input } from "@/shared/ui/form";
import { codeSchema } from "@/shared/verification/email-code";
import { useClock } from "@/shared/verification/clock";
import { useRetryReady } from "@/shared/http/use-retry-ready";
import {
  branchDetails,
  branchDirectory,
  decommissionStatus,
  invitations,
} from "@/shared/navigation/admin-paths";
import { useAdmin, useAdminJournal } from "./context";
import { refreshOrganization } from "./queries";
import {
  BranchLink,
  DataPairs,
  ErrorText,
  ManagerLink,
  Ref,
  Status,
  Time,
} from "./read-ui";

const actionLabels = {
  createBranch: "Create branch",
  patchBranch: "Update branch details",
  assign: "Assign Manager",
  deactivate: "Schedule Manager deactivation",
  decommission: "Schedule consolidation",
  CREATE_MANAGER: "Create Manager",
  CREATE_ADMIN: "Create additional Admin",
  REACTIVATE_MANAGER: "Request Manager re-enrollment",
  REISSUE_INVITATION: "Replace employee invitation",
};

function ReviewDetails({ entry }) {
  const {
    intent: { kind, body },
    context,
  } = entry;
  const branch = context.branch;
  const target = context.candidate ?? context.manager;
  return (
    <>
      <DataPairs
        entries={[
          ["Branch", branch ? <BranchLink item={branch} /> : body.branchCode],
          ["Branch name", kind === "createBranch" ? body.name : null],
          ["Address", kind === "createBranch" ? body.location.address : null],
          [
            "Configured initial Branch Funds",
            context.allocation && (
              <>
                {formatInr(context.allocation.value)} · Bank configuration
                version {context.allocation.version}
              </>
            ),
          ],
          [
            "Current name",
            kind === "patchBranch" && body.name ? branch.name : null,
          ],
          ["Proposed name", kind === "patchBranch" ? body.name : null],
          [
            "Current address",
            kind === "patchBranch" && body.location
              ? branch.location.address
              : null,
          ],
          [
            "Proposed address",
            kind === "patchBranch" ? body.location?.address : null,
          ],
          [
            "Destination branch",
            context.destination && <BranchLink item={context.destination} />,
          ],
          [
            "Destination Manager",
            context.destinationManager && (
              <ManagerLink item={context.destinationManager} />
            ),
          ],
          [
            "Current Manager",
            kind === "assign" ? (
              <ManagerLink item={branch.currentManager} />
            ) : null,
          ],
          [
            kind === "assign" ? "Selected Manager" : "Manager",
            target && <ManagerLink item={target} />,
          ],
          [
            "Employee reference",
            body.employeeId && <Ref value={body.employeeId} />,
          ],
          ["Employee number", body.employeeNumber],
          ["Full name", body.fullName],
          ["Public login ID", body.loginId],
          ["Employee email", body.email],
          ["Reason", body.reason],
        ]}
      />
      {kind === "createBranch" && (
        <p>
          The bank creates the branch and its Manager assignment together with
          the configured initial allocation from the Central Ledger. Opening
          customer deposits are zero.
        </p>
      )}
      {kind === "assign" && (
        <p>
          Pending work stays with the branch. A replaced Manager loses branch
          access and enters the grace period only after losing their last active
          assignment. Assignment cancels the incoming Manager’s unexpired
          deactivation schedule.
        </p>
      )}
      {kind === "decommission" && (
        <p>
          The bank schedules consolidation for the next 02:00 IST window. The
          worker runs between 02:00 and 04:00 IST and can defer a missed slot.
          Account and servicing migration, settlement and source closure take
          effect when processing commits. Resolve pending source funding and
          open account transfers through their existing workflows.
        </p>
      )}
      {kind === "deactivate" && (
        <p>
          The bank sets the deadline using its 15–90 day grace policy or returns
          the existing deadline. Reassignment before expiry cancels the
          schedule.
        </p>
      )}
      {kind === "CREATE_ADMIN" && (
        <p>
          This provisions an additional bank-wide Admin. The employee must
          accept their invitation to establish credentials.
        </p>
      )}
      {kind === "REACTIVATE_MANAGER" && (
        <p>
          The bank checks completed deactivation eligibility. The Manager keeps
          their existing identity and must accept the invitation to establish
          credentials. On acceptance, the bank starts a new grace period. The
          employee then signs in normally.
        </p>
      )}
      {kind === "REISSUE_INVITATION" && (
        <p>
          The bank checks that this employee is awaiting credentials. A
          successful request revokes the previous invitation and issues a
          replacement to the employee’s current email.
        </p>
      )}
    </>
  );
}

function Receipt({ entry }) {
  const handle = useAdmin();
  const {
    intent: { kind },
    receipt,
  } = entry;
  return (
    <section className="manager-card admin-flow" aria-label="Bank receipt">
      <h2>{actionLabels[kind]} confirmed</h2>
      {kind === "createBranch" && (
        <>
          <p>Original creation receipt</p>
          <DataPairs
            entries={[
              ["Branch", <BranchLink item={receipt} />],
              ["IFSC", receipt.ifsc],
              ["Address", receipt.location.address],
              [
                "Original Manager reference",
                <Link to={"/admin/managers/" + receipt.managerId}>
                  <Ref value={receipt.managerId} />
                </Link>,
              ],
              ["Initial Branch Funds", formatInr(receipt.initialBranchFunds)],
              [
                "Opening Customer Deposit Position",
                formatInr(receipt.customerDepositPosition),
              ],
              [
                "Funding transaction",
                <Ref value={receipt.fundingTransactionReference} />,
              ],
              ["Created", <Time value={receipt.createdAt} />],
            ]}
          />
          <Link to={branchDetails(receipt.branchId)}>
            View current branch details
          </Link>
        </>
      )}
      {kind === "patchBranch" && (
        <DataPairs
          entries={[
            ["Name", receipt.name],
            ["Address", receipt.location.address],
            ["Updated", <Time value={receipt.updatedAt} />],
          ]}
        />
      )}
      {kind === "assign" && (
        <>
          <p>
            {receipt.changed
              ? "The bank confirmed the replacement."
              : "The bank confirmed that this Manager already holds the assignment."}
          </p>
          <DataPairs
            entries={[
              ["Assignment reference", <Ref value={receipt.assignmentId} />],
              ["Assigned", <Time value={receipt.assignedAt} />],
            ]}
          />
        </>
      )}
      {kind === "deactivate" && (
        <DataPairs
          entries={[
            ["Employee status", <Status value={receipt.status} />],
            [
              "Deactivation deadline",
              <Time value={receipt.deactivationDeadline} />,
            ],
          ]}
        />
      )}
      {kind === "decommission" && (
        <>
          <p>
            Original acceptance. The bank will update the operation status after
            processing.
          </p>
          <DataPairs
            entries={[
              ["Status at acceptance", <Status value={receipt.status} />],
              ["Scheduled for", <Time value={receipt.scheduledAt} />],
              ["Operation reference", <Ref value={receipt.operationId} />],
            ]}
          />
          <Link
            to={decommissionStatus(receipt.sourceBranchId, receipt.operationId)}
          >
            Track consolidation status
          </Link>
        </>
      )}
      {kind === "REISSUE_INVITATION" && (
        <p>
          The previous invitation was replaced. Delivery is handled separately
          by the bank.
        </p>
      )}
      {receipt.role && (
        <>
          <p>
            The employee must accept the invitation before they can sign in. The
            bank handles invitation delivery separately.
          </p>
          <DataPairs
            entries={[
              ["Role", labelRole(receipt.role)],
              ["Credential status", <Status value={receipt.status} />],
              ["Employee reference", <Ref value={receipt.employeeId} />],
              [
                "Authentication account reference",
                <Ref value={receipt.userId} />,
              ],
            ]}
          />
          <Link
            to={invitations}
            onClick={() => handle.prepareInvitation(entry.ref)}
          >
            Manage this employee’s invitation
          </Link>
        </>
      )}
    </section>
  );
}
const labelRole = (role) => (role === "ADMIN" ? "Admin" : "Manager");

function SecretForm({ type, length, disabled, run }) {
  const element = useRef(null);
  const [error, setError] = useState("");
  const password = type === "start";
  useEffect(() => {
    element.current?.focus();
  }, []);
  function submit(event) {
    event.preventDefault();
    const field = element.current;
    const value = field.value;
    field.value = "";
    if (!password && !codeSchema(length).safeParse({ code: value }).success) {
      setError("Enter all " + length + " digits.");
      field.focus();
      return;
    }
    setError("");
    void run(type, value);
  }
  return (
    <form onSubmit={submit} className="admin-flow">
      <Field
        label={password ? "Current Admin password" : "Verification code"}
        error={error}
      >
        <Input
          ref={element}
          type={password ? "password" : "text"}
          autoComplete={password ? "current-password" : "one-time-code"}
          inputMode={password ? undefined : "numeric"}
          maxLength={password ? 4096 : length}
          required
          readOnly={disabled}
        />
      </Field>
      <div>
        <Button type="submit" disabled={disabled}>
          {password ? "Authorize with email code" : "Verify code"}
        </Button>
      </div>
    </form>
  );
}

function CurrentRecord({ data, kind }) {
  if (!data) return null;
  if (kind === "assign")
    return (
      <p>
        Current Manager <ManagerLink item={data.currentManager} />
      </p>
    );
  if (kind === "deactivate")
    return (
      <DataPairs
        entries={[
          ["Current employee status", <Status value={data.employeeStatus} />],
          ["Current deadline", <Time value={data.deactivationDeadline} />],
        ]}
      />
    );
  return (
    <DataPairs
      entries={[
        ["Current name", data.name],
        ["Current address", data.location.address],
      ]}
    />
  );
}

function ActionCard({ entry, onEdit, onError }) {
  const handle = useAdmin();
  const dispatch = useDispatch();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(null);
  const [current, setCurrent] = useState(null);
  const executing = useRef(false);
  const heading = useRef(null);
  const {
    ref,
    status,
    intent: { kind, keyed, provision },
    challenge,
  } = entry;
  const unconfirmed = status === "unconfirmed";
  const clock = useClock(
    Math.max(challenge?.until ?? 0, entry.recoverUntil?.mono ?? 0),
    Math.max(
      entry.retryAt ?? 0,
      challenge?.wallUntil ?? 0,
      entry.recoverUntil?.wall ?? 0,
    ),
    1000,
  );
  const retryReady = useRetryReady(entry.retryAt);
  const liveChallenge =
    challenge &&
    challenge.until > clock.mono &&
    challenge.wallUntil > clock.wall;
  const verified = liveChallenge && challenge.status === "VERIFIED";
  const expired = challenge && !liveChallenge;
  const recoverable = handle.recoverable(ref);
  const needsProof = handle.requiresProof(ref);
  const blocked = pending || entry.busy || !retryReady;

  useEffect(() => {
    if (!provision || verified || (unconfirmed && !needsProof))
      heading.current?.focus({ preventScroll: true });
  }, [provision, verified, unconfirmed, needsProof]);

  async function run(callback, onSuccess, onFailure) {
    if (executing.current) return;
    executing.current = true;
    setPending(true);
    setError(null);
    try {
      const result = await callback();
      if (result.error) {
        setError(result.error);
        onFailure?.(result.error);
      } else onSuccess?.(result);
    } finally {
      executing.current = false;
      setPending(false);
    }
  }
  const send = (recover) =>
    run(
      () => handle.submit(ref, recover),
      (result) => refreshOrganization(dispatch, handle.key, result),
      onError,
    );
  const authorize = (stage, secret) =>
    run(() => handle.authorize(ref, stage, secret));
  const check = () =>
    run(
      () => handle.reconcile(ref),
      (result) => {
        setCurrent(result.data);
        refreshOrganization(dispatch, handle.key, entry);
      },
    );
  if (status === "confirmed") return <Receipt entry={entry} />;
  return (
    <section
      className="manager-card admin-flow"
      aria-label="Review bank action"
    >
      <h2 ref={heading} tabIndex={-1}>
        {unconfirmed
          ? "Outcome unconfirmed"
          : "Review " + actionLabels[kind].toLowerCase()}
      </h2>
      <ReviewDetails entry={entry} />
      <ErrorText error={error ?? entry.error} />
      {pending && <p role="status">Checking with the bank…</p>}
      {!retryReady && (
        <p role="status">
          Wait until <Time value={new Date(entry.retryAt).toISOString()} /> to
          continue.
        </p>
      )}
      {unconfirmed && (
        <>
          <p>
            The original request may have reached the bank. A new request for
            these records is locked while this outcome is unresolved.
          </p>
          {kind === "createBranch" ? (
            <p>
              The bank does not publish the receipt retention period for branch
              creation. Review the{" "}
              <Link to={branchDirectory}>current branch directory</Link> and
              reconcile the original request with bank operations.
            </p>
          ) : !keyed ? (
            <>
              <p>
                Current bank records can show the state of the resource. The
                request’s original outcome remains unconfirmed.
              </p>
              <div>
                <Button variant="secondary" disabled={blocked} onClick={check}>
                  Check current bank record
                </Button>
              </div>
              <CurrentRecord data={current} kind={kind} />
            </>
          ) : recoverable ? (
            !needsProof && (
              <div>
                <Button disabled={blocked} onClick={() => send(true)}>
                  Recover original request
                </Button>
              </div>
            )
          ) : (
            <p>
              The safe receipt recovery window has ended. Reconcile this request
              with bank operations.
            </p>
          )}
        </>
      )}
      {(!unconfirmed || (recoverable && needsProof)) && provision && (
        <>
          {!liveChallenge && (
            <>
              <p>
                {expired
                  ? "The verification window expired. Authorize this reviewed request again."
                  : "Enter your current Admin password. The verification code goes to your Admin email."}
              </p>
              <SecretForm type="start" run={authorize} disabled={blocked} />
            </>
          )}
          {liveChallenge && !verified && (
            <>
              <p>
                Enter the code sent to your Admin email. It expires at{" "}
                <Time value={challenge.expiresAt} />.
              </p>
              <SecretForm
                type="verify"
                length={challenge.codeLength}
                run={authorize}
                disabled={blocked}
              />
              <div className="admin-links">
                <Button
                  variant="secondary"
                  disabled={blocked || clock.mono < challenge.cooldown}
                  onClick={() => authorize("resend")}
                >
                  Request another code
                </Button>
                {clock.mono < challenge.cooldown && (
                  <span>
                    Available in{" "}
                    {Math.ceil((challenge.cooldown - clock.mono) / 1000)}{" "}
                    seconds
                  </span>
                )}
              </div>
            </>
          )}
          {verified && (
            <p role="status">
              Email verification complete. Confirm to submit this reviewed
              request.
            </p>
          )}
        </>
      )}
      <div className="admin-links">
        {((!unconfirmed && !provision) ||
          (verified && (!unconfirmed || needsProof))) && (
          <Button disabled={blocked} onClick={() => send(false)}>
            {actionLabels[kind]}
          </Button>
        )}
        {!unconfirmed && (
          <Button
            variant="secondary"
            disabled={blocked}
            onClick={() => {
              if (handle.edit(ref)) onEdit?.();
            }}
          >
            Cancel review
          </Button>
        )}
      </div>
    </section>
  );
}

export function ActionWorkspace({ children, onEdit }) {
  const handle = useAdmin();
  const rows = useAdminJournal().filter((row) => row.path === handle.pathname);
  const [error, setError] = useState(null);
  const [reviewing, setReviewing] = useState(false);
  const active = rows.find((row) => row.status !== "confirmed");

  async function review(kind, fields, basis) {
    if (reviewing) return;
    setReviewing(true);
    setError(null);
    try {
      const result = await handle.review(kind, fields, basis);
      if (result.error) setError(result.error);
    } finally {
      setReviewing(false);
    }
  }
  return (
    <>
      {rows
        .filter((row) => row.status === "confirmed")
        .map((row) => (
          <Receipt key={row.ref} entry={row} />
        ))}
      {active ? (
        <ActionCard
          key={active.ref}
          entry={active}
          onEdit={onEdit}
          onError={setError}
        />
      ) : (
        <>
          <ErrorText error={error} />
          {children(review, reviewing)}
        </>
      )}
    </>
  );
}
