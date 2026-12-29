const rupees = new Intl.NumberFormat("en-IN", { useGrouping: true });
const calendar = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium",
  timeZone: "UTC",
});
const instant = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Kolkata",
});
const preciseInstant = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium",
  timeStyle: "medium",
  timeZone: "Asia/Kolkata",
});

export function formatInr(value, wide = false) {
  if (value === "masked") return "₹ ••••••";
  if (typeof value === "number" && !Number.isSafeInteger(value))
    return "Unavailable";
  if (!["string", "number", "bigint"].includes(typeof value))
    return "Unavailable";
  const match = /^(-?)(\d{1,30})(?:\.(\d{1,2}))?$/.exec(String(value));
  if (!match && wide && /^\d{31,36}\.\d{2}$/.test(value)) {
    const [integer, fraction] = value.split(".");
    return `₹${rupees.format(BigInt(integer))}.${fraction}`;
  }
  if (!match) return "Unavailable";
  const [, sign, integer, fraction = ""] = match;
  return `${sign}₹${rupees.format(BigInt(integer))}.${fraction.padEnd(2, "0")}`;
}

export function formatBankDate(value, { seconds = false } = {}) {
  if (typeof value !== "string") return "Unavailable";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "Unavailable";
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return date.toISOString().slice(0, 10) === value
      ? calendar.format(date)
      : "Unavailable";
  }
  return /T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    ? (seconds ? preciseInstant : instant).format(date)
    : "Unavailable";
}
