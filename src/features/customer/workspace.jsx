import {
  ArrowLeftRight,
  CreditCard,
  History,
  House,
  Landmark,
  ListChecks,
  Wallet,
} from "lucide-react";
import { useState } from "react";
import { Workspace } from "@/shared/layouts/workspace";
import { accountsPath } from "@/shared/navigation/customer-paths";
import { CustomerContext, emptyFilters } from "./workspace-context";
import "./customer.css";

const customerNav = [
  { label: "Home", icon: House, to: "/customer/dashboard" },
  { label: "Accounts", icon: Wallet, to: accountsPath, end: false },
  { label: "Pay", icon: ArrowLeftRight },
  { label: "History", icon: History },
  { label: "Cards", icon: CreditCard },
  { label: "Loans", icon: Landmark },
  { label: "Pending requests", icon: ListChecks },
];

export function CustomerWorkspace(props) {
  const [revealed, setRevealed] = useState(false);
  const [selection, setSelection] = useState({
    filters: emptyFilters,
    version: 0,
  });
  return (
    <CustomerContext.Provider
      value={{
        ...selection,
        selectFilters: (filters) =>
          setSelection(({ version }) => ({ filters, version: version + 1 })),
        revealed,
        toggleVisibility: () => setRevealed((visible) => !visible),
        userId: props.identity.userId,
        avatar: props.avatar,
        securityPath: props.securityPath,
        onSignOut: props.onSignOut,
      }}
    >
      <Workspace
        {...props}
        density="customer"
        title="Customer workspace"
        home="/customer/dashboard"
        items={customerNav}
      />
    </CustomerContext.Provider>
  );
}
