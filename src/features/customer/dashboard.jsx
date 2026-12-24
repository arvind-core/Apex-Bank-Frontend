import { StatePanel } from "@/shared/ui/feedback";

export function Dashboard() {
  return (
    <>
      <h1>Customer dashboard</h1>
      <div className="workspace-regions">
        <StatePanel heading="Accounts">
          Account services are currently unavailable.
        </StatePanel>
        <StatePanel heading="Recent activity">
          Activity will appear when account services are available.
        </StatePanel>
      </div>
    </>
  );
}
