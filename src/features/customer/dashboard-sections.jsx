import { pendingStages, transferLabels } from "./branch-transfer-contract";
import { readable } from "./labels";
import { useRef, useState } from "react";
import { ChevronLeft, ChevronRight, ShieldCheck, Wallet } from "lucide-react";
import { Link } from "react-router";
import { formatBankDate } from "@/shared/format";
import {
  accountsPath,
  cardsPath,
  loanApplicationPath,
  issuedLoanPath,
  loanPortfolioPath,
  debitCardPath,
  historyPath,
  statementsPath,
  transactionPath,
  upiPagePath,
  payPath,
  moneyRequestsPath,
  scheduledPaymentsPath,
} from "@/shared/navigation/customer-paths";
import { Button } from "@/shared/ui/button";
import { AccountCard, Mask, Money } from "./account-presentation";
import { OpeningEntry } from "./opening-entry";
import { useCustomer } from "./workspace-context";

const indiaDate = new Intl.DateTimeFormat("en-CA", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  timeZone: "Asia/Kolkata",
});

export function DashboardAccounts({ accounts }) {
  const strip = useRef(null);
  const [atEnd, setAtEnd] = useState(false);
  function move(direction) {
    const scroll = strip.current;
    const left =
      direction === "next" ? scroll.scrollWidth - scroll.clientWidth : 0;
    scroll.scrollTo({ left });
  }
  return (
    <section aria-labelledby="dashboard-accounts">
      <div className="customer-section-heading">
        <h2 id="dashboard-accounts">Your accounts</h2>
        {accounts.length > 0 && (
          <Link className="customer-link" to={accountsPath}>
            View all accounts
          </Link>
        )}
      </div>
      {accounts.length ? (
        <>
          <div
            className="account-grid dashboard-strip"
            data-multiple={accounts.length > 1}
            ref={strip}
            onScroll={({
              currentTarget: { scrollLeft, scrollWidth, clientWidth },
            }) => setAtEnd(scrollLeft >= (scrollWidth - clientWidth) / 2)}
          >
            {accounts.map((account) => (
              <AccountCard key={account.accountId} account={account} snapshot />
            ))}
          </div>
          {accounts.length > 1 && (
            <div className="strip-controls">
              <Button
                variant="secondary"
                aria-label="Previous account"
                aria-disabled={!atEnd}
                className="icon-button"
                onClick={() => {
                  if (atEnd) move("previous");
                }}
              >
                <ChevronLeft aria-hidden="true" />
              </Button>
              <Button
                variant="secondary"
                aria-label="Next account"
                aria-disabled={atEnd}
                className="icon-button"
                onClick={() => {
                  if (!atEnd) move("next");
                }}
              >
                <ChevronRight aria-hidden="true" />
              </Button>
            </div>
          )}
        </>
      ) : (
        <div className="customer-panel">
          <p>No accounts to show here</p>
          <div className="customer-actions">
            <OpeningEntry />
            <Link className="customer-link" to={accountsPath}>
              View accounts
            </Link>
          </div>
        </div>
      )}
    </section>
  );
}

export function Shortcuts({ upi }) {
  const { securityPath } = useCustomer();
  const availability =
    upi.defaultAccountId === null
      ? "No default phone UPI mapping"
      : upi.defaultAvailable
        ? "Default phone UPI available"
        : "Default phone UPI mapped but unavailable";
  return (
    <div className="customer-columns">
      <section className="customer-panel">
        <h2>Shortcuts</h2>
        <div className="customer-actions">
          <Button asChild variant="secondary">
            <Link to={accountsPath}>
              <Wallet size={17} aria-hidden="true" />
              Accounts
            </Link>
          </Button>
          <Button asChild variant="secondary">
            <Link to={payPath}>Pay &amp; transfer</Link>
          </Button>
          <Button asChild variant="secondary">
            <Link to={moneyRequestsPath}>Money requests</Link>
          </Button>
          <Button asChild variant="secondary">
            <Link to={scheduledPaymentsPath}>Scheduled payments</Link>
          </Button>
          <Button asChild variant="secondary">
            <Link to={statementsPath}>Statements</Link>
          </Button>
          <Button asChild variant="secondary">
            <Link to={cardsPath}>Cards</Link>
          </Button>
          <Button asChild variant="secondary">
            <Link to={securityPath}>
              <ShieldCheck size={17} aria-hidden="true" />
              Security
            </Link>
          </Button>
        </div>
      </section>
      <section className="customer-panel">
        <h2>UPI</h2>
        <p>{availability}</p>
        <p className="muted">
          {upi.availableCustomCount} available custom UPI{" "}
          {upi.availableCustomCount === 1 ? "ID" : "IDs"}
        </p>
        <Button asChild variant="secondary">
          <Link to={upiPagePath}>Manage UPI</Link>
        </Button>
      </section>
    </div>
  );
}

function DueLine({ due, businessDate }) {
  const label = due.overdue
    ? "Overdue"
    : due.dueDate === businessDate
      ? "Due today"
      : "Due";
  return (
    <div className="customer-line">
      <span>
        <span className={due.overdue ? "customer-overdue" : undefined}>
          {label}
        </span>{" "}
        · {formatBankDate(due.dueDate)}
      </span>
      <strong>
        <Money value={due.amount} />
      </strong>
    </div>
  );
}

function AmountsDue({ due, qualifier }) {
  return (
    <dl className="customer-facts">
      <dt>Overdue {qualifier}</dt>
      <dd>
        <Money value={due.overdueAmount} />
      </dd>
      <dt>Non-overdue {qualifier}</dt>
      <dd>
        <Money value={due.nonOverdueAmount} />
      </dd>
    </dl>
  );
}

export function RequestsAndDues({ snapshot }) {
  const { pendingRequests, nearestDues, dueTotals, asOf } = snapshot;
  const businessDate = indiaDate.format(new Date(asOf));
  return (
    <div className="customer-columns">
      <section className="customer-panel">
        <h2>Pending requests</h2>
        <p className="muted">
          {pendingRequests.totalElements} pending{" "}
          {pendingRequests.totalElements === 1 ? "request" : "requests"}
        </p>
        {pendingRequests.items.length > 0 && (
          <ul className="customer-rows">
            {pendingRequests.items.map((item, index) => (
              <li key={item.requestType + (item.requestId ?? index)}>
                {item.requestType === "MONEY_REQUEST" ||
                item.requestType === "SCHEDULED_PAYMENT" ? (
                  <Link
                    className="text-link"
                    to={
                      item.requestType === "MONEY_REQUEST"
                        ? moneyRequestsPath
                        : scheduledPaymentsPath
                    }
                  >
                    {item.summary}
                  </Link>
                ) : item.requestType === "LOAN_APPLICATION" &&
                  loanApplicationPath(item.loanApplicationId) ? (
                  <Link
                    className="text-link"
                    to={loanApplicationPath(item.loanApplicationId)}
                  >
                    {item.summary}
                  </Link>
                ) : item.requestType === "DEBIT_CARD_LIMIT" &&
                  debitCardPath(item.cardId) ? (
                  <Link className="text-link" to={debitCardPath(item.cardId)}>
                    {item.summary}
                  </Link>
                ) : (
                  <strong>{item.summary}</strong>
                )}
                <p>
                  {item.requestType === "BRANCH_TRANSFER"
                    ? (transferLabels[item.status] ?? readable(item.status))
                    : readable(item.status)}
                  {item.direction && ` · ${readable(item.direction)}`}
                </p>
                {item.maskedHint && <Mask value={item.maskedHint} />}
                {item.validTill &&
                  (item.requestType !== "BRANCH_TRANSFER" ||
                    pendingStages.includes(item.status)) && (
                    <p className="muted">
                      Valid until{" "}
                      {formatBankDate(item.validTill, {
                        seconds: item.requestType === "BRANCH_TRANSFER",
                      })}{" "}
                      IST
                    </p>
                  )}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="customer-panel">
        <h2>Nearest dues</h2>
        {nearestDues.length ? (
          <ul className="customer-rows">
            {nearestDues.map((due) => (
              <li key={due.product + due.obligationId}>
                <strong>
                  {due.product === "LOAN" ? (
                    <Link
                      className="text-link"
                      to={due.loanEmiPath ?? loanPortfolioPath}
                    >
                      Loan instalment
                    </Link>
                  ) : (
                    "Credit card bill"
                  )}
                </strong>
                <DueLine due={due} businessDate={businessDate} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">No unpaid dues to show.</p>
        )}
        <div className="customer-due-totals">
          <h3>Credit card totals</h3>
          <AmountsDue due={dueTotals.creditCards} qualifier="billed" />
          <h3>Loan instalment totals</h3>
          <AmountsDue due={dueTotals.loans} qualifier="instalments" />
        </div>
      </section>
    </div>
  );
}

export function RecentActivity({ items }) {
  return (
    <section className="customer-panel">
      <div className="customer-section-heading">
        <h2>Recent activity</h2>
        <Link className="customer-link" to={historyPath}>
          View all
        </Link>
      </div>
      {items.length ? (
        <ul className="customer-rows">
          {items.map((item) => (
            <li key={item.transactionReference}>
              <Link
                to={transactionPath(item.transactionReference)}
                className="customer-line history-link"
              >
                <div>
                  <strong>{readable(item.transactionType)}</strong>
                  <p className="muted">
                    {readable(item.status)} ·{" "}
                    {formatBankDate(item.transactionAt)} IST
                  </p>
                </div>
                <strong>
                  <Money value={item.amount} />
                </strong>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">No recent activity.</p>
      )}
    </section>
  );
}

export function CreditAndLoans({ snapshot }) {
  const { creditCards, activeLoans, asOf } = snapshot;
  const businessDate = indiaDate.format(new Date(asOf));
  if (!creditCards.length && !activeLoans.length) return null;
  return (
    <div className="customer-columns">
      {creditCards.length > 0 && (
        <section className="customer-panel">
          <h2>Credit cards</h2>
          <ul className="customer-rows">
            {creditCards.map((card) => (
              <li key={card.cardId}>
                <h3>
                  Credit card <Mask value={card.maskedCardNumber} />
                </h3>
                <p className="muted">{readable(card.status)}</p>
                <dl className="customer-facts">
                  <dt>Outstanding amount</dt>
                  <dd>
                    <Money value={card.outstandingAmount} />
                  </dd>
                  <dt>Credit balance</dt>
                  <dd>
                    <Money value={card.creditBalance} />
                  </dd>
                </dl>
                <AmountsDue due={card.due} qualifier="billed" />
                {card.nextUnpaidBill ? (
                  <>
                    <strong>Next unpaid bill</strong>
                    <DueLine
                      due={card.nextUnpaidBill}
                      businessDate={businessDate}
                    />
                  </>
                ) : (
                  <p className="muted">No unpaid bill</p>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {activeLoans.length > 0 && (
        <section className="customer-panel">
          <h2>Active loans</h2>
          <ul className="customer-rows">
            {activeLoans.map((loan) => (
              <li key={loan.loanId}>
                <h3>
                  <Link className="text-link" to={issuedLoanPath(loan.loanId)}>
                    View loan
                  </Link>
                </h3>
                <dl className="customer-facts">
                  <dt>Outstanding principal</dt>
                  <dd>
                    <Money value={loan.outstandingPrincipal} />
                  </dd>
                </dl>
                <AmountsDue due={loan.due} qualifier="instalments" />
                {loan.nextInstallment ? (
                  <>
                    <strong>Next instalment</strong>
                    <DueLine
                      due={loan.nextInstallment}
                      businessDate={businessDate}
                    />
                  </>
                ) : (
                  <p className="muted">No upcoming instalment</p>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
