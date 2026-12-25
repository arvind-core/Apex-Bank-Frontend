import { Link } from "react-router";
import { Button } from "@/shared/ui/button";
import {
  accountOpeningPath,
  accountPath,
} from "@/shared/navigation/customer-paths";
import { useOpeningState, useOpeningTypes } from "./opening-hooks";
import { useCustomer } from "./workspace-context";

export function OpeningEntry() {
  const { userId, opening } = useCustomer();
  const state = useOpeningState();
  const pending = ["opening", "unknown", "conflict", "rejected"].includes(
    state.kind,
  );
  const types = useOpeningTypes(userId);
  const available = types.currentData?.items?.some(
    ({ available }) => available,
  );
  if (!pending && !available && !types.isError) return null;
  return (
    <Button asChild>
      <Link
        to={accountOpeningPath}
        onClick={state.kind === "success" ? opening.startNew : undefined}
      >
        {pending
          ? "Continue account opening"
          : types.isError
            ? "Check account availability"
            : "Open account"}
      </Link>
    </Button>
  );
}

export function NewAccountFilterNotice() {
  const state = useOpeningState();
  const { filters } = useCustomer();
  if (state.kind !== "success") return null;
  const { receipt } = state;
  const excluded =
    (filters.status && filters.status !== "ACTIVE") ||
    (filters.accountType && filters.accountType !== receipt.accountType);
  if (!excluded) return null;
  return (
    <div className="customer-panel">
      <p>Your current filters exclude the newly opened account.</p>
      <Link className="customer-link" to={accountPath(receipt.accountId)}>
        View new account
      </Link>
    </div>
  );
}
