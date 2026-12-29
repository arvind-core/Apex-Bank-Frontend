import { z } from "zod";
import { adminId } from "../admin-fields";
import { isCanonicalUuid } from "../paths";
import {
  adminRoute,
  auditDetail,
  auditExportPage,
  auditExportStatus,
  auditHome,
  configurationCategories,
  configurationCategory,
  configurationHistory,
  configurationHome,
  configurationSetting,
  newProduct,
  productDetail,
  productHome,
} from "../../navigation/admin-paths";
import { auditExport, auditSearch } from "./audit";
import {
  configurationBody,
  configurationJson,
  historyFilters,
} from "./configuration";
import { categories, policies, unkeyedPolicy } from "./policy-catalog";
import {
  productCreate,
  productFilters,
  productJson,
  productPatch,
} from "./products";

const writes = new Set([
  "configUpdate",
  "productCreate",
  "productUpdate",
  "auditExport",
]);
export const adminFeatureWrite = (kind) => writes.has(kind);
export const adminFeatureRead = (kind) =>
  [
    "configCatalog",
    "configCategory",
    "configSetting",
    "configHistory",
    "productList",
    "productDetail",
    "auditList",
    "auditDetail",
    "auditExportStatus",
  ].includes(kind);
const keyedHeaders = z.strictObject({ "Idempotency-Key": adminId });

export function adminFeatureRequest({
  path,
  method,
  params,
  headers,
  body,
  responseMedia,
  policyView,
}) {
  const [, , , segment, item] = path.split("/");
  const knownSetting =
    Object.hasOwn(policies, item) && path === configurationSetting(item);
  const categorySettings =
    Object.hasOwn(categories, item) &&
    path === configurationCategory(item) + "/settings";
  if (
    policyView !== undefined &&
    (policyView !== true || !knownSetting || method !== "GET")
  )
    return null;
  if (
    params !== undefined &&
    (!params ||
      Object.getPrototypeOf(params) !== Object.prototype ||
      Object.values(params).includes(undefined))
  )
    return null;
  const itemId = isCanonicalUuid(segment) && segment;
  const exportId = isCanonicalUuid(item) && item;
  if (method === "GET" && body === undefined && headers === undefined) {
    if (
      responseMedia === "audit-csv" &&
      exportId &&
      params === undefined &&
      path === auditExportStatus(exportId) + "/download"
    )
      return { kind: "auditDownload", id: exportId, status: 200 };
    if (responseMedia !== undefined) return null;
    const read = (kind, details) => ({
      kind,
      ...details,
      status: 200,
      read: true,
    });
    if (
      path === configurationHistory &&
      historyFilters.safeParse(params ?? {}).success
    )
      return read("configHistory");
    if (path === productHome && productFilters.safeParse(params ?? {}).success)
      return read("productList");
    if (path === auditHome && auditSearch.safeParse(params ?? {}).success)
      return read("auditList");
    if (params !== undefined) return null;
    if (path === configurationCategories) return read("configCatalog");
    if (categorySettings) return read("configCategory", { category: item });
    if (
      knownSetting &&
      (policyView ||
        !["branchFundingPolicy", "initialBranchFunding"].includes(item))
    )
      return read("configSetting", { settingKey: item });
    if (itemId && path === productDetail(itemId))
      return read("productDetail", { id: itemId });
    if (itemId && path === auditDetail(itemId))
      return read("auditDetail", { id: itemId });
    if (exportId && path === auditExportStatus(exportId))
      return read("auditExportStatus", { id: exportId });
    return null;
  }
  if (
    params !== undefined ||
    responseMedia !== undefined ||
    policyView !== undefined
  )
    return null;
  if (
    method === "PATCH" &&
    knownSetting &&
    (unkeyedPolicy(item)
      ? headers === undefined
      : keyedHeaders.safeParse(headers).success) &&
    configurationBody(item).safeParse(body).success
  )
    return { kind: "configUpdate", settingKey: item, status: 200 };
  if (!keyedHeaders.safeParse(headers).success) return null;
  if (
    method === "POST" &&
    path === productHome &&
    productCreate.safeParse(body).success
  )
    return { kind: "productCreate", status: 201 };
  if (
    method === "PATCH" &&
    itemId &&
    path === productDetail(itemId) &&
    productPatch.safeParse(body).success
  )
    return { kind: "productUpdate", id: itemId, status: 200 };
  if (
    method === "POST" &&
    path === auditExportPage &&
    auditExport.safeParse(body).success
  )
    return { kind: "auditExport", status: 202 };
  return null;
}

export function adminFeatureIntent(route, kind, fields) {
  const page = adminRoute(route);
  let path;
  let schema;
  let method = "POST";
  let keyed = true;
  if (kind === "configUpdate" && page?.settingKey) {
    path = route;
    schema = configurationBody(page.settingKey);
    method = "PATCH";
    keyed = !unkeyedPolicy(page.settingKey);
  } else if (
    kind === "productUpdate" &&
    page?.id &&
    route === productDetail(page.id)
  ) {
    path = route;
    schema = productPatch;
    method = "PATCH";
  } else if (kind === "productCreate" && route === newProduct) {
    path = productHome;
    schema = productCreate;
  } else if (kind === "auditExport" && route === auditExportPage) {
    path = route;
    schema = auditExport;
  }
  const body = schema?.safeParse(fields).data;
  return body
    ? {
        kind,
        path,
        body,
        method,
        keyed,
        id: page.id,
        settingKey: page.settingKey,
      }
    : null;
}

export function adminFeatureReadable(spec, route) {
  switch (spec.kind) {
    case "configCatalog":
      return route.path === configurationHome;
    case "configCategory":
      return route.category === spec.category;
    case "configSetting":
      return route.settingKey === spec.settingKey;
    case "configHistory":
      return route.path === configurationHistory;
    case "productList":
      return route.path === productHome;
    case "productDetail":
      return route.path === productDetail(spec.id);
    case "auditList":
      return route.path === auditHome;
    case "auditDetail":
      return route.path === auditDetail(spec.id);
    case "auditExportStatus":
      return route.path === auditExportStatus(spec.id);
    default:
      return true;
  }
}

export function adminFeatureJson(spec, body) {
  switch (spec?.kind) {
    case "configUpdate":
      return configurationJson(
        spec.settingKey,
        configurationBody(spec.settingKey).parse(body),
      );
    case "productCreate":
      return productJson(productCreate.parse(body));
    case "productUpdate":
      return productJson(productPatch.parse(body));
  }
}

export function adminFeatureDeclined(kind, { status, code }) {
  if (status === 400)
    return ["MALFORMED_REQUEST_BODY", "VALIDATION_FAILED"].includes(code);
  if (status === 403) return code === "ACCESS_DENIED";
  if (status === 409 && code === "IDEMPOTENCY_CONFLICT") return true;
  if (kind === "configUpdate")
    return (
      (status === 404 && code === "CONFIGURATION_NOT_FOUND") ||
      (status === 409 && code === "CONFIGURATION_VERSION_CONFLICT") ||
      (status === 422 && code === "INVALID_CONFIGURATION_VALUE") ||
      (status === 503 &&
        [
          "DEBIT_CARD_POLICY_UNAVAILABLE",
          "TRUST_SCORE_POLICY_UNAVAILABLE",
        ].includes(code))
    );
  if (kind === "auditExport")
    return (
      status === 422 &&
      ["AUDIT_EXPORT_RANGE_TOO_WIDE", "AUDIT_EXPORT_ROW_LIMIT"].includes(code)
    );
  return (
    (status === 404 && code === "LOAN_PRODUCT_NOT_FOUND") ||
    (status === 409 &&
      ["CONFIGURATION_VERSION_CONFLICT", "LOAN_PRODUCT_CODE_EXISTS"].includes(
        code,
      ))
  );
}
