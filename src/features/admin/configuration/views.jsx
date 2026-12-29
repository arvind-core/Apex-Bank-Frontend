import { useState } from "react";
import { useForm } from "react-hook-form";
import { Link, useParams } from "react-router";
import { Button } from "@/shared/ui/button";
import { StatePanel } from "@/shared/ui/feedback";
import { historyFilters } from "@/shared/http/admin/configuration";
import {
  categories,
  categoryKeys,
  policyKeys,
  policyVersionFloor,
} from "@/shared/http/admin/policy-catalog";
import {
  configurationCategories,
  configurationCategory,
  configurationHistory,
  configurationHome,
  configurationSetting,
  productHome,
} from "@/shared/navigation/admin-paths";
import { BankOperation } from "../operation";
import { DateRange, FilterActions } from "../filter-fields";
import { dateFilters } from "../filter-dates";
import { InputField } from "../operation-fields";
import { putErrors, words } from "../operation-values";
import { useAdminRead } from "../queries";
import { ReadView, Ref, Status, Time } from "../read-ui";
import { PolicyChanges, PolicyEditor, PolicyValues } from "./fields";

const stateText = {
  CONFIGURED: "The bank has a complete value for this policy.",
  UNCONFIGURED: "The bank has no stored value for this policy.",
  PARTIAL:
    "The bank has stored only part of this policy. Supply all required values to complete it.",
  INVALID:
    "The bank could not use the stored value. Supply a complete replacement.",
};

export function ConfigurationCatalog() {
  const query = useAdminRead(configurationCategories);
  return (
    <div className="admin-flow admin-finance">
      <div className="admin-links">
        <Link to={configurationHistory}>View configuration history</Link>
        <Link to={productHome}>Manage loan products</Link>
        <Button variant="secondary" onClick={query.refresh}>
          Refresh catalog
        </Button>
      </div>
      <ReadView query={query} heading="Configuration catalog unavailable">
        {(data) => (
          <ul className="admin-catalog">
            {data.map(({ category, displayName }) => (
              <li key={category}>
                <Link
                  className="manager-card"
                  to={configurationCategory(category)}
                >
                  {displayName}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </ReadView>
    </div>
  );
}

export function ConfigurationCategory() {
  const { category } = useParams();
  const query = useAdminRead(configurationCategory(category) + "/settings");
  return (
    <div className="admin-flow admin-finance">
      <div className="admin-links">
        <Link to={configurationHome}>All categories</Link>
        {category === "loans" && (
          <Link to={productHome}>Manage loan products</Link>
        )}
        <Button variant="secondary" onClick={query.refresh}>
          Refresh category
        </Button>
      </div>
      <ReadView query={query} heading="Configuration category unavailable">
        {(data) => (
          <>
            <h2>{categories[category]}</h2>
            <p>Bank configuration version {data[0].version}</p>
            {data.map((setting) => (
              <section
                className="manager-card admin-flow"
                key={setting.settingKey}
              >
                <h3>
                  <Link to={configurationSetting(setting.settingKey)}>
                    {setting.displayName}
                  </Link>
                </h3>
                <p>{setting.description}</p>
                <div>
                  <Status value={setting.state} />
                </div>
              </section>
            ))}
          </>
        )}
      </ReadView>
    </div>
  );
}

export function ConfigurationSetting() {
  const { settingKey } = useParams();
  const query = useAdminRead(configurationSetting(settingKey));
  const data = query.isError ? null : query.data;
  return (
    <div className="admin-flow admin-finance">
      <div className="admin-links">
        {data && (
          <Link to={configurationCategory(data.category)}>
            {categories[data.category]}
          </Link>
        )}
        <Link to={configurationHistory}>View configuration history</Link>
        <Button variant="secondary" onClick={query.refresh}>
          Refresh current policy
        </Button>
      </div>
      <ReadView query={query} heading="Current policy unavailable">
        {(setting) => (
          <section className="manager-card admin-flow">
            <h2>Current {setting.displayName}</h2>
            <p>{setting.description}</p>
            <div>
              <Status value={setting.state} />
            </div>
            <p>{stateText[setting.state]}</p>
            <p>Bank configuration version {setting.version}</p>
            <p>{setting.effect}</p>
            {settingKey === "trustScorePolicy" && (
              <p>A zero weight disables that adjustment.</p>
            )}
            {settingKey === "transferPolicy" && (
              <p>
                Each rail uses the lower of its limit and the global maximum.
              </p>
            )}
            {settingKey === "debitCardPolicy" &&
              setting.value?.requireManagerApprovalForLimitIncrease &&
              setting.value.limitRequestValidityHours == null && (
                <p>
                  Requests for limit increases require a configured validity
                  period when Manager approval is enabled.
                </p>
              )}
            {setting.rules.length > 0 && (
              <ul className="admin-rule-list">
                {setting.rules.map((rule) => (
                  <li key={rule}>{rule}</li>
                ))}
              </ul>
            )}
            {setting.value !== null && <PolicyValues {...setting} />}
            {setting.version < policyVersionFloor(settingKey) && (
              <p>
                Bank operations must initialize a supported configuration
                version before editing this policy.
              </p>
            )}
          </section>
        )}
      </ReadView>
      <BankOperation
        refresh={query.refresh}
        canEdit={Boolean(
          data && data.version >= policyVersionFloor(settingKey),
        )}
        review={({ context: { current }, intent: { body } }) => (
          <>
            <p>Bank configuration version {body.expectedVersion}</p>
            <p>{current.effect}</p>
            <PolicyChanges
              settingKey={settingKey}
              current={current.value}
              proposed={body.value}
              displayName={current.displayName}
            />
            <p>
              <strong>Change reason</strong> {body.reason}
            </p>
          </>
        )}
        receipt={({ receipt, intent }) => (
          <>
            <p>
              {receipt.displayName} was committed at bank configuration version{" "}
              {receipt.version}.
            </p>
            <PolicyValues {...receipt} />
            <p>
              <strong>Change reason</strong> {intent.body.reason}
            </p>
          </>
        )}
      >
        {(begin, busy) =>
          data && (
            <PolicyEditor
              key={data.version}
              setting={data}
              begin={begin}
              busy={busy || query.isFetching}
            />
          )
        }
      </BankOperation>
    </div>
  );
}

export function ConfigurationHistory() {
  const form = useForm({
    defaultValues: {
      category: "",
      settingKey: "",
      actorId: "",
      version: "",
      from: "",
      to: "",
    },
  });
  const [filters, setFilters] = useState({});
  const [trail, setTrail] = useState([]);
  const beforeVersion = trail.at(-1);
  const query = useAdminRead(configurationHistory, {
    ...filters,
    ...(beforeVersion && { beforeVersion }),
  });
  function submit(values) {
    const params = dateFilters(values);
    if (params.version !== undefined && /^\d{1,16}$/.test(params.version))
      params.version = Number(params.version);
    const result = historyFilters.safeParse(params);
    if (!result.success)
      return putErrors(form, result.error.issues, (path) => path[0] || "to");
    setFilters(result.data);
    setTrail([]);
  }
  return (
    <div className="admin-flow admin-finance">
      <form
        className="manager-card admin-flow"
        onSubmit={form.handleSubmit(submit)}
        noValidate
        aria-label="Configuration history filters"
      >
        <div className="admin-input-grid">
          <InputField
            form={form}
            name="category"
            label="Category"
            options={[
              ["", "All categories"],
              ...categoryKeys.map((key) => [key, categories[key]]),
            ]}
          />
          <InputField
            form={form}
            name="settingKey"
            label="Setting"
            options={[
              ["", "All settings"],
              ...policyKeys.map((key) => [key, words(key)]),
            ]}
          />
          <InputField form={form} name="actorId" label="Admin actor ID" />
          <InputField
            form={form}
            name="version"
            label="Configuration version"
            inputMode="numeric"
          />
          <DateRange form={form} />
        </div>
        <FilterActions
          reset={() => {
            form.reset();
            setFilters({});
            setTrail([]);
          }}
        />
      </form>
      <div className="admin-links">
        <Button variant="secondary" onClick={query.refresh}>
          Refresh history
        </Button>
        {beforeVersion && (
          <Button
            variant="secondary"
            onClick={() => setTrail(trail.slice(0, -1))}
          >
            Newer changes
          </Button>
        )}
      </div>
      <ReadView query={query} heading="Configuration history unavailable">
        {(data) => (
          <>
            {!data.length && (
              <StatePanel heading="No configuration changes match" />
            )}
            {data.map((row) => (
              <section key={row.version} className="manager-card admin-flow">
                <h2>
                  <Link to={configurationSetting(row.settingKey)}>
                    {words(row.settingKey)}
                  </Link>
                </h2>
                <p>
                  Version {row.version} · <Time value={row.changedAt} />
                </p>
                <p>
                  Actor{" "}
                  {row.actorId ? <Ref value={row.actorId} /> : "Bank migration"}
                </p>
                <p>{row.reason}</p>
                <PolicyChanges
                  settingKey={row.settingKey}
                  current={row.previousValue}
                  proposed={row.value}
                  displayName={words(row.settingKey)}
                />
              </section>
            ))}
            {data.length === 100 && (
              <div>
                <Button
                  variant="secondary"
                  disabled={query.isFetching}
                  onClick={() => setTrail([...trail, data.at(-1).version])}
                >
                  Load older
                </Button>
              </div>
            )}
          </>
        )}
      </ReadView>
    </div>
  );
}
