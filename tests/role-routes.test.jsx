import { matchRoutes } from "react-router";
import { expect, it } from "vitest";
import { authRoutes, dashboards, safeReturnPath } from "@/app/paths";
import { buildRoutes } from "@/app/router";
import { categories, policies } from "@/shared/http/admin/policy-catalog";
import { requestSegments } from "@/shared/navigation/customer-paths";

const routes = buildRoutes({ session: {} });
const roles = Object.keys(dashboards);
const uuid = "11111111-1111-4111-8111-111111111111";
const parameters = {
  transactionReference: "FT_01",
  requestType: requestSegments.ACCOUNT_CLOSURE,
  category: Object.keys(categories)[0],
  settingKey: Object.keys(policies)[0],
};

it("matches public routes without admitting them as protected return targets", () => {
  for (const path of ["/", ...authRoutes.map(([path]) => "/" + path)]) {
    const match = matchRoutes(routes, path).at(-1);
    expect(match.route.index ? "/" : "/" + match.route.path).toBe(path);
    for (const role of roles) expect(safeReturnPath(path, role)).toBeNull();
  }
});

it.each(roles)(
  "checks every mounted %s route and its return target",
  (role) => {
    const root = routes[0].children.find(
      ({ path }) => path === role.toLowerCase(),
    );
    for (const child of root.children) {
      const path =
        "/" +
        root.path +
        "/" +
        child.path.replace(/:(\w+)/g, (_, key) => parameters[key] ?? uuid);
      expect(matchRoutes(routes, path).at(-1).route, path).toBe(child);
      expect(safeReturnPath(path, role), path).toBe(path);
      for (const other of roles.filter((name) => name !== role))
        expect(safeReturnPath(path, other), path).toBeNull();
      for (const suffix of ["/extra", "?return=external", "#fragment"])
        expect(safeReturnPath(path + suffix, role)).toBeNull();
      if (path.includes(uuid))
        expect(
          safeReturnPath(path.replace(uuid, "not-an-id"), role),
        ).toBeNull();
    }
  },
);
