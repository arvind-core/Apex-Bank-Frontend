import axios from "axios";
import { it, expect, vi, describe } from "vitest";
import { access, customer, memoryTabs } from "../../../tests/fixtures";
import { accountId } from "../../../tests/customer-data";
import { createBankStore } from "@/app/store";
import { createTransport } from "@/shared/http/client";
import { bankBaseQuery } from "@/shared/http/api";
import { safeReturnPath } from "@/app/paths";
import {
  selfRead,
  selfWrite,
  notifications,
  profile,
  preferences,
  pending,
  photo,
  requestTypes,
  profileSchema,
} from "@/shared/http/self-service";
import { parsePage, noticeLink, summaries } from "./request-contract";
import { sample, readStage } from "@/shared/http/private-challenge";
import { createCustomerAvatar } from "@/features/customer-profile";
import {
  profileChangePath,
  pendingDetailPath,
  notificationPath,
} from "@/shared/navigation/customer-paths";
const id = accountId(1),
  cardId = accountId(2);
const when = "2026-12-28T00:00:00.123456Z",
  later = "2027-01-01T00:00:00Z";
const notice = {
  id,
  priority: "HIGH",
  read: false,
  type: "EMAIL_CHANGED",
  title: "Email",
  message: "<b>Updated</b>",
  createdAt: when,
  validUntil: later,
  deepLink: "/profile",
};
const page = (items) => ({
  items,
  page: 0,
  pageSize: 20,
  totalElements: items.length,
  totalPages: items.length ? 1 : 0,
});
const headers = {
  "content-type": "application/json",
  "cache-control": "no-store",
};
const response = (data, status = 200) => ({
  data: JSON.stringify(data),
  status,
  headers,
});
const stage = {
  challengeId: id,
  status: "VERIFICATION_REQUIRED",
  serverTime: when,
  expiresAt: later,
  codeLength: 6,
  resendAvailableAt: when,
};
const verified = {
  challengeId: cardId,
  status: "VERIFIED",
  purpose: "CUSTOMER_EMAIL_CHANGE_NEW",
  serverTime: when,
  expiresAt: later,
  consumptionExpiresAt: later,
};
const customerProfile = {
  customerId: id,
  userId: "LOGIN-01",
  email: "demo@example.test",
  mobileNumber: "9876543210",
  fullName: "Synthetic User",
  dateOfBirth: "1999-12-31",
  address: {
    line1: "Sample Road",
    line2: null,
    city: "Mumbai",
    state: "Maharashtra",
    postalCode: "123456",
    country: "IN",
  },
  nickname: null,
  telegram: { linked: false },
  profilePhoto: { available: false },
};
describe("customer self-service contracts", () => {
  it("restricts all new paths to exact customer routes", () => {
    for (const path of [
      profileChangePath(id),
      notificationPath(id),
      pendingDetailPath("MONEY_REQUEST", id),
      "/customer/profile/preferences",
      "/customer/profile/changes/new",
      "/customer/pending-requests",
    ]) {
      expect(safeReturnPath(path, "CUSTOMER")).toBe(path);
      expect(safeReturnPath(path, "ADMIN")).toBeNull();
      for (const suffix of ["?x=1", "#section", "/", "%2F"])
        expect(safeReturnPath(path + suffix, "CUSTOMER")).toBeNull();
    }
    expect(
      safeReturnPath("/customer/pending-requests/other/" + id, "CUSTOMER"),
    ).toBeNull();
  });
  it("only accepts exact writable fields, true booleans, and bounded multipart uploads", () => {
    expect(profileSchema.safeParse(customerProfile).success).toBe(true);
    expect(
      profileSchema.safeParse({ ...customerProfile, userId: 1 }).success,
    ).toBe(false);
    expect(
      selfWrite({ method: "PATCH", path: profile, body: { nickname: null } }),
    ).toBe(true);
    for (const nickname of ["", " \t", "a".repeat(151), "\ud800", "  name "])
      expect(
        selfWrite({ method: "PATCH", path: profile, body: { nickname } }),
      ).toBe(false);
    expect(
      selfWrite({
        path: profile,
        method: "PATCH",
        body: { nickname: null, fullName: "Other" },
      }),
    ).toBe(false);
    expect(
      selfWrite({
        path: preferences,
        method: "PATCH",
        body: { marketingEmailEnabled: "false" },
      }),
    ).toBe(false);
    expect(selfRead({ path: notifications, params: { read: false } })).toBe(
      true,
    );
    expect(selfRead({ path: notifications, params: { read: "false" } })).toBe(
      false,
    );
    expect(
      selfRead({
        path: pending,
        params: { status: "PENDING", page: 1000, pageSize: 100 },
      }),
    ).toBe(true);
    for (const size of [0, 2097152, 2097153]) {
      const body = new FormData();
      body.append(
        "photo",
        new File([new Uint8Array(size)], "photo.png", { type: "image/png" }),
      );
      const args = {
        path: photo,
        body,
        method: "POST",
        headers: { "Idempotency-Key": id },
      };
      expect(selfWrite(args)).toBe(size === 2097152);
      body.append("extra", "test");
      expect(selfWrite(args)).toBe(false);
    }
  });
  it("rejects unsafe navigation and preserves exact timestamp order and counts", () => {
    for (const link of [
      "https://example.test",
      "/admin/branch-funding-requests",
      "/profile#x",
      "/accounts/../profile",
      "/transactions/" + id.toUpperCase(),
      "/profile?x=1",
    ])
      expect(noticeLink(link)).toBeNull();
    expect(noticeLink("/transactions/" + id)).toBe("/customer/history");
    const two = {
      ...notice,
      id: cardId,
      createdAt: "2026-12-28T00:00:00.123455Z",
    };
    expect(
      parsePage(page([notice, two]), { read: false }, false).items[0].to,
    ).toBe("/customer/profile");
    for (const items of [
      [two, notice],
      [notice, notice],
      [{ ...notice, read: "false" }],
      [{ ...notice, validUntil: when }],
      [{ ...notice, title: "x".repeat(101) }],
    ])
      expect(parsePage(page(items), {}, false)).toBeNull();
    expect(
      parsePage({ ...page([]), page: 7 }, { page: 7 }, false).items,
    ).toEqual([]);
  });
  it("maps all nine resources without exposing backend URLs or granting cancellation", () => {
    const paths = [
      "account-closure-requests",
      "branch-transfer-requests",
      "customer-profile-change-requests",
      "loan-applications",
      "credit-card-applications",
      "debit-cards",
      "credit-cards",
      "money-requests",
      "scheduled-payments",
    ];
    for (const [i, requestType] of requestTypes.entries()) {
      const row = {
        requestType,
        requestId: id,
        status:
          {
            1: "PENDING_CURRENT_BRANCH_APPROVAL",
            3: "PENDING_REVIEW",
            4: "APPLICATION",
            8: "SCHEDULED",
          }[i] ?? "PENDING",
        summary: summaries[requestType],
        createdAt: when,
        validTill: later,
        cancellationAllowed: [0, 1, 2, 3, 8].includes(i),
        direction: i === 7 ? "INCOMING" : null,
        maskedHint: [0, 1, 8].includes(i)
          ? "****1234"
          : [5, 6].includes(i)
            ? "************1234"
            : null,
        navigation: {
          detailPath:
            "/api/v1/" +
            paths[i] +
            "/" +
            (i === 5
              ? cardId
              : i === 6
                ? cardId + "/limit-requests/" + id
                : id),
          cardId: [5, 6].includes(i) ? cardId : null,
        },
      };
      const result = parsePage(page([row]), {}, true).items[0];
      expect(result.to).toMatch(/^\/customer\//);
      expect(result).not.toHaveProperty("navigation");
      const unsafe = parsePage(
        page([
          {
            ...row,
            navigation: {
              ...row.navigation,
              detailPath: "https://example.test",
            },
          },
        ]),
        {},
        true,
      ).items[0];
      expect(unsafe).not.toHaveProperty("to");
      expect(unsafe).not.toHaveProperty("requestId");
      expect(
        parsePage(
          page([{ ...row, cancellationAllowed: !row.cancellationAllowed }]),
          {},
          true,
        ),
      ).toBeNull();
    }
  });
  it("checks transport status, media, raw integers and role before cache access", async () => {
    const request = vi.fn();
    const transport = createTransport({ request });
    for (const path of [
      "/NOTIFICATIONS",
      "/Customers/me",
      "/api/v1/notifications",
      "/customers/me/email%2Fchange",
      "/auth/challenges/" + id + "/verify",
    ])
      await expect(
        transport(
          { path, method: "POST", body: { code: "012345" } },
          "token",
          "CUSTOMER",
        ),
      ).rejects.toThrow();
    await expect(
      transport({ path: profile }, "token", "ADMIN"),
    ).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
    for (const bad of [
      { ...response(notice), status: 202 },
      { ...response(notice), headers: {} },
      {
        ...response(notice),
        headers: { ...headers, "content-type": "text/html" },
      },
    ]) {
      request.mockResolvedValueOnce(bad);
      expect(
        (await transport({ path: notifications }, "token", "CUSTOMER")).error
          .status,
      ).toBe("INVALID_RESPONSE");
    }
    request.mockResolvedValueOnce({
      ...response({}),
      data: '{"count":1.00000000000000001}',
    });
    expect(
      typeof (
        await transport(
          { path: notifications + "/unread-count" },
          "token",
          "CUSTOMER",
        )
      ).data.count,
    ).not.toBe("number");
    const api = {
      getState: () => ({ auth: { status: "verified", identity: customer } }),
      extra: { request },
    };
    expect(
      (
        await bankBaseQuery(
          {
            path: profile,
            method: "PATCH",
            body: { nickname: null },
            protected: true,
          },
          api,
        )
      ).error.status,
    ).toBe(403);
  });
  it("requires distinct email stages and exact purposes", () => {
    const first = readStage(
      responseStage(stage, 202),
      "email",
      "start",
      null,
      sample(),
    );
    expect(first.length).toBe(6);
    const second = {
      ...stage,
      challengeId: cardId,
      status: "NEW_EMAIL_VERIFICATION_REQUIRED",
      purpose: "CUSTOMER_EMAIL_CHANGE_NEW",
    };
    expect(
      readStage(
        responseStage({ ...second, challengeId: id }),
        "email",
        "verify",
        first,
        sample(),
      ),
    ).toBeNull();
    const current = readStage(
      responseStage(second),
      "email",
      "verify",
      first,
      sample(),
    );
    expect(
      readStage(
        responseStage({ ...verified, purpose: "TELEGRAM_LINK" }),
        "email",
        "verify",
        current,
        sample(),
      ),
    ).toBeNull();
    expect(
      readStage(responseStage(verified), "email", "verify", current, sample())
        .proof,
    ).toBe(true);
  });
});
function responseStage(data, status = 200) {
  return { data, status };
}
it("blocks an unissued password challenge before the actual Axios adapter", async () => {
  const adapter = vi.fn(async ({ url }) =>
    response(url.endsWith("/refresh") ? access() : customer),
  );
  const request = createTransport(axios.create({ adapter }));
  const { session, store } = createBankStore({ request, tabs: memoryTabs() });
  await session.restore("customer");
  expect(store.getState().auth.status).toBe("verified");
  const path = "/auth/challenges/" + id + "/verify";
  await session.passwordChangeRequest(
    "customer",
    { path, body: { code: "001234" } },
    new AbortController().signal,
  );
  expect(adapter.mock.calls.map(([config]) => config.url)).toEqual([
    "/api/v1/auth/refresh",
    "/api/v1/auth/me",
  ]);
  session.dispose();
});
it("preserves customer-only transport on a renewed protected read", async () => {
  const request = vi.fn(async ({ path }, token) => {
    if (path === "/auth/me") return responseStage(customer);
    if (path === "/auth/refresh")
      return responseStage(access("token-" + request.mock.calls.length));
    if (token === "token-1")
      return {
        error: { status: 401, code: "AUTHENTICATION_REQUIRED" },
        invalidBearer: true,
      };
    return responseStage(customerProfile);
  });
  const { session } = createBankStore({ request, tabs: memoryTabs() });
  await session.restore("customer");
  expect(
    (await session.authorizedRequest({ path: profile, replay: "safe-read" }))
      .data,
  ).toEqual(customerProfile);
  expect(
    request.mock.calls
      .filter(([args]) => args.path === profile)
      .map((call) => call[2]),
  ).toEqual(["CUSTOMER", "CUSTOMER"]);
  session.dispose();
});
it("strips photo grants from Redux and invalidates old credentials on confirmed email change", async () => {
  const tabs = memoryTabs();
  const request = vi.fn(async (args) => {
    if (args.path === "/auth/me") return responseStage(customer);
    if (args.path === "/auth/refresh") return responseStage(access());
    if (args.path === profile)
      return responseStage({
        ...customerProfile,
        profilePhoto: {
          available: true,
          url: "/api/v1/customer-profile-photos/view/" + "a".repeat(43),
          updatedAt: when,
        },
      });
    if (args.path.endsWith("/change")) return responseStage(stage, 202);
    if (args.path.endsWith(id + "/verify"))
      return responseStage({
        ...stage,
        challengeId: cardId,
        status: "NEW_EMAIL_VERIFICATION_REQUIRED",
        purpose: "CUSTOMER_EMAIL_CHANGE_NEW",
      });
    if (args.path.endsWith(cardId + "/verify")) return responseStage(verified);
    if (args.path.endsWith("/email")) return responseStage(null, 204);
    return { error: { status: 404 } };
  });
  const { store, session } = createBankStore({ request, tabs });
  const avatar = createCustomerAvatar({ store, session });
  await session.restore("customer");
  await avatar.refresh();
  expect(avatar.getProfile().photo).toEqual({
    available: true,
    updatedAt: when,
  });
  const opts = {
    audience: "customer",
    identity: customer,
    prepareDispatch: () => true,
    beforeDispatch: () => true,
  };
  const path = "/auth/challenges/" + id + "/verify";
  expect(
    (
      await session.protectedWriteRequest(opts, {
        path,
        body: { code: "001234" },
        method: "POST",
      })
    ).notDispatched,
  ).toBe(true);
  const flow = session.profileVerification({
    ...opts,
    kind: "email",
    proposal: { newEmail: "new@example.test" },
    customerId: id,
  });
  await flow.run("start");
  await flow.run("verify", "001234");
  await flow.run("verify", "000123");
  expect(JSON.stringify(store.getState())).not.toMatch(
    /000123|001234|new@example.test|customer-profile-photos/,
  );
  await flow.run("complete");
  expect(store.getState().auth.emailChange).toBe("confirmed");
  expect(tabs.read().blocked).toBe(true);
  expect(avatar.get()).toEqual({});
  expect(
    request.mock.calls.filter(([args]) => args.path === path),
  ).toHaveLength(1);
  avatar.dispose();
  session.dispose();
});
