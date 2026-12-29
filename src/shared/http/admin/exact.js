import { z } from "zod";
import { bankDecimal } from "../manager-response";
import { calendarDay } from "../payment-paths";

class NumericToken {
  constructor(source) {
    this.source = source;
  }
}

export function readExactJson(source) {
  try {
    if (typeof source !== "string") return undefined;
    return JSON.parse(source, (_, value, context) => {
      if (typeof value !== "number") return value;
      if (!context?.source) throw new TypeError("Missing numeric token");
      return /^-?\d+$/.test(context.source) && Number.isSafeInteger(value)
        ? value
        : new NumericToken(context.source);
    });
  } catch {
    return undefined;
  }
}

export function exactJson(body, decimalFields) {
  return JSON.stringify(body, function (key, value) {
    return decimalFields(this, key) && typeof value === "string"
      ? JSON.rawJSON(value)
      : value;
  });
}

export function fixed(value, scale) {
  return BigInt(
    value.replace(".", "") +
      "0".repeat(scale - (value.split(".")[1]?.length ?? 0)),
  );
}

export const maxMoney = "99999999999999999.99";

export function decimalSchema(scale, minimum, maximum) {
  return z.string().refine(
    (value) => {
      const match = /^(?:0|[1-9]\d{0,16})(?:\.(\d{1,4}))?(?![\s\S])/.exec(
        value,
      );
      return Boolean(
        match &&
        (match[1]?.length ?? 0) === scale &&
        fixed(value, scale) >= fixed(String(minimum), scale) &&
        fixed(value, scale) <= fixed(String(maximum), scale),
      );
    },
    {
      message: `Enter a value from ${minimum} through ${maximum} with up to ${scale} decimal places.`,
    },
  );
}

export const responseDecimal = (schema, scale) =>
  z.preprocess((value) => {
    const token =
      value instanceof NumericToken
        ? value.source
        : typeof value === "number"
          ? String(value)
          : null;
    if (token === null) return undefined;
    try {
      return bankDecimal(token, scale);
    } catch {
      return undefined;
    }
  }, schema);

export function decimalInput(value, scale) {
  const text = value.trim();
  const match = /^(\d{1,17})(?:\.(\d{1,4}))?$/.exec(text);
  return match && (match[2]?.length ?? 0) <= scale
    ? bankDecimal(text, scale)
    : text;
}

export const integerInput = (value) =>
  /^-?\d{1,16}$/.test(value.trim()) ? Number(value.trim()) : value;

const offsetPattern =
  /^(\d{4}-\d\d-\d\d)T((?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)(?:\.(\d{1,9}))?(Z|[+-]\d\d:\d\d)$/;

// Use integer nanoseconds for comparisons so offset conversion and boundary
// validation retain all nine fractional digits supported by the bank.
export function instantNanos(value) {
  const match = offsetPattern.exec(value);
  if (!match || !calendarDay.safeParse(match[1]).success) return null;
  const [, day, time, fraction = "", zone] = match;
  if (zone !== "Z") {
    const hours = Number(zone.slice(1, 3));
    const minutes = Number(zone.slice(4));
    if (hours > 18 || minutes > 59 || (hours === 18 && minutes)) return null;
  }
  const millis = Date.parse(`${day}T${time}${zone}`);
  return Number.isFinite(millis)
    ? BigInt(millis) * 1000000n + BigInt(fraction.padEnd(9, "0"))
    : null;
}

export const offsetInstant = z
  .string()
  .refine((value) => instantNanos(value) !== null, {
    message: "Enter a valid date and time.",
  });
export const instantRange = ({ from, to }) =>
  !from ||
  !to ||
  (instantNanos(from) !== null &&
    instantNanos(to) !== null &&
    instantNanos(from) < instantNanos(to));
