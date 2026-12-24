import { Link } from "react-router";

export function Brand({ to = "/", compact = false }) {
  return (
    <Link className="brand" to={to} aria-label="Apex Bank home">
      <img src="/peak.svg" width="36" height="36" alt="" />
      {!compact && (
        <span>
          Apex <b>Bank</b>
        </span>
      )}
    </Link>
  );
}
