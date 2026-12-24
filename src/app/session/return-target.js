import { dashboards, safeReturnPath } from "../paths";

export function createReturnTarget() {
  let target;
  return {
    remember(path, role) {
      target = safeReturnPath(path, role);
    },
    consume(verifiedRole) {
      const destination = safeReturnPath(target, verifiedRole);
      target = undefined;
      return (
        destination ??
        (Object.hasOwn(dashboards, verifiedRole)
          ? dashboards[verifiedRole]
          : "/")
      );
    },
  };
}
