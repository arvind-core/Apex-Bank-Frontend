import { z } from "zod";
import { loanSorts } from "@/shared/http/loan-paths";
import { instantKey, istStart, nextDay } from "@/shared/http/history-paths";
import { calendarDay } from "@/shared/http/payment-paths";
import { parseApplication, product } from "@/shared/http/loan-review";
export {
  parseApplication,
  parseProduct,
  parsePreview,
  inBounds,
} from "@/shared/http/loan-review";

const read = (schema, data) => {
  const result = schema.safeParse(data);
  return result.success ? result.data : null;
};

const envelope = z.strictObject({
  page: z.int().min(0).max(10000),
  pageSize: z.int().min(1).max(100),
  hasNext: z.boolean(),
  content: z.array(z.unknown()).max(100),
});
export function parseLoanPage(data, products, params, past = []) {
  const page = read(envelope, data);
  if (
    !page ||
    page.page !== params.page ||
    page.pageSize !== params.pageSize ||
    page.content.length > page.pageSize ||
    (page.hasNext && page.content.length !== page.pageSize)
  )
    return null;
  const ids = new Set(
    past.flatMap((p) => p.content.map((v) => v.productId ?? v.applicationId)),
  );
  const [field, direction] = (params.sort ?? loanSorts[0]).split(",");
  let previous = past.at(-1)?.content.at(-1);
  const content = [];
  for (const raw of page.content) {
    const item = products ? read(product, raw) : parseApplication(raw);
    if (!item) return null;
    const id = item.productId ?? item.applicationId;
    if (ids.has(id)) return null;
    if (products) {
      if (previous && previous.code >= item.code) return null;
    } else {
      const created = instantKey(item.createdAt);
      if (
        (params.status && params.status !== item.status) ||
        (params.loanProductId && params.loanProductId !== item.loanProductId) ||
        (params.createdFrom && created < instantKey(params.createdFrom)) ||
        (params.createdTo && created >= instantKey(params.createdTo))
      )
        return null;
      const key = (v) => instantKey(v[field]) + v.applicationId;
      if (
        previous &&
        (direction === "asc"
          ? key(previous) >= key(item)
          : key(previous) <= key(item))
      )
        return null;
    }
    content.push(item);
    ids.add(id);
    previous = item;
  }
  return { ...page, content };
}
export function loanFilters({ from, to, status, loanProductId, sort }) {
  if (
    [from, to].some((day) => day && !calendarDay.safeParse(day).success) ||
    (from && to && from > to) ||
    to === "9999-12-31" ||
    from === "0001-01-01"
  )
    return null;
  return {
    ...(from && { createdFrom: istStart(from) }),
    ...(to && { createdTo: istStart(nextDay(to)) }),
    ...(status && { status }),
    ...(loanProductId && { loanProductId }),
    ...(sort && { sort }),
  };
}
