import { useSyncExternalStore } from "react";
import {
  useCustomerAccountTypesQuery,
  useCustomerOpeningBranchesQuery,
} from "./queries";
import { useCustomer } from "./workspace-context";
import { useReadRefresh } from "./use-read-refresh";

export function useOpeningState() {
  const { opening } = useCustomer();
  return useSyncExternalStore(opening.subscribe, opening.get);
}

export function useOpeningTypes(userId, { skip = false } = {}) {
  const query = useCustomerAccountTypesQuery(
    { userId },
    {
      skip,
      refetchOnMountOrArgChange: true,
    },
  );
  useReadRefresh(query, !skip);
  return query;
}

export function useOpeningBranches(userId, enabled) {
  const query = useCustomerOpeningBranchesQuery(
    { userId },
    {
      skip: !enabled,
      refetchOnMountOrArgChange: true,
    },
  );
  useReadRefresh(query, enabled);
  return query;
}
