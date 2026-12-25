import { useSyncExternalStore } from "react";
import {
  useCustomerAccountTypesQuery,
  useCustomerOpeningBranchesQuery,
} from "./queries";
import { useCustomer } from "./workspace-context";

export function useOpeningState() {
  const { opening } = useCustomer();
  return useSyncExternalStore(opening.subscribe, opening.get);
}

export function useOpeningTypes(
  userId,
  { skip = false, refresh = false } = {},
) {
  return useCustomerAccountTypesQuery(
    { userId },
    {
      skip,
      refetchOnMountOrArgChange: refresh,
    },
  );
}

export function useOpeningBranches(userId, enabled) {
  return useCustomerOpeningBranchesQuery(
    { userId },
    {
      skip: !enabled,
      refetchOnMountOrArgChange: true,
    },
  );
}
