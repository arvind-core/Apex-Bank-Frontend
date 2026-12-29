import { isCanonicalUuid } from "../http/paths";
import { categories, policies } from "../http/admin/policy-catalog";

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

export const financeHome = "/admin/finance";
export const ledgerHome = financeHome + "/central-ledger";
export const injectCapital = ledgerHome + "/inject";
export const activityHome = financeHome + "/activity";
export const branchReport = (id) => financeHome + "/branches/" + id;
export const fundingHome = "/admin/funding-requests";
export const fundingDetail = (id) => fundingHome + "/" + id;

export const configurationHome = "/admin/configuration";
export const configurationHistory = configurationHome + "/history";
export const configurationCategories = configurationHome + "/categories";
export const configurationCategory = (category) =>
  configurationCategories + "/" + category;
export const configurationSetting = (key) =>
  configurationHome + "/settings/" + key;
export const productHome = "/admin/loan-products";
export const newProduct = productHome + "/new";
export const productDetail = (id) => productHome + "/" + id;
export const auditHome = "/admin/audit-logs";
export const auditExportPage = auditHome + "/export";
export const auditDetail = (id) => auditHome + "/" + id;
export const auditExportStatus = (id) => auditHome + "/exports/" + id;

const fixed = new Set([
  configurationHome,
  configurationHistory,
  productHome,
  newProduct,
  auditHome,
  auditExportPage,
  financeHome,
  ledgerHome,
  injectCapital,
  activityHome,
  fundingHome,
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
  if (
    area === "finance" &&
    isCanonicalUuid(section) &&
    path === branchReport(section)
  )
    return { path, area, id: section };
  if (root !== "admin") return null;
  if (area === "configuration") {
    if (
      Object.hasOwn(categories, section) &&
      path === configurationCategory(section)
    )
      return { path, area, category: section };
    if (
      Object.hasOwn(policies, section) &&
      path === configurationSetting(section)
    )
      return { path, area, settingKey: section };
  }
  if (isCanonicalUuid(section) && path === auditExportStatus(section))
    return { path, area, id: section };
  if (!isCanonicalUuid(id)) return null;
  if (
    path === productDetail(id) ||
    path === auditDetail(id) ||
    path === fundingDetail(id) ||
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
