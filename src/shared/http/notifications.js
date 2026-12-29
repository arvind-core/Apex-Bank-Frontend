import { z } from "zod";
import { uuid } from "./payment-paths";
import { instantKey, utc } from "./history-paths";
import {
  text,
  priorities,
  notificationTypes,
  count,
  notifications,
  unread,
  readAll,
  selfRead,
  selfWrite,
} from "./self-service";
import { validPage } from "./manager-paths";
import { isManagerBranchPath, branchPath } from "../navigation/manager-paths";

const notice = z.strictObject({
  id: uuid,
  priority: z.enum(priorities),
  read: z.boolean(),
  type: z.enum(notificationTypes),
  title: text(100),
  message: text(300),
  createdAt: utc,
  validUntil: utc,
  deepLink: z.string().max(512).nullable(),
});
export function parseNotice(data, id, link) {
  const parsed = notice.safeParse(data);
  if (
    !parsed.success ||
    (id && parsed.data.id !== id) ||
    instantKey(parsed.data.createdAt) >= instantKey(parsed.data.validUntil)
  )
    return null;
  const { deepLink, ...row } = parsed.data;
  return { ...row, to: link(deepLink, row.type) };
}
export const page = z.strictObject({
  items: z.array(z.unknown()).max(100),
  page: count,
  pageSize: count,
  totalElements: count,
  totalPages: count,
});

export function noticeRequest(args) {
  const { path } = args;
  if (typeof path !== "string") return false;
  if (
    path === unread ||
    path === notifications ||
    (path.startsWith(notifications + "/") &&
      !path.endsWith("/read") &&
      path !== readAll)
  )
    return selfRead(args);
  return (
    (path === readAll ||
      (path.startsWith(notifications + "/") && path.endsWith("/read"))) &&
    selfWrite(args)
  );
}
function managerLink(path, branches) {
  if (!path || !isManagerBranchPath(path)) return null;
  const [, , , branch, section, id] = path.split("/");
  return branches.some((row) => row.branchId === branch)
    ? branchPath(branch, section, id)
    : null;
}
export function managerNotification(args, raw, branches, serverAt) {
  return staffNotification(
    args,
    raw,
    (path) => managerLink(path, branches),
    serverAt,
  );
}

export function staffNotification(args, raw, link, serverAt) {
  const { path, params, method } = args;
  if (path === unread) return z.strictObject({ count }).safeParse(raw).data;
  if (path === readAll)
    return z.strictObject({ updatedCount: count }).safeParse(raw).data;
  const parse = (item, id) => {
    const row = parseNotice(item, id, link);
    return row && (!serverAt || Date.parse(row.validUntil) > serverAt)
      ? row
      : null;
  };
  if (path !== notifications) {
    const row = parse(raw, path.split("/")[2]);
    return method === "POST" && !row?.read ? null : row;
  }
  const value = page.safeParse(raw).data;
  if (!value || !validPage(value, params)) return null;
  let previous;
  const ids = new Set();
  const items = [];
  for (const item of value.items) {
    const row = parse(item);
    if (
      !row ||
      ids.has(row.id) ||
      (params?.read !== undefined && params.read !== row.read) ||
      (params?.priority && params.priority !== row.priority) ||
      (params?.notificationType && params.notificationType !== row.type) ||
      (params?.from && instantKey(row.createdAt) < instantKey(params.from)) ||
      (params?.until && instantKey(row.createdAt) >= instantKey(params.until))
    )
      return null;
    const stamp = instantKey(row.createdAt) + row.id;
    if (previous && stamp >= previous) return null;
    previous = stamp;
    ids.add(row.id);
    items.push(row);
  }
  return { ...value, items };
}
