import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useStore } from "react-redux";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { Link } from "react-router";
import { Button } from "@/shared/ui/button";
import { Field, Input } from "@/shared/ui/form";
import { Skeleton } from "@/shared/ui/feedback";
import { useRetryReady } from "@/shared/http/use-retry-ready";
import {
  accountPath,
  accountsPath,
  isAccountId,
} from "@/shared/navigation/customer-paths";
import { Mask, Money, Visibility } from "./account-presentation";
import { accountTypes } from "./contracts";
import { accountLabel } from "./labels";
import {
  useOpeningBranches,
  useOpeningState,
  useOpeningTypes,
} from "./opening-hooks";
import {
  canRetryOpening,
  canReturnToSelection,
  matchesReview,
  readOpeningMetadata,
  selectedOpening,
} from "./opening-operation";
import { freshCustomerRead } from "./queries";
import { ReadButton, ReadFailure } from "./read-state";
import { useCustomer } from "./workspace-context";

const selectionSchema = z.object({
  accountType: z
    .string()
    .refine(
      (type) => accountTypes.includes(type),
      "Choose an available account type.",
    ),
  branchId: z.string().refine(isAccountId, "Choose an available branch."),
});
const emptySelection = { accountType: "", branchId: "" };

function BackToAccounts({ cancel = false, onClick }) {
  return (
    <Button asChild variant="secondary">
      <Link to={accountsPath} onClick={onClick}>
        {cancel ? "Cancel" : "Back to accounts"}
      </Link>
    </Button>
  );
}

function branchMatches(branch, search) {
  const term = search.trim().toLowerCase();
  return [branch.name, branch.branchCode, branch.ifsc, branch.address].some(
    (value) => value.toLowerCase().includes(term),
  );
}

function BranchFacts({ branch }) {
  return (
    <>
      <dt>Branch</dt>
      <dd>{branch.name}</dd>
      <dt>Branch code</dt>
      <dd>{branch.branchCode}</dd>
      <dt>IFSC</dt>
      <dd>{branch.ifsc}</dd>
      {branch.address && (
        <>
          <dt>Address</dt>
          <dd>{branch.address}</dd>
        </>
      )}
    </>
  );
}

function MetadataFailure({ query }) {
  return (
    <ReadFailure
      error={query.error}
      busy={query.isFetching}
      retry={query.refetch}
    />
  );
}

function FieldErrorLink({ field, children }) {
  return (
    <a
      className="customer-link"
      id={field + "-error"}
      href={"#" + field}
      onClick={(event) => {
        event.preventDefault();
        document.getElementById(field)?.focus();
      }}
    >
      {children}
    </a>
  );
}

function Selection({
  form,
  values,
  search,
  setSearch,
  typesQuery,
  branchesQuery,
  metadataReady,
  verify,
  checking,
  issue,
  notice,
}) {
  const {
    register,
    handleSubmit,
    setValue,
    formState: { errors, submitCount },
  } = form;
  const summary = useRef(null);
  const searchInput = useRef(null);
  const types = !typesQuery.error ? typesQuery.currentData?.items : undefined;
  const branches = !branchesQuery.error
    ? branchesQuery.currentData?.items
    : undefined;
  const available = types?.some(({ available }) => available);
  const visible = branches?.filter((branch) => branchMatches(branch, search));
  const selected = visible?.find(
    ({ branchId }) => branchId === values.branchId,
  );
  const retryReady = useRetryReady(issue?.retryAt);
  useLayoutEffect(() => {
    if (issue || errors.accountType || errors.branchId)
      summary.current?.focus();
  }, [issue, errors.accountType, errors.branchId, submitCount]);

  function changeSearch(value) {
    setSearch(value);
    if (selected && !branchMatches(selected, value))
      setValue("branchId", "", { shouldValidate: false });
  }

  return (
    <>
      {notice && (
        <p className="customer-panel" role="alert">
          {notice}
        </p>
      )}
      {typesQuery.isFetching && !types && (
        <Skeleton label="Checking account availability…" />
      )}
      {typesQuery.error && <MetadataFailure query={typesQuery} />}
      {types && (
        <form
          className="opening-form"
          onSubmit={handleSubmit(verify)}
          noValidate
        >
          {(issue || errors.accountType || errors.branchId) && (
            <div
              className="customer-panel feedback-error"
              role="alert"
              tabIndex={-1}
              ref={summary}
            >
              {issue && <p>{issue.message}</p>}
              {errors.accountType && (
                <FieldErrorLink field="opening-type">
                  {errors.accountType.message}
                </FieldErrorLink>
              )}
              {errors.branchId && (
                <FieldErrorLink field="opening-branch">
                  {errors.branchId.message}
                </FieldErrorLink>
              )}
            </div>
          )}
          <fieldset
            className="customer-panel opening-options"
            id="opening-type"
            tabIndex={-1}
            disabled={checking || typesQuery.isFetching}
            aria-describedby={
              errors.accountType
                ? "opening-type-help opening-type-error"
                : "opening-type-help"
            }
          >
            <legend>Account type</legend>
            <p id="opening-type-help" className="muted">
              Choose a type to open.
            </p>
            {types.map(({ code, name, available }) => (
              <label className="opening-option" key={code}>
                <input
                  type="radio"
                  value={code}
                  disabled={!available}
                  aria-labelledby={"opening-type-name-" + code}
                  aria-describedby={"opening-type-status-" + code}
                  {...register("accountType")}
                />
                <span>
                  <strong id={"opening-type-name-" + code}>{name}</strong>
                  <span className="muted" id={"opening-type-status-" + code}>
                    {available ? "Available" : "Unavailable"}
                  </span>
                </span>
              </label>
            ))}
            {!available && (
              <p>No account types are currently available to open.</p>
            )}
          </fieldset>
          {available && (
            <>
              {branchesQuery.isFetching && !branches && (
                <Skeleton label="Loading branches…" />
              )}
              {branchesQuery.error && <MetadataFailure query={branchesQuery} />}
              {branches && (
                <fieldset
                  className="customer-panel opening-options"
                  id="opening-branch"
                  tabIndex={-1}
                  disabled={checking || branchesQuery.isFetching}
                  aria-describedby={
                    errors.branchId
                      ? "opening-branch-help opening-branch-error"
                      : "opening-branch-help"
                  }
                >
                  <legend>Branch</legend>
                  {branches.length > 0 ? (
                    <>
                      <p id="opening-branch-help" className="muted">
                        Find a branch by name, branch code, IFSC or address.
                      </p>
                      <div className="opening-search">
                        <Field label="Search branches">
                          <Input
                            ref={searchInput}
                            type="search"
                            value={search}
                            onChange={(event) =>
                              changeSearch(event.target.value)
                            }
                            onKeyDown={(event) => {
                              if (event.key === "Enter") event.preventDefault();
                            }}
                          />
                        </Field>
                        {search && (
                          <Button
                            variant="secondary"
                            onClick={() => {
                              changeSearch("");
                              searchInput.current?.focus();
                            }}
                          >
                            Clear search
                          </Button>
                        )}
                      </div>
                      {visible.length === 0 && (
                        <p role="status">No branches match your search.</p>
                      )}
                      {visible.map((branch) => (
                        <label className="opening-option" key={branch.branchId}>
                          <input
                            type="radio"
                            value={branch.branchId}
                            aria-labelledby={
                              "opening-branch-name-" + branch.branchId
                            }
                            aria-describedby={
                              "opening-branch-description-" + branch.branchId
                            }
                            {...register("branchId")}
                          />
                          <span>
                            <strong
                              id={"opening-branch-name-" + branch.branchId}
                            >
                              {branch.name}
                            </strong>
                            <span
                              className="opening-branch-description"
                              id={
                                "opening-branch-description-" + branch.branchId
                              }
                            >
                              <span className="muted">
                                Branch code {branch.branchCode} · IFSC{" "}
                                {branch.ifsc}
                              </span>
                              <span>{branch.address}</span>
                            </span>
                          </span>
                        </label>
                      ))}
                      <p role="status">
                        {selected ? (
                          <>
                            Selected branch <strong>{selected.name}</strong>
                          </>
                        ) : (
                          "No branch selected"
                        )}
                      </p>
                    </>
                  ) : (
                    <p id="opening-branch-help">
                      No branches are currently available for account opening.
                    </p>
                  )}
                </fieldset>
              )}
            </>
          )}
          {checking && (
            <p role="status">Checking your account and branch selection…</p>
          )}
          <div className="customer-actions">
            {available && branches?.length > 0 && (
              <Button
                type="submit"
                disabled={!metadataReady || checking || !retryReady}
              >
                Review selection
              </Button>
            )}
            {(!available || branches?.length === 0) && (
              <ReadButton
                busy={
                  checking || typesQuery.isFetching || branchesQuery.isFetching
                }
                retryAt={Math.max(
                  typesQuery.error?.retryAt ?? 0,
                  branchesQuery.error?.retryAt ?? 0,
                )}
                onClick={() => {
                  void typesQuery.refetch();
                  if (available) void branchesQuery.refetch();
                }}
              >
                Refresh availability
              </ReadButton>
            )}
            <BackToAccounts cancel={available && branches?.length > 0} />
          </div>
        </form>
      )}
      {!types && <BackToAccounts cancel />}
    </>
  );
}

function Review({ review, onEdit, onConfirm, ready }) {
  return (
    <section className="customer-panel">
      <h2>Your selection</h2>
      <dl className="customer-facts">
        <dt>Account type</dt>
        <dd>{review.type.name}</dd>
        <BranchFacts branch={review.branch} />
      </dl>
      <p>
        Apex Bank provides the configured opening deposit. You’ll see the
        confirmed amount after your account opens.
      </p>
      <p>
        If you’ve had an account before, opening another can leave your default
        phone UPI settings as they are.
      </p>
      <div className="customer-actions">
        <Button disabled={!ready} onClick={onConfirm}>
          Open account
        </Button>
        <Button variant="secondary" onClick={onEdit}>
          Edit
        </Button>
        <BackToAccounts cancel onClick={onEdit} />
      </div>
    </section>
  );
}

function Confirmation({ receipt }) {
  return (
    <section className="customer-panel">
      <div className="customer-page-header">
        <Mask value={receipt.maskedAccountNumber} />
        <Visibility />
      </div>
      <dl className="customer-facts">
        <dt>Account type</dt>
        <dd>{accountLabel(receipt.accountType)}</dd>
        <BranchFacts branch={receipt.branch} />
        <dt>Opening balance</dt>
        <dd>
          <strong>
            <Money value={receipt.openingBalance} />
          </strong>
        </dd>
        <dt>Default phone UPI at opening</dt>
        <dd>{receipt.primaryAtOpening ? "Primary account" : "Not primary"}</dd>
      </dl>
      <div className="customer-actions">
        <Button asChild>
          <Link to={accountPath(receipt.accountId)}>View account</Link>
        </Button>
        <BackToAccounts />
      </div>
    </section>
  );
}

function Recovery({ state, opening, onSignOut, onReturnToSelection }) {
  const ready = useRetryReady(state.retryAt);
  const canCheck = state.kind === "unknown" || state.kind === "conflict";
  const canRetry = canRetryOpening(state);
  const selectionRejected = state.recoveryReason === "selection-rejected";
  return (
    <section className="customer-panel">
      <div role="alert">
        <p>{state.message}</p>
        {selectionRejected && (
          <p>
            The retry was rejected because the selected{" "}
            {state.clear === "branchId" ? "branch" : "account type"} is no
            longer available.
          </p>
        )}
        {state.followup && <p>{state.followup}</p>}
        {!ready && <p>Please wait before trying again.</p>}
      </div>
      {state.kind === "unknown" && (
        <p>
          {selectionRejected
            ? "Check your accounts before choosing again."
            : "You can check your current accounts."}{" "}
          A matching account cannot identify which request opened it.
        </p>
      )}
      {state.checking && <p role="status">Checking your accounts…</p>}
      {state.checkError && !state.match && (
        <p role="alert">
          The account check couldn’t finish. Try checking again.
        </p>
      )}
      {state.match && (
        <p role="status">
          An account of this type is on file. View its current details.
        </p>
      )}
      {selectionRejected && state.checked && !state.match && (
        <p role="status">
          The check found no matching account. You can return to selection.
        </p>
      )}
      {canRetry && (
        <p>
          Retry sends the same request. The bank retains opening results for a
          limited time.
        </p>
      )}
      <div className="customer-actions">
        {state.signIn ? (
          <Button onClick={onSignOut}>Return to sign in</Button>
        ) : (
          <>
            {canCheck && !state.match && (
              <Button
                variant="secondary"
                disabled={!ready || state.checking}
                onClick={opening.checkAccounts}
              >
                Check accounts
              </Button>
            )}
            {canRetry && (
              <Button disabled={!ready} onClick={opening.retry}>
                Retry same request
              </Button>
            )}
            {state.match && (
              <Button asChild>
                <Link to={accountPath(state.match)}>View account</Link>
              </Button>
            )}
            {canReturnToSelection(state) && (
              <Button
                variant="secondary"
                disabled={!ready}
                onClick={onReturnToSelection}
              >
                Return to selection
              </Button>
            )}
          </>
        )}
        <BackToAccounts />
      </div>
    </section>
  );
}

const headings = {
  selection: "Open account",
  review: "Review account opening",
  opening: "Opening account",
  success: "Account opened",
  rejected: "Account opening unavailable",
  conflict: "Check your accounts",
  unknown: "Account opening unconfirmed",
};

export function OpenAccount() {
  const { userId, opening, onSignOut } = useCustomer();
  const store = useStore();
  const state = useOpeningState();
  const heading = useRef(null);
  const reviewCheck = useRef(null);
  const form = useForm({
    resolver: zodResolver(selectionSchema),
    defaultValues: emptySelection,
    shouldFocusError: false,
  });
  const { control, getValues, reset, setValue } = form;
  const values = useWatch({ control });
  const [review, setReview] = useState(null);
  const [search, setSearch] = useState("");
  const [issue, setIssue] = useState(null);
  const [checking, setChecking] = useState(false);
  const choosing = state.kind === "idle" || state.kind === "selection";
  const view = choosing ? (review ? "review" : "selection") : state.kind;
  const readOptions = choosing || state.kind === "opening";
  const typesQuery = useOpeningTypes(userId, {
    skip: !readOptions,
  });
  const branchesQuery = useOpeningBranches(
    userId,
    readOptions &&
      !typesQuery.error &&
      typesQuery.currentData?.items?.some(({ available }) => available),
  );
  const types = typesQuery.error ? null : typesQuery.currentData?.items;
  const branches = branchesQuery.error
    ? null
    : branchesQuery.currentData?.items;
  const metadataReady = Boolean(
    types && branches && !typesQuery.isFetching && !branchesQuery.isFetching,
  );

  useLayoutEffect(() => {
    heading.current?.focus();
  }, [view]);

  useEffect(() => () => reviewCheck.current?.abort(), []);

  useEffect(() => {
    if (state.kind === "selection" && state.clear) setValue(state.clear, "");
  }, [state, setValue]);

  useEffect(() => {
    if (
      values.accountType &&
      types &&
      !types.some(
        ({ available, code }) => available && code === values.accountType,
      )
    )
      setValue("accountType", "");
    if (
      values.branchId &&
      branches &&
      !branches.some(
        (branch) =>
          branch.branchId === values.branchId && branchMatches(branch, search),
      )
    )
      setValue("branchId", "");
  }, [values.accountType, values.branchId, types, branches, search, setValue]);

  async function verify(selection) {
    if (!metadataReady || reviewCheck.current || issue?.retryAt > Date.now())
      return;
    if (state.kind === "selection") opening.startNew();
    const check = new AbortController();
    reviewCheck.current = check;
    setChecking(true);
    setIssue(null);
    const [[updatedTypes, updatedBranches], accounts] = await Promise.all([
      readOpeningMetadata(store, userId),
      freshCustomerRead(store, "customerAccounts", { userId }),
    ]);
    reviewCheck.current = null;
    if (check.signal.aborted) return;
    setChecking(false);
    const failures = [updatedTypes, updatedBranches, accounts].filter(
      ({ isSuccess }) => !isSuccess,
    );
    if (failures.length) {
      setIssue({
        message: accounts.isSuccess
          ? "Availability couldn’t be verified. Check availability before reviewing again."
          : "Your accounts couldn’t be checked. Try again before reviewing your selection.",
        retryAt: Math.max(
          0,
          ...failures.map(({ error }) => error?.retryAt ?? 0),
        ),
      });
      return;
    }
    const current = selectedOpening(
      updatedTypes.data.items,
      updatedBranches.data.items,
      selection,
    );
    if (!current || !branchMatches(current.branch, search)) {
      setIssue({
        message:
          "The selection is no longer available. Choose from the updated options.",
      });
      const branch = updatedBranches.data.items.find(
        ({ branchId }) => branchId === selection.branchId,
      );
      if (!branch || !branchMatches(branch, search)) setValue("branchId", "");
      return;
    }
    setReview(current);
  }

  const reviewValid =
    review &&
    matchesReview(
      selectedOpening(types, branches, {
        accountType: review.type.code,
        branchId: review.branch.branchId,
      }),
      review,
    );

  function returnToSelection() {
    if (!opening.startNew() || state.recoveryReason !== "selection-rejected")
      return;
    reset({ ...getValues(), [state.clear]: "" });
    setSearch("");
    setReview(null);
    setIssue(null);
  }

  return (
    <div className="customer-page opening-page">
      <header>
        <h1 ref={heading} data-route-heading tabIndex={-1}>
          {headings[view]}
        </h1>
      </header>
      {view === "selection" && (
        <Selection
          {...{
            form,
            values,
            search,
            setSearch,
            typesQuery,
            branchesQuery,
            metadataReady,
            verify,
            checking,
            issue,
          }}
          notice={state.message}
        />
      )}
      {view === "review" && (
        <>
          <Review
            review={review}
            ready={metadataReady && Boolean(reviewValid)}
            onEdit={() => setReview(null)}
            onConfirm={() => {
              if (!metadataReady || !reviewValid) return;
              void opening.confirm(review);
              setReview(null);
            }}
          />
          {typesQuery.error && <MetadataFailure query={typesQuery} />}
          {branchesQuery.error && <MetadataFailure query={branchesQuery} />}
          {metadataReady && !reviewValid && (
            <p role="alert">
              Availability changed. Edit your selection to review again.
            </p>
          )}
        </>
      )}
      {view === "opening" && (
        <>
          <div className="customer-panel" aria-busy="true">
            <p>
              Keep this page open to see the result here. You can also return to
              Accounts.
            </p>
          </div>
          <span className="sr-only" role="status">
            Account opening is in progress.
          </span>
          <BackToAccounts />
        </>
      )}
      {view === "success" && <Confirmation receipt={state.receipt} />}
      {["rejected", "conflict", "unknown"].includes(view) && (
        <Recovery
          {...{ state, opening, onSignOut }}
          onReturnToSelection={returnToSelection}
        />
      )}
    </div>
  );
}
