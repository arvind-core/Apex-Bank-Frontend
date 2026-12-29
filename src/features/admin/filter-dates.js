const indiaOffset = 330 * 60000;

export function fromIndiaInput(value) {
  if (!value) return undefined;
  return value + (value.length === 16 ? ":00" : "") + "+05:30";
}

export function toIndiaInput(value) {
  return value
    ? new Date(Date.parse(value) + indiaOffset).toISOString().slice(0, 19)
    : "";
}

export function dateFilters(values) {
  return Object.fromEntries(
    Object.entries({
      ...values,
      from: fromIndiaInput(values.from),
      to: fromIndiaInput(values.to),
    }).filter(([, value]) => value !== "" && value !== undefined),
  );
}
