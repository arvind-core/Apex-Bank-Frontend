import { useState } from "react";
import { Link } from "react-router";
import { Button } from "@/shared/ui/button";
import { formatInr } from "@/shared/format";
import { useClock } from "@/shared/verification/clock";
import { managerSections } from "@/shared/navigation/manager-paths";
import {
  loan,
  cardApplication,
  creditLimit,
  debitLimit,
  funding,
  productStatuses,
  reviewPending,
  control,
} from "@/shared/http/manager-paths";
import { productId, productEligible } from "@/shared/http/manager-products";
import { useBranch, useManagerActions, branchPath } from "./branch-context";
import { useBranchQuery } from "./queries";
import {
  BankTime,
  DataPairs,
  DataTable,
  FilterBar,
  Pager,
  ReadView,
} from "./read-ui";
import { ActionPanel } from "./action";
import { Position } from "./dashboard";
import { label, options, orderChoices } from "./labels";

const money = (value) => (value == null ? undefined : formatInr(value));
const time = (value) => value && <BankTime value={value} />;
const fundingCheck = { status: "PENDING", page: 0, pageSize: 1 };
function filters(section) {
  const finance = section === funding;
  const range = finance
    ? [
        { key: "from", title: "From (IST)", inputType: "date" },
        { key: "to", title: "Through (IST)", inputType: "date" },
      ]
    : ["from", "until"].map((key) => ({
        key,
        title: key === "from" ? "Created from (IST)" : "Created before (IST)",
        inputType: "datetime-local",
        normalize: (value) => value + ":00+05:30",
      }));
  return [
    {
      key: "status",
      title: "Status",
      choices: options(productStatuses[section]),
    },
    ...(!finance ? [{ key: "customerId", title: "Customer reference" }] : []),
    ...(section === loan
      ? [{ key: "loanProductId", title: "Loan product reference" }]
      : []),
    ...(section === debitLimit || section === creditLimit
      ? [{ key: "cardId", title: "Card reference" }]
      : []),
    ...range,
    {
      key: "sort",
      title: "Order",
      initial: "createdAt,desc",
      choices: [
        ...orderChoices("createdAt"),
        ...(!finance
          ? [
              ["validTill,asc", "Earliest deadline"],
              ["validTill,desc", "Latest deadline"],
            ]
          : []),
      ],
    },
  ];
}

function Status({ row }) {
  return <span className="manager-status">{label(row.status)}</span>;
}

function FundingPanel() {
  const { branchId } = useBranch();
  const pending = useBranchQuery(funding, undefined, fundingCheck);
  const position = useBranchQuery("financial-position");
  const action = useManagerActions().find((item) => item.section === funding);
  const active = pending.data?.items[0];
  const locked =
    action?.receipt && active?.requestId === action.receipt.requestId;
  return (
    <>
      <div className="manager-bar">
        <Link to={branchPath(branchId, "financial-movements")}>
          View financial movements
        </Link>
        <Button
          variant="secondary"
          onClick={() => {
            pending.refresh();
            position.refresh();
          }}
        >
          Refresh funding availability
        </Button>
      </div>
      <ReadView query={position}>{(data) => <Position data={data} />}</ReadView>
      <ReadView query={pending}>
        {() =>
          active && !locked ? (
            <p>
              One funding request is pending.{" "}
              <Link to={branchPath(branchId, funding, active.requestId)}>
                View pending request
              </Link>
            </p>
          ) : null
        }
      </ReadView>
      <ActionPanel
        section={funding}
        action={action}
        control={ProductForm}
        proposal={{ available: !!pending.data && !active }}
        eligible={
          !!pending.data && !active && !pending.isError && !pending.isLoading
        }
        refresh={pending.refresh}
      />
    </>
  );
}
export function ProductList({ section }) {
  const { branchId, selected } = useBranch();
  const [params, setParams] = useState({ page: 0 });
  const query = useBranchQuery(section, undefined, params);
  const finance = section === funding;
  const columns = [
    {
      title: finance ? "Request reference" : "Customer",
      render: (row) =>
        finance ? (
          row.requestId
        ) : (
          <>
            {row.applicantName}
            <small>{row.customerId}</small>
          </>
        ),
    },
    ...(section === cardApplication
      ? []
      : [
          {
            title:
              section === loan || finance
                ? "Requested amount"
                : "Requested limit",
            render: (row) => money(row.requestedAmount ?? row.requestedLimit),
          },
        ]),
    ...(finance
      ? [
          {
            title: "Approved amount",
            render: (row) => money(row.approvedAmount) ?? "—",
          },
        ]
      : []),
    { title: "Status", render: (row) => <Status row={row} /> },
    { title: "Submitted (IST)", render: (row) => time(row.createdAt) },
    ...(!finance
      ? [{ title: "Valid until (IST)", render: (row) => time(row.validTill) }]
      : []),
    {
      title: "Details",
      render: (row) => (
        <Link to={branchPath(branchId, section, productId(row))}>
          View {finance ? "request" : "details"}
          <small>{finance ? null : productId(row)}</small>
        </Link>
      ),
    },
  ];
  return (
    <div className="manager-flow">
      <div className="manager-bar">
        <strong>{selected.name}</strong>
        <Button variant="secondary" onClick={query.refresh}>
          Refresh records
        </Button>
      </div>
      {finance && <FundingPanel />}
      <FilterBar
        section={section}
        fields={filters(section)}
        applied={params}
        onApply={(values) => setParams({ ...values, page: 0 })}
      />
      <ReadView query={query}>
        {(data) => (
          <>
            <DataTable
              columns={columns}
              rows={data.content ?? data.items}
              rowKey={productId}
              caption={managerSections[section]}
              empty="No matching requests"
            />
            <Pager
              data={data}
              section={section}
              change={(page) => setParams({ ...params, page })}
            />
          </>
        )}
      </ReadView>
    </div>
  );
}

function Preview({ title, preview }) {
  return (
    <section className="manager-card manager-flow">
      <h2>{title}</h2>
      <DataPairs
        entries={[
          ["Processing fee", money(preview.processingFee)],
          ["Net proceeds", money(preview.netProceeds)],
          ["Regular EMI", money(preview.regularEmi)],
          ["Final EMI", money(preview.finalEmi)],
          ["Total interest", money(preview.totalInterest)],
          [
            "Total instalments payable",
            money(preview.totalInstallmentsPayable),
          ],
        ]}
      />
    </section>
  );
}
function LoanDetails({ row }) {
  const t = row.terms;
  return (
    <>
      <section className="manager-card manager-flow">
        <h2>Application and eligibility</h2>
        <DataPairs
          entries={[
            ["Applicant", row.applicantName],
            ["Age at submission", row.submittedAge],
            ["Submitted Trust Score", row.submittedTrustScore],
            ["Current Trust Score", row.currentTrustScore ?? "Unavailable"],
            ["Requested principal", money(row.requestedAmount)],
            ["Requested tenure", row.requestedTenureMonths + " months"],
            [
              "Disbursement account",
              row.destinationLastFour
                ? "•••• " + row.destinationLastFour
                : row.disbursementAccountId
                  ? "Unavailable in this branch"
                  : "Awaiting selection",
            ],
            [
              "Account status",
              row.destinationStatus && label(row.destinationStatus),
            ],
            ["Mandate verified (IST)", time(row.mandateVerifiedAt)],
          ]}
        />
      </section>
      <section className="manager-card manager-flow">
        <h2>Frozen loan terms</h2>
        <DataPairs
          entries={[
            ["Product reference", row.loanProductId],
            ["Version", row.productVersion],
            [
              "Principal range",
              money(t.minimumAmount) + " – " + money(t.maximumAmount),
            ],
            [
              "Tenure range",
              t.minimumTenureMonths + " – " + t.maximumTenureMonths + " months",
            ],
            ["Annual interest", t.annualInterestRate + "%"],
            ["Processing fee rate", t.processingFeeRate + "%"],
            ["Early closure fee rate", t.earlyClosureFeeRate + "%"],
            ["Overdue fee", money(t.overdueFee)],
            ["Age range", t.minimumAge + " – " + t.maximumAge],
            ["Minimum Trust Score", t.minimumTrustScore],
          ]}
        />
      </section>
      <Preview title="Requested EMI preview" preview={row.requestedPreview} />
      {row.revisedPreview && (
        <Preview
          title={
            row.review.offerId ? "Revised EMI preview" : "Approved EMI preview"
          }
          preview={row.revisedPreview}
        />
      )}
      {row.status === "ACCEPTED_AWAITING_FUNDS" && (
        <p>
          The customer accepted this offer. The bank handles further processing.
        </p>
      )}
      {row.replacementRequired && (
        <p>The customer must verify a replacement destination.</p>
      )}
    </>
  );
}
function Details({ row, section }) {
  const finance = section === funding;
  const reviewed = row.reviewedAt ?? row.decidedAt ?? row.review?.reviewedAt;
  return (
    <>
      <section className="manager-card manager-flow">
        <h2>Request details</h2>
        <DataPairs
          entries={[
            ["Reference", productId(row)],
            ["Status", <Status row={row} />],
            ["Submitted (IST)", time(row.createdAt)],
            ["Valid until (IST)", time(row.validTill)],
            ["Customer reference", row.customerId],
            ["Branch reference", row.branchId ?? row.reviewBranchId],
            ["Submitted branch", row.submittedBranchId],
            ["Reviewed branch", row.reviewedBranchId],
            ["Card reference", row.cardId],
            ["Account reference", row.accountId],
            [
              "Submitted Trust Score",
              section === cardApplication ? row.submittedTrustScore : null,
            ],
            ["Limit type", row.limitType && label(row.limitType)],
            ["Previous limit", money(row.previousLimit)],
            ["Requested limit", money(row.requestedLimit)],
            ["Request reason", row.requestReason ?? row.reason],
            [
              "Requested amount",
              (finance && money(row.requestedAmount)) || undefined,
            ],
            ["Funding policy version", row.requestPolicyVersion],
          ]}
        />
      </section>
      {section === loan && <LoanDetails row={row} />}
      {reviewed && (
        <section className="manager-card manager-flow">
          <h2>Decision history</h2>
          <DataPairs
            entries={[
              ["Decision", label(row.review?.decision ?? row.status)],
              ["Reviewed (IST)", time(reviewed)],
              ["Reviewer", row.reviewingManagerId ?? row.reviewedBy],
              [
                "Review reason",
                row.review?.reason ?? row.reviewReason ?? row.decisionReason,
              ],
              [
                "Approved amount",
                money(row.approvedAmount ?? row.review?.approvedAmount),
              ],
              ["Approved limit", money(row.approvedLimit)],
              ["Offer reference", row.review?.offerId],
              ["Customer response (IST)", time(row.review?.offerRespondedAt)],
              ["Loan reference", row.loanId],
              ["Decision policy version", row.decisionPolicyVersion],
              ["Transaction reference", row.transactionReference],
            ]}
          />
        </section>
      )}
    </>
  );
}

function ProductForm({ row, section, review }) {
  const finance = section === funding;
  const lending = section === loan;
  const limit = section === creditLimit || section === debitLimit;
  const [decision, setDecision] = useState("REJECT");
  const [error, setError] = useState("");
  const revised = decision === "APPROVE_WITH_DIFFERENT_AMOUNT";
  const amountField = finance
    ? "requestedAmount"
    : revised
      ? "approvedAmount"
      : limit && decision === "APPROVE"
        ? "approvedLimit"
        : null;
  const amountTitle = finance
    ? "Requested amount"
    : revised
      ? "Revised principal"
      : "Approved limit";
  const approvalAllowed =
    !lending || productEligible(section, row, { decision: "APPROVE" });
  function submit(event) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const reason = values.get("reason");
    const amount = values.get("amount")?.trim();
    const body = {
      ...(!finance && { decision }),
      ...(amountField && { [amountField]: amount }),
      ...(reason.trim() && { reason: reason.trim() }),
    };
    if (
      control.test(reason) ||
      (reason && !reason.trim()) ||
      (lending && decision === "REJECT" && !body.reason)
    ) {
      setError("Enter a plain-text reason within the character limit.");
      return;
    }
    if (!productEligible(section, row, body)) {
      setError(
        finance
          ? "Enter a positive INR amount with up to two decimal places."
          : revised
            ? "Enter a different amount within the frozen loan terms, with up to two decimal places."
            : limit
              ? "Enter an amount above the previous limit and up to the requested limit, with up to two decimal places."
              : "Check the current request and eligibility.",
      );
      return;
    }
    setError("");
    const description = finance
      ? "Admin decides the amount. Submitting this request has no financial effect."
      : decision === "REJECT"
        ? "The bank will close this request as rejected."
        : revised
          ? "The customer must accept this offer. Issuing it neither reserves nor transfers funds."
          : lending
            ? "Approval disburses the requested principal immediately if the bank’s checks succeed."
            : limit
              ? "The bank will recheck current eligibility and apply the approved limit."
              : "The bank will recheck eligibility and issue the card on approval.";
    review(
      {
        operation: finance ? "create" : "decision",
        body,
        title: finance ? "Confirm funding request" : "Confirm decision",
        description,
        summary: [
          ["Request", productId(row)],
          ["Customer", row.customerId],
          ["Decision", !finance ? label(decision) : undefined],
          [
            "Requested principal",
            lending ? money(row.requestedAmount) : undefined,
          ],
          [
            "Destination",
            lending && row.destinationLastFour
              ? "•••• " + row.destinationLastFour
              : undefined,
          ],
          ["Previous limit", money(row.previousLimit)],
          ["Requested limit", money(row.requestedLimit)],
          [amountTitle, money(amount)],
        ],
      },
      event.nativeEvent.submitter,
    );
  }
  return (
    <form className="manager-card manager-flow" onSubmit={submit}>
      <h2>{finance ? "Request branch funding" : "Review request"}</h2>
      {!finance && (
        <label className="manager-field">
          Decision
          <select
            className="input"
            value={decision}
            onChange={(e) => {
              setDecision(e.target.value);
              setError("");
            }}
          >
            <option value="REJECT">Reject</option>
            <option value="APPROVE" disabled={!approvalAllowed}>
              Approve
            </option>
            {lending && (
              <option
                value="APPROVE_WITH_DIFFERENT_AMOUNT"
                disabled={!approvalAllowed}
              >
                Approve with a different amount
              </option>
            )}
          </select>
        </label>
      )}
      {!approvalAllowed && (
        <p>
          Approval requires a verified active destination and a qualifying
          current Trust Score. Rejection remains available.
        </p>
      )}
      {amountField && (
        <label className="manager-field">
          {amountTitle} (INR)
          <input
            key={amountField}
            className="input"
            name="amount"
            inputMode="decimal"
            maxLength={20}
            required
          />
        </label>
      )}
      <label className="manager-field">
        Reason {lending && decision === "REJECT" ? "(required)" : "(optional)"}
        <textarea
          className="input"
          name="reason"
          rows={3}
          maxLength={lending ? 300 : 500}
        />
      </label>
      {!finance && (
        <p className="muted">
          Use a customer-safe reason and omit sensitive information.
        </p>
      )}
      {error && (
        <p role="alert" className="feedback-error">
          {error}
        </p>
      )}
      <div>
        <Button type="submit">
          {finance ? "Review funding request" : "Review decision"}
        </Button>
      </div>
    </form>
  );
}

export function ProductDetail({ section, resourceId }) {
  const { branchId, selected } = useBranch();
  const query = useBranchQuery(section, resourceId);
  const row = query.data;
  const action = useManagerActions().find(
    (item) => item.section === section && item.id === resourceId,
  );
  const deadline =
    row?.validTill && query.serverAt
      ? query.observedAt + Date.parse(row.validTill) - query.serverAt - 1000
      : 0;
  const { mono } = useClock(deadline, 0, 30000);
  const expired = deadline !== 0 && mono >= deadline;
  const open = row?.status === reviewPending(section);
  return (
    <div className="manager-flow">
      <div className="manager-bar">
        <Link to={branchPath(branchId, section)}>
          Back to {managerSections[section].toLowerCase()}
        </Link>
        <strong>{selected.name}</strong>
        <Button variant="secondary" onClick={query.refresh}>
          Refresh request
        </Button>
      </div>
      <ReadView query={query}>
        {(data) => <Details row={data} section={section} />}
      </ReadView>
      {section === funding ? (
        <Link to={branchPath(branchId, "financial-movements")}>
          View financial movements
        </Link>
      ) : (
        <>
          {open && expired && (
            <p role="status">
              The bank’s review deadline has passed. Refresh the request for its
              current status.
            </p>
          )}
          <ActionPanel
            section={section}
            proposal={row}
            id={resourceId}
            action={action}
            customerId={row?.customerId}
            eligible={open && !expired && !query.isError && !query.isLoading}
            control={ProductForm}
            refresh={query.refresh}
          />
        </>
      )}
    </div>
  );
}
