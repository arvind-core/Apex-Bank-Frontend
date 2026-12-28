import { Button } from "@/shared/ui/button";
import { Field } from "@/shared/ui/form";
import { readable } from "./labels";

export function Filter({
  label,
  name,
  values,
  defaultValue = "",
  onChange,
  format = readable,
}) {
  return (
    <Field label={label}>
      <select
        name={name}
        className="input"
        defaultValue={defaultValue}
        onChange={onChange}
      >
        <option value="">All</option>
        {values.map((value) => (
          <option value={value} key={value}>
            {format(value)}
          </option>
        ))}
      </select>
    </Field>
  );
}
export function PageControls({ data, move }) {
  const { page, totalPages, totalElements } = data;
  if (!totalElements && page === 0) return null;
  if (page >= totalPages)
    return (
      <Button onClick={() => move(Math.max(0, totalPages - 1))}>
        Go to last available page
      </Button>
    );
  return (
    <div className="customer-actions">
      <Button
        variant="secondary"
        disabled={page === 0}
        onClick={() => move(page - 1)}
      >
        Previous page
      </Button>
      <span>
        Page {page + 1} of {totalPages} · {totalElements} results
      </span>
      <Button
        variant="secondary"
        disabled={page + 1 >= totalPages || page >= 1000}
        onClick={() => move(page + 1)}
      >
        Next page
      </Button>
    </div>
  );
}
