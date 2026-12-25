import { ArrowRight, Eye, EyeOff, Landmark, Wallet } from "lucide-react";
import { Fragment } from "react";
import { Link } from "react-router";
import { formatInr } from "@/shared/format";
import { accountPath } from "@/shared/navigation/customer-paths";
import { Button } from "@/shared/ui/button";
import { StatusBadge } from "@/shared/ui/feedback";
import { accountLabel } from "./labels";
import { useCustomer } from "./workspace-context";

export function Money({ value }) {
  const { revealed } = useCustomer();
  if (value === null) return <span>Balance unavailable</span>;
  if (revealed) {
    const groups = formatInr(value).match(/[^,]+,?/g);
    return (
      <span className="customer-money">
        {groups.map((group, index) => (
          <Fragment key={index}>
            {index > 0 && <wbr />}
            <span className="money-group">{group}</span>
          </Fragment>
        ))}
      </span>
    );
  }
  return (
    <span className="customer-money">
      <span className="sr-only">Amount hidden</span>
      <span aria-hidden="true">{formatInr("masked")}</span>
    </span>
  );
}

export function Visibility() {
  const { revealed, toggleVisibility } = useCustomer();
  const Icon = revealed ? EyeOff : Eye;
  return (
    <>
      <Button variant="secondary" onClick={toggleVisibility}>
        <Icon size={18} aria-hidden="true" />
        {revealed ? "Hide balances" : "Show balances"}
      </Button>
      <span role="status" className="sr-only">
        {revealed ? "Amounts are visible" : "Amounts are hidden"}
      </span>
    </>
  );
}

export function Mask({ value }) {
  const tail = value.slice(-4);
  return (
    <span className="number-mask">
      <span className="sr-only">Ending in {tail}</span>
      <span aria-hidden="true">•••• {tail}</span>
    </span>
  );
}

export function AccountBalance({ account, snapshot }) {
  return (
    <div className="account-balance">
      <span className="muted">
        {snapshot ? "Available balance" : "Stored balance"}
      </span>
      <strong>
        <Money value={account.balance} />
      </strong>
      {!snapshot && account.status !== "ACTIVE" && (
        <span className="muted">Unavailable for spending</span>
      )}
    </div>
  );
}

export function AccountCard({ account, snapshot }) {
  const label = accountLabel(account.accountType);
  const Icon = account.accountType === "SAVINGS" ? Wallet : Landmark;
  return (
    <Link
      to={accountPath(account.accountId)}
      className="account-card"
      aria-label={`View ${label.toLowerCase()} ending in ${account.maskedAccountNumber.slice(-4)}`}
    >
      <div className="account-card-top">
        <span className="customer-icon">
          <Icon size={19} aria-hidden="true" />
        </span>
        <StatusBadge status={account.status} />
      </div>
      <h3>{label}</h3>
      <Mask value={account.maskedAccountNumber} />
      {account.branch && <p className="muted">{account.branch.name}</p>}
      {account.primary && (
        <p className="account-primary">Primary for default phone UPI</p>
      )}
      <AccountBalance account={account} snapshot={snapshot} />
      <span className="account-link">
        View account <ArrowRight size={16} aria-hidden="true" />
      </span>
    </Link>
  );
}
