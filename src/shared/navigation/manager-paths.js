import { isCanonicalUuid } from "../http/paths";

export const managerHome = "/manager/dashboard";
export const managerSections = {
  dashboard: "Branch dashboard",
  "work-queue": "Work queue",
  customers: "Customers & search",
  "customer-activity": "Customer activity",
  "financial-movements": "Financial movements",
  "profile-change-requests": "Profile change requests",
  "account-closure-requests": "Account closure requests",
  "branch-transfer-requests": "Branch transfer requests",
};
export const managerDetails = {
  customers: "Customer details",
  "profile-change-requests": "Profile change review",
  "account-closure-requests": "Account closure review",
  "branch-transfer-requests": "Branch transfer review",
};

export function branchPath(branchId, page = "dashboard", id) {
  if (!isCanonicalUuid(branchId) || !Object.hasOwn(managerSections, page))
    return null;
  if (id === undefined) return `/manager/branches/${branchId}/${page}`;
  return Object.hasOwn(managerDetails, page) && isCanonicalUuid(id)
    ? `/manager/branches/${branchId}/${page}/${id}`
    : null;
}

export function isManagerBranchPath(path) {
  const [, manager, branches, branchId, page, id] = path.split("/");
  return (
    manager === "manager" &&
    branches === "branches" &&
    path === branchPath(branchId, page, id)
  );
}
