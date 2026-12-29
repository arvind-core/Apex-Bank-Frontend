import { isCanonicalUuid } from "../http/paths";

export const adminHome = "/admin/dashboard";
export const branchDirectory = "/admin/branches";
export const managerDirectory = "/admin/managers";
export const newBranch = branchDirectory + "/new";
export const newEmployee = "/admin/employees/new";
export const invitations = "/admin/employees/invitations";
export const adminInbox = "/admin/notifications";
export const branchDetails = (id) => branchDirectory + "/" + id;
export const managerDetails = (id) => managerDirectory + "/" + id;
export const branchHistory = (id) => branchDetails(id) + "/manager-assignments";
export const managerHistory = (id) => managerDetails(id) + "/branches";
export const decommissionStatus = (id, operation) =>
  branchDetails(id) + "/decommission/" + operation;
export const adminNotice = (id) => adminInbox + "/" + id;

const fixed = new Set([
  adminHome,
  branchDirectory,
  managerDirectory,
  newBranch,
  newEmployee,
  invitations,
  adminInbox,
  "/admin/security",
]);

export function adminRoute(path) {
  if (fixed.has(path)) return { path };
  if (typeof path !== "string") return null;
  const [, root, area, id, section, operation] = path.split("/");
  if (root !== "admin" || !isCanonicalUuid(id)) return null;
  if (
    path === branchDetails(id) ||
    path === branchHistory(id) ||
    path === managerDetails(id) ||
    path === managerHistory(id) ||
    path === adminNotice(id) ||
    (isCanonicalUuid(operation) && path === decommissionStatus(id, operation))
  )
    return { path, area, id, section, operation };
  return null;
}
