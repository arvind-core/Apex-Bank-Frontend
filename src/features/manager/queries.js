import { useEffect, useMemo } from "react";
import { useDispatch, useSelector } from "react-redux";
import { bankApi } from "@/shared/http/api";
import {
  managerApiPath,
  assignedBranchesPath,
} from "@/shared/http/manager-paths";
import { apiError } from "@/shared/http/errors";
import { useBranch } from "./branch-context";

const tag = (key, path) => ({ type: "ManagerBranch", id: `${key}:${path}` });
const managerApi = bankApi.injectEndpoints({
  endpoints: (build) => ({
    managerView: build.query({
      async queryFn({ key, path, params }, api) {
        try {
          const result = await api.extra.session.manager.read(
            key,
            { path, params },
            api.signal,
          );
          return result.error
            ? { error: result.error }
            : {
                data: {
                  value: result.data,
                  serverAt: result.serverAt,
                  observedAt: result.observedAt,
                },
              };
        } catch {
          return { error: apiError("INVALID_RESPONSE") };
        }
      },
      providesTags: (_, __, { key, path }) => [tag(key, path)],
      keepUnusedDataFor: 0,
    }),
  }),
});

export function useManagerQuery(key, path, params) {
  const dispatch = useDispatch();
  const serialized = JSON.stringify(params ?? null);
  const args = { key, path, params };
  const select = useMemo(
    () =>
      managerApi.endpoints.managerView.select({
        key,
        path,
        params: JSON.parse(serialized) ?? undefined,
      }),
    [key, path, serialized],
  );
  const result = useSelector(select);
  useEffect(() => {
    if (!key || !path) return;
    const other = JSON.parse(serialized) ?? undefined;
    const query = dispatch(
      managerApi.endpoints.managerView.initiate(
        { key, path, params: other },
        { forceRefetch: true },
      ),
    );
    return () => {
      query.abort();
      query.unsubscribe();
    };
  }, [dispatch, key, path, serialized]);
  const refresh = () =>
    dispatch(
      managerApi.endpoints.managerView.initiate(args, {
        subscribe: false,
        forceRefetch: true,
      }),
    );
  return {
    ...result,
    data: result.data?.value,
    serverAt: result.data?.serverAt,
    observedAt: result.data?.observedAt,
    refresh,
  };
}

export function useAssignments(handle) {
  return useManagerQuery(handle?.key, assignedBranchesPath);
}

export function useBranchQuery(section, id, params) {
  const { branchId, handle } = useBranch();
  const path =
    section === "customer-accounts"
      ? managerApiPath(branchId, "customers", id) + "/accounts"
      : managerApiPath(branchId, section, id);
  return useManagerQuery(handle?.key, path, params);
}

export function refreshAfterDecision(
  dispatch,
  key,
  branch,
  section,
  id,
  customerId,
) {
  const paths = [
    "dashboard",
    "work-queue",
    "customers",
    "customer-activity",
  ].map((value) => managerApiPath(branch, value));
  if (section !== "accounts")
    paths.push(
      managerApiPath(branch, section),
      managerApiPath(branch, section, id),
    );
  if (customerId)
    paths.push(
      managerApiPath(branch, "customers", customerId),
      managerApiPath(branch, "customers", customerId) + "/accounts",
    );
  dispatch(managerApi.util.invalidateTags(paths.map((path) => tag(key, path))));
}
