import { adminRoute } from "@/shared/navigation/admin-paths";
import {
  isManagerBranchPath,
  isManagerInbox,
} from "@/shared/navigation/manager-paths";
import {
  accountIdFromPath,
  isSelfServicePath,
  isHistoryPath,
  isCardsPath,
  isLoansPath,
  accountOpeningPath,
  accountsPath,
  upiPagePath,
  beneficiariesPath,
  payPath,
  moneyRequestsPath,
  scheduledPaymentsPath,
} from "@/shared/navigation/customer-paths";

export const dashboards = {
  CUSTOMER: "/customer/dashboard",
  MANAGER: "/manager/dashboard",
  ADMIN: "/admin/dashboard",
};

export const securityPath = (role) => `/${role.toLowerCase()}/security`;

export const authRoutes = [
  ["login", "customer", "login", "Customer sign in"],
  ["register", "customer", "register", "Register"],
  ["forgot-user-id", "customer", "id", "Find your User ID"],
  ["forgot-password", "customer", "reset", "Reset your password"],
  ["employee/login", "employee", "login", "Employee sign in"],
  ["employee/forgot-user-id", "employee", "id", "Find your employee User ID"],
  [
    "employee/forgot-password",
    "employee",
    "reset",
    "Reset your employee password",
  ],
  [
    "employee/accept-invitation",
    "employee",
    "invitation",
    "Accept employee invitation",
  ],
];

export const entryPath = (audience) =>
  audience === "employee" ? "/employee/login" : "/login";

export function safeReturnPath(path, role) {
  if (typeof path !== "string" || !Object.hasOwn(dashboards, role)) return null;
  if (path === dashboards[role] || path === securityPath(role)) return path;
  if (role === "ADMIN") return adminRoute(path) ? path : null;
  if (role === "CUSTOMER")
    return isSelfServicePath(path) ||
      path === accountsPath ||
      path === accountOpeningPath ||
      path === upiPagePath ||
      path === payPath ||
      path === moneyRequestsPath ||
      path === scheduledPaymentsPath ||
      path === beneficiariesPath ||
      isHistoryPath(path) ||
      isCardsPath(path) ||
      isLoansPath(path) ||
      accountIdFromPath(path)
      ? path
      : null;
  return role === "MANAGER" &&
    (isManagerBranchPath(path) || isManagerInbox(path))
    ? path
    : null;
}
