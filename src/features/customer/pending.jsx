import { useState } from "react";
import { Link, useLocation, useParams } from "react-router";
import { skipToken } from "@reduxjs/toolkit/query";
import { Button } from "@/shared/ui/button";
import { formatBankDate } from "@/shared/format";
import {
  pendingPath,
  pendingDetailPath,
  requestSegments,
  accountPath,
} from "@/shared/navigation/customer-paths";
import {
  requestTypes,
  requestStatuses,
  pendingStagesByType,
} from "@/shared/http/self-service";
import { schedules, moneyRequests } from "@/shared/http/payment-paths";
import { useCustomer } from "./workspace-context";
import {
  useCustomerPendingQuery,
  usePendingAccountQuery,
} from "./pending-queries";
import { useCustomerAccountDetailsQuery } from "./queries";
import { useExpiry } from "./self-service-hooks";
import { ReadState } from "./self-service-ui";
import { PageControls, Filter } from "./page-controls";
import { summaries } from "./request-contract";
import { readable } from "./labels";
import { transferLabels } from "./branch-transfer-contract";
import { Instructions } from "./instruction-page";
import { AccountClosure } from "./account-closure";
import { AccountBranchTransfer } from "./account-branch-transfer";
import { Mask } from "./account-presentation";

const initial = { page: 0, pageSize: 20, sort: "createdAt,desc" };
const options = { refetchOnMountOrArgChange: true };
const label = (status) => transferLabels[status] ?? readable(status);
export function PendingRequests() {
  const { userId } = useCustomer();
  const [params, setParams] = useState(initial);
  const [type, setType] = useState("");
  const query = useCustomerPendingQuery({ userId, params }, options);
  const data = query.currentData;
  const expired = useExpiry(data, data?.items, "validTill");
  return (
    <div className="customer-page opening-page">
      <header>
        <h1>Pending requests</h1>
        <p>Review the latest bank details before taking action.</p>
      </header>
      <form
        className="customer-panel opening-form"
        onSubmit={(event) => {
          event.preventDefault();
          setParams({
            ...initial,
            ...Object.fromEntries(
              [...new FormData(event.currentTarget)].filter(([, v]) => v),
            ),
          });
        }}
      >
        <div className="self-filters">
          <Filter
            name="requestType"
            label="Request type"
            values={requestTypes}
            format={(type) => summaries[type]}
            onChange={(event) => setType(event.target.value)}
          />
          <Filter
            key={type}
            name="status"
            label="Status"
            values={pendingStagesByType[type] ?? requestStatuses}
            format={label}
          />
          <Filter
            name="sort"
            label="Order"
            defaultValue={initial.sort}
            values={["createdAt,desc", "createdAt,asc"]}
            format={(v) =>
              v.endsWith("desc") ? "Newest first" : "Oldest first"
            }
          />
        </div>
        <div className="customer-actions">
          <Button type="submit">Apply filters</Button>
          <Button
            variant="secondary"
            type="reset"
            onClick={() => {
              setType("");
              setParams(initial);
            }}
          >
            Reset
          </Button>
        </div>
      </form>
      <ReadState query={query} label="Refresh pending requests">
        {expired && (
          <p role="status">
            Use Refresh pending requests to check current records.
          </p>
        )}
        {data && !expired && (
          <>
            {data.items.length ? (
              <ul className="customer-panel customer-rows">
                {data.items.map((row, index) => (
                  <li key={row.requestType + (row.requestId ?? index)}>
                    {row.to ? (
                      <Link className="text-link" to={row.to}>
                        {row.summary}
                      </Link>
                    ) : (
                      <strong>{row.summary}</strong>
                    )}
                    {row.status && (
                      <p>
                        {label(row.status)}
                        {row.direction && " · " + readable(row.direction)}
                        {row.maskedHint && (
                          <>
                            {" "}
                            · <Mask value={row.maskedHint} />
                          </>
                        )}
                      </p>
                    )}
                    <p className="muted">
                      Created {formatBankDate(row.createdAt, { seconds: true })}{" "}
                      IST
                    </p>
                    {row.validTill && (
                      <p className="muted">
                        {row.requestType === "SCHEDULED_PAYMENT"
                          ? "Execution deadline"
                          : "Valid until"}{" "}
                        {formatBankDate(row.validTill, { seconds: true })} IST
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p>
                {params.status || params.requestType
                  ? "No requests match these filters."
                  : "No pending requests to show."}
              </p>
            )}
            <PageControls
              data={data}
              move={(page) => setParams({ ...params, page })}
            />
          </>
        )}
      </ReadState>
    </div>
  );
}
function AccountRequest({ type, id }) {
  const { userId } = useCustomer();
  const query = usePendingAccountQuery({ userId, type, id }, options);
  const row = query.currentData;
  const account = useCustomerAccountDetailsQuery(
    row?.accountId && !query.error
      ? { userId, accountId: row.accountId }
      : skipToken,
    options,
  );
  const expired = useExpiry(
    row,
    row &&
      pendingStagesByType[type].includes(row.status) &&
      !["SCHEDULED", "PROCESSING"].includes(row.status)
      ? [row]
      : [],
    "validTill",
  );
  const fresh =
    account.isSuccess &&
    !account.isFetching &&
    query.isSuccess &&
    !query.isFetching &&
    row?.clock.confirmed &&
    !expired;
  return (
    <>
      <h1>{summaries[type]}</h1>
      <ReadState query={query} label="Refresh request">
        {expired && (
          <p role="status">
            The deadline passed. Use Refresh request to check the bank’s current
            status.
          </p>
        )}
        {row && (
          <>
            <p>{label(row.status)}</p>
            <ReadState query={account} label="Refresh account">
              {account.currentData && (
                <>
                  <Link className="text-link" to={accountPath(row.accountId)}>
                    Account ending in{" "}
                    {account.currentData.maskedAccountNumber.slice(-4)}
                  </Link>
                  {type === "ACCOUNT_CLOSURE" ? (
                    <AccountClosure
                      account={account.currentData}
                      fresh={fresh}
                      requestId={id}
                    />
                  ) : (
                    <AccountBranchTransfer
                      account={account.currentData}
                      fresh={fresh}
                      requestId={id}
                    />
                  )}
                </>
              )}
            </ReadState>
          </>
        )}
      </ReadState>
    </>
  );
}
export function PendingDetail() {
  const { requestType, requestId: id } = useParams();
  const { pathname } = useLocation();
  const type = Object.keys(requestSegments).find(
    (key) => requestSegments[key] === requestType,
  );
  const valid = pendingDetailPath(type, id) === pathname;
  return (
    <div className="customer-page opening-page">
      <Link to={pendingPath} className="text-link">
        Back to pending requests
      </Link>
      {!valid ? (
        <p>Request unavailable.</p>
      ) : type === "MONEY_REQUEST" || type === "SCHEDULED_PAYMENT" ? (
        <Instructions
          key={id}
          requestId={id}
          base={type === "MONEY_REQUEST" ? moneyRequests : schedules}
        />
      ) : (
        <AccountRequest key={id} type={type} id={id} />
      )}
    </div>
  );
}
