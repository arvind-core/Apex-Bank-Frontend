import { Button } from "@/shared/ui/button";
import { InputField } from "./operation-fields";

export function DateRange({ form, required }) {
  return (
    <>
      <InputField
        form={form}
        name="from"
        label="From (IST)"
        type="datetime-local"
        step="1"
        required={required}
        help="Inclusive start in India Standard Time."
      />
      <InputField
        form={form}
        name="to"
        label="To (IST)"
        type="datetime-local"
        step="1"
        required={required}
        help="Exclusive end in India Standard Time."
      />
    </>
  );
}

export function FilterActions({ reset, label = "Apply filters" }) {
  return (
    <div className="admin-links">
      <Button type="submit">{label}</Button>
      <Button type="button" variant="secondary" onClick={reset}>
        Clear filters
      </Button>
    </div>
  );
}
