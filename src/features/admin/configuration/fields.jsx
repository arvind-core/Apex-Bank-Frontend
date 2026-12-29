import { useFieldArray, useForm, useWatch } from "react-hook-form";
import { Button } from "@/shared/ui/button";
import { decimalInput, integerInput } from "@/shared/http/admin/exact";
import { cardDefaults, policies } from "@/shared/http/admin/policy-catalog";
import {
  configurationBody,
  policyReasonMaxLength,
  readPath,
  rewardCategory,
} from "@/shared/http/admin/configuration";
import { strip } from "@/shared/http/admin-fields";
import { DataPairs } from "../read-ui";
import { InputField } from "../operation-fields";
import { putErrors, showValue, words } from "../operation-values";

const groupNames = {
  accountIfsc: "Account and IFSC",
  ownAccount: "Own account",
  upi: "UPI",
  domesticTransaction: "Domestic per transaction",
  domesticMonthly: "Domestic monthly",
  internationalTransaction: "International per transaction",
  internationalMonthly: "International monthly",
};
const groupLabel = (key) => groupNames[key] ?? words(key);
const nullMeaning = {
  "transferPolicy.dailyCount": "No count cap",
  "transferPolicy.accountIfsc.maximum": "Uses global maximum",
  "transferPolicy.ownAccount.maximum": "Uses global maximum",
  "transferPolicy.upi.maximum": "Uses global maximum",
  "debitCardPolicy.limitRequestValidityHours": "No validity period configured",
  "creditCardPolicy.rewards": "Rewards unavailable",
};
const leafName = (path, scalarLabel) =>
  path === "$" ? scalarLabel : words(path.split(".").at(-1));
const inputName = (index) => "fields.f" + index;
const plain = (value) => (value == null ? "" : String(value));

function displayPolicyValue(key, field, value) {
  const empty = nullMeaning[key + "." + field.path];
  return showValue(value, field.unit, empty ?? "Unconfigured");
}

function policyRows(key, value, displayName) {
  if (value == null) return [];
  return Object.entries(policies[key].fields).flatMap(([path, field]) => {
    const meta = { ...field, path };
    if (path.startsWith("rewards.") && !value.rewards) return [];
    if (path === "rewards")
      return !value.rewards
        ? [["Rewards", nullMeaning[key + ".rewards"]]]
        : [["Rewards", "Available"]];
    if (path === "rewards.pointsPerRupee.*")
      return Object.entries(value.rewards.pointsPerRupee).map(
        ([category, rate]) => ["Rewards · " + category, rate + " points/INR"],
      );
    const [group] = path.split(".");
    const title =
      (path.includes(".") ? groupLabel(group) + " · " : "") +
      leafName(path, displayName);
    const current = readPath(value, path);
    return [[title, displayPolicyValue(key, meta, current)]];
  });
}

export function PolicyValues({
  settingKey,
  value,
  displayName,
  empty = "No value recorded.",
}) {
  if (value == null) return <p className="muted">{empty}</p>;
  return <DataPairs entries={policyRows(settingKey, value, displayName)} />;
}

export function PolicyChanges({ settingKey, current, proposed, displayName }) {
  const before = new Map(policyRows(settingKey, current, displayName));
  const after = new Map(policyRows(settingKey, proposed, displayName));
  const names = new Set([...before.keys(), ...after.keys()]);
  return (
    <DataPairs
      entries={Array.from(names)
        .filter((name) => before.get(name) !== after.get(name))
        .map((name) => [
          name,
          <>
            {before.get(name) ?? "Unconfigured"} →{" "}
            {after.get(name) ?? "Unconfigured"}
          </>,
        ])}
    />
  );
}

function inputHelp(key, field) {
  const defaultValue = cardDefaults[key]?.[field.path];
  const parts = [];
  if (field.minimum !== null)
    parts.push(
      `${field.minimum} to ${field.maximum} ${field.unit}${field.fractionalDigits ? `, up to ${field.fractionalDigits} decimal places` : ""}.`,
    );
  if (defaultValue != null)
    parts.push(
      "Leave blank to use the bank default of " +
        showValue(defaultValue, field.unit) +
        ".",
    );
  else if (nullMeaning[key + "." + field.path])
    parts.push(
      "Leave blank for “" +
        nullMeaning[key + "." + field.path].toLowerCase() +
        ".”",
    );
  return parts.join(" ");
}

function PolicyInput({ form, setting, field, index }) {
  const label = leafName(field.path, setting.displayName);
  const name = inputName(index);
  const help = inputHelp(setting.settingKey, field);
  const choices =
    field.inputType === "BOOLEAN"
      ? [
          ["", "Choose"],
          ["true", "Yes"],
          ["false", "No"],
        ]
      : field.inputType === "ENUM"
        ? [
            ["", "Choose"],
            ...field.options.map((value) => [
              value,
              value === "EMAIL_OTP" ? "Email verification code" : "Session",
            ]),
          ]
        : undefined;
  return (
    <InputField
      form={form}
      name={name}
      label={label}
      help={help}
      options={choices}
      inputMode={
        field.inputType === "DECIMAL"
          ? "decimal"
          : field.minimum < 0
            ? "text"
            : "numeric"
      }
      maxLength={32}
    />
  );
}

function RewardRates({ setting, form, enabled }) {
  const { fields, append, remove } = useFieldArray({
    control: form.control,
    name: "rewardRates",
  });
  const fieldsForRewards = setting.fields
    .map((field, index) => ({ field, index }))
    .filter(
      ({ field }) =>
        field.path.startsWith("rewards.") && !field.path.endsWith(".*"),
    );
  return (
    <fieldset className="admin-fields admin-flow">
      <legend>Rewards</legend>
      <InputField
        form={form}
        name="rewards"
        label="Reward program"
        options={[
          ["", "Choose"],
          ["yes", "Available"],
          ["no", "Unavailable"],
        ]}
      />
      {enabled === "yes" && (
        <>
          <div className="admin-input-grid">
            {fieldsForRewards.map(({ field, index }) => (
              <PolicyInput
                key={field.path}
                form={form}
                setting={setting}
                field={field}
                index={index}
              />
            ))}
          </div>
          <p className="muted">
            Enter merchant categories in uppercase ASCII. Points per rupee
            support four decimal places.
          </p>
          {fields.map((row, index) => (
            <fieldset className="admin-fields admin-input-grid" key={row.id}>
              <legend>Merchant category {index + 1}</legend>
              <InputField
                form={form}
                name={`rewardRates.${index}.category`}
                label="Category code"
                maxLength={40}
              />
              <InputField
                form={form}
                name={`rewardRates.${index}.rate`}
                label="Points per rupee"
                inputMode="decimal"
                maxLength={32}
              />
              <Button
                type="button"
                variant="secondary"
                onClick={() => remove(index)}
              >
                Remove category
              </Button>
            </fieldset>
          ))}
          {form.formState.errors.rewardRates?.message && (
            <p role="alert" className="feedback-error">
              {form.formState.errors.rewardRates.message}
            </p>
          )}
          <div>
            <Button
              type="button"
              variant="secondary"
              onClick={() => append({ category: "", rate: "" })}
            >
              Add merchant category
            </Button>
          </div>
        </>
      )}
    </fieldset>
  );
}

function getDraft(setting, data) {
  const { settingKey, fields } = setting;
  const fallbacks = cardDefaults[settingKey] ?? {};
  const object = {};
  const errors = [];
  let scalar;
  for (const [index, field] of fields.entries()) {
    const { path, inputType, fractionalDigits } = field;
    if (path.startsWith("rewards.") && data.rewards !== "yes") continue;
    if (path === "rewards") {
      if (!data.rewards)
        errors.push({
          path: ["rewards"],
          message: "Choose whether rewards are available.",
        });
      object.rewards = data.rewards === "yes" ? {} : null;
      continue;
    }
    if (path.endsWith(".*")) {
      const rates = new Map();
      for (const [rateIndex, row] of data.rewardRates.entries()) {
        if (
          !rewardCategory.safeParse(row.category).success ||
          rates.has(row.category)
        ) {
          errors.push({
            path: ["rewardRates", rateIndex, "category"],
            message: rates.has(row.category)
              ? "This category already has a rate."
              : "Use uppercase ASCII letters, digits or underscores, starting with a letter.",
          });
          continue;
        }
        rates.set(row.category, decimalInput(row.rate, fractionalDigits));
      }
      object.rewards.pointsPerRupee = Object.fromEntries(rates);
      continue;
    }
    const raw = data.fields["f" + index];
    const value =
      raw === "" && field.optional
        ? (fallbacks[path] ?? null)
        : inputType === "DECIMAL"
          ? decimalInput(raw, fractionalDigits)
          : inputType === "INTEGER"
            ? integerInput(raw)
            : inputType === "BOOLEAN" && raw !== ""
              ? raw === "true"
              : raw;
    if (path === "$") scalar = value;
    else {
      const parts = path.split(".");
      const name = parts.pop();
      const parent = parts.reduce(
        (node, segment) => (node[segment] ??= {}),
        object,
      );
      parent[name] = value;
    }
  }
  return { value: scalar ?? object, errors };
}

export function PolicyEditor({ setting, begin, busy }) {
  const { settingKey, fields, value } = setting;
  const form = useForm({
    defaultValues: {
      fields: Object.fromEntries(
        fields.map((field, index) => [
          "f" + index,
          plain(readPath(value, field.path)),
        ]),
      ),
      rewards: value == null ? "" : value.rewards ? "yes" : "no",
      rewardRates: Object.entries(value?.rewards?.pointsPerRupee ?? {}).map(
        ([category, rate]) => ({ category, rate }),
      ),
      reason: "",
    },
  });
  const rewards = useWatch({ control: form.control, name: "rewards" });
  const groups = new Map();
  for (const [index, field] of fields.entries()) {
    if (field.path === "rewards" || field.path.startsWith("rewards.")) continue;
    const group = field.path.includes(".") ? field.path.split(".")[0] : "";
    const list = groups.get(group) ?? [];
    list.push({ field, index });
    groups.set(group, list);
  }

  function submit(data) {
    form.clearErrors();
    const draft = getDraft(setting, data);
    if (draft.errors.length) return putErrors(form, draft.errors);
    const parsed = configurationBody(settingKey).safeParse({
      value: draft.value,
      expectedVersion: setting.version,
      reason: strip(data.reason),
    });
    if (!parsed.success)
      return putErrors(form, parsed.error.issues, (path) => {
        const name = path.slice(1).join(".") || "$";
        if (path[0] === "reason") return "reason";
        if (path[0] === "expectedVersion") return "root";
        if (name.startsWith("rewards.pointsPerRupee")) {
          const index = data.rewardRates.findIndex(
            (row) => row.category === path.at(-1),
          );
          return index < 0 ? "rewardRates" : `rewardRates.${index}.rate`;
        }
        if (name === "rewards") return "rewards";
        const index = fields.findIndex((field) => field.path === name);
        return index === -1 ? "root" : inputName(index);
      });
    return begin("configUpdate", parsed.data, setting);
  }

  return (
    <form
      className="manager-card admin-flow"
      onSubmit={form.handleSubmit(submit)}
      noValidate
    >
      <h2>Edit policy</h2>
      {Array.from(groups, ([group, rows]) => (
        <fieldset className="admin-fields admin-input-grid" key={group}>
          {group && <legend>{groupLabel(group)}</legend>}
          {rows.map(({ field, index }) => (
            <PolicyInput
              key={field.path}
              form={form}
              setting={setting}
              field={field}
              index={index}
            />
          ))}
        </fieldset>
      ))}
      {settingKey === "creditCardPolicy" && (
        <RewardRates setting={setting} form={form} enabled={rewards} />
      )}
      <InputField
        form={form}
        name="reason"
        label="Change reason"
        multiline
        maxLength={policyReasonMaxLength(settingKey)}
      />
      {form.formState.errors.root?.message && (
        <p role="alert" className="feedback-error">
          {form.formState.errors.root.message}
        </p>
      )}
      <div>
        <Button type="submit" disabled={busy}>
          Review policy change
        </Button>
      </div>
    </form>
  );
}
