import { StatePanel } from "@/shared/ui/feedback";

export function Dashboard() {
  return (
    <>
      <h1>Admin dashboard</h1>
      <div className="workspace-regions">
        <StatePanel heading="Central finance">
          Bank-wide financial reporting is currently unavailable.
        </StatePanel>
        <StatePanel heading="Branch finance">
          Branch funding and activity are currently unavailable.
        </StatePanel>
      </div>
    </>
  );
}
