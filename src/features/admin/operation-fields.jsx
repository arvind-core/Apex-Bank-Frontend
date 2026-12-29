import { Field, Input } from "@/shared/ui/form";
import { DataPairs } from "./read-ui";

export function ValueChanges({ rows, complete = false }) {
  const changed = rows.filter(
    ([, oldValue, value]) => complete || oldValue !== value,
  );
  return (
    <DataPairs
      entries={changed.map(([name, previous, proposed]) => [
        name,
        previous === undefined ? (
          proposed
        ) : (
          <>
            {previous} → {proposed}
          </>
        ),
      ])}
    />
  );
}

export function InputField({ form, name, label, options, help, ...props }) {
  const error = name
    .split(".")
    .reduce((value, key) => value?.[key], form.formState.errors)?.message;
  const registration = form.register(name);
  return (
    <Field label={label} help={help} error={error}>
      {options ? (
        <select className="input" {...registration} {...props}>
          {options.map(([value, text]) => (
            <option value={value} key={value}>
              {text}
            </option>
          ))}
        </select>
      ) : props.multiline ? (
        <textarea
          className="input admin-textarea"
          {...registration}
          maxLength={props.maxLength}
          rows={3}
        />
      ) : (
        <Input {...registration} {...props} />
      )}
    </Field>
  );
}
