import { Building2, House, Landmark, ListChecks, Settings } from "lucide-react";
import { Workspace } from "@/shared/layouts/workspace";

const items = [
  { label: "Dashboard", icon: House, to: "/admin/dashboard" },
  { label: "Organization", icon: Building2 },
  { label: "Finance", icon: Landmark },
  { label: "Bank Configuration", icon: Settings },
  { label: "Audit & Exports", icon: ListChecks },
];

export function AdminWorkspace(props) {
  return (
    <Workspace
      {...props}
      density="admin"
      title="Admin workspace"
      home="/admin/dashboard"
      items={items}
    />
  );
}
