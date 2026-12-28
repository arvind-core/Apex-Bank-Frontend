import { useState } from "react";
import { useClock } from "@/shared/verification/clock";
import { Link } from "react-router";
import { Button } from "@/shared/ui/button";
import { branchPath } from "@/shared/navigation/manager-paths";
import {
  plainReason,
  profileTypes,
  reviewStatuses,
  transferStatuses,
  workSections,
} from "@/shared/http/manager-paths";
import { useBranch, useManagerActions } from "./branch-context";
import { ActionPanel } from "./action";
import { useBranchQuery } from "./queries";
import {
  BankTime,
  DataPairs,
  DataTable,
  FilterBar,
  Pager,
  ReadView,
} from "./read-ui";
import { label, options, orderChoices } from "./labels";

const profile = workSections.PROFILE_CHANGE;
const closure = workSections.ACCOUNT_CLOSURE;
const transfer = workSections.BRANCH_TRANSFER;
const sourceStage = transferStatuses[0];
const destinationStage = transferStatuses[1];

function times(value) {
  return value && <BankTime value={value} />;
}

function proposedFields(row) {
  const { fullName, address } = row.requestedChanges;
  return [
    ["Proposed legal name", fullName],
    [
      "Proposed address",
      address &&
        [
          address.line1,
          address.line2,
          address.city,
          address.state,
          address.postalCode,
          address.country,
        ]
          .filter(Boolean)
          .join(", "),
    ],
  ];
}

function reviewContext(row, section) {
  if (section === profile)
    return [["Customer reference", row.customerId], ...proposedFields(row)];
  if (section === transfer)
    return [
      ["Source branch", row.currentBranch.branchCode],
      ["Destination branch", row.destinationBranch.branchCode],
      ["Account reference", row.accountId],
      ["Review stage", label(row.status)],
    ];
  return [
    ["Account reference", row.accountId],
    ["Customer reference", row.customerId],
  ];
}

export function ReviewList({ section }) {
  const { branchId } = useBranch();
  const [filter, setFilter] = useState({ page: 0 });
  const query = useBranchQuery(section, undefined, filter);
  const fields = [
    {
      key: "status",
      title: "Status",
      choices: options(
        section === transfer ? transferStatuses : reviewStatuses,
      ),
    },
    ...(section === transfer
      ? []
      : [{ key: "customerId", title: "Customer reference" }]),
    ...(section === profile
      ? [
          {
            key: "requestType",
            title: "Change type",
            choices: options(profileTypes),
          },
          {
            key: "from",
            title: "Created from (IST)",
            inputType: "datetime-local",
            normalize: (value) => value + ":00+05:30",
          },
          {
            key: "until",
            title: "Created before (IST)",
            inputType: "datetime-local",
            normalize: (value) => value + ":00+05:30",
          },
        ]
      : [{ key: "accountId", title: "Account reference" }]),
    {
      key: "sort",
      title: "Order",
      initial: "createdAt,desc",
      choices: [
        ...orderChoices("createdAt"),
        ...(section === closure
          ? [
              ["validTill,asc", "Earliest deadline"],
              ["validTill,desc", "Latest deadline"],
            ]
          : []),
      ],
    },
  ];
  return (
    <div className="manager-flow">
      <FilterBar
        section={section}
        fields={fields}
        applied={filter}
        onApply={(params) => setFilter({ ...params, page: 0 })}
      />
      <ReadView query={query}>
        {(data) => (
          <>
            <DataTable
              rows={data.items}
              rowKey={(row) => row.requestId}
              empty="No matching requests"
              caption="Branch requests"
              columns={[
                {
                  title: "Reference",
                  render: (row) => (
                    <Link to={branchPath(branchId, section, row.requestId)}>
                      {row.requestId}
                    </Link>
                  ),
                },
                {
                  title:
                    section === profile ? "Change type" : "Account reference",
                  render: (row) =>
                    section === profile
                      ? label(row.requestType)
                      : row.accountId,
                },
                { title: "Status", render: (row) => label(row.status) },
                {
                  title: "Submitted (IST)",
                  render: (row) => <BankTime value={row.createdAt} />,
                },
                {
                  title: "Valid until (IST)",
                  render: (row) => <BankTime value={row.validTill} />,
                },
              ]}
            />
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

function DecisionForm({ row, section, review }) {
  const [decision, setDecision] = useState("APPROVE");
  const [error, setError] = useState(false);
  const required = decision === "REJECT" && section !== closure;
  const approve = decision === "APPROVE";
  function submit(event) {
    event.preventDefault();
    const reason = new FormData(event.currentTarget).get("reason");
    if (!plainReason(reason, required)) {
      setError(true);
      return;
    }
    setError(false);
    review(
      {
        operation: section === profile ? "approval" : "decision",
        body: { decision, ...(reason.trim() && { reason: reason.trim() }) },
        title: approve ? "Review approval" : "Review rejection",
        description:
          section === closure && approve
            ? "Approval starts closure cooling."
            : section === transfer && approve
              ? row.status === sourceStage
                ? "Source approval sends this request to the destination branch."
                : "Destination approval schedules the account migration."
              : "The bank will check that the request is still available before recording your decision.",
        summary: [
          ["Decision", label(decision)],
          ["Request reference", row.requestId],
          ...reviewContext(row, section),
          ["Valid until (IST)", times(row.validTill)],
        ],
      },
      event.nativeEvent.submitter,
    );
  }
  return (
    <form
      onSubmit={submit}
      className="manager-filters"
      aria-label="Review decision"
    >
      <label>
        Decision
        <select
          className="input"
          value={decision}
          onChange={(event) => setDecision(event.target.value)}
        >
          <option value="APPROVE">Approve</option>
          <option value="REJECT">Reject</option>
        </select>
      </label>
      <label>
        {required ? "Rejection reason" : "Review reason (optional)"}
        <textarea
          name="reason"
          className="input"
          maxLength={500}
          required={required}
          rows={2}
        />
      </label>
      <Button type="submit" variant="secondary">
        Review decision
      </Button>
      {error && (
        <p role="alert" className="feedback-error">
          Enter a valid plain-text reason of up to 500 characters.
        </p>
      )}
    </form>
  );
}

function DecisionArea({ row, section, query, resourceId, action }) {
  const { branchId } = useBranch();
  const cutoff =
    row && query.serverAt && Number.isFinite(query.observedAt)
      ? query.observedAt + Date.parse(row.validTill) - query.serverAt - 1000
      : 0;
  const { mono } = useClock(cutoff, 0, 30000);
  const expired = cutoff !== 0 && mono >= cutoff;
  const eligible =
    row &&
    !query.isError &&
    !query.isLoading &&
    !expired &&
    (section === transfer
      ? (row.status === sourceStage &&
          row.currentBranch.branchId === branchId) ||
        (row.status === destinationStage &&
          row.destinationBranch.branchId === branchId)
      : row.status === "PENDING");
  return (
    <>
      <ActionPanel
        proposal={row}
        action={action}
        id={resourceId}
        section={section}
        customerId={row?.customerId}
        refresh={query.refresh}
        control={DecisionForm}
        eligible={eligible}
      />
      {expired && !query.isError && (
        <p role="status">The bank’s review deadline has passed.</p>
      )}
    </>
  );
}

export function ReviewDetail({ section, resourceId }) {
  const { branchId } = useBranch();
  const query = useBranchQuery(section, resourceId);
  const row = query.data;
  const action = useManagerActions().find(
    (item) => item.section === section && item.id === resourceId,
  );
  return (
    <div className="manager-flow">
      <Link to={branchPath(branchId, section)}>Back to request list</Link>
      <ReadView query={query}>
        {(data) => (
          <section
            className="manager-card manager-flow"
            aria-label="Request details"
          >
            <h2>{label(data.status)}</h2>
            <DataPairs
              entries={[
                ["Request reference", data.requestId],
                ...reviewContext(data, section),
                ["Submitted (IST)", times(data.createdAt)],
                ["Valid until (IST)", times(data.validTill)],
                ["Submitted reason", data.reason],
                ["Reviewer reference", data.reviewedBy],
                ["Reviewed (IST)", times(data.reviewedAt ?? data.decidedAt)],
                [
                  "Decision reason",
                  data.reviewReason ??
                    data.decisionReason ??
                    data.rejectionReason,
                ],
                ["Source approved (IST)", times(data.sourceApprovedAt)],
                [
                  "Destination approved (IST)",
                  times(data.destinationApprovedAt),
                ],
                ["Scheduled execution (IST)", times(data.scheduledAt)],
                ["Resolved (IST)", times(data.resolvedAt)],
                ["Outcome", data.outcome && label(data.outcome)],
              ]}
            />
            {data.customerId && (
              <Link to={branchPath(branchId, "customers", data.customerId)}>
                Check customer in this branch
              </Link>
            )}
          </section>
        )}
      </ReadView>
      <DecisionArea
        row={row}
        section={section}
        query={query}
        resourceId={resourceId}
        action={action}
      />
    </div>
  );
}
