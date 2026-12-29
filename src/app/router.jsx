import {
  managerSections,
  managerDetails,
} from "@/shared/navigation/manager-paths";
import { lazy, Suspense } from "react";
import { createBrowserRouter } from "react-router";
import { Landing } from "@/features/public";
import {
  moneyRequestsPath,
  profilePath,
  newProfileChangePath,
  preferencesPath,
  notificationsPath,
  pendingPath,
  scheduledPaymentsPath,
} from "@/shared/navigation/customer-paths";
import { authRoutes, securityPath } from "./paths";
import { RoleGate } from "./session-view";
import {
  Root,
  RoleLoading,
  FocusedWorkspace,
  MissingPage,
  RouteError,
} from "./route-views";

const auth = () => import("@/features/auth/index.js");
const customer = () => import("@/features/customer/index.js");
const manager = () => import("@/features/manager/index.js");
const admin = () => import("@/features/admin/index.js");
const defer = (load, component) =>
  lazy(async () => ({ default: (await load())[component] }));

const SignInEntry = defer(auth, "SignInEntry");
const Security = defer(auth, "Security");
const ManagerWorkspace = defer(manager, "ManagerWorkspace");
const AdminWorkspace = defer(admin, "AdminWorkspace");
const Profile = defer(customer, "Profile");
const Preferences = defer(customer, "Preferences");
const NewProfileChange = defer(customer, "NewProfileChange");
const ProfileChange = defer(customer, "ProfileChange");
const Notifications = defer(customer, "Notifications");
const Notification = defer(customer, "Notification");
const PendingRequests = defer(customer, "PendingRequests");
const PendingDetail = defer(customer, "PendingDetail");
const Loans = defer(customer, "Loans");
const Cards = defer(customer, "Cards");
const Credit = defer(customer, "Credit");
const DebitCard = defer(customer, "DebitCard");
const CardTransactions = defer(customer, "CardTransactions");
const History = defer(customer, "History");
const Transaction = defer(customer, "Transaction");
const Statements = defer(customer, "Statements");
const Statement = defer(customer, "Statement");
const CustomerDashboard = defer(customer, "Dashboard");
const Accounts = defer(customer, "Accounts");
const AccountDetails = defer(customer, "AccountDetails");
const OpenAccount = defer(customer, "OpenAccount");
const UpiPage = defer(customer, "UpiPage");
const MoneyRequests = defer(customer, "MoneyRequests");
const ScheduledPayments = defer(customer, "ScheduledPayments");
const PayPage = defer(customer, "PayPage");
const BeneficiariesPage = defer(customer, "BeneficiariesPage");
const ManagerDashboard = defer(manager, "Dashboard");
const ManagerBranchPage = defer(manager, "ManagerBranchPage");
const ManagerInbox = defer(manager, "ManagerInbox");
const AdminDashboard = defer(admin, "Dashboard");
const FinancialOverview = defer(admin, "FinancialOverview");
const CentralLedger = defer(admin, "CentralLedger");
const Injection = defer(admin, "Injection");
const FinancialActivity = defer(admin, "FinancialActivity");
const FundingDirectory = defer(admin, "FundingDirectory");
const FundingDetail = defer(admin, "FundingDetail");
const BranchDirectory = defer(admin, "BranchDirectory");
const BranchCreate = defer(admin, "BranchCreate");
const BranchDetail = defer(admin, "BranchDetail");
const BranchAssignmentHistory = defer(admin, "AssignmentHistory");
const DecommissionStatus = defer(admin, "DecommissionStatus");
const ManagerDirectory = defer(admin, "ManagerDirectory");
const ManagerDetail = defer(admin, "ManagerDetail");
const ManagerAssignmentHistory = defer(admin, "ManagerAssignmentHistory");
const ProvisionEmployee = defer(admin, "ProvisionEmployee");
const EmployeeInvitations = defer(admin, "EmployeeInvitations");
const ConfigurationCatalog = defer(admin, "ConfigurationCatalog");
const ConfigurationCategory = defer(admin, "ConfigurationCategory");
const ConfigurationSetting = defer(admin, "ConfigurationSetting");
const ConfigurationHistory = defer(admin, "ConfigurationHistory");
const LoanProducts = defer(admin, "LoanProducts");
const NewLoanProduct = defer(admin, "NewLoanProduct");
const LoanProduct = defer(admin, "LoanProduct");
const AuditSearch = defer(admin, "AuditSearch");
const AuditDetail = defer(admin, "AuditDetail");
const AuditExportRequest = defer(admin, "AuditExportRequest");
const AuditExportStatus = defer(admin, "AuditExportStatus");
const AdminInbox = defer(admin, "AdminInbox");

export function buildRoutes({ theme, session, assignmentSource, avatar }) {
  const CustomerWorkspace = lazy(async () => {
    const {
      CustomerWorkspace,
      createCustomerOpening,
      createCustomerLifecycle,
      createCustomerClosure,
      createCustomerTransfer,
      createCustomerUpi,
      createCustomerUpiPin,
      createCustomerPayments,
      createCustomerStatements,
    } = await customer();
    const opening = createCustomerOpening();
    const writes = new Map();
    function acquireWrite(accountId) {
      if (writes.has(accountId)) return null;
      const token = Symbol();
      writes.set(accountId, token);
      return () => {
        if (writes.get(accountId) === token) writes.delete(accountId);
      };
    }
    const lifecycle = createCustomerLifecycle({ acquireWrite });
    const transfer = createCustomerTransfer({ acquireWrite });
    const upi = createCustomerUpi({ acquireWrite });
    const upiPin = createCustomerUpiPin();
    const payments = createCustomerPayments();
    const statementService = createCustomerStatements();
    const closure = createCustomerClosure({
      acquireWrite,
      hasOpenTransfer: transfer.hasOpen,
    });
    return {
      default: function CustomerSessionWorkspace(props) {
        return (
          <CustomerWorkspace
            {...props}
            opening={opening}
            lifecycle={lifecycle}
            closure={closure}
            transfer={transfer}
            upi={upi}
            upiPin={upiPin}
            payments={payments}
            statementService={statementService}
            session={session}
          />
        );
      },
    };
  });

  function roleRoute(role, audience, Workspace, pages) {
    return {
      path: role.toLowerCase(),
      element: (
        <RoleGate role={role} audience={audience} session={session}>
          {(identity) => (
            <Suspense fallback={<RoleLoading />}>
              <FocusedWorkspace>
                <Workspace
                  key={identity.userId}
                  identity={identity}
                  theme={theme}
                  avatar={role === "CUSTOMER" ? avatar : undefined}
                  securityPath={securityPath(role)}
                  onSignOut={session.signOut}
                  assignmentSource={assignmentSource}
                  session={role !== "CUSTOMER" ? session : undefined}
                />
              </FocusedWorkspace>
            </Suspense>
          )}
        </RoleGate>
      ),
      children: [
        ...pages,
        {
          path: "security",
          element: (
            <Suspense fallback={<p role="status">Opening security…</p>}>
              <Security audience={audience} session={session} />
            </Suspense>
          ),
          handle: { title: "Security", documentTitle: "Security | Apex Bank" },
        },
      ],
    };
  }
  const page = (path, Component, title, documentTitle) => ({
    path,
    element: <Component />,
    handle: { title, documentTitle: `${documentTitle} | Apex Bank` },
  });
  return [
    {
      element: <Root session={session} />,
      errorElement: <RouteError />,
      children: [
        { index: true, element: <Landing theme={theme} /> },
        ...authRoutes.map(([path, audience, flow, title]) => ({
          path,
          element: (
            <Suspense
              fallback={<RoleLoading label="Opening authentication…" />}
            >
              <SignInEntry {...{ audience, flow, theme, session }} />
            </Suspense>
          ),
          handle: { documentTitle: `${title} | Apex Bank` },
        })),
        roleRoute("CUSTOMER", "customer", CustomerWorkspace, [
          page(
            "dashboard",
            CustomerDashboard,
            "Dashboard",
            "Customer dashboard",
          ),
          page(
            profilePath.slice(10),
            Profile,
            "Profile & settings",
            "Profile & settings",
          ),
          page(
            preferencesPath.slice(10),
            Preferences,
            "Preferences",
            "Preferences",
          ),
          page(
            newProfileChangePath.slice(10),
            NewProfileChange,
            "Request profile change",
            "Request profile change",
          ),
          page(
            profilePath.slice(10) + "/changes/:requestId",
            ProfileChange,
            "Profile change",
            "Profile change",
          ),
          page(
            notificationsPath.slice(10),
            Notifications,
            "Notifications",
            "Notifications",
          ),
          page(
            notificationsPath.slice(10) + "/:notificationId",
            Notification,
            "Notification",
            "Notification",
          ),
          page(
            pendingPath.slice(10),
            PendingRequests,
            "Pending requests",
            "Pending requests",
          ),
          page(
            pendingPath.slice(10) + "/:requestType/:requestId",
            PendingDetail,
            "Request details",
            "Request details",
          ),
          page("loans", Loans, "Loans & EMIs", "Loans & EMIs"),
          page("loans/products", Loans, "Loan products", "Loan products"),
          page(
            "loans/products/:productId",
            Loans,
            "Loan product",
            "Loan product",
          ),
          page(
            "loans/applications/:applicationId",
            Loans,
            "Loan application",
            "Loan application",
          ),
          ...[
            ["portfolio", "My loans"],
            [":loanId", "Loan details"],
            [":loanId/emis", "EMI schedule"],
            [":loanId/emis/:emiId", "Installment details"],
            [":loanId/payments", "Loan payment history"],
          ].map(([path, label]) => page("loans/" + path, Loans, label, label)),
          page("cards", Cards, "Cards", "Cards"),
          ...[
            ["applications", "Credit card applications"],
            ["applications/:applicationId", "Credit card application"],
            ["credit/:cardId", "Credit card"],
            ["credit/:cardId/transactions", "Credit purchases"],
            ["credit/:cardId/payments", "Credit payments"],
            ["credit/:cardId/billing-cycles", "Billing cycles"],
            ["credit/:cardId/billing-cycles/:cycleId", "Billing cycle"],
            ["credit/:cardId/limit-requests", "Credit limit requests"],
            [
              "credit/:cardId/limit-requests/:requestId",
              "Credit limit request",
            ],
            ["credit/:cardId/rewards", "Credit card rewards"],
          ].map(([path, title]) => page("cards/" + path, Credit, title, title)),
          page("cards/debit/:cardId", DebitCard, "Debit card", "Debit card"),
          page(
            "cards/debit/:cardId/transactions",
            CardTransactions,
            "Card transactions",
            "Card transactions",
          ),
          page("history", History, "History", "Transaction history"),
          page(
            "history/accounts/:accountId",
            History,
            "History",
            "Account history",
          ),
          page(
            "history/transactions/:transactionReference",
            Transaction,
            "Transaction details",
            "Transaction details",
          ),
          page("history/statements", Statements, "Statements", "Statements"),
          page(
            "history/statements/:statementRequestId",
            Statement,
            "Statement details",
            "Statement details",
          ),
          page("accounts", Accounts, "Accounts", "Accounts"),
          page("upi", UpiPage, "UPI management", "UPI management"),
          page("pay", PayPage, "Pay & transfer", "Pay & transfer"),
          page(
            moneyRequestsPath.slice("/customer/".length),
            MoneyRequests,
            "Money requests",
            "Money requests",
          ),
          page(
            scheduledPaymentsPath.slice("/customer/".length),
            ScheduledPayments,
            "Scheduled payments",
            "Scheduled payments",
          ),
          page(
            "beneficiaries",
            BeneficiariesPage,
            "Beneficiaries",
            "Beneficiaries",
          ),
          page("accounts/open", OpenAccount, "Open account", "Open account"),
          page(
            "accounts/:accountId",
            AccountDetails,
            "Account details",
            "Account details",
          ),
        ]),
        roleRoute("MANAGER", "employee", ManagerWorkspace, [
          page("dashboard", ManagerDashboard, "Dashboard", "Manager dashboard"),
          page("notifications", ManagerInbox, "Notifications", "Notifications"),
          page(
            "notifications/:notificationId",
            ManagerInbox,
            "Notification",
            "Notification",
          ),
          ...Object.entries(managerSections).map(([path, title]) =>
            page("branches/:branchId/" + path, ManagerBranchPage, title, title),
          ),
          ...Object.entries(managerDetails).map(([path, title]) =>
            page(
              "branches/:branchId/" + path + "/:resourceId",
              ManagerBranchPage,
              title,
              title,
            ),
          ),
        ]),
        roleRoute("ADMIN", "employee", AdminWorkspace, [
          page("dashboard", AdminDashboard, "Dashboard", "Admin dashboard"),
          page(
            "finance",
            FinancialOverview,
            "Financial overview",
            "Financial overview",
          ),
          page(
            "finance/branches/:branchId",
            FinancialOverview,
            "Branch financial report",
            "Branch financial report",
          ),
          page(
            "finance/central-ledger",
            CentralLedger,
            "Central Ledger",
            "Central Ledger",
          ),
          page(
            "finance/central-ledger/inject",
            Injection,
            "Inject capital",
            "Inject capital",
          ),
          page(
            "finance/activity",
            FinancialActivity,
            "Financial activity",
            "Financial activity",
          ),
          page(
            "funding-requests",
            FundingDirectory,
            "Funding requests",
            "Funding requests",
          ),
          page(
            "funding-requests/:requestId",
            FundingDetail,
            "Funding request",
            "Funding request",
          ),
          page("branches", BranchDirectory, "Branches", "Branches"),
          page("branches/new", BranchCreate, "Create branch", "Create branch"),
          page(
            "branches/:branchId",
            BranchDetail,
            "Branch details",
            "Branch details",
          ),
          page(
            "branches/:branchId/manager-assignments",
            BranchAssignmentHistory,
            "Manager assignment history",
            "Manager assignment history",
          ),
          page(
            "branches/:branchId/decommission/:operationId",
            DecommissionStatus,
            "Consolidation status",
            "Branch consolidation status",
          ),
          page("managers", ManagerDirectory, "Managers", "Managers"),
          page(
            "managers/:managerId",
            ManagerDetail,
            "Manager details",
            "Manager details",
          ),
          page(
            "managers/:managerId/branches",
            ManagerAssignmentHistory,
            "Branch assignment history",
            "Branch assignment history",
          ),
          page(
            "employees/new",
            ProvisionEmployee,
            "Provision employee",
            "Provision employee",
          ),
          page(
            "employees/invitations",
            EmployeeInvitations,
            "Employee invitations",
            "Employee invitations",
          ),
          page(
            "configuration",
            ConfigurationCatalog,
            "Bank configuration",
            "Bank configuration",
          ),
          page(
            "configuration/categories/:category",
            ConfigurationCategory,
            "Configuration category",
            "Configuration category",
          ),
          page(
            "configuration/settings/:settingKey",
            ConfigurationSetting,
            "Configuration setting",
            "Configuration setting",
          ),
          page(
            "configuration/history",
            ConfigurationHistory,
            "Configuration history",
            "Configuration history",
          ),
          page("loan-products", LoanProducts, "Loan products", "Loan products"),
          page(
            "loan-products/new",
            NewLoanProduct,
            "Create loan product",
            "Create loan product",
          ),
          page(
            "loan-products/:productId",
            LoanProduct,
            "Loan product",
            "Loan product",
          ),
          page("audit-logs", AuditSearch, "Audit logs", "Audit logs"),
          page(
            "audit-logs/:auditLogId",
            AuditDetail,
            "Audit record",
            "Audit record",
          ),
          page(
            "audit-logs/export",
            AuditExportRequest,
            "Request audit export",
            "Request audit export",
          ),
          page(
            "audit-logs/exports/:exportId",
            AuditExportStatus,
            "Audit export status",
            "Audit export status",
          ),
          page("notifications", AdminInbox, "Notifications", "Notifications"),
          page(
            "notifications/:notificationId",
            AdminInbox,
            "Notification",
            "Notification",
          ),
        ]),
        {
          path: "*",
          element: <MissingPage />,
          handle: { documentTitle: "Page not found | Apex Bank" },
        },
      ],
    },
  ];
}

export function createBankRouter(options) {
  return createBrowserRouter(buildRoutes(options));
}
