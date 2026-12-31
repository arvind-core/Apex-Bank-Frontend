import { useEffect, useMemo } from "react";
import { useDispatch, useSelector } from "react-redux";
import { bankApi } from "@/shared/http/api";
import {
  managerApiPath,
  assignedBranchesPath,
  funding,
  loan,
} from "@/shared/http/manager-paths";
import { apiError } from "@/shared/http/errors";
import { useBranch } from "./branch-context";

const tag = (key, path) => ({ type: "ManagerBranch", id: `${key}:${path}` });
const managerApi = bankApi.injectEndpoints({
  endpoints: (build) => ({
    managerView: build.query({
      async queryFn({ key, path, params, noticeScope }, api) {
        try {
          const result =
            noticeScope !== undefined
              ? await api.extra.session.manager.notice(
                  key,
                  { path, params },
                  api.signal,
                  noticeScope,
                )
              : await api.extra.session.manager.read(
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
                  observedWall: result.observedWall,
                },
              };
        } catch {
          return { error: apiError("INVALID_RESPONSE") };
        }
      },
      providesTags: (_, __, { key, path, noticeScope }) => [
        tag(key, noticeScope === undefined ? path : "inbox"),
      ],
      keepUnusedDataFor: 0,
    }),
  }),
});

export function useManagerQuery(key, path, params, noticeScope) {
  const dispatch = useDispatch();
  const serialized = JSON.stringify(params ?? null);
  const args = { key, path, params, noticeScope };
  const select = useMemo(
    () =>
      managerApi.endpoints.managerView.select({
        key,
        path,
        noticeScope,
        params: JSON.parse(serialized) ?? undefined,
      }),
    [key, path, serialized, noticeScope],
  );
  const result = useSelector(select);
  useEffect(() => {
    if (!key || !path) return;
    let active = true;
    let query;
    // Let StrictMode replay setup and cleanup before starting a request.
    // Otherwise RTK Query deduplicates the second setup against the aborted read.
    queueMicrotask(() => {
      if (!active) return;
      query = dispatch(
        managerApi.endpoints.managerView.initiate(
          {
            key,
            path,
            params: JSON.parse(serialized) ?? undefined,
            noticeScope,
          },
          { forceRefetch: true },
        ),
      );
    });
    return () => {
      active = false;
      query?.abort();
      query?.unsubscribe();
    };
  }, [dispatch, key, path, serialized, noticeScope]);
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
    observedWall: result.data?.observedWall,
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
  receipt,
) {
  const paths = [
    "dashboard",
    "work-queue",
    "customers",
    "customer-activity",
  ].map((value) => managerApiPath(branch, value));
  if (
    (section === loan && receipt?.status === "DISBURSED") ||
    section === funding
  )
    paths.push(
      managerApiPath(branch, "financial-position"),
      managerApiPath(branch, "financial-movements"),
    );
  if (section === funding) id = receipt.requestId;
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

export function useInboxQuery(path, params) {
  const { handle, result } = useBranch();
  return useManagerQuery(
    handle?.key,
    result.status === "pending" ? null : path,
    params,
    result.noticeScope,
  );
}
export function refreshInbox(dispatch, key) {
  dispatch(managerApi.util.invalidateTags([tag(key, "inbox")]));
}
