import axios, { AxiosHeaders } from "axios";
import { apiError, retryTime } from "./errors";

import { apiPrefix, photoPath } from "./paths";
import { isUpiApiPath, upisPath } from "./upi-paths";
const identityPath = "/auth/me";
const cookiePath = /^\/auth\/(?:employee\/)?(?:logout|refresh)$/;
const jsonMediaType = /^application\/(?:json|[\w.+-]+\+json)(?:\s*;|$)/i;

function validatePath(path) {
  if (
    typeof path !== "string" ||
    !/^\/[\w/-]+$/.test(path) ||
    path.includes("//") ||
    path.endsWith("/")
  ) {
    throw new TypeError("Expected a relative API path");
  }
}

function readJson(response) {
  if (
    typeof response.data !== "string" ||
    !jsonMediaType.test(response.headers["content-type"] ?? "")
  ) {
    return undefined;
  }
  try {
    return JSON.parse(response.data, (_, value, context) => {
      if (typeof value !== "number") return value;
      const source = context?.source;
      if (typeof source !== "string") {
        throw new TypeError("JSON numeric token source is unavailable");
      }
      return /^-?\d+$/.test(source) && Number.isSafeInteger(value)
        ? value
        : source;
    });
  } catch {
    return undefined;
  }
}

export function createTransport(
  instance = axios.create({
    adapter: "fetch",
    fetchOptions: { redirect: "error" },
    timeout: 12_000,
  }),
) {
  return async function request(
    { path, method = "GET", params, body, headers, signal, responseMedia },
    credential,
  ) {
    validatePath(path);
    const jpeg = responseMedia === "jpeg";
    if (
      jpeg &&
      (!photoPath.test(path) ||
        method !== "GET" ||
        !credential ||
        body !== undefined ||
        params !== undefined)
    ) {
      throw new TypeError("Expected an authorized profile photo read");
    }
    const session = cookiePath.test(path);
    const upi = isUpiApiPath(path);
    const requestHeaders = new AxiosHeaders(session ? {} : headers);
    requestHeaders.delete(["Authorization", "X-ApexBank-Session", "Cookie"]);
    requestHeaders.set("Authorization", false);
    requestHeaders.set("X-ApexBank-Session", false);
    if (session) {
      if (method !== "POST" || body !== undefined || params !== undefined) {
        throw new TypeError("Expected an empty session POST");
      }
      requestHeaders.set("X-ApexBank-Session", "1", true);
      requestHeaders.set("Content-Type", false);
    } else if (credential) {
      requestHeaders.set("Authorization", `Bearer ${credential}`, true);
    }
    if (upi && method !== "GET")
      requestHeaders.set(
        "Content-Type",
        body === undefined ? false : "application/json",
        true,
      );
    if (jpeg) requestHeaders.set("Accept", "image/jpeg");
    try {
      const response = await instance.request({
        url: apiPrefix + path,
        method,
        params,
        responseType: jpeg ? "blob" : "text",
        ...((jpeg || upi) && {
          fetchOptions: { redirect: "error", cache: "no-store" },
        }),
        validateStatus: () => true,
        transformResponse: [(data) => data],
        data: body,
        headers: requestHeaders,
        signal,
        withCredentials:
          session ||
          (path.startsWith("/auth/") && path !== identityPath && !credential),
      });
      const { status } = response;
      if (jpeg && status >= 200 && status < 300) {
        const type = response.headers["content-type"] ?? "";
        return status === 200 &&
          /^image\/jpeg(?:\s*;|$)/i.test(type) &&
          response.data instanceof Blob &&
          response.data.size > 0
          ? { data: response.data, status }
          : { error: apiError("INVALID_RESPONSE") };
      }
      // Photo errors contain no presentation data. Handle them by status.
      const json =
        status === 204 ? null : jpeg ? undefined : readJson(response);
      if (status >= 200 && status < 300) {
        return json === undefined
          ? { error: apiError("INVALID_RESPONSE") }
          : {
              data: json,
              status,
              pending: status === 202,
              ...(response.headers.date && {
                serverDate: response.headers.date,
              }),
            };
      }
      return {
        error: apiError(status, json, response.headers),
        invalidBearer:
          status === 401 &&
          json?.code === "AUTHENTICATION_REQUIRED" &&
          /^Bearer\s+error="invalid_token"$/i.test(
            response.headers["www-authenticate"] ?? "",
          ),
        retryAt: retryTime(
          response.headers["retry-after"],
          Date.now(),
          path === upisPath && method === "GET",
        ),
      };
    } catch (error) {
      return {
        error: apiError(
          axios.isCancel(error) || signal?.aborted ? "CANCELLED" : "NETWORK",
        ),
      };
    }
  };
}
