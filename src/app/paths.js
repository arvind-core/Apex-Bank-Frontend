import { matchPath } from "react-router";

export const dashboards = {
  CUSTOMER: "/customer/dashboard",
  MANAGER: "/manager/dashboard",
  ADMIN: "/admin/dashboard",
};

export const entryPath = (audience) =>
  audience === "employee" ? "/employee/login" : "/login";

export function safeReturnPath(path, role) {
  if (typeof path !== "string" || !Object.hasOwn(dashboards, role)) return null;
  if (path === dashboards[role]) return path;
  if (role !== "MANAGER" || /[?#\\]/.test(path)) return null;
  for (const page of ["dashboard", "work-queue"]) {
    const match = matchPath(`/manager/branches/:branchId/${page}`, path);
    if (
      match &&
      /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(
        match.params.branchId,
      )
    ) {
      return path;
    }
  }
  return null;
}
