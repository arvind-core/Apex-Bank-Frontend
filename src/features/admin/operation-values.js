import { formatInr } from "@/shared/format";

export const words = (name) =>
  name
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/(^| )\w/g, (letter) => letter.toUpperCase())
    .replace(/\b(?:Inr|Otp|Ist|Upi|Ifsc)\b/g, (word) => word.toUpperCase());

export function showValue(value, unit, empty = "Unavailable") {
  if (value === null || value === undefined) return empty;
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (unit === "INR") return formatInr(value, true);
  if (unit === "percent") return value + "%";
  return String(value);
}

export function putErrors(form, issues, resolve = (path) => path.join(".")) {
  issues.forEach((issue, index) =>
    form.setError(
      resolve(issue.path) || "root",
      {
        type: "validation",
        message: issue.message,
      },
      { shouldFocus: index === 0 },
    ),
  );
}
