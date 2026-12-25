import { useEffect, useLayoutEffect } from "react";
import { useSelector } from "react-redux";
import {
  Link,
  Outlet,
  useLocation,
  useMatches,
  useRouteError,
  isRouteErrorResponse,
} from "react-router";
import { Button } from "@/shared/ui/button";
import { Skeleton, StatePanel } from "@/shared/ui/feedback";
import { SessionNotice } from "./session-view";

export function Root({ session }) {
  const { pathname } = useLocation();
  const matches = useMatches();
  const title = matches.at(-1)?.handle?.documentTitle ?? "Apex Bank";
  const status = useSelector((state) => state.auth.status);
  useLayoutEffect(() => {
    document.title = title;
  }, [title]);
  useEffect(() => {
    if (pathname === "/" && !location.hash) return;
    const frame = requestAnimationFrame(() => {
      const target =
        pathname === "/"
          ? document.getElementById(location.hash.slice(1))
          : document.getElementById("main");
      if (target && !target.contains(document.activeElement)) {
        target.focus({ preventScroll: true });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [pathname, status]);
  return (
    <>
      <a
        className="skip-link"
        href="#main"
        onClick={(event) => {
          event.preventDefault();
          const main = document.getElementById("main");
          main?.focus();
          main?.scrollIntoView();
        }}
      >
        Skip to main content
      </a>
      <SessionNotice session={session} />
      <Outlet />
    </>
  );
}

export function RoleLoading({ label = "Opening your workspace…" }) {
  return (
    <main className="page-width route-state" id="main" tabIndex={-1}>
      <Skeleton label={label} />
    </main>
  );
}

export function FocusedWorkspace({ children }) {
  const { pathname } = useLocation();
  useLayoutEffect(() => {
    const main = document.getElementById("main");
    const heading = main?.querySelector("[data-route-heading]");
    (heading ?? main)?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [pathname]);
  return children;
}

export function MissingPage() {
  return (
    <main className="page-width route-state" id="main" tabIndex={-1}>
      <StatePanel
        heading="Page not found"
        level={1}
        action={
          <Button asChild>
            <Link to="/">Back to Apex Bank</Link>
          </Button>
        }
      >
        This page may have moved or the address may be incorrect.
      </StatePanel>
    </main>
  );
}

export function RouteError() {
  const error = useRouteError();
  useEffect(() => {
    document.getElementById("main")?.focus();
  }, []);
  if (isRouteErrorResponse(error) && error.status === 404)
    return <MissingPage />;
  return (
    <main className="page-width route-state" id="main" tabIndex={-1}>
      <StatePanel
        heading="Unable to open this page"
        level={1}
        error
        action={
          <div className="state-actions">
            <Button onClick={() => location.reload()}>Reload page</Button>
            <Button asChild variant="secondary">
              <a href="/">Back to Apex Bank</a>
            </Button>
          </div>
        }
      >
        Please reload the page or return to the public site.
      </StatePanel>
    </main>
  );
}
