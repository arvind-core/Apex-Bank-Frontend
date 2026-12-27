import { AlertCircle, CheckCircle2, Inbox, X } from "lucide-react";
import { Button } from "./button";

const statuses = {
  APPLICATION: ["Awaiting review", "muted"],
  APPROVED: ["Approved", "positive"],
  REJECTED: ["Rejected", "warning"],
  INVALIDATED: ["Invalidated", "muted"],
  OPEN: ["Open", "muted"],
  BILLED: ["Billed", "muted"],
  PARTIAL: ["Partially paid", "warning"],
  PAID: ["Paid", "positive"],
  OVERDUE: ["Overdue", "warning"],
  REQUESTED: ["Requested", "muted"],
  PROCESSING: ["Processing", "warning"],
  READY: ["Ready", "positive"],
  COOLING: ["Cooling", "warning"],
  USABLE: ["Usable", "positive"],
  SUCCESS: ["Success", "positive"],
  FAILED: ["Failed", "warning"],
  ACTIVE: ["Active", "positive"],
  ISSUED: ["Issued", "muted"],
  BLOCKED: ["Blocked", "warning"],
  REPLACED: ["Replaced", "muted"],
  EXPIRED: ["Expired", "muted"],
  PERMANENTLY_UNUSABLE: ["Permanently unusable", "warning"],
  PENDING: ["Pending", "muted"],
  SUSPENDED: ["Suspended", "warning"],
  CLOSED: ["Closed", "muted"],
  CLOSURE_COOLING: ["Closure in progress", "warning"],
};

export function StatusBadge({ status }) {
  const [label, tone] = Object.hasOwn(statuses, status)
    ? statuses[status]
    : ["Unknown status", "muted"];
  return <span className={`status-badge ${tone}`}>{label}</span>;
}

export function Skeleton({ label = "Loading" }) {
  return (
    <div className="skeleton" role="status">
      <span>{label}</span>
      <i aria-hidden="true" />
    </div>
  );
}

export function StatePanel({
  heading,
  children,
  action,
  error = false,
  level = 2,
}) {
  const Icon = error ? AlertCircle : Inbox;
  const Heading = level === 1 ? "h1" : "h2";
  return (
    <section className="state-panel">
      <Icon aria-hidden="true" />
      <Heading>{heading}</Heading>
      <div className="muted state-copy">{children}</div>
      {action}
    </section>
  );
}

export function Toast({ message, onDismiss }) {
  return (
    <div className="toast">
      <div role="status">
        <CheckCircle2 aria-hidden="true" />
        {message}
      </div>
      <Button
        variant="ghost"
        className="icon-button"
        aria-label="Dismiss message"
        onClick={onDismiss}
      >
        <X />
      </Button>
    </div>
  );
}
