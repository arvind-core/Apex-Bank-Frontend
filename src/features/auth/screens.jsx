import { Link } from "react-router";
import { Button } from "@/shared/ui/button";
import { formatBankDate } from "@/shared/format";
import { AuthForm, CodeForm, FlowError, FlowHeading } from "./forms";
import { schemas, confirmed, newPasswords, changeSchema } from "./validation";
import { fieldLabel } from "./fields";
import { useAuthFlow } from "./use-auth-flow";

const groups = [
  {
    key: "identity",
    heading: "Identity and contact",
    fields: ["fullName", "nickname", "dateOfBirth", "email", "phoneNumber"],
  },
  {
    key: "address",
    heading: "Address",
    fields: ["line1", "line2", "city", "state", "postalCode", "country"],
  },
  {
    key: "credentials",
    heading: "Sign-in details",
    fields: ["loginId", "newPassword", "confirmation"],
  },
];
const duplicates = {
  LOGIN_ID_ALREADY_IN_USE: "loginId",
  EMAIL_ALREADY_IN_USE: "email",
  MOBILE_NUMBER_ALREADY_IN_USE: "phoneNumber",
};

function registrationErrors(result) {
  const inputs = {};
  for (const { field } of result.error?.fieldErrors ?? []) {
    const name = field.replace(/^address\./, "");
    const mapped = name === "password" ? "newPassword" : name;
    if (groups.some(({ fields }) => fields.includes(mapped)))
      inputs[mapped] = "Check this value and try again.";
  }
  const duplicate = duplicates[result.error?.code];
  if (duplicate) inputs[duplicate] = "This value is already in use.";
  const index = groups.findIndex(({ fields }) =>
    fields.some((field) => Object.hasOwn(inputs, field)),
  );
  return index < 0
    ? null
    : {
        index,
        fields: inputs,
        error: "Review the highlighted registration details.",
      };
}

function RegistrationDetails({ view, data, onContinue, onBack, onRegister }) {
  const index = view.index ?? 0;
  const group = groups[index];
  const showReview = !group;
  return (
    <>
      <p role="status">Step {index + 1} of 5</p>
      <FlowHeading>{group?.heading ?? "Review your details"}</FlowHeading>
      {group ? (
        <AuthForm
          key={group.key}
          fields={group.fields}
          schema={schemas[group.key]}
          initial={
            data[group.key] ??
            (group.key === "address" ? { country: "IN" } : undefined)
          }
          errors={view.fields}
          onSubmit={(values) => onContinue(group.key, values)}
          label="Continue"
        >
          {group.key === "credentials" && (
            <p>Use 12–128 characters for your new password.</p>
          )}
        </AuthForm>
      ) : (
        <>
          <dl className="auth-review">
            {groups.flatMap(({ key, fields }) =>
              fields
                .filter(
                  (name) => !["newPassword", "confirmation"].includes(name),
                )
                .map((name) => {
                  const value = data[key]?.[name];
                  return value ? (
                    <div key={name}>
                      <dt>{fieldLabel(name)}</dt>
                      <dd>
                        {name === "dateOfBirth" ? formatBankDate(value) : value}
                      </dd>
                    </div>
                  ) : null;
                }),
            )}
          </dl>
          <Button disabled={view.busy} onClick={onRegister}>
            {view.busy ? "Please wait…" : "Continue to email verification"}
          </Button>
        </>
      )}
      {index > 0 && (
        <Button variant="ghost" onClick={onBack} disabled={view.busy}>
          {showReview ? "Edit sign-in details" : "Back"}
        </Button>
      )}
    </>
  );
}

export function AuthWorkflow({ flow, audience, session }) {
  const {
    view,
    update,
    restart,
    privateValues,
    put,
    limited,
    proofExpired,
    initiate,
    register,
    resend,
    verify,
    finish,
  } = useAuthFlow({ flow, audience, session, registrationErrors });
  const employee = audience === "employee";
  const publicRoot = employee ? "/employee" : "";
  const signIn = publicRoot + "/login";
  const { step, challenge, busy, retryAt = 0 } = view;

  const newFields = ["newPassword", "confirmation"];
  const startFields = {
    login: ["loginId", "password"],
    id: ["email"],
    reset: ["loginId"],
    invitation: ["invitationReference", "invitationSecret", ...newFields],
    change: ["currentPassword", ...newFields],
  };
  const form = (fields, schema, submit, label, disabled, children) => (
    <AuthForm
      key={view.rotation}
      {...{ fields, schema, label, busy, disabled }}
      onSubmit={submit}
    >
      {children}
    </AuthForm>
  );
  const passwordHelp = (
    <p>Use {employee ? "16" : "12"}–128 characters for your new password.</p>
  );

  return (
    <div className="auth-flow">
      <FlowError message={view.error} />
      {view.notice && <p role="status">{view.notice}</p>}
      {step === "start" && flow === "register" && (
        <RegistrationDetails
          key={view.rotation}
          view={view}
          data={privateValues.current}
          onContinue={(group, values) => {
            if (group === "credentials") {
              const { loginId, newPassword } = values;
              put("credentials", { loginId, newPassword });
            } else put(group, values);
            update({
              index: (view.index ?? 0) + 1,
              fields: undefined,
              error: undefined,
            });
          }}
          onBack={() => {
            const draft = privateValues.current;
            if (draft.credentials)
              put("credentials", { loginId: draft.credentials.loginId });
            update({
              index: view.index - 1,
              fields: undefined,
              error: undefined,
            });
          }}
          onRegister={register}
        />
      )}
      {step === "start" && flow !== "register" && (
        <>
          {["id", "reset"].includes(flow) && (
            <p>
              If verification is available, use the code from the email address
              held by the bank.
            </p>
          )}
          {flow === "invitation" && (
            <p>
              Use the reference and secret from your invitation to establish or
              renew your employee access.
            </p>
          )}
          {form(
            startFields[flow],
            flow === "change" ? changeSchema(audience) : schemas[flow],
            initiate,
            flow === "login"
              ? "Continue"
              : flow === "invitation"
                ? "Accept invitation"
                : "Continue to email verification",
            limited,
            ["change", "invitation"].includes(flow) && passwordHelp,
          )}
        </>
      )}
      {step === "code" && (
        <>
          {flow === "register" && <p role="status">Step 5 of 5</p>}
          <FlowHeading>Verify your email code</FlowHeading>
          <CodeForm
            {...{ challenge, busy, retryAt }}
            blocked={view.blocked}
            rotation={view.rotation}
            onVerify={verify}
            onResend={resend}
          />
        </>
      )}
      {step === "finish" && (
        <>
          <FlowHeading>
            {flow === "register"
              ? "Complete registration"
              : flow === "change"
                ? "Confirm password change"
                : "Choose a new password"}
          </FlowHeading>
          {proofExpired && !(flow === "register" && view.attempted) && (
            <p role="status">
              The verification window has closed. Start again.
            </p>
          )}
          {flow === "reset" ? (
            form(
              newFields,
              confirmed(newPasswords(audience)),
              finish,
              "Reset password",
              limited || proofExpired || view.blocked,
              passwordHelp,
            )
          ) : (
            <Button
              disabled={
                busy ||
                limited ||
                view.blocked ||
                (proofExpired && !view.attempted)
              }
              onClick={() => finish()}
            >
              {busy
                ? "Please wait…"
                : flow === "register"
                  ? "Complete registration"
                  : "Change password"}
            </Button>
          )}
        </>
      )}
      {step === "done" && (
        <>
          <FlowHeading>
            {
              {
                register: "Registration complete",
                id: "Verification complete",
                reset: "Password reset",
                invitation: "Invitation accepted",
                change: "Password changed",
              }[flow]
            }
          </FlowHeading>
          {flow === "id" && (
            <p>
              Check your email for your User ID if it is available to recover.
            </p>
          )}
          <Button asChild>
            <Link to={signIn}>
              Go to {employee ? "employee" : "customer"} sign in
            </Link>
          </Button>
        </>
      )}
      {step === "uncertain" && (
        <p>
          The outcome could not be confirmed. Start again when you’re ready.
        </p>
      )}
      {!["start", "done"].includes(step) && (
        <Button variant="ghost" onClick={restart}>
          {busy ? "Cancel request" : "Start again"}
        </Button>
      )}
      {step === "start" && flow === "login" && (
        <nav className="auth-links" aria-label="Sign-in help">
          <Link className="text-link" to={publicRoot + "/forgot-user-id"}>
            Forgot User ID?
          </Link>
          <Link className="text-link" to={publicRoot + "/forgot-password"}>
            Forgot password?
          </Link>
          <Link
            className="text-link"
            to={employee ? "/employee/accept-invitation" : "/register"}
          >
            {employee ? "Accept invitation" : "Register"}
          </Link>
          <Link
            className="text-link"
            to={employee ? "/login" : "/employee/login"}
          >
            {employee ? "Customer sign in" : "Employee sign in"}
          </Link>
        </nav>
      )}
      {flow !== "login" && flow !== "change" && step !== "done" && (
        <Link className="text-link" to={signIn}>
          Cancel and return to sign in
        </Link>
      )}
    </div>
  );
}
