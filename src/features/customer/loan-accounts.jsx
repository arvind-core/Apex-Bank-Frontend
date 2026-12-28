import {
  useEffect,
  useState,
  useRef,
  useLayoutEffect,
  useCallback,
} from "react";
import { useStore } from "react-redux";
import { Link } from "react-router";
import { skipToken } from "@reduxjs/toolkit/query";
import { accountOpeningPath } from "@/shared/navigation/customer-paths";
import { Button } from "@/shared/ui/button";
import { Field } from "@/shared/ui/form";
import { Skeleton } from "@/shared/ui/feedback";
import { useCustomer } from "./workspace-context";
import { upiAccountLabel } from "./labels";
import { useCustomerAccountDetailsQuery } from "./queries";
import { useLoanAccountsInfiniteQuery, readLoanAccount } from "./loan-queries";
import { activeAccount } from "./card-actions";
import { ReadButton } from "./read-state";

const branchLabel = (branch) => branch.name + " · " + branch.branchCode;
const options = { refetchOnMountOrArgChange: true };
function Candidate({ item, report }) {
  const { userId } = useCustomer();
  const needsDetail = !item.branch.branchId || item.status === "SUSPENDED";
  const query = useCustomerAccountDetailsQuery(
    needsDetail ? { userId, accountId: item.accountId } : skipToken,
    options,
  );
  const account = needsDetail ? query.currentData : item;
  const failed =
    needsDetail &&
    (query.error ||
      account?.discarded ||
      (account && !account.branch?.branchId));
  const ready = needsDetail ? query.isSuccess && !query.isFetching : true;
  useEffect(() => {
    report(
      item.accountId,
      ready && !failed && activeAccount(account) ? account : null,
      !!failed,
      !ready && !failed,
    );
    return () => report(item.accountId, null, false, false);
  }, [account, item.accountId, report, ready, failed]);
  return null;
}
function AccountSelection({ application, operation, review, blocked }) {
  const { userId } = useCustomer();
  const store = useStore();
  const query = useLoanAccountsInfiniteQuery({ userId }, options);
  const [candidates, setCandidates] = useState(new Map());
  const [branch, setBranch] = useState(application?.branchId ?? "");
  const [choice, setChoice] = useState("");
  const [consent, setConsent] = useState(false);
  const [selection, setSelection] = useState(null);
  const [error, setError] = useState("");
  const controller = useRef(null);
  useLayoutEffect(() => () => controller.current?.abort(), []);
  const report = useCallback((id, account, failed, pending) => {
    setCandidates((prev) => {
      const next = new Map(prev);
      next.set(id, { account, failed, pending });
      return next;
    });
  }, []);
  const rows = query.currentData?.pages.flatMap((p) => p.items) ?? [];
  const unique = [
    ...new Map(
      rows
        .filter((a) => ["ACTIVE", "SUSPENDED"].includes(a.status))
        .map((item) => [item.accountId, item]),
    ).values(),
  ];
  const choices = unique.map((item) => candidates.get(item.accountId));
  const eligible = choices.flatMap((c) => (c?.account ? [c.account] : []));
  const branches = new Map(eligible.map((a) => [a.branch.branchId, a.branch]));
  const accounts = eligible.filter(
    (a) =>
      a.branch.branchId === branch &&
      a.accountId !== application?.disbursementAccountId,
  );
  const incomplete = choices.some((c) => !c || c.pending);
  const failed = query.error || choices.some((c) => c?.failed);
  const applying = operation === "apply";
  const deferred = choice === "later";
  const chosen = deferred
    ? accounts[0]
    : accounts.find((a) => a.accountId === choice);
  const active =
    selection &&
    chosen?.accountId === selection.accountId &&
    selection.branch.branchId === branch;
  function clear() {
    controller.current?.abort();
    controller.current = null;
    setSelection(null);
    setConsent(false);
    setError("");
  }
  async function select(id) {
    clear();
    setChoice(id);
    if (!id) return;
    const candidate =
      id === "later" ? accounts[0] : accounts.find((a) => a.accountId === id);
    if (!candidate) return;
    const task = new AbortController();
    controller.current = task;
    const latest = await readLoanAccount(
      store,
      userId,
      candidate.accountId,
      task.signal,
      id !== "later",
    );
    if (task.signal.aborted) return;
    if (
      latest?.branch.branchId === branch &&
      latest.branch.ifsc === candidate.branch.ifsc &&
      latest.maskedAccountNumber === candidate.maskedAccountNumber
    )
      setSelection(latest);
    else
      setError(
        id === "later"
          ? "Refresh account choices to check this branch."
          : "Choose another eligible account. Check its branch, active status and any pending closure.",
      );
  }
  return (
    <div className="customer-form loan-picker">
      {unique.map((item) => (
        <Candidate key={item.accountId} item={item} report={report} />
      ))}
      {(query.isFetching || incomplete) && (
        <Skeleton label="Checking owned accounts…" />
      )}
      {failed && (
        <p role="alert">
          Some account choices are unavailable. Refresh to check again.
        </p>
      )}
      {!query.isFetching &&
        !failed &&
        !incomplete &&
        !query.hasNextPage &&
        !eligible.length && (
          <p>
            No active accounts available.{" "}
            <Link className="text-link" to={accountOpeningPath}>
              Open an account
            </Link>
          </p>
        )}
      {applying && (
        <Field
          label="Review branch"
          help="The bank checks branch availability and eligibility."
        >
          <select
            className="input"
            value={branch}
            onChange={(e) => {
              clear();
              setBranch(e.target.value);
              setChoice("");
            }}
          >
            <option value="">Choose a branch</option>
            {[...branches].map(([id, b]) => (
              <option key={id} value={id}>
                {branchLabel(b)}
              </option>
            ))}
          </select>
        </Field>
      )}
      {branch && (
        <Field label="Disbursement account">
          <select
            className="input"
            value={choice}
            onChange={(e) => select(e.target.value)}
          >
            <option value="">Choose a disbursement account</option>
            {applying && accounts.length > 0 && (
              <option value="later">Choose later</option>
            )}
            {accounts.map((a) => (
              <option key={a.accountId} value={a.accountId}>
                {upiAccountLabel(a)}
              </option>
            ))}
          </select>
        </Field>
      )}
      {branch &&
        !accounts.length &&
        !incomplete &&
        !query.isFetching &&
        !failed &&
        !query.hasNextPage && (
          <p>No other active account found in this branch.</p>
        )}
      {deferred && (
        <p>Verify a disbursement account before the bank can release funds.</p>
      )}
      {choice && !active && !error && <p role="status">Checking selection…</p>}
      {error && (
        <p className="feedback-error" role="alert">
          {error}
        </p>
      )}
      {active && !deferred && (
        <Consent
          consent={consent}
          setConsent={setConsent}
          account={selection}
        />
      )}
      <div className="customer-actions">
        {query.hasNextPage && (
          <ReadButton
            onClick={() => query.fetchNextPage()}
            busy={query.isFetching}
            retryAt={query.error?.retryAt}
          >
            Load more accounts
          </ReadButton>
        )}
        <ReadButton
          onClick={() => {
            clear();
            setChoice("");
            query.refetch();
          }}
          busy={query.isFetching}
          retryAt={query.error?.retryAt}
        >
          Refresh accounts
        </ReadButton>
        <Button
          disabled={
            blocked || !active || query.isFetching || (!deferred && !consent)
          }
          onClick={(e) => review(e, selection, consent)}
        >
          {applying ? "Review application" : "Review account change"}
        </Button>
      </div>
    </div>
  );
}
function Consent({ consent, setConsent, account }) {
  return (
    <>
      <p>
        {upiAccountLabel(account)} · {account.branch.branchCode}
      </p>
      <label className="card-check">
        <input
          type="checkbox"
          checked={consent}
          onChange={(e) => setConsent(e.target.checked)}
        />
        I agree to automatic EMI debits from this account.
      </label>
    </>
  );
}
function Acceptance({ application, review, blocked }) {
  const { userId } = useCustomer();
  const store = useStore();
  const [consent, setConsent] = useState(false);
  const [result, setResult] = useState(null);
  const [checking, setChecking] = useState(false);
  const task = useRef(null);
  useLayoutEffect(() => () => task.current?.abort(), []);
  async function check() {
    if (checking) return;
    task.current?.abort();
    const controller = new AbortController();
    task.current = controller;
    setChecking(true);
    setConsent(false);
    const account = await readLoanAccount(
      store,
      userId,
      application.disbursementAccountId,
      controller.signal,
      true,
    );
    if (controller.signal.aborted) return;
    setResult(
      account?.branch.branchId === application.branchId ? account : false,
    );
    setChecking(false);
  }
  return (
    <div className="customer-form">
      {result === false && (
        <p role="alert">
          Check the current account or choose a different eligible account.
        </p>
      )}
      {result && (
        <Consent account={result} consent={consent} setConsent={setConsent} />
      )}
      <div className="customer-actions">
        <Button
          variant="secondary"
          disabled={checking || blocked}
          onClick={check}
        >
          {checking ? "Checking account…" : "Check account for acceptance"}
        </Button>
        {result && (
          <Button
            disabled={!consent || checking || blocked}
            onClick={(e) => review(e, result, true)}
          >
            Review acceptance
          </Button>
        )}
      </div>
    </div>
  );
}
export function LoanAccounts(props) {
  return props.operation === "accept" ? (
    <Acceptance {...props} />
  ) : (
    <AccountSelection {...props} />
  );
}
