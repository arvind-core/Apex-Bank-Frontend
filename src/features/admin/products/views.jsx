import { useState } from "react";
import { useForm } from "react-hook-form";
import { Link, useParams } from "react-router";
import { Button } from "@/shared/ui/button";
import { strip } from "@/shared/http/admin-fields";
import { decimalInput, integerInput } from "@/shared/http/admin/exact";
import {
  productCreate,
  productEdit,
  productFields,
  productTermFields,
} from "@/shared/http/admin/products";
import {
  newProduct,
  productDetail,
  productHome,
} from "@/shared/navigation/admin-paths";
import { BankOperation } from "../operation";
import { InputField, ValueChanges } from "../operation-fields";
import { putErrors, showValue, words } from "../operation-values";
import { useAdminRead } from "../queries";
import {
  DataPairs,
  DataTable,
  Pager,
  ReadView,
  Status,
  Time,
} from "../read-ui";

const labels = {
  code: "Product code",
  name: "Name",
  description: "Description",
  active: "Availability",
  minimumAmount: "Minimum amount",
  maximumAmount: "Maximum amount",
  annualInterestRate: "Annual interest rate",
  minimumTenureMonths: "Minimum tenure",
  maximumTenureMonths: "Maximum tenure",
  minimumAge: "Minimum age",
  maximumAge: "Maximum age",
  minimumTrustScore: "Minimum Trust Score",
  processingFeeRate: "Processing fee rate",
  earlyClosureFeeRate: "Early closure fee rate",
  overdueFee: "Overdue fee",
};
const fieldValue = (key, value) => {
  if (value === undefined) return undefined;
  if (key === "active") return value ? "Active" : "Inactive";
  if (key === "description" && !value) return "No description";
  const unit = productTermFields[key]?.[0];
  const shown = showValue(value, unit);
  return unit && unit !== "INR" && unit !== "percent"
    ? shown + " " + unit
    : shown;
};
const productRows = (values) =>
  Object.entries(values).map(([key, value]) => [
    labels[key] ?? words(key),
    fieldValue(key, value),
  ]);

export function LoanProducts() {
  const [active, setActive] = useState("");
  const [page, setPage] = useState(0);
  const query = useAdminRead(productHome, {
    page,
    pageSize: 20,
    ...(active && { active: active === "true" }),
  });
  return (
    <div className="admin-flow admin-finance">
      <div className="admin-links">
        <Link to={newProduct}>Create loan product</Link>
        <Button variant="secondary" onClick={query.refresh}>
          Refresh products
        </Button>
      </div>
      <label className="admin-field">
        Availability
        <select
          className="input"
          value={active}
          onChange={(event) => {
            setActive(event.target.value);
            setPage(0);
          }}
        >
          <option value="">All products</option>
          <option value="true">Active</option>
          <option value="false">Inactive</option>
        </select>
      </label>
      <ReadView query={query} heading="Loan products unavailable">
        {(data) => (
          <>
            <DataTable
              rows={data.content}
              caption="Loan products"
              empty="No products match this filter"
              rowKey={(row) => row.productId}
              columns={[
                {
                  title: "Product",
                  render: (row) => (
                    <Link to={productDetail(row.productId)}>
                      {row.name} · {row.code}
                    </Link>
                  ),
                },
                {
                  title: "Availability",
                  render: (row) => (
                    <Status value={row.active ? "ACTIVE" : "INACTIVE"} />
                  ),
                },
                {
                  title: "Loan range",
                  render: ({ terms }) => (
                    <>
                      {showValue(terms.minimumAmount, "INR")} to{" "}
                      {showValue(terms.maximumAmount, "INR")}
                    </>
                  ),
                },
                {
                  title: "Annual interest",
                  render: ({ terms }) =>
                    showValue(terms.annualInterestRate, "percent"),
                },
                { title: "Version", render: (row) => row.version },
              ]}
            />
            <Pager data={data} change={setPage} maxPage={10000} />
          </>
        )}
      </ReadView>
    </div>
  );
}

function ProductForm({ current, begin, busy }) {
  const original = current ? productFields(current) : null;
  const form = useForm({
    defaultValues: original
      ? {
          ...Object.fromEntries(
            Object.entries(original).map(([key, value]) => [
              key,
              String(value),
            ]),
          ),
        }
      : {
          code: "",
          name: "",
          description: "",
          active: "false",
          ...Object.fromEntries(
            Object.keys(productTermFields).map((key) => [key, ""]),
          ),
          processingFeeRate: "0.0000",
          earlyClosureFeeRate: "0.0000",
          overdueFee: "0.00",
        },
  });

  function submit(data) {
    const draft = {
      name: strip(data.name),
      description: strip(data.description),
      active: data.active === "true",
      ...Object.fromEntries(
        Object.entries(productTermFields).map(([key, [, , , scale]]) => [
          key,
          scale ? decimalInput(data[key], scale) : integerInput(data[key]),
        ]),
      ),
      ...(!current && { code: strip(data.code).toUpperCase() }),
    };
    const result = (current ? productEdit : productCreate).safeParse(draft);
    if (!result.success) return putErrors(form, result.error.issues);
    if (!current) return begin("productCreate", result.data);
    const changes = Object.fromEntries(
      Object.entries(result.data).filter(
        ([key, value]) => original[key] !== value,
      ),
    );
    if (!Object.keys(changes).length)
      return form.setError("root", {
        message: "Change at least one value before reviewing.",
      });
    return begin(
      "productUpdate",
      { expectedVersion: current.version, ...changes },
      current,
    );
  }

  return (
    <form
      className="manager-card admin-flow"
      onSubmit={form.handleSubmit(submit)}
      noValidate
    >
      <h2>{current ? "Edit loan product" : "New product details"}</h2>
      <div className="admin-input-grid">
        {!current && (
          <InputField
            form={form}
            name="code"
            label={labels.code}
            help="The bank stores the code in uppercase. It is permanent."
          />
        )}
        <InputField
          form={form}
          name="name"
          label={labels.name}
          maxLength={120}
        />
        <InputField
          form={form}
          name="description"
          label={labels.description}
          multiline
          maxLength={1000}
        />
        <InputField
          form={form}
          name="active"
          label={labels.active}
          options={[
            ["false", "Inactive"],
            ["true", "Active"],
          ]}
        />
      </div>
      <fieldset className="admin-fields admin-input-grid">
        <legend>Terms and eligibility</legend>
        {Object.entries(productTermFields).map(
          ([key, [unit, minimum, maximum, scale]]) => (
            <InputField
              key={key}
              form={form}
              name={key}
              label={labels[key]}
              inputMode={scale ? "decimal" : "numeric"}
              help={`${minimum} to ${maximum} ${unit}${scale ? `, up to ${scale} decimal places` : ""}.`}
              maxLength={32}
            />
          ),
        )}
      </fieldset>
      {form.formState.errors.root?.message && (
        <p role="alert" className="feedback-error">
          {form.formState.errors.root.message}
        </p>
      )}
      <div>
        <Button type="submit" disabled={busy}>
          Review loan product
        </Button>
      </div>
    </form>
  );
}

function ProductReview({ entry }) {
  const {
    context,
    intent: { body },
  } = entry;
  if (!context.current) return <DataPairs entries={productRows(body)} />;
  const { expectedVersion, active } = body;
  const before = productFields(context.current);
  return (
    <>
      <p>
        {context.current.code} · Version {expectedVersion}
      </p>
      {active !== undefined && (
        <p>
          {active
            ? "Activate this product for future applications."
            : "Deactivate this product for future applications. Existing loans retain their terms."}
        </p>
      )}
      <ValueChanges
        rows={Object.keys(context.proposed).map((key) => [
          labels[key],
          fieldValue(key, before[key]),
          fieldValue(key, context.proposed[key]),
        ])}
      />
    </>
  );
}

function ProductReceipt({ receipt }) {
  return (
    <>
      <p>
        {receipt.code} · Confirmed version {receipt.version} ·{" "}
        <Time value={receipt.updatedAt} />
      </p>
      <DataPairs entries={productRows(productFields(receipt))} />
      <Link to={productDetail(receipt.productId)}>Open current product</Link>
    </>
  );
}

export function NewLoanProduct() {
  return (
    <div className="admin-flow admin-finance">
      <Link to={productHome}>All loan products</Link>
      <BankOperation
        review={(entry) => <ProductReview entry={entry} />}
        receipt={({ receipt }) => <ProductReceipt receipt={receipt} />}
      >
        {(begin, busy) => <ProductForm begin={begin} busy={busy} />}
      </BankOperation>
    </div>
  );
}

export function LoanProduct() {
  const { productId } = useParams();
  const query = useAdminRead(productDetail(productId));
  const current = query.isError ? null : query.data;
  return (
    <div className="admin-flow admin-finance">
      <div className="admin-links">
        <Link to={productHome}>All loan products</Link>
        <Button variant="secondary" onClick={query.refresh}>
          Refresh current product
        </Button>
      </div>
      <ReadView query={query} heading="Loan product unavailable">
        {(data) => (
          <section className="manager-card admin-flow">
            <h2>{data.name}</h2>
            <p>
              {data.code} · Current version {data.version}
            </p>
            <DataPairs
              entries={[
                ["Created", <Time value={data.createdAt} />],
                ["Updated", <Time value={data.updatedAt} />],
                ...productRows(productFields(data)),
              ]}
            />
          </section>
        )}
      </ReadView>
      <BankOperation
        refresh={query.refresh}
        canEdit={Boolean(current)}
        review={(entry) => <ProductReview entry={entry} />}
        receipt={({ receipt }) => <ProductReceipt receipt={receipt} />}
      >
        {(begin, busy) =>
          current && (
            <ProductForm
              key={current.version}
              current={current}
              begin={begin}
              busy={busy || query.isFetching}
            />
          )
        }
      </BankOperation>
    </div>
  );
}
