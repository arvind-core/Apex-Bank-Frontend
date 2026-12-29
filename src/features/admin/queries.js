import { skipToken } from "@reduxjs/toolkit/query";
import { bankApi } from "@/shared/http/api";
import { apiError } from "@/shared/http/errors";
import { branches, managers } from "@/shared/http/admin-paths";
import { notifications } from "@/shared/http/self-service";
import {
  branchDetails,
  branchHistory,
  managerDetails,
  managerHistory,
} from "@/shared/navigation/admin-paths";
import { useAdmin } from "./context";

const org = (key, path) => ({
  type: "AdminOrganization",
  id: key + ":" + path,
});
const inbox = (key) => ({ type: "AdminInbox", id: key });

const { useAdminReadQuery } = bankApi.injectEndpoints({
  endpoints: (build) => ({
    adminRead: build.query({
      async queryFn({ key, path, params }, api) {
        try {
          const result = await api.extra.session.admin.read(
            key,
            { path, params },
            api.signal,
          );
          return result.error ? { error: result.error } : { data: result.data };
        } catch {
          return { error: apiError("INVALID_RESPONSE") };
        }
      },
      keepUnusedDataFor: 0,
      providesTags: (_, __, { key, path }) => [
        path === notifications || path.startsWith(notifications + "/")
          ? inbox(key)
          : org(key, path),
      ],
    }),
  }),
});

export function useAdminRead(path, params) {
  const handle = useAdmin();
  const query = useAdminReadQuery(
    handle && path ? { key: handle.key, path, params } : skipToken,
    { refetchOnMountOrArgChange: true },
  );
  return { ...query, data: query.currentData, refresh: query.refetch };
}

export const refreshAdminInbox = (dispatch, key) =>
  dispatch(bankApi.util.invalidateTags([inbox(key)]));

export function refreshOrganization(dispatch, key, { intent, context, data }) {
  const paths = new Set([branches, managers]);
  const branchIds = [
    context?.branch?.branchId,
    data?.branchId,
    data?.sourceBranchId,
    data?.destinationBranchId,
  ];
  const managerIds = [
    context?.branch?.currentManager?.managerId,
    context?.candidate?.managerId,
    context?.manager?.managerId,
    intent?.body?.employeeId,
    data?.managerId,
    ...(data?.role === "MANAGER" ? [data.employeeId] : []),
  ];
  for (const id of branchIds.filter(Boolean)) {
    paths.add(branchDetails(id));
    paths.add(branchDetails(id) + "/manager");
    paths.add(branchHistory(id));
  }
  for (const id of managerIds.filter(Boolean)) {
    paths.add(managerDetails(id));
    paths.add(managerHistory(id));
  }
  dispatch(
    bankApi.util.invalidateTags(Array.from(paths, (path) => org(key, path))),
  );
}
