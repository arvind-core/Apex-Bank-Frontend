import { z } from "zod";
import { apiPrefix, isCanonicalUuid } from "@/shared/http/paths";
import { uuid } from "@/shared/http/payment-paths";
import { utc, instantKey } from "@/shared/http/history-paths";
import {
  count,
  requestTypes,
  requestStatuses,
  pendingStagesByType,
  notificationTypes,
  priorities,
  text,
} from "@/shared/http/self-service";
import {
  profileChangePath,
  loanApplicationPath,
  debitCardPath,
  creditPagePath,
  pendingDetailPath,
  profilePath,
  accountsPath,
  loansPath,
  cardsPath,
  scheduledPaymentsPath,
  moneyRequestsPath,
  historyPath,
} from "@/shared/navigation/customer-paths";

export const summaries = {
  ACCOUNT_CLOSURE: "Account closure request",
  BRANCH_TRANSFER: "Account branch transfer",
  PROFILE_CHANGE: "Profile change request",
  LOAN_APPLICATION: "Loan application",
  CREDIT_CARD_APPLICATION: "Credit card application",
  DEBIT_CARD_LIMIT: "Debit card limit request",
  CREDIT_CARD_LIMIT: "Credit card limit request",
  MONEY_REQUEST: "Money request",
  SCHEDULED_PAYMENT: "Scheduled payment",
};
const loanSummary = {
  OFFER_PENDING: "Loan offer",
  ACCEPTED_AWAITING_FUNDS: "Accepted loan offer awaiting funds",
};
const navigation = z.strictObject({
  detailPath: z.string(),
  cardId: uuid.nullish(),
});
export function requestLink({
  requestType: type,
  requestId: id,
  navigation: raw,
  status,
  summary,
}) {
  const parsed = navigation.safeParse(raw);
  if (
    !parsed.success ||
    !isCanonicalUuid(id) ||
    !pendingStagesByType[type]?.includes(status) ||
    summary !==
      ((type === "LOAN_APPLICATION" && loanSummary[status]) || summaries[type])
  )
    return null;
  const { cardId, detailPath } = parsed.data;
  const card = type === "DEBIT_CARD_LIMIT" || type === "CREDIT_CARD_LIMIT";
  if (card !== Boolean(cardId)) return null;
  const paths = {
    ACCOUNT_CLOSURE: "account-closure-requests/" + id,
    BRANCH_TRANSFER: "branch-transfer-requests/" + id,
    PROFILE_CHANGE: "customer-profile-change-requests/" + id,
    LOAN_APPLICATION: "loan-applications/" + id,
    CREDIT_CARD_APPLICATION: "credit-card-applications/" + id,
    DEBIT_CARD_LIMIT: "debit-cards/" + cardId,
    CREDIT_CARD_LIMIT: "credit-cards/" + cardId + "/limit-requests/" + id,
    MONEY_REQUEST: "money-requests/" + id,
    SCHEDULED_PAYMENT: "scheduled-payments/" + id,
  };
  if (detailPath !== apiPrefix + "/" + paths[type]) return null;
  switch (type) {
    case "LOAN_APPLICATION":
      return loanApplicationPath(id);
    case "PROFILE_CHANGE":
      return profileChangePath(id);
    case "DEBIT_CARD_LIMIT":
      return debitCardPath(cardId);
    case "CREDIT_CARD_LIMIT":
      return creditPagePath({ kind: "limit-requests", cardId, id });
    case "CREDIT_CARD_APPLICATION":
      return creditPagePath({ kind: "applications", id });
    default:
      return pendingDetailPath(type, id);
  }
}
const item = z.strictObject({
  requestType: z.enum(requestTypes),
  requestId: uuid,
  status: z.enum(requestStatuses),
  createdAt: utc,
  validTill: utc.nullish(),
  summary: text(100),
  cancellationAllowed: z.boolean(),
  direction: z.enum(["INCOMING", "OUTGOING"]).nullish(),
  maskedHint: z.string().nullish(),
  navigation: z.unknown(),
});
function validRequest(row, params) {
  const {
    requestType: type,
    status,
    createdAt,
    validTill,
    direction,
    maskedHint,
    cancellationAllowed,
    summary,
  } = row;
  if (
    !pendingStagesByType[type].includes(status) ||
    (params.requestType && type !== params.requestType) ||
    (params.status && params.status !== status)
  )
    return false;
  const money = type === "MONEY_REQUEST";
  if (
    money !== !!direction ||
    summary !==
      ((type === "LOAN_APPLICATION" && loanSummary[status]) || summaries[type])
  )
    return false;
  const noDeadline =
    status === "PROCESSING" ||
    (type === "BRANCH_TRANSFER" && status === "SCHEDULED");
  if (
    noDeadline === !!validTill ||
    (validTill && instantKey(validTill) <= instantKey(createdAt))
  )
    return false;
  const cancel =
    type === "ACCOUNT_CLOSURE" ||
    type === "PROFILE_CHANGE" ||
    (type === "BRANCH_TRANSFER" && !noDeadline) ||
    (type === "SCHEDULED_PAYMENT" && status === "SCHEDULED") ||
    (type === "LOAN_APPLICATION" && status === "PENDING_REVIEW") ||
    (money && direction === "OUTGOING");
  if (cancel !== cancellationAllowed) return false;
  if (
    ["ACCOUNT_CLOSURE", "BRANCH_TRANSFER", "SCHEDULED_PAYMENT"].includes(type)
  )
    return /^\*{4}\d{4}$/.test(maskedHint);
  if (["DEBIT_CARD_LIMIT", "CREDIT_CARD_LIMIT"].includes(type))
    return /^\*{12}\d{4}$/.test(maskedHint);
  return maskedHint == null;
}
export function noticeLink(path) {
  const mapping = {
    "/profile": profilePath,
    "/accounts": accountsPath,
    "/loans": loansPath,
    "/cards": cardsPath,
    "/money-requests": moneyRequestsPath,
    "/scheduled-payments": scheduledPaymentsPath,
  };
  if (Object.hasOwn(mapping, path)) return mapping[path];
  return typeof path === "string" &&
    path === "/transactions/" + path.slice(14) &&
    isCanonicalUuid(path.slice(14))
    ? historyPath
    : null;
}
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
export function parseNotice(data, id) {
  const parsed = notice.safeParse(data);
  if (
    !parsed.success ||
    (id && parsed.data.id !== id) ||
    instantKey(parsed.data.createdAt) >= instantKey(parsed.data.validUntil)
  )
    return null;
  const { deepLink, ...row } = parsed.data;
  return { ...row, to: noticeLink(deepLink) };
}
const page = z.strictObject({
  items: z.array(z.unknown()).max(100),
  page: count,
  pageSize: count,
  totalElements: count,
  totalPages: count,
});
export function parsePage(data, params, requests) {
  const parsed = page.safeParse(data);
  if (!parsed.success) return null;
  const {
    items,
    page: current,
    pageSize: size,
    totalElements: total,
    totalPages,
  } = parsed.data;
  if (
    current !== (params.page ?? 0) ||
    size !== (params.pageSize ?? 20) ||
    totalPages !== Math.ceil(total / size) ||
    items.length !== Math.max(0, Math.min(size, total - current * size))
  )
    return null;
  let previous;
  const keys = new Set();
  const rows = [];
  for (const value of items) {
    const row = requests ? item.safeParse(value).data : parseNotice(value);
    if (!row || (requests && !validRequest(row, params))) return null;
    if (
      !requests &&
      ((params.read !== undefined && params.read !== row.read) ||
        (params.priority && row.priority !== params.priority) ||
        (params.notificationType && params.notificationType !== row.type) ||
        (params.from && instantKey(row.createdAt) < instantKey(params.from)) ||
        (params.until && instantKey(row.createdAt) >= instantKey(params.until)))
    )
      return null;
    const id = requests ? row.requestType + "/" + row.requestId : row.id;
    if (keys.has(id)) return null;
    keys.add(id);
    const time = instantKey(row.createdAt);
    if (
      previous &&
      (time === previous.time
        ? requests
          ? id <= previous.id
          : id >= previous.id
        : params.sort === "createdAt,asc"
          ? time < previous.time
          : time > previous.time)
    )
      return null;
    previous = { time, id };
    if (requests) {
      const to = requestLink(row);
      const { navigation: Ignored, ...safe } = row;
      rows.push(
        to
          ? { ...safe, to }
          : {
              summary: "Request details unavailable",
              requestType: row.requestType,
              createdAt: row.createdAt,
            },
      );
    } else rows.push(row);
  }
  return { ...parsed.data, items: rows };
}
