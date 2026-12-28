import { createContext, useContext, useEffect, useState } from "react";
export { branchPath } from "@/shared/navigation/manager-paths";

export const BranchContext = createContext(null);
export const useBranch = () => useContext(BranchContext);

export function useTestAssignments({ identity, generation, branchId, source }) {
  const [result, setResult] = useState(null);
  const key = JSON.stringify([
    identity.userId,
    identity.role,
    generation,
    branchId,
  ]);
  useEffect(() => {
    if (!source) return;
    const controller = new AbortController();
    Promise.resolve()
      .then(() => source({ identity, branchId, signal: controller.signal }))
      .then(
        (data) => {
          if (!controller.signal.aborted)
            setResult({
              key,
              data: {
                ...data,
                branches:
                  data.branches?.map(({ id, label }) => ({
                    branchId: id,
                    name: label,
                  })) ?? [],
              },
            });
        },
        () => {
          if (!controller.signal.aborted)
            setResult({ key, data: { status: "unavailable", branches: [] } });
        },
      );
    return () => controller.abort();
  }, [branchId, identity, key, source]);
  return result?.key === key
    ? result.data
    : { status: "pending", branches: [] };
}
