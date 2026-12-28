import {
  createContext,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { useLocation } from "react-router";
export { branchPath } from "@/shared/navigation/manager-paths";

export const BranchContext = createContext(null);
export const useBranch = () => useContext(BranchContext);

const subscribeEmpty = () => () => {};
const versionEmpty = () => 0;

export function useManagerActions() {
  const { pathname } = useLocation();
  const { handle } = useBranch();
  useSyncExternalStore(
    handle?.subscribe ?? subscribeEmpty,
    handle?.actionVersion ?? versionEmpty,
  );
  return handle?.actions(pathname) ?? [];
}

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
