import { z } from "zod";
import { customerApi, readCustomer } from "./queries";
import { closureClock } from "./closure-contract";
import { apiError } from "@/shared/http/errors";
import {
  changes,
  preferences,
  preferenceSchema,
  idPath,
  requestedChanges,
  text,
} from "@/shared/http/self-service";
import { uuid } from "@/shared/http/payment-paths";
import { utc, instantKey } from "@/shared/http/history-paths";

export const parse = (schema, data) => {
  const result = schema.safeParse(data);
  return result.success ? result.data : null;
};
const details = z
  .strictObject({
    requestId: uuid,
    branchId: uuid,
    status: z.enum(["PENDING", "APPROVED", "REJECTED"]),
    createdAt: utc,
    validTill: utc,
    requestedChanges,
    reason: text(500),
    decidedAt: utc.nullable(),
    decisionReason: text(500).nullable(),
  })
  .refine((v) => {
    const start = instantKey(v.createdAt),
      end = instantKey(v.validTill);
    if (end <= start) return false;
    if (v.status === "PENDING")
      return v.decidedAt === null && v.decisionReason === null;
    return (
      v.decidedAt &&
      instantKey(v.decidedAt) >= start &&
      instantKey(v.decidedAt) < end &&
      (v.status === "REJECTED") === Boolean(v.decisionReason)
    );
  });
export function profileDetails(data, id) {
  const row = parse(details, data);
  return row && (!id || row.requestId === id) ? row : null;
}
export const scopedTag = (type, userId) => ({ type, id: userId });
export const selfQuery = (type, path, parser, params) => ({
  keepUnusedDataFor: 0,
  providesTags: (_data, _err, arg) => [scopedTag(type, arg.userId)],
  queryFn: (arg, api, _options, base) => {
    const url = typeof path === "function" ? path(arg) : path;
    return url
      ? readCustomer(
          api,
          base,
          arg,
          url,
          (data, timing) => {
            const value = parser(data, arg);
            if (!value) return null;
            const clock = closureClock(timing.serverDate, timing);
            return {
              ...value,
              clock: {
                ...clock,
                confirmed:
                  Number.isFinite(Date.parse(timing.serverDate)) &&
                  new Date(Date.parse(timing.serverDate)).toUTCString() ===
                    timing.serverDate,
              },
            };
          },
          params?.(arg),
        )
      : { error: apiError("INVALID_RESPONSE") };
  },
});
export const selfApi = customerApi.injectEndpoints({
  endpoints: (build) => ({
    customerPreferences: build.query(
      selfQuery("CustomerPreferences", preferences, (data) =>
        parse(preferenceSchema, data),
      ),
    ),
    profileRequest: build.query(
      selfQuery(
        "ProfileRequest",
        (arg) => idPath(changes, arg.id),
        (data, arg) => profileDetails(data, arg.id),
      ),
    ),
  }),
});
export const { useCustomerPreferencesQuery, useProfileRequestQuery } = selfApi;
export function refreshSelf(store, userId, types) {
  const tags = types.map((type) => scopedTag(type, userId));
  const { dispatch, getState } = store;
  const entries = selfApi.util.selectInvalidatedBy(getState(), tags);
  const initial = [];
  for (const name of [
    "customerPending",
    "customerDashboard",
    "pendingAccount",
    "profileRequest",
    "customerPreferences",
    "notifications",
    "notification",
    "unreadCount",
  ]) {
    if (!selfApi.endpoints[name]) continue;
    for (const arg of selfApi.util.selectCachedArgsForQuery(getState(), name)) {
      if (arg.userId !== userId) continue;
      const query = dispatch(selfApi.util.getRunningQueryThunk(name, arg));
      if (!query) continue;
      const matching = entries.some(
        (entry) => entry.queryCacheKey === query.queryCacheKey,
      );
      if (!matching) {
        const type = {
          customerPending: "CustomerPendingRequests",
          customerDashboard: "CustomerDashboard",
          pendingAccount: "CustomerPendingRequests",
          profileRequest: "ProfileRequest",
          customerPreferences: "CustomerPreferences",
          notifications: "NotificationList",
          notification: "NotificationDetail",
          unreadCount: "NotificationCount",
        }[name];
        if (!types.includes(type)) continue;
        initial.push(
          query.then(() => {
            const auth = getState().auth;
            if (
              auth.status === "verified" &&
              auth.identity.userId === userId &&
              !selfApi.endpoints[name].select(arg)(getState()).isUninitialized
            )
              dispatch(
                selfApi.endpoints[name].initiate(arg, {
                  forceRefetch: true,
                  subscribe: false,
                }),
              );
          }),
        );
      }
      query.abort();
    }
  }
  dispatch(selfApi.util.invalidateTags(tags));
  return Promise.all(initial);
}
export const noticeTags = [
  "NotificationList",
  "NotificationDetail",
  "NotificationCount",
];
export const pendingTags = ["CustomerDashboard", "CustomerPendingRequests"];
