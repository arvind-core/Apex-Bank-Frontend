import {
  pending,
  notifications,
  unread,
  idPath,
  count,
} from "@/shared/http/self-service";
import { z } from "zod";
import { selfApi, selfQuery, parse } from "./self-service-queries";
import { parsePage, parseNotice } from "./request-contract";
import { parseClosure } from "./closure-contract";
import { parseTransfer } from "./branch-transfer-contract";
import { closureDetailPath, transferDetailPath } from "@/shared/http/paths";

const api = selfApi.injectEndpoints({
  endpoints: (build) => ({
    customerPending: build.query(
      selfQuery(
        "CustomerPendingRequests",
        pending,
        (data, arg) => parsePage(data, arg.params, true),
        (arg) => arg.params,
      ),
    ),
    notifications: build.query(
      selfQuery(
        "NotificationList",
        notifications,
        (data, arg) => parsePage(data, arg.params, false),
        (arg) => arg.params,
      ),
    ),
    notification: build.query(
      selfQuery(
        "NotificationDetail",
        (arg) => idPath(notifications, arg.id),
        (data, arg) => parseNotice(data, arg.id),
      ),
    ),
    unreadCount: build.query(
      selfQuery("NotificationCount", unread, (data) =>
        parse(z.strictObject({ count }), data),
      ),
    ),
    pendingAccount: build.query(
      selfQuery(
        "CustomerPendingRequests",
        (arg) =>
          arg.type === "ACCOUNT_CLOSURE"
            ? closureDetailPath(arg.id)
            : arg.type === "BRANCH_TRANSFER"
              ? transferDetailPath(arg.id)
              : null,
        (data, arg) => {
          const scope = { accountId: data?.accountId, requestId: arg.id };
          return arg.type === "ACCOUNT_CLOSURE"
            ? parseClosure(data, scope, true)
            : parseTransfer(data, scope);
        },
      ),
    ),
  }),
});
export const {
  useCustomerPendingQuery,
  useNotificationsQuery,
  useNotificationQuery,
  useUnreadCountQuery,
  usePendingAccountQuery,
} = api;
