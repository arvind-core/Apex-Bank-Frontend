import { useEffect, useState, useRef } from "react";
import { Link } from "react-router";
import { beneficiariesPath } from "@/shared/navigation/customer-paths";
import { formatBankDate } from "@/shared/format";
import { Button } from "@/shared/ui/button";
import { StatusBadge } from "@/shared/ui/feedback";
import { useCustomer } from "./workspace-context";
import { useCustomerBeneficiariesQuery } from "./beneficiary-queries";
import { ReadFailure, Refresh } from "./read-state";
import { Mask } from "./account-presentation";
import { useClosureClock } from "./closure-clock";
import { beforeEnd } from "./upi-operation";
import { deadline } from "./payment-contract";

export function BeneficiaryList({ choose, open, disabled, checked }) {
  const { userId } = useCustomer();
  const [page, setPage] = useState(0);
  const query = useCustomerBeneficiariesQuery(
    { userId, page },
    { refetchOnMountOrArgChange: true },
  );
  const data =
    query.currentData?.items && !query.error ? query.currentData : null;
  const fresh = query.isSuccess && !query.isFetching && !query.error;
  const observed = useRef(new Set());
  const deadlines =
    data?.items
      .filter((item) => item.status === "COOLING")
      .map((item) => {
        const clock = data.lifecycleClock;
        return {
          id: item.beneficiaryId,
          ...deadline(
            item.usableAt,
            clock,
            new Date(clock.server).toUTCString(),
          ),
        };
      }) ?? [];
  const now = useClosureClock(deadlines);
  const due = deadlines.filter((end) => !beforeEnd(end, now));
  const dueKey = due.map((end) => end.id + end.expiry).join(",");
  useEffect(() => {
    if (!fresh || !dueKey || disabled) return;
    const ids = dueKey.split(",").filter((id) => !observed.current.has(id));
    if (!ids.length) return;
    ids.forEach((id) => observed.current.add(id));
    void query.refetch();
  }, [dueKey, fresh, query, disabled]);
  if (fresh && page && !data?.items.length) setPage(0);
  return (
    <div className="payment-form" aria-busy={query.isFetching}>
      <div className="customer-line">
        <h2>{choose ? "Saved beneficiaries" : "Your beneficiaries"}</h2>
        <Refresh
          query={{
            ...query,
            isFetching: query.isFetching || (disabled && !checked),
          }}
          label="Refresh beneficiaries"
        />
      </div>
      {query.isFetching && <p role="status">Checking beneficiaries…</p>}
      {query.error && (
        <ReadFailure
          busy={query.isFetching}
          error={query.error}
          retry={query.refetch}
        />
      )}
      {data && !query.error && (
        <>
          <p className="muted">
            {data.totalElements}{" "}
            {data.totalElements === 1 ? "beneficiary" : "beneficiaries"}
          </p>
          {!data.items.length && (
            <p>
              No saved beneficiaries yet.{" "}
              {choose && (
                <Link className="text-link" to={beneficiariesPath}>
                  Manage beneficiaries
                </Link>
              )}
            </p>
          )}
          <ul className="upi-rows">
            {data.items.map((item) => {
              const { beneficiaryId, recipient, nickname, status, usableAt } =
                item;
              const pending = due.some((end) => end.id === beneficiaryId);
              const usable = status === "USABLE";
              return (
                <li key={beneficiaryId}>
                  <div className="customer-line w-full">
                    <strong>{recipient.accountHolderName}</strong>
                    <StatusBadge status={status} />
                  </div>
                  {nickname && <p>Nickname {nickname}</p>}
                  <Mask value={recipient.accountNumber} />
                  <p className="muted">
                    {pending
                      ? "Awaiting bank confirmation since"
                      : usable
                        ? "Usable since"
                        : "Usable from"}{" "}
                    {formatBankDate(usableAt, { seconds: true })} IST
                  </p>
                  <div className="customer-actions">
                    {open && (
                      <Button
                        variant="secondary"
                        disabled={!fresh || disabled}
                        onClick={() => open(item, "details")}
                      >
                        View details
                      </Button>
                    )}
                    <Button
                      disabled={!fresh || disabled || !usable}
                      onClick={() =>
                        choose ? choose(item) : open(item, "pay")
                      }
                    >
                      Pay
                    </Button>
                    {open && (
                      <>
                        <Button
                          variant="secondary"
                          disabled={!fresh || disabled || !usable}
                          onClick={() => open(item, "rename")}
                        >
                          Edit nickname
                        </Button>
                        <Button
                          variant="ghost"
                          disabled={!fresh || disabled}
                          onClick={() => open(item, "delete")}
                        >
                          Remove
                        </Button>
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          {data.totalPages > 1 && (
            <div className="customer-actions">
              <Button
                variant="secondary"
                disabled={!page || !fresh}
                onClick={() => setPage(page - 1)}
              >
                Previous
              </Button>
              <span>
                Page {page + 1} of {data.totalPages}
              </span>
              <Button
                variant="secondary"
                disabled={!fresh || page + 1 >= data.totalPages}
                onClick={() => setPage(page + 1)}
              >
                Next
              </Button>
            </div>
          )}
          {checked && (
            <Button disabled={!fresh} onClick={checked}>
              I’ve checked the current list
            </Button>
          )}
        </>
      )}
    </div>
  );
}
