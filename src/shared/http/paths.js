export const apiPrefix = "/api/v1";
export const photoPath = /^\/customer-profile-photos\/view\/[A-Za-z0-9_-]{43}$/;

export function profilePhotoPath(url) {
  if (typeof url !== "string" || !url.startsWith(apiPrefix)) return null;
  const path = url.slice(apiPrefix.length);
  return photoPath.test(path) &&
    path.length === "/customer-profile-photos/view/".length + 43
    ? path
    : null;
}
