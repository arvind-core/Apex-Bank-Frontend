import { z } from "zod";
import { adminId, bankText, strip } from "../admin-fields";
import { utc } from "../history-paths";
import {
  decimalSchema,
  exactJson,
  fixed,
  instantNanos,
  instantRange,
  maxMoney,
  offsetInstant,
  responseDecimal,
} from "./exact";
import {
  cardDefaults,
  categories,
  categoryKeys,
  categoryPolicies,
  policies,
  policyKeys,
  policyVersionFloor,
} from "./policy-catalog";

const strict = z.strictObject;
const version = z.int().nonnegative();
const states = ["CONFIGURED", "UNCONFIGURED", "PARTIAL", "INVALID"];
export const rewardCategory = z
  .string()
  .regex(/^[A-Z][A-Z0-9_]{0,39}(?![\s\S])/, {
    message:
      "Use 1 to 40 uppercase ASCII letters, digits or underscores, starting with a letter.",
  });
// PolicyCatalog applies a code-point limit to typed settings. The established
// updates still apply the Java String.length limit.
const establishedPolicies = new Set([
  "debitCardPolicy",
  "creditCardPolicy",
  "trustScorePolicy",
  "loanValidityPolicy",
  "branchTransferValidityPolicy",
  "branchFundingPolicy",
  "profileChangeValidityPolicy",
]);
const reasonLimit = 500;
export const policyReasonMaxLength = (key) =>
  establishedPolicies.has(key) ? reasonLimit : reasonLimit * 2;
const reasonFits = (key, reason) =>
  (establishedPolicies.has(key) ? reason.length : [...reason].length) <=
  reasonLimit;

const policyReason = z
  .string()
  .min(1, "Enter a reason for the change.")
  .refine(
    (reason) =>
      reason === strip(reason) &&
      /[^\p{Z}]/u.test(reason) &&
      !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(reason),
    {
      message: "Enter a reason without control or formatting characters.",
    },
  );

const partialFields = {
  openingFundingPolicy: ["savings", "current"],
  accountClosurePolicy: ["requestValidityHours"],
  scheduledPaymentPolicy: [
    "minimumLeadSeconds",
    "maximumLeadSeconds",
    "maximumAmount",
    "maximumCount",
  ],
  transferPolicy: ["minimum", "maximum", "dailyMaximum", "otpThreshold"],
};
const readPath = (value, path) =>
  path === "$"
    ? value
    : path.split(".").reduce((item, segment) => item?.[segment], value);
export { readPath };

export function policySchemaField(field, wire = false) {
  const { inputType, minimum, maximum, fractionalDigits, options } = field;
  switch (inputType) {
    case "INTEGER":
      return z
        .int({ error: "Enter a whole number." })
        .min(minimum)
        .max(maximum);
    case "DECIMAL": {
      const schema = decimalSchema(fractionalDigits, minimum, maximum);
      return wire ? responseDecimal(schema, fractionalDigits) : schema;
    }
    case "BOOLEAN":
      return z.boolean({ error: "Choose Yes or No." });
    case "ENUM":
      return z.enum(options, { error: "Choose a verification method." });
  }
}

function shapeFor(key, wire) {
  const { fields } = policies[key];
  if (fields.$) return policySchemaField(fields.$, wire);
  const tree = {};
  for (const [path, field] of Object.entries(fields)) {
    if (field.inputType === "OBJECT") continue;
    const map = path.endsWith(".*");
    const segments = (map ? path.slice(0, -2) : path).split(".");
    const name = segments.pop();
    const target = segments.reduce(
      (tree, segment) => (tree[segment] ??= {}),
      tree,
    );
    let schema = policySchemaField(field, wire);
    if (map) {
      schema = z
        .record(rewardCategory, schema)
        .refine(
          (entries) => Object.keys(entries).length > 0,
          "Add at least one merchant category.",
        )
        .transform((entries) =>
          Object.fromEntries(
            Object.entries(entries).sort(([left], [right]) =>
              left < right ? -1 : left > right ? 1 : 0,
            ),
          ),
        );
    }
    const fallback = cardDefaults[key]?.[path];
    if (
      wire &&
      (partialFields[key]?.includes(path) ||
        (field.optional && fallback == null))
    ) {
      schema = schema.nullish().transform((value) => value ?? null);
    } else if (
      field.optional &&
      (fallback === null || key === "transferPolicy")
    ) {
      schema = schema.nullable();
    }
    target[name] = schema;
  }
  const compile = (object, group = "") =>
    strict(
      Object.fromEntries(
        Object.entries(object).map(([name, schema]) => {
          if (schema instanceof z.ZodType) return [name, schema];
          let nested = compile(schema, name);
          if (fields[name]?.optional && !group)
            nested = wire
              ? nested.nullish().transform((value) => value ?? null)
              : nested.nullable();
          return [name, nested];
        }),
      ),
    );
  return compile(tree);
}

function relationships(key, value, ctx) {
  if (ctx.issues.length) return;
  const issue = (path, message) =>
    ctx.addIssue({ code: "custom", path: path.split("."), message });
  const order = (low, high, message) => {
    const a = readPath(value, low);
    const b = readPath(value, high);
    if (
      a != null &&
      b != null &&
      (typeof a === "string" ? fixed(a, 2) > fixed(b, 2) : a > b)
    )
      issue(high, message);
  };
  switch (key) {
    case "debitCardPolicy":
      for (const region of ["domestic", "international"]) {
        const transaction = region + "Transaction";
        const monthly = region + "Monthly";
        for (const path of [transaction, monthly]) {
          order(
            path + ".minimum",
            path + ".defaultAmount",
            "The default must be at least the minimum.",
          );
          order(
            path + ".defaultAmount",
            path + ".maximum",
            "The maximum must be at least the default.",
          );
        }
        order(
          transaction + ".defaultAmount",
          monthly + ".defaultAmount",
          "The monthly default must cover the transaction default.",
        );
        order(
          transaction + ".minimum",
          monthly + ".maximum",
          "The monthly maximum must cover the transaction minimum.",
        );
      }
      break;
    case "creditCardPolicy":
      order(
        "minimumAge",
        "maximumAge",
        "Maximum age must be at least the minimum age.",
      );
      order(
        "creditLimit.minimum",
        "creditLimit.initial",
        "Initial credit must be at least the minimum.",
      );
      order(
        "creditLimit.initial",
        "creditLimit.maximum",
        "Maximum credit must be at least the initial credit.",
      );
      if (value.rewards) {
        const cap = fixed(value.creditLimit.maximum, 2);
        const conversion = fixed(value.rewards.inrPerPoint, 2);
        for (const [category, rate] of Object.entries(
          value.rewards.pointsPerRupee,
        )) {
          const points = (cap * fixed(rate, 4)) / 1000000n;
          if (
            points > 9223372036854775807n ||
            points * conversion > fixed(maxMoney, 2)
          )
            issue(
              "rewards.pointsPerRupee." + category,
              "This reward rate and conversion exceed the supported range at the maximum credit limit.",
            );
        }
      }
      break;
    case "branchFundingPolicy":
      order(
        "minimum",
        "maximum",
        "Maximum funding must be at least the minimum.",
      );
      break;
    case "customerOtpPolicy":
      if (value.resendCooldownSeconds >= value.validitySeconds)
        issue(
          "resendCooldownSeconds",
          "Resend cooldown must be shorter than validity.",
        );
      break;
    case "scheduledPaymentPolicy":
      order(
        "minimumLeadSeconds",
        "maximumLeadSeconds",
        "Maximum lead time must be at least the minimum.",
      );
      break;
    case "transferPolicy":
      for (const path of [
        "maximum",
        "dailyMaximum",
        "accountIfsc.maximum",
        "ownAccount.maximum",
        "upi.maximum",
      ])
        order(
          "minimum",
          path,
          "This limit must be at least the global minimum.",
        );
      break;
  }
}

const readValues = new Map();
const writeValues = new Map();
for (const key of policyKeys) {
  for (const [schemas, wire] of [
    [readValues, true],
    [writeValues, false],
  ]) {
    schemas.set(
      key,
      shapeFor(key, wire).superRefine((value, ctx) =>
        relationships(key, value, ctx),
      ),
    );
  }
}
export const policyValue = (key) => writeValues.get(key);

export function configurationBody(key) {
  const value = policyValue(key);
  return (
    value &&
    strict({
      value,
      expectedVersion: version
        .min(policyVersionFloor(key))
        .max(Number.MAX_SAFE_INTEGER - 1),
      reason: policyReason.refine(
        (reason) => reasonFits(key, reason),
        establishedPolicies.has(key)
          ? "Use at most 500 UTF-16 code units."
          : "Use at most 500 Unicode code points.",
      ),
    })
  );
}

export function configurationJson(key, body) {
  const { fields } = policies[key];
  const decimals = new WeakMap();
  for (const [path, field] of Object.entries(fields)) {
    if (field.inputType !== "DECIMAL") continue;
    const segments = ("value." + (path === "$" ? "" : path))
      .replace(/\.$/, "")
      .split(".");
    const name = segments.pop();
    const parent = segments.reduce(
      (object, property) => object?.[property],
      body,
    );
    if (parent == null) continue;
    const keys = decimals.get(parent) ?? new Set();
    if (name === "*") Object.keys(parent).forEach((key) => keys.add(key));
    else keys.add(name);
    decimals.set(parent, keys);
  }
  return exactJson(body, (parent, key) => decimals.get(parent)?.has(key));
}

export const historyFilters = strict({
  settingKey: z.enum(policyKeys).optional(),
  category: z.enum(categoryKeys).optional(),
  actorId: adminId.optional(),
  from: offsetInstant.optional(),
  to: offsetInstant.optional(),
  version: version.positive().optional(),
  beforeVersion: version.positive().optional(),
}).refine(instantRange, { message: "The end must be after the start." });

function parseMetadataField(raw, path, expected) {
  const bound = (value) => {
    if (value === null) return z.null();
    if (expected.inputType === "INTEGER") return z.literal(value);
    const schema = decimalSchema(expected.fractionalDigits, value, value);
    return responseDecimal(schema, expected.fractionalDigits);
  };
  return strict({
    path: z.literal(path),
    inputType: z.literal(expected.inputType),
    unit: expected.unit === null ? z.null() : z.literal(expected.unit),
    minimum: bound(expected.minimum),
    maximum: bound(expected.maximum),
    fractionalDigits:
      expected.fractionalDigits === null
        ? z.null()
        : z.literal(expected.fractionalDigits),
    optional: z.literal(expected.optional),
    options: z.tuple(expected.options.map((option) => z.literal(option))),
  }).safeParse(raw).success;
}

function setting(key, raw, receipt = false) {
  const spec = policies[key];
  const valueSchema = readValues.get(key);
  const base = {
    settingKey: z.literal(key),
    displayName: bankText(150),
    description: bankText(500),
    inputType: z.literal(spec.type),
    configurable: z.literal(true),
    affectsFutureOperationsOnly: z.literal(spec.future),
    version,
    value: receipt ? valueSchema : valueSchema.nullish(),
  };
  if (receipt) return strict(base).safeParse(raw).data;
  const result = strict({
    ...base,
    category: z.literal(spec.category),
    state: z.enum(states),
    effect: bankText(600),
    fields: z.array(z.unknown()),
    rules: z.tuple(spec.rules.map((rule) => z.literal(rule))),
  }).safeParse(raw).data;
  if (!result) return null;
  const paths = Object.entries(spec.fields);
  if (
    paths.length !== result.fields.length ||
    paths.some(
      ([path, field], index) =>
        !parseMetadataField(result.fields[index], path, field),
    )
  )
    return null;
  const complete =
    result.value != null &&
    (partialFields[key] ?? []).every(
      (path) => readPath(result.value, path) != null,
    );
  if (
    (result.state === "CONFIGURED" && !complete) ||
    (result.state === "PARTIAL" && (complete || result.value == null)) ||
    (["UNCONFIGURED", "INVALID"].includes(result.state) && result.value != null)
  )
    return null;
  return {
    ...result,
    value: result.value ?? null,
    fields: paths.map(([path, field]) => ({ path, ...field })),
  };
}

const historyBase = strict({
  settingKey: z.enum(policyKeys),
  version: version.positive(),
  actorId: adminId.nullish(),
  previousValue: z.unknown().optional(),
  value: z.unknown().optional(),
  reason: bankText(reasonLimit * 2),
  changedAt: utc,
});

function history(raw, filters) {
  if (!Array.isArray(raw) || raw.length > 100) return null;
  let previousVersion = filters.beforeVersion ?? Infinity;
  const rows = [];
  for (const item of raw) {
    const row = historyBase.safeParse(item).data;
    if (
      !row ||
      !reasonFits(row.settingKey, row.reason) ||
      row.version >= previousVersion ||
      (filters.version !== undefined && row.version !== filters.version) ||
      (filters.settingKey && row.settingKey !== filters.settingKey) ||
      (filters.category &&
        policies[row.settingKey].category !== filters.category) ||
      (filters.actorId && row.actorId !== filters.actorId) ||
      (filters.from &&
        instantNanos(row.changedAt) < instantNanos(filters.from)) ||
      (filters.to && instantNanos(row.changedAt) >= instantNanos(filters.to))
    )
      return null;
    const schema = readValues.get(row.settingKey).nullish();
    const old = schema.safeParse(row.previousValue);
    const current = schema.safeParse(row.value);
    if (!old.success || !current.success || current.data == null) return null;
    rows.push({
      ...row,
      actorId: row.actorId ?? null,
      previousValue: old.data ?? null,
      value: current.data,
    });
    previousVersion = row.version;
  }
  return rows;
}

export function configurationResponse(spec, args, raw, context) {
  switch (spec.kind) {
    case "configCatalog":
      return z
        .tuple(
          categoryKeys.map((category) =>
            strict({
              category: z.literal(category),
              displayName: z.literal(categories[category]),
            }),
          ),
        )
        .safeParse(raw).data;
    case "configCategory": {
      const keys = categoryPolicies(spec.category);
      if (!Array.isArray(raw) || raw.length !== keys.length) return null;
      const rows = keys.map((key, index) => setting(key, raw[index]));
      return rows.every((row) => row && row.version === rows[0].version)
        ? rows
        : null;
    }
    case "configSetting":
      return setting(spec.settingKey, raw);
    case "configHistory":
      return history(raw, args.params ?? {});
    case "configUpdate": {
      const result = setting(spec.settingKey, raw, true);
      const current = context?.current;
      return result &&
        current &&
        result.version === args.body.expectedVersion + 1 &&
        [
          "displayName",
          "description",
          "inputType",
          "configurable",
          "affectsFutureOperationsOnly",
        ].every((key) => result[key] === current[key]) &&
        JSON.stringify(result.value) ===
          JSON.stringify(policyValue(spec.settingKey).parse(args.body.value))
        ? result
        : null;
    }
  }
}
