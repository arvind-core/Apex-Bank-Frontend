export const apiPrefix = "/api/v1";
export const transferPath = "/branch-transfer-requests";
export const closurePath = "/account-closure-requests";
const canonicalUuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export const isCanonicalUuid = (value) =>
  typeof value === "string" && value.length === 36 && canonicalUuid.test(value);

export const isClosureId = isCanonicalUuid;

export const closureDetailPath = (id) =>
  isClosureId(id) ? closurePath + "/" + id : null;

export const isClosureDetailPath = (path) =>
  typeof path === "string" &&
  path === closureDetailPath(path.slice(closurePath.length + 1));

export const transferDetailPath = (id) =>
  isClosureId(id) ? transferPath + "/" + id : null;

export const isTransferDetailPath = (path) =>
  typeof path === "string" &&
  path === transferDetailPath(path.slice(transferPath.length + 1));

export function isCustomerRequestCancellation({
  path,
  body,
  params,
  headers,
  responseMedia,
}) {
  return (
    (isClosureDetailPath(path) || isTransferDetailPath(path)) &&
    body === undefined &&
    params === undefined &&
    headers === undefined &&
    responseMedia === undefined
  );
}
export const photoPath = /^\/customer-profile-photos\/view\/[A-Za-z0-9_-]{43}$/;

export function profilePhotoPath(url) {
  if (typeof url !== "string" || !url.startsWith(apiPrefix)) return null;
  const path = url.slice(apiPrefix.length);
  return photoPath.test(path) &&
    path.length === "/customer-profile-photos/view/".length + 43
    ? path
    : null;
}
