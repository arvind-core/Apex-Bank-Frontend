import { createContext, useContext, useEffect, useState } from "react";

export const BranchContext = createContext(null);
export const useBranch = () => useContext(BranchContext);

export function useScopedBranch({ identity, generation, branchId, source }) {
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
          if (!controller.signal.aborted) setResult({ key, data });
        },
        () => {
          if (!controller.signal.aborted)
            setResult({ key, data: { status: "unavailable" } });
        },
      );
    return () => controller.abort();
  }, [branchId, identity, key, source]);
  return !source
    ? { status: "unconfigured" }
    : result?.key === key
      ? result.data
      : { status: "pending" };
}

export function branchPath(branchId, page = "dashboard") {
  return `/manager/branches/${encodeURIComponent(branchId)}/${page}`;
}

export function hasAssignment(result, branchId) {
  return (
    result.status === "assigned" &&
    result.branches.some(({ id }) => id === branchId)
  );
}
