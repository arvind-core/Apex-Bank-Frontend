import { useState, useSyncExternalStore, useEffect, useRef } from "react";
import { Link } from "react-router";
import { UserRound } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Field, Input } from "@/shared/ui/form";
import { ConfirmDialog, Overlay } from "@/shared/ui/overlay";
import {
  name,
  normalizeText,
  profile,
  photo,
  photoReceipt,
  preferences,
  preferenceSchema,
} from "@/shared/http/self-service";
import {
  newProfileChangePath,
  preferencesPath,
  pendingPath,
} from "@/shared/navigation/customer-paths";
import { useCustomer } from "./workspace-context";
import { parse, useCustomerPreferencesQuery } from "./self-service-queries";
import { useProfile, useOperation, useScope } from "./self-service-hooks";
import {
  Result,
  ReadState,
  ProfileHeader,
  CheckCurrent,
} from "./self-service-ui";
import { checkPhoto } from "./profile-photo";
import { IdentityChange } from "./identity-change";

export function Address({ value }) {
  return (
    <span>
      {[
        value.line1,
        value.line2,
        value.city,
        value.state,
        value.postalCode,
        value.country,
      ]
        .filter(Boolean)
        .join(", ")}
    </span>
  );
}
function useProfileDialog(kind) {
  const { self, view } = useOperation(kind);
  const trigger = useRef(null);
  const [active, setActive] = useState(false);
  // Keep error ownership with the dialog until its content actually unmounts.
  const dialog = {
    onOpenAutoFocus() {
      if (view.message && !view.receipt && !view.unknown) self.clear(kind);
      setActive(true);
    },
    onCloseAutoFocus(event) {
      setActive(false);
      if (trigger.current) {
        event.preventDefault();
        trigger.current.focus();
      }
    },
  };
  const error = active && !view.receipt && !view.unknown && view.message;
  return { self, view, trigger, dialog, active, error };
}

function Nickname({ data }) {
  const {
    self,
    view,
    trigger,
    dialog,
    active,
    error: rejection,
  } = useProfileDialog("nickname");
  const scope = useScope();
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(false);
  async function save(nickname) {
    if (nickname !== null && !name.safeParse(nickname).success)
      return setError("Enter up to 150 characters without control characters.");
    if (nickname === data.nickname) {
      setEditing(false);
      return;
    }
    const receipt = await self.run(
      "nickname",
      {
        args: { method: "PATCH", path: profile, body: { nickname } },
        prepare: async () => {
          const current = await self.avatar.refresh();
          return (
            current?.customerId === data.customerId &&
            current.nickname === data.nickname
          );
        },
        parse: (r) =>
          r?.status === 200 &&
          r.data?.customerId === data.customerId &&
          Object.keys(r.data).length === 2 &&
          r.data.nickname === nickname && { nickname },
        refresh: async () => Boolean(await self.avatar.refresh()),
        message: "Nickname saved.",
      },
      scope.current,
    );
    if (receipt || self.busy("nickname")) setEditing(false);
  }
  return (
    <section className="customer-panel">
      <h2>Nickname</h2>
      <p>{data.nickname ?? "Use your legal name in the workspace."}</p>
      <Result kind="nickname" errorInDialog={active}>
        <CheckCurrent kind="nickname" read={self.avatar.refresh} />
      </Result>
      {!view.unknown && (
        <div className="customer-actions">
          <Button
            variant="secondary"
            ref={trigger}
            disabled={view.busy}
            onClick={() => {
              setEditing(true);
              setError("");
            }}
          >
            Edit nickname
          </Button>
          {data.nickname && (
            <ConfirmDialog
              title="Clear nickname?"
              description="Your workspace will use your legal name."
              confirmLabel="Clear nickname"
              trigger={
                <Button variant="secondary" disabled={view.busy}>
                  Clear nickname
                </Button>
              }
              onConfirm={() => save(null)}
            />
          )}
        </div>
      )}
      <Overlay
        {...dialog}
        open={editing}
        onOpenChange={setEditing}
        title="Edit nickname"
        description="Choose the name shown in your workspace."
        busy={view.busy}
      >
        <form
          className="opening-form"
          onSubmit={(event) => {
            event.preventDefault();
            void save(normalizeText(event.currentTarget.nickname.value));
          }}
        >
          <Field label="Nickname" error={error}>
            <Input
              name="nickname"
              onChange={() => setError("")}
              defaultValue={data.nickname ?? ""}
              autoComplete="off"
              required
            />
          </Field>
          {!error && rejection && <p role="alert">{rejection}</p>}
          <Button type="submit" disabled={view.busy || view.unknown}>
            Save nickname
          </Button>
        </form>
      </Overlay>
    </section>
  );
}
function Photo({ data, metadata, failed }) {
  const {
    self,
    view,
    trigger,
    dialog,
    active,
    error: rejection,
  } = useProfileDialog("photo");
  const avatar = useSyncExternalStore(self.avatar.subscribe, self.avatar.get);
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState("");
  const selection = useRef(0);
  const scope = useScope();
  const available = metadata?.available;
  useEffect(
    () => () => {
      selection.current++;
      if (preview) URL.revokeObjectURL(preview.url);
    },
    [preview],
  );
  async function select(event) {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    const token = ++selection.current;
    setError("");
    if (!(await checkPhoto(file))) {
      if (token === selection.current)
        setError(
          "Choose a static JPEG, PNG or WebP up to 2 MB and 16 million pixels.",
        );
      return;
    }
    if (token === selection.current && !scope.current.aborted)
      setPreview({ file, url: URL.createObjectURL(file) });
  }
  async function save(file) {
    const method = file ? (available ? "PUT" : "POST") : "DELETE";
    const body = file ? new FormData() : undefined;
    if (file) body.append("photo", file);
    const result = await self.run(
      "photo",
      {
        args: {
          path: photo,
          method,
          headers: { "Idempotency-Key": crypto.randomUUID() },
          body,
        },
        retry: true,
        prepare: async (replay) => {
          const fresh = await self.avatar.refresh();
          const current = self.avatar.getProfile().photo;
          return (
            fresh?.customerId === data.customerId &&
            current &&
            (replay ||
              (current.available === available &&
                current.updatedAt === metadata?.updatedAt))
          );
        },
        parse: (r) =>
          method === "DELETE"
            ? r?.status === 204 && r.data === null && { removed: true }
            : r?.status === (method === "POST" ? 201 : 200) &&
              parse(photoReceipt, r.data),
        refresh: async () => Boolean(await self.avatar.refresh()),
        message:
          method === "DELETE"
            ? "Removal confirmed."
            : "Photo upload confirmed.",
        reject: (error) =>
          error.code === "PROFILE_PHOTO_CONFLICT"
            ? "A photo already exists. Refresh and review a replacement separately."
            : error.message,
      },
      scope.current,
    );
    if (result || self.busy("photo")) setPreview(null);
  }
  return (
    <section className="customer-panel">
      <h2>Profile photo</h2>
      {avatar.url ? (
        <img
          className="self-photo"
          src={avatar.url}
          alt="Your profile"
          onError={() => self.avatar.discard(avatar.url)}
        />
      ) : (
        <UserRound size={48} aria-hidden="true" />
      )}
      {!metadata || failed || (available && !avatar.url) ? (
        <p>Photo unavailable. Refresh to check again.</p>
      ) : (
        !available && <p>No photo is available to display.</p>
      )}
      <Result kind="photo" errorInDialog={active} />
      {metadata && !view.unknown && (
        <>
          <Field
            label={available ? "Replace photo" : "Upload photo"}
            help="Static JPEG, PNG or WebP up to 2 MB."
            error={error}
          >
            <Input
              ref={trigger}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              disabled={view.busy}
              onChange={select}
            />
          </Field>
          <ConfirmDialog
            title="Remove profile photo?"
            description="The bank will remove any stored profile photo."
            confirmLabel="Remove photo"
            trigger={
              <Button variant="secondary" disabled={view.busy}>
                Remove photo
              </Button>
            }
            onConfirm={() => save()}
          />
        </>
      )}
      <Overlay
        title={available ? "Replace profile photo?" : "Upload profile photo?"}
        description="Review this image before sending it to the bank."
        {...dialog}
        open={!!preview}
        busy={view.busy}
        onOpenChange={(open) => {
          if (!open) setPreview(null);
        }}
      >
        {preview && (
          <img className="self-photo" alt="Selected photo" src={preview.url} />
        )}
        {rejection && <p role="alert">{rejection}</p>}
        <Button
          disabled={view.busy || view.unknown}
          onClick={() => preview && save(preview.file)}
        >
          {available ? "Replace photo" : "Upload photo"}
        </Button>
      </Overlay>
    </section>
  );
}
export function Profile() {
  const query = useProfile();
  const { securityPath } = useCustomer();
  const data = query.data;
  return (
    <div className="customer-page">
      <header className="customer-page-header">
        <h1>Profile &amp; settings</h1>
        <div className="customer-actions">
          <Link to={preferencesPath} className="text-link">
            Preferences
          </Link>
          <Link to={securityPath} className="text-link">
            Security
          </Link>
          <RefreshProfile query={query} />
        </div>
      </header>
      {query.error && <ReadState query={query} />}
      {query.loading && <p role="status">Checking profile…</p>}
      {data && (
        <div className="customer-columns">
          <div className="opening-form">
            <section className="customer-panel">
              <h2>Personal details</h2>
              <dl className="customer-facts">
                <dt>Legal name</dt>
                <dd>{data.fullName}</dd>
                <dt>User ID</dt>
                <dd>{data.userId}</dd>
                <dt>Date of birth</dt>
                <dd>{data.dateOfBirth.split("-").reverse().join("/")}</dd>
                <dt>Address</dt>
                <dd>
                  <Address value={data.address} />
                </dd>
              </dl>
              <Link className="text-link" to={newProfileChangePath}>
                Request a name or address change
              </Link>
              <Link className="text-link" to={pendingPath}>
                View pending requests
              </Link>
            </section>
            <section className="customer-panel">
              <h2>Contact details</h2>
              <dl className="customer-facts">
                <dt>Primary email</dt>
                <dd>{data.email}</dd>
                <dt>Mobile number</dt>
                <dd>{data.mobileNumber}</dd>
              </dl>
              <p className="muted">
                The simulated mobile number identifies your default UPI address.
                Verification codes go to your primary email.
              </p>
              <IdentityChange kind="email" data={data} />
              <IdentityChange kind="mobile" data={data} />
            </section>
          </div>
          <div className="opening-form">
            <Nickname data={data} />
            <Photo
              data={data}
              metadata={query.photo}
              failed={query.photoError}
            />
          </div>
        </div>
      )}
    </div>
  );
}
function RefreshProfile({ query }) {
  return (
    <Button
      variant="secondary"
      disabled={query.loading}
      onClick={query.refetch}
    >
      Refresh profile
    </Button>
  );
}
function Options({ data, query }) {
  const { self, view } = useOperation("preferences");
  const scope = useScope();
  const [draft, setDraft] = useState({});
  const flags = {
    marketingEmailEnabled: "Marketing emails",
    nonCriticalTelegramEnabled: "Non-critical Telegram notifications",
  };
  const patch = Object.fromEntries(
    Object.entries(draft).filter(([key, value]) => value !== data[key]),
  );
  async function save() {
    const receipt = await self.run(
      "preferences",
      {
        args: { method: "PATCH", path: preferences, body: patch },
        tags: ["CustomerPreferences"],
        prepare: async (_replay, read) => {
          const result = await read("customerPreferences");
          return (
            result.data &&
            Object.keys(patch).every((key) => result.data[key] === data[key])
          );
        },
        parse: (r) => {
          const result = r?.status === 200 && parse(preferenceSchema, r.data);
          return (
            result &&
            Object.keys(patch).every((key) => result[key] === patch[key]) &&
            result
          );
        },
        refresh: async () =>
          Boolean((await self.fresh("customerPreferences")).data),
        message: "Preferences saved.",
      },
      scope.current,
    );
    if (receipt) setDraft({});
  }
  return (
    <section className="customer-panel">
      <h2>Optional notifications</h2>
      <p>
        Security and financial alerts, including critical email alerts, are
        required.
      </p>
      {Object.entries(flags).map(([key, label]) => (
        <label className="opening-option" key={key}>
          <input
            type="checkbox"
            checked={draft[key] ?? data[key]}
            disabled={view.busy || view.unknown || query.isFetching}
            onChange={(event) =>
              setDraft({ ...draft, [key]: event.target.checked })
            }
          />
          {label}
        </label>
      ))}
      <Result kind="preferences">
        <CheckCurrent
          kind="preferences"
          read={() => self.fresh("customerPreferences").then((r) => r.data)}
        />
      </Result>
      <Button
        disabled={
          !Object.keys(patch).length ||
          view.busy ||
          view.unknown ||
          query.isFetching
        }
        onClick={save}
      >
        Save preferences
      </Button>
    </section>
  );
}
export function Preferences() {
  const { userId } = useCustomer();
  const query = useCustomerPreferencesQuery(
    { userId },
    { refetchOnMountOrArgChange: true },
  );
  const current = useProfile();
  return (
    <div className="customer-page">
      <ProfileHeader title="Preferences" />
      <div className="customer-columns">
        <div className="opening-form">
          <ReadState query={query} keep label="Refresh preferences">
            <Options data={query.currentData} query={query} />
          </ReadState>
        </div>
        <section className="customer-panel">
          <h2>Telegram</h2>
          <ReadState query={current} keep label="Refresh Telegram status">
            {current.data && (
              <>
                <p>{current.data.telegram.linked ? "Linked" : "Unlinked"}</p>
                <IdentityChange
                  kind={current.data.telegram.linked ? "unlink" : "link"}
                  data={current.data}
                />
              </>
            )}
          </ReadState>
        </section>
      </div>
    </div>
  );
}
