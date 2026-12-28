import { apiError } from "@/shared/http/errors";

const employee = (audience) => audience === "employee";
const root = (audience) => (employee(audience) ? "/auth/employee" : "/auth");
const changePath = (audience) => root(audience) + "/change-password";
export const canonicalId = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

function challengePath(path, id, action) {
  if (typeof id !== "string" || !canonicalId.test(id))
    throw new TypeError("Invalid challenge reference");
  return `${path}/${id}/${action}`;
}

export function createAuthCommands(request, session) {
  const post = (path, body, signal, headers) =>
    request({
      path,
      method: "POST",
      body,
      signal,
      headers: body === undefined ? { "Content-Type": false } : headers,
    });
  const protectedPost = (audience, path, body, signal) =>
    session.passwordChangeRequest(audience, { path, body }, signal);
  return {
    login: (audience, { loginId, password }, signal) =>
      post(root(audience) + "/login", { loginId, password }, signal),
    signIn: (audience, challengeId, code, signal) =>
      session.acceptSignIn(
        audience,
        () =>
          post(
            root(audience) + "/verify-second-factor",
            { challengeId, code },
            signal,
          ),
        signal,
      ),
    recover: (audience, flow, identifier, signal) =>
      post(
        root(audience) +
          (flow === "id" ? "/forgot-user-id" : "/forgot-password"),
        flow === "id" ? { email: identifier } : { loginId: identifier },
        signal,
      ),
    resend(audience, flow, id, signal) {
      if (flow === "change") return unexpected();
      const base = employee(audience)
        ? root(audience) +
          (flow === "login" ? "/challenges" : "/recovery/challenges")
        : "/auth/challenges";
      return post(challengePath(base, id, "resend"), undefined, signal);
    },
    verify(audience, flow, challengeId, code, signal) {
      if (flow === "change") {
        const base = employee(audience)
          ? changePath(audience)
          : "/auth/challenges";
        return protectedPost(
          audience,
          challengePath(base, challengeId, "verify"),
          { code },
          signal,
        );
      }
      return employee(audience)
        ? post("/auth/employee/recovery/verify", { challengeId, code }, signal)
        : post(
            challengePath("/auth/challenges", challengeId, "verify"),
            { code },
            signal,
          );
    },
    reset: (audience, challengeId, newPassword, signal) =>
      post(
        root(audience) + "/reset-password",
        { challengeId, newPassword },
        signal,
      ),
    register(
      {
        address,
        nickname,
        loginId,
        password,
        fullName,
        dateOfBirth,
        email,
        phoneNumber,
      },
      signal,
    ) {
      const { line1, line2, city, state, postalCode, country } = address;
      return post(
        "/auth/register",
        {
          loginId,
          password,
          fullName,
          dateOfBirth,
          email,
          phoneNumber,
          address: {
            line1,
            ...(line2 && { line2 }),
            city,
            state,
            postalCode,
            country,
          },
          ...(nickname && { nickname }),
        },
        signal,
      );
    },
    finishRegistration: (verificationChallengeId, key, signal) =>
      post("/auth/verify-registration", { verificationChallengeId }, signal, {
        "Idempotency-Key": key,
      }),
    invite: ({ invitationReference, invitationSecret, newPassword }, signal) =>
      post(
        "/auth/employee/accept-invitation",
        { invitationReference, invitationSecret, newPassword },
        signal,
      ),
    change: (audience, { currentPassword, newPassword }, signal) =>
      protectedPost(
        audience,
        changePath(audience),
        { currentPassword, newPassword },
        signal,
      ),
    finishChange: (
      audience,
      { currentPassword, newPassword },
      verificationChallengeId,
      signal,
    ) =>
      session.completePasswordChange(
        audience,
        {
          path: changePath(audience),
          body: { currentPassword, newPassword, verificationChallengeId },
        },
        signal,
      ),
  };
}

export const unexpected = () => ({ error: apiError("INVALID_RESPONSE") });
