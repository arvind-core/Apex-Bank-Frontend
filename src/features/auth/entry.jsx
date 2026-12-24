import "./entry.css";
import { useEffect, useLayoutEffect, useRef } from "react";
import { Link, useNavigate } from "react-router";
import { useSelector } from "react-redux";
import { ArrowLeft, Landmark } from "lucide-react";
import { Brand } from "@/shared/ui/brand";
import { ThemeControl } from "@/shared/ui/theme-control";
import { AuthWorkflow } from "./screens";

const titles = {
  login: "Sign in",
  register: "Register",
  id: "Find your User ID",
  reset: "Reset your password",
  invitation: "Accept employee invitation",
  change: "Change password",
};

export function SignInEntry({
  audience = "customer",
  flow = "login",
  theme,
  session,
}) {
  const role = useSelector((state) =>
    state.auth.status === "verified" ? state.auth.identity.role : null,
  );
  const navigate = useNavigate();
  const main = useRef(null);
  useLayoutEffect(() => {
    if (!role) main.current?.focus({ preventScroll: true });
  }, [audience, flow, role]);
  useEffect(() => {
    if (role)
      void navigate(session.returnTarget.consume(role), { replace: true });
  }, [role, navigate, session]);
  const heading =
    flow === "login"
      ? audience === "employee"
        ? "Employee sign in"
        : "Customer sign in"
      : titles[flow];
  if (role) return null;
  return (
    <div className="entry">
      <header className="entry-header">
        <Brand />
        <ThemeControl theme={theme} />
      </header>
      <main ref={main} className="entry-body" id="main" tabIndex={-1}>
        <div className="entry-content">
          <Link className="text-link" to="/">
            <ArrowLeft size={17} aria-hidden="true" /> Back to Apex Bank
          </Link>
          <h1>{heading}</h1>
          <AuthWorkflow
            key={`${audience}-${flow}`}
            {...{ audience, flow, session }}
          />
        </div>
        <div className="entry-art" aria-hidden="true">
          <div className="entry-card">
            <img src="/peak.svg" alt="" />
            <Landmark size={64} strokeWidth={1} />
          </div>
        </div>
      </main>
    </div>
  );
}

export function Security({ session, audience }) {
  return (
    <section className="auth-security">
      <h1>Security</h1>
      <h2>Change password</h2>
      <p>After changing your password, sign in again with your new password.</p>
      <AuthWorkflow flow="change" {...{ session, audience }} />
    </section>
  );
}
