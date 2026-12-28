import { lazy, Suspense, useState } from "react";
import { Link, useLocation } from "react-router";
import { useForm } from "react-hook-form";
import { loanStatuses, loanSorts } from "@/shared/http/loan-paths";
import {
  loansPath,
  loanProductsPath,
  isLoansPath,
  issuedLoanRoute,
  loanPortfolioPath,
} from "@/shared/navigation/customer-paths";
import { Button } from "@/shared/ui/button";
import { Field, Input } from "@/shared/ui/form";
import { Skeleton, StatePanel } from "@/shared/ui/feedback";
import { Visibility } from "./account-presentation";
import { useCustomer } from "./workspace-context";
import { useLoanPagesInfiniteQuery } from "./loan-queries";
import { loanFilters } from "./loan-contract";
import { statusLabel } from "./loan-display";
import { LoanList } from "./loan-views";
import { Refresh } from "./read-state";
import { LoanDetail } from "./loan-detail";

const IssuedLoans = lazy(async () => ({
  default: (await import("./servicing-views")).IssuedLoans,
}));

const sorting = [
  "Newest first",
  "Oldest first",
  "Earliest deadline",
  "Latest deadline",
];
function Filters({ apply, products, initial }) {
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
    setError,
  } = useForm({ defaultValues: initial });
  const submit = (values) => {
    const filters = loanFilters(values);
    if (!filters) {
      setError(
        "to",
        {
          message:
            "Enter valid dates in order, ending before 31 December 9999.",
        },
        { shouldFocus: true },
      );
      return;
    }
    apply(filters);
  };
  return (
    <form className="customer-panel" onSubmit={handleSubmit(submit)} noValidate>
      <div className="customer-filters loan-filters">
        <Field label="Status">
          <select className="input" {...register("status")}>
            <option value="">All statuses</option>
            {loanStatuses.map((status) => (
              <option key={status} value={status}>
                {statusLabel(status)}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Product">
          <select className="input" {...register("loanProductId")}>
            <option value="">All products</option>
            {[...products].map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="From (IST)">
          <Input type="date" {...register("from")} />
        </Field>
        <Field label="To (IST)" error={errors.to?.message}>
          <Input type="date" {...register("to")} />
        </Field>
        <Field label="Order">
          <select className="input" {...register("sort")}>
            {loanSorts.map((sort, i) => (
              <option key={sort} value={sort}>
                {sorting[i]}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="customer-actions">
        <Button type="submit">Apply filters</Button>
        <Button
          variant="secondary"
          onClick={() => {
            reset({
              status: "",
              from: "",
              to: "",
              loanProductId: "",
              sort: loanSorts[0],
            });
            apply({});
          }}
        >
          Reset filters
        </Button>
      </div>
    </form>
  );
}
function Overview({ products }) {
  const { userId, historyMemory } = useCustomer();
  const initial = products
    ? {}
    : (historyMemory.selection.get("loanProduct") ?? {});
  const [filters, setFilters] = useState(initial);
  const [known, setKnown] = useState(
    () =>
      new Map(
        initial.loanProductId
          ? [[initial.loanProductId, initial.loanProductId]]
          : [],
      ),
  );
  const query = useLoanPagesInfiniteQuery(
    { userId, products, filters },
    { refetchOnMountOrArgChange: true },
  );
  const catalog = useLoanPagesInfiniteQuery(
    { userId, products: true, filters: {} },
    { skip: products },
  );
  const names = new Map(known);
  for (const p of query.currentData?.pages ?? [])
    for (const item of p.content)
      if (item.loanProductId && !names.has(item.loanProductId))
        names.set(item.loanProductId, item.loanProductId);
  for (const p of catalog.currentData?.pages ?? [])
    for (const item of p.content) names.set(item.productId, item.name);
  const apply = (next) => {
    setKnown(names);
    setFilters(next);
    historyMemory.selection.delete("loanProduct");
  };
  return (
    <>
      <div className="customer-section-heading">
        <h2>{products ? "Loan products" : "Applications"}</h2>
        <Refresh
          query={query}
          label={products ? "Refresh products" : "Refresh applications"}
        />
      </div>
      {!products && (
        <Filters products={names} apply={apply} initial={initial} />
      )}
      <LoanList
        query={query}
        products={products}
        filtered={Object.keys(filters).some((k) => k !== "sort")}
      />
    </>
  );
}
function LoanContent({ pathname }) {
  const issued = issuedLoanRoute(pathname);
  const products =
    pathname === loanProductsPath ||
    pathname.startsWith(loanProductsPath + "/");
  const detail = pathname !== loansPath && pathname !== loanProductsPath;
  const id = pathname.split("/").at(-1);
  return (
    <div className="customer-page loan-page">
      <header className="customer-page-header">
        <h1>Loans &amp; EMIs</h1>
        <Visibility />
      </header>
      <nav aria-label="Loans" className="customer-actions">
        <Link
          className="customer-link"
          to={loanPortfolioPath}
          aria-current={
            issued?.kind === "portfolio"
              ? "page"
              : issued
                ? "location"
                : undefined
          }
        >
          My loans
        </Link>
        <Link
          className="customer-link"
          aria-current={
            products || issued ? undefined : detail ? "location" : "page"
          }
          to={loansPath}
        >
          Applications
        </Link>
        <Link
          className="customer-link"
          aria-current={products ? (detail ? "location" : "page") : undefined}
          to={loanProductsPath}
        >
          Products
        </Link>
        {!products && !detail && (
          <Button asChild>
            <Link to={loanProductsPath}>Browse products</Link>
          </Button>
        )}
      </nav>
      {issued ? (
        <Suspense fallback={<Skeleton label="Opening loan servicing…" />}>
          <IssuedLoans route={issued} />
        </Suspense>
      ) : detail ? (
        <LoanDetail id={id} products={products} />
      ) : (
        <Overview products={products} />
      )}
    </div>
  );
}
export function Loans() {
  const { pathname, search, hash } = useLocation();
  const { userId } = useCustomer();
  if (!isLoansPath(pathname) || search || hash)
    return (
      <StatePanel
        error
        heading="Loan page unavailable"
        action={<Link to={loansPath}>Back to applications</Link>}
      >
        Check the link and try again.
      </StatePanel>
    );
  return <LoanContent key={userId + pathname} pathname={pathname} />;
}
