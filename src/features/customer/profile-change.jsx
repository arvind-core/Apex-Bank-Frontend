import { useState, useEffect } from "react";
import { Link, useParams, useLocation } from "react-router";
import { skipToken } from "@reduxjs/toolkit/query";
import { Button } from "@/shared/ui/button";
import { Field, Input } from "@/shared/ui/form";
import { ConfirmDialog } from "@/shared/ui/overlay";
import { formatBankDate } from "@/shared/format";
import { strip } from "@/shared/http/payment-paths";
import {
  changes,
  proposal,
  normalizeText,
  idPath,
} from "@/shared/http/self-service";
import {
  profileChangePath,
  pendingPath,
} from "@/shared/navigation/customer-paths";
import { useCustomer } from "./workspace-context";
import {
  useCustomerAccountsInfiniteQuery,
  useCustomerOpeningBranchesQuery,
} from "./queries";
import { activeAccount } from "./card-actions";
import { Address } from "./profile";
import {
  useProfileRequestQuery,
  profileDetails,
  pendingTags,
} from "./self-service-queries";
import {
  useOperation,
  useProfile,
  useScope,
  useExpiry,
} from "./self-service-hooks";
import {
  ReadState,
  Result,
  ProfileHeader,
  CheckCurrent,
} from "./self-service-ui";
import { useCustomerPendingQuery } from "./pending-queries";

const fields = {
  line1: "Address line 1",
  line2: "Address line 2 (optional)",
  city: "City",
  state: "State",
  postalCode: "Postal code",
  country: "Country code",
};
const sameAddress = (a, b) =>
  Object.keys(fields).every((key) => a[key] === b[key]);
const filter = { requestType: "PROFILE_CHANGE", page: 0, pageSize: 1 };
function Comparison({ data, changes }) {
  return (
    <div className="customer-columns">
      {data && (
        <section className="customer-panel">
          <h2>Current profile</h2>
          {changes.fullName && <p>{data.fullName}</p>}
          {changes.address && <Address value={data.address} />}
        </section>
      )}
      <section className="customer-panel">
        <h2>Requested details</h2>
        {changes.fullName && <p>{changes.fullName}</p>}
        {changes.address && <Address value={changes.address} />}
      </section>
    </div>
  );
}
function ChangeForm({ data }) {
  const { userId } = useCustomer();
  const { self, view } = useOperation("change");
  const scope = useScope();
  const [groups, setGroups] = useState({});
  const [error, setError] = useState("");
  const [review, setReview] = useState(null);
  const accounts = useCustomerAccountsInfiniteQuery(
    { userId, status: "ACTIVE" },
    { refetchOnMountOrArgChange: true },
  );
  const branches = useCustomerOpeningBranchesQuery(
    { userId },
    { refetchOnMountOrArgChange: true },
  );
  const requests = useCustomerPendingQuery(
    { userId, params: filter },
    { refetchOnMountOrArgChange: true },
  );
  const options = new Map();
  for (const account of accounts.currentData?.pages.flatMap(
    (page) => page.items,
  ) ?? []) {
    const branch = branches.currentData?.items.find(
      (b) =>
        b.branchId === account.branch.branchId &&
        b.ifsc === account.branch.ifsc,
    );
    if (branch && account.status === "ACTIVE")
      options.set(branch.branchId, { accountId: account.accountId, branch });
  }
  const existing = !requests.error && requests.currentData?.items[0];
  const ready = [accounts, branches, requests].every(
    (q) => q.currentData && !q.isFetching && !q.error,
  );
  function reviewForm(event) {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget));
    const proposed = {};
    if (groups.fullName) proposed.fullName = normalizeText(values.fullName);
    if (groups.address)
      proposed.address = Object.fromEntries(
        Object.keys(fields).map((key) => [
          key,
          normalizeText(values[key]) || null,
        ]),
      );
    if (proposed.address?.country?.length > 2)
      return setError("Use a two-letter country code.");
    if (proposed.address?.country)
      proposed.address.country = proposed.address.country.toUpperCase();
    const body = {
      branchId: values.branchId,
      changes: proposed,
      reason: strip(values.reason),
    };
    if (
      !proposal.safeParse(body).success ||
      !options.has(body.branchId) ||
      /[\p{Cc}\p{Cs}]/u.test(values.reason)
    )
      return setError(
        "Check the name, complete address, branch and reason. Use a two-letter country code.",
      );
    if (
      (!proposed.fullName || proposed.fullName === data.fullName) &&
      (!proposed.address || sameAddress(proposed.address, data.address))
    )
      return setError("Change the name or address before submitting.");
    setError("");
    setReview({ body, ...options.get(body.branchId), data });
  }
  async function submit() {
    const { body, accountId, branch } = review;
    await self.run(
      "change",
      {
        args: {
          path: changes,
          method: "POST",
          body,
          headers: { "Idempotency-Key": crypto.randomUUID() },
        },
        retry: true,
        retentionMs: 91 * 86400000,
        tags: [...pendingTags, "ProfileRequest"],
        prepare: async (replay, read) => {
          const [current, account, managed, live] = await Promise.all([
            self.avatar.refresh(),
            read("customerAccountDetails", { accountId }),
            read("customerOpeningBranches"),
            read("customerPending", { params: filter }),
          ]);
          if (current?.customerId !== data.customerId || !live.data)
            return false;
          if (replay) return true;
          return (
            !live.data.totalElements &&
            current.fullName === data.fullName &&
            sameAddress(current.address, data.address) &&
            activeAccount(account.data) &&
            account.data.branch.branchId === body.branchId &&
            account.data.branch.ifsc === branch.ifsc &&
            managed.data?.items.some(
              (b) =>
                b.branchId === body.branchId &&
                b.ifsc === branch.ifsc &&
                b.name === branch.name,
            )
          );
        },
        parse: (r) => {
          const row = r?.status === 201 && profileDetails(r.data);
          if (
            !row ||
            row.branchId !== body.branchId ||
            row.reason !== body.reason ||
            row.requestedChanges.fullName !== body.changes.fullName ||
            Boolean(row.requestedChanges.address) !==
              Boolean(body.changes.address) ||
            (body.changes.address &&
              !sameAddress(row.requestedChanges.address, body.changes.address))
          )
            return null;
          return row;
        },
        refresh: async () => Boolean(await self.avatar.refresh()),
      },
      scope.current,
    );
  }
  return (
    <>
      <Result kind="change" />
      {view.receipt && (
        <section className="customer-panel">
          <h2>Request {view.receipt.status.toLowerCase()}</h2>
          <Link
            className="text-link"
            to={profileChangePath(view.receipt.requestId)}
          >
            View profile change
          </Link>
        </section>
      )}
      {view.unknown && (
        <Link to={pendingPath} className="text-link">
          Check pending requests
        </Link>
      )}
      {!view.unknown && !view.receipt && (
        <>
          <p>
            A Manager reviews your request. Your current details stay in effect
            until approval.
          </p>
          {[accounts, branches, requests].map(
            (query, i) => query.error && <ReadState query={query} key={i} />,
          )}
          {existing ? (
            <p>
              You already have a pending request.{" "}
              <Link className="text-link" to={existing.to ?? pendingPath}>
                View request
              </Link>
            </p>
          ) : review ? (
            <>
              <Comparison data={review.data} changes={review.body.changes} />
              <section className="customer-panel">
                <h2>Review request</h2>
                <p>
                  {review.branch.name} · {review.branch.ifsc}
                </p>
                <p>{review.body.reason}</p>
                <div className="customer-actions">
                  <Button
                    variant="secondary"
                    disabled={view.busy}
                    onClick={() => setReview(null)}
                  >
                    Edit request
                  </Button>
                  <Button disabled={view.busy || !ready} onClick={submit}>
                    Submit request
                  </Button>
                </div>
              </section>
            </>
          ) : (
            <form className="customer-panel opening-form" onSubmit={reviewForm}>
              {["fullName", "address"].map((key) => (
                <label className="opening-option" key={key}>
                  <input
                    type="checkbox"
                    checked={!!groups[key]}
                    onChange={(event) =>
                      setGroups({ ...groups, [key]: event.target.checked })
                    }
                  />
                  {key === "fullName" ? "Change legal name" : "Change address"}
                </label>
              ))}
              {groups.fullName && (
                <Field label="Legal name">
                  <Input
                    required
                    name="fullName"
                    defaultValue={data.fullName}
                  />
                </Field>
              )}
              {groups.address &&
                Object.entries(fields).map(([key, label]) => (
                  <Field key={key} label={label}>
                    <Input
                      required={key !== "line2"}
                      name={key}
                      defaultValue={data.address[key] ?? ""}
                    />
                  </Field>
                ))}
              <Field
                label="Review branch"
                help="Choose a branch with an active account. The bank checks Manager availability."
              >
                <select className="input" required name="branchId">
                  <option value="">Choose a branch</option>
                  {[...options.values()].map(({ branch }) => (
                    <option key={branch.branchId} value={branch.branchId}>
                      {branch.name} · {branch.ifsc}
                    </option>
                  ))}
                </select>
              </Field>
              {accounts.hasNextPage && (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={!ready}
                  onClick={() => accounts.fetchNextPage()}
                >
                  Load more accounts
                </Button>
              )}
              {ready && !options.size && !accounts.hasNextPage && (
                <p>No eligible branch available.</p>
              )}
              <Field label="Reason">
                <Input name="reason" required />
              </Field>
              {error && <p role="alert">{error}</p>}
              <Button
                type="submit"
                disabled={
                  !ready ||
                  !options.size ||
                  !Object.values(groups).some(Boolean)
                }
              >
                Review request
              </Button>
            </form>
          )}
        </>
      )}
    </>
  );
}
export function NewProfileChange() {
  const query = useProfile();
  const { self } = useOperation("change");
  useEffect(() => {
    self.clear("change");
  }, [self]);
  return (
    <div className="customer-page opening-page">
      <ProfileHeader title="Request a profile change" />
      {query.error && <ReadState query={query} />}
      {query.data ? (
        <ChangeForm data={query.data} />
      ) : (
        query.loading && <p role="status">Checking your profile…</p>
      )}
    </div>
  );
}
export function ProfileChange() {
  const { requestId: id } = useParams();
  const { pathname } = useLocation();
  const { userId, avatar } = useCustomer();
  const { self, view } = useOperation("cancel");
  const scope = useScope();
  const query = useProfileRequestQuery(
    profileChangePath(id) === pathname ? { userId, id } : skipToken,
    { refetchOnMountOrArgChange: true },
  );
  const row = query.currentData;
  const expired = useExpiry(
    row,
    row?.status === "PENDING" ? [row] : [],
    "validTill",
  );
  useEffect(() => {
    if (row?.status && row.status !== "PENDING") void avatar.refresh();
  }, [avatar, row?.status]);
  async function cancel() {
    await self.run(
      "cancel",
      {
        args: { method: "DELETE", path: idPath(changes, id) },
        tags: [...pendingTags, "ProfileRequest"],
        prepare: async (_replay, read) => {
          const result = await read("profileRequest", { id });
          const current = result.data;
          return (
            current?.status === "PENDING" &&
            current.validTill === row.validTill &&
            current.clock.confirmed &&
            current.clock.server < Date.parse(current.validTill)
          );
        },
        parse: (r) => r?.status === 204 && r.data === null && { id },
        message: "Cancellation confirmed.",
        refresh: async () => Boolean(await avatar.refresh()),
      },
      scope.current,
    );
  }
  return (
    <div className="customer-page opening-page">
      <ProfileHeader title="Profile change" />
      <Link className="text-link" to={pendingPath}>
        Pending requests
      </Link>
      <Result kind="cancel">
        <CheckCurrent
          kind="cancel"
          read={async () => {
            const result = await self.fresh("profileRequest", { id });
            return result.data || result.error?.status === 404;
          }}
        />
      </Result>
      {query.isUninitialized ? (
        <p>Request unavailable.</p>
      ) : (
        <ReadState query={query} label="Refresh request">
          {expired && (
            <p role="status">
              The deadline passed. Use Refresh request to check the bank’s
              current status.
            </p>
          )}
          {row && (
            <>
              <Comparison changes={row.requestedChanges} />
              <section className="customer-panel">
                <h2>
                  {row.status === "PENDING"
                    ? "Awaiting review"
                    : row.status === "APPROVED"
                      ? "Approved"
                      : "Rejected"}
                </h2>
                <p>{row.reason}</p>
                <p>Submitted {formatBankDate(row.createdAt)} IST</p>
                {row.decidedAt ? (
                  <p>Decision on {formatBankDate(row.decidedAt)} IST</p>
                ) : (
                  <p>
                    Valid until{" "}
                    {formatBankDate(row.validTill, { seconds: true })} IST
                  </p>
                )}
                {row.decisionReason && <p>{row.decisionReason}</p>}
                {row.status === "PENDING" &&
                  !expired &&
                  !view.unknown &&
                  row.clock.confirmed && (
                    <ConfirmDialog
                      title="Cancel profile change?"
                      description="The bank will check whether this request is still awaiting review."
                      confirmLabel="Cancel request"
                      trigger={
                        <Button disabled={view.busy}>Cancel request</Button>
                      }
                      onConfirm={cancel}
                    />
                  )}
              </section>
            </>
          )}
        </ReadState>
      )}
    </div>
  );
}
