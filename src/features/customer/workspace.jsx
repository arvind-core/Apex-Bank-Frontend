import {
  ArrowLeftRight,
  CreditCard,
  History,
  House,
  Landmark,
  ListChecks,
  Wallet,
} from "lucide-react";
import { Workspace } from "@/shared/layouts/workspace";

const customerNav = [
  { label: "Home", icon: House, to: "/customer/dashboard" },
  { label: "Accounts", icon: Wallet },
  { label: "Pay", icon: ArrowLeftRight },
  { label: "History", icon: History },
  { label: "Cards", icon: CreditCard },
  { label: "Loans", icon: Landmark },
  { label: "Pending requests", icon: ListChecks },
];

export function CustomerWorkspace(props) {
  return (
    <Workspace
      {...props}
      density="customer"
      title="Customer workspace"
      home="/customer/dashboard"
      items={customerNav}
    />
  );
}
