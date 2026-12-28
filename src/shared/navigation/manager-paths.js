import { isCanonicalUuid } from "../http/paths";

export const managerHome = "/manager/dashboard";
export const managerSections = {
  dashboard: "Branch dashboard",
  "work-queue": "Work queue",
  customers: "Customers & search",
  "customer-activity": "Customer activity",
  "financial-movements": "Financial movements",
  "funding-requests": "Funding requests",
  "profile-change-requests": "Profile change requests",
  "account-closure-requests": "Account closure requests",
  "branch-transfer-requests": "Branch transfer requests",
  "loan-applications": "Loan applications",
  "credit-card-applications": "Credit card applications",
  "debit-card-limit-requests": "Debit card limit requests",
  "card-limit-requests": "Credit card limit requests",
};
export const managerDetails = {
  customers: "Customer details",
  "profile-change-requests": "Profile change review",
  "account-closure-requests": "Account closure review",
  "branch-transfer-requests": "Branch transfer review",
  "loan-applications": "Loan application review",
  "credit-card-applications": "Credit card application review",
  "debit-card-limit-requests": "Debit card limit review",
  "card-limit-requests": "Credit card limit review",
  "funding-requests": "Funding request details",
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

export const managerInbox = "/manager/notifications";
export const managerNotice = (id) =>
  isCanonicalUuid(id) ? managerInbox + "/" + id : null;
export const isManagerInbox = (path) =>
  path === managerInbox || path === managerNotice(path.split("/")[3]);
