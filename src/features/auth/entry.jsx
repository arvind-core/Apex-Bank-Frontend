import "./entry.css";
import { Link } from "react-router";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { Brand } from "@/shared/ui/brand";
import { ThemeControl } from "@/shared/ui/theme-control";

export function SignInEntry({ employee, theme }) {
  const heading = employee ? "Employee sign in" : "Customer sign in";
  return (
    <div className="entry">
      <header className="entry-header">
        <Brand />
        <ThemeControl theme={theme} />
      </header>
      <main className="entry-body" id="main" tabIndex={-1}>
        <div className="entry-art" aria-hidden="true">
          <img src="/peak.svg" alt="" />
        </div>
        <div className="entry-content">
          <Link className="text-link" to="/">
            <ArrowLeft size={17} aria-hidden="true" /> Back to Apex Bank
          </Link>
          <h1>{heading}</h1>
          <p>
            Sign in is currently unavailable in this simulated banking
            experience.
          </p>
          <Link
            className="text-link"
            to={employee ? "/login" : "/employee/login"}
          >
            {employee ? "Customer sign in" : "Employee sign in"}{" "}
            <ArrowRight size={17} aria-hidden="true" />
          </Link>
        </div>
      </main>
    </div>
  );
}
