import { cloneElement, useId } from "react";
import { cn } from "./utils";

export function Input({ className, ...props }) {
  return <input className={cn("input", className)} {...props} />;
}

export function Field({ label, help, error, children }) {
  const id = useId();
  const descriptions = [help && `${id}-help`, error && `${id}-error`]
    .filter(Boolean)
    .join(" ");
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {cloneElement(children, {
        id,
        "aria-invalid": Boolean(error),
        "aria-describedby": descriptions || undefined,
      })}
      {help && (
        <p id={`${id}-help`} className="muted">
          {help}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className="feedback-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
