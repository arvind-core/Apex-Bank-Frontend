import { hasAdminPermit, takeAdminPermit } from "@/app/session/admin";
import { adminRequest, isAdminApi } from "./admin-paths";
import { financeWrite } from "./admin-finance-paths";
import { adminFeatureJson, adminFeatureWrite } from "./admin/requests";
import { readAuditCsv } from "./admin/audit";
import { readAdminJson } from "./admin-response";
import { noticeRequest } from "./notifications";
import { takeManagerPermit } from "@/app/session/manager";
import {
  isManagerApi,
  managerErrorCode,
  funding,
  managerRead,
  managerWrite,
} from "./manager-paths";
import { readManagerJson } from "./manager-response";
import {
  isLoanApi,
  isLoanRead,
  loanRequestSpec,
  loanFields,
  loanIntegers,
  principal,
} from "./loan-paths";
import {
  creditIntegerFields,
  creditNumericFields,
  isCreditApi,
} from "./credit-paths";
import {
  cardNumericFields,
  cardWriteSpec,
  isCardApi,
  isCardRead,
} from "./card-paths";
import {
  isHistoryApi,
  isHistoryRead,
  isStatementWrite,
  isStatementFile,
  fileMedia,
  utc,
  instantMs,
  statements,
} from "./history-paths";
import { readFileError, readStatementFile } from "./statement-file";
import axios, { AxiosHeaders } from "axios";
import { apiError, retryTime } from "./errors";

import {
  isSelfService,
  isSharedChallenge,
  selfRead,
  selfWrite,
  expectedStatus,
  mobile,
  pending,
  privateChallenge,
} from "./self-service";
import { isPasswordPath, passwordSpec } from "./password-change";
import { permitted, takePermit } from "./private-challenge";
import { apiPrefix, photoPath } from "./paths";
import { isCustomerUpiRead, isUpiApiPath, upiPinStatusPath } from "./upi-paths";
import {
  isPaymentApi,
  isTransferWrite,
  isAcceptance,
  isPaymentRead,
  isPaymentWrite,
  paymentJson,
  exactNumericJson,
  decimal,
  positive,
} from "./payment-paths";
import { parseReceipt, parseAcceptance } from "./payment-receipt";
const identityPath = "/auth/me";
const passwordStatus = { start: 202, verify: 200, complete: 204 };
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

// Bound the token and shift before expanding any zeroes. Only the decimal
// position uses arithmetic. The significant digits come from the wire.
function exactNumber(field, source, loan) {
  const invalid = () => {
    throw new TypeError("Invalid credit number");
  };
  if (source.length > 128) return invalid();
  const match = /^(-?)(0|[1-9]\d*)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(
    source,
  );
  if (!match) return invalid();
  const [, sign, whole, fraction = "", exponent = "0"] = match;
  const magnitude = exponent.replace(/^[+-]?0*/, "");
  if (magnitude.length > 3) return invalid();
  const shift = parseInt(exponent, 10);
  if (Math.abs(shift) > 128) return invalid();

  const digits = whole + fraction;
  const first = digits.search(/[1-9]/);
  if (loan && sign) return invalid();
  if (first === -1) return loan && !loanIntegers.has(field) ? "0" : 0;
  if (sign) return invalid();
  const significant = digits.slice(first).replace(/0+$/, "");
  const position = whole.length + shift - first;
  const integer = (loan ? loanIntegers : creditIntegerFields).has(field);
  const rate = loan
    ? field.endsWith("Rate")
    : field === "appliedFeeRate" || field === "earningRate";
  const scale = integer ? 0 : rate ? 4 : 2;
  if (position > (rate ? 15 : 17) || significant.length - position > scale)
    return invalid();

  if (position <= 0) return "0." + "0".repeat(-position) + significant;
  const units = significant.slice(0, position).padEnd(position, "0");
  const remainder = significant.slice(position);
  if (
    field === "appliedFeeRate" &&
    (position > 3 || (position === 3 && (units !== "100" || remainder)))
  )
    return invalid();
  if (integer) {
    const max = String(Number.MAX_SAFE_INTEGER);
    if (
      units.length > max.length ||
      (units.length === max.length && units > max)
    )
      return invalid();
    return parseInt(units, 10);
  }
  return remainder ? units + "." + remainder : units;
}

function readJson(response, payment, card, credit, loan, loanPaymentHistory) {
  const numeric = credit ? creditNumericFields : cardNumericFields;
  if (
    typeof response.data !== "string" ||
    !jsonMediaType.test(response.headers["content-type"] ?? "")
  ) {
    return undefined;
  }
  try {
    return JSON.parse(response.data, (field, value, context) => {
      if (
        loan &&
        loan.has(field) &&
        typeof value !== "number" &&
        !(
          value === null &&
          (field === "approvedAmount" ||
            (loanPaymentHistory && field === "closureFee"))
        )
      )
        throw new TypeError("Expected numeric JSON");
      if (
        typeof value === "string" &&
        ((payment &&
          ["principal", "fee", "totalDebit", "amount", "fees"].includes(
            field,
          )) ||
          (card && numeric.has(field)))
      )
        throw new TypeError("Expected numeric JSON");
      if (typeof value !== "number") return value;
      // Only money fields can become decimal text. A numeric credential,
      // identifier or merchant name must never pass a string validator.
      const source = context?.source;
      if (typeof source !== "string") {
        throw new TypeError("JSON numeric token source is unavailable");
      }
      if (loan) {
        if (!loan.has(field)) throw new TypeError("Unexpected loan number");
        return exactNumber(field, source, true);
      }
      if (credit && numeric.has(field)) {
        if (
          /^\d+$/.test(source) &&
          Number.isSafeInteger(value) &&
          (field !== "appliedFeeRate" || value <= 100)
        )
          return value;
        return exactNumber(field, source, false);
      }
      if (/^-?\d+$/.test(source) && Number.isSafeInteger(value)) return value;
      if (card && !numeric.has(field))
        throw new TypeError("Expected a JSON integer");
      return source;
    });
  } catch {
    return undefined;
  }
}

function historyRetry(response, json, path) {
  const { status, headers } = response;
  if (![429, 503].includes(status)) return 0;
  const wall = Date.now();
  const server = Date.parse(headers.date);
  const now =
    Number.isFinite(server) && new Date(server).toUTCString() === headers.date
      ? server
      : wall;
  let delay = Math.max(0, retryTime(headers["retry-after"], now, true) - now);
  const expected =
    path === statements
      ? "STATEMENT_REQUEST_LIMIT_REACHED"
      : "STATEMENT_RESEND_LIMIT_REACHED";
  const details = json?.details;
  if (
    status === 429 &&
    json?.code === expected &&
    (path === statements || path.endsWith("/resend")) &&
    details &&
    Object.keys(details).length === 2 &&
    Number.isSafeInteger(details.retryAfterSeconds) &&
    details.retryAfterSeconds >= 0 &&
    details.retryAfterSeconds <= 86400 &&
    utc.safeParse(details.nextAllowedAt).success
  ) {
    const until = instantMs(details.nextAllowedAt) - now;
    if (until <= 86401000)
      delay = Math.max(delay, details.retryAfterSeconds * 1000, until);
  }
  return delay ? wall + delay : 0;
}

export function createTransport(
  instance = axios.create({
    adapter: "fetch",
    fetchOptions: { redirect: "error" },
    timeout: 12_000,
  }),
) {
  // Only replies observed by this transport can authorize a later stage.
  const issued = new WeakMap();
  return async function request(input, credential, role) {
    const {
      path,
      method = "GET",
      params,
      body,
      headers,
      signal,
      responseMedia,
      policyView,
    } = input;
    validatePath(path);
    const jpeg = responseMedia === "jpeg";
    const history = isHistoryApi(path);
    const file =
      history &&
      isStatementFile({ path, method, body, params, headers, responseMedia });
    if (
      jpeg &&
      (!photoPath.test(path) ||
        method !== "GET" ||
        !credential ||
        body !== undefined ||
        headers !== undefined ||
        params !== undefined ||
        (role && role !== "CUSTOMER"))
    ) {
      throw new TypeError("Expected an authorized profile photo read");
    }
    const session = cookiePath.test(path);
    const upi = isUpiApiPath(path);
    const payment = isPaymentApi(path);
    const args = {
      path,
      method,
      body,
      params,
      headers,
      responseMedia,
      policyView,
    };
    const admin = isAdminApi(path) || (role === "ADMIN" && noticeRequest(args));
    const pinStatus = path === upiPinStatusPath;
    if (
      pinStatus &&
      (!credential || role !== "CUSTOMER" || !isCustomerUpiRead(args))
    )
      throw new TypeError("Invalid UPI PIN status request");
    const adminSpec = admin && adminRequest(args);
    if (
      admin &&
      (role !== "ADMIN" || !credential || !adminSpec || !hasAdminPermit(input))
    )
      throw new TypeError("Invalid Admin request");
    const auditCsv = adminSpec?.kind === "auditDownload";
    if (responseMedia !== undefined && !jpeg && !file && !auditCsv)
      throw new TypeError("Unexpected response media");
    const manager = !admin && isManagerApi(path);
    const managerPost = manager && managerWrite(args);
    const staffAmount =
      adminSpec?.kind === "inject"
        ? "amount"
        : (managerPost || adminSpec?.kind === "fundingDecision") &&
          ["approvedAmount", "approvedLimit", "requestedAmount"].find((field) =>
            Object.hasOwn(body ?? {}, field),
          );
    if (
      manager &&
      (role !== "MANAGER" || !credential || !(managerRead(args) || managerPost))
    )
      throw new TypeError("Invalid manager request");
    const password = isPasswordPath(path);
    const audience =
      role === "CUSTOMER"
        ? "customer"
        : ["MANAGER", "ADMIN"].includes(role)
          ? "employee"
          : null;
    const passwordWrite =
      password && passwordSpec(audience, { path, method, body });
    if (
      password &&
      (!credential ||
        !passwordWrite ||
        params !== undefined ||
        headers !== undefined ||
        responseMedia !== undefined ||
        !permitted(input))
    )
      throw new TypeError("Invalid password change request");
    if (
      credential &&
      !session &&
      /^\/auth\//i.test(path) &&
      !password &&
      !isSharedChallenge(path) &&
      path !== identityPath
    )
      throw new TypeError("Invalid authenticated route");
    const self =
      !jpeg &&
      (isSelfService(path) || (isSharedChallenge(path) && !!credential));
    if (
      role === "ADMIN" &&
      credential &&
      !admin &&
      !password &&
      path !== identityPath
    )
      throw new TypeError("Invalid Admin capability");
    const managerNotice = role === "MANAGER" && self && noticeRequest(args);
    if (
      self &&
      (!credential ||
        (role !== "CUSTOMER" && !managerNotice && !admin) ||
        !(selfRead(args) || selfWrite(args)) ||
        (privateChallenge(args) && !permitted(input)))
    )
      throw new TypeError("Invalid customer self-service request");
    const loan = isLoanApi(path);
    const loanWrite = loan ? loanRequestSpec(input) : null;
    if (
      loan &&
      (!credential || role !== "CUSTOMER" || !(isLoanRead(args) || loanWrite))
    )
      throw new TypeError("Invalid customer loan request");
    const card = isCardApi(path) && path !== pending;
    const credit = isCreditApi(path);
    const cardWrite = card ? cardWriteSpec(args) : null;
    if (
      card &&
      (!credential || role !== "CUSTOMER" || !(isCardRead(args) || cardWrite))
    )
      throw new TypeError("Invalid customer card request");
    if (
      history &&
      (!credential || !(isHistoryRead(args) || isStatementWrite(args) || file))
    )
      throw new TypeError("Invalid customer history request");
    if (
      payment &&
      (!credential || !(isPaymentRead(args) || isPaymentWrite(args)))
    )
      throw new TypeError("Invalid customer payment request");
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
    if (
      (upi ||
        payment ||
        history ||
        card ||
        loan ||
        self ||
        password ||
        manager ||
        admin) &&
      method !== "GET"
    )
      requestHeaders.set(
        "Content-Type",
        body === undefined || body instanceof FormData
          ? false
          : "application/json",
        true,
      );
    if (card || loan || self || password || manager || admin)
      requestHeaders.set("Accept", "application/json");
    if (file)
      requestHeaders.set(
        "Accept",
        fileMedia(responseMedia) + ", application/json",
      );
    if (auditCsv) requestHeaders.set("Accept", "text/csv, application/json");
    if (jpeg) requestHeaders.set("Accept", "image/jpeg");
    try {
      const featureJson = adminFeatureJson(adminSpec, body);
      const permit = takePermit(input);
      if ((password || (self && privateChallenge(args))) && !permit)
        return { error: apiError("CANCELLED"), notDispatched: true };
      if (permit && permit.step !== "start") {
        const previous = issued.get(permit.previous);
        if (
          !previous ||
          previous.source !== permit.source ||
          previous.role !== role ||
          (previous.credential !== credential && permit.kind !== "mobile")
        )
          return { error: apiError("CANCELLED"), notDispatched: true };
      }
      if ((manager || managerNotice) && !takeManagerPermit(input, credential))
        return { error: apiError("CANCELLED"), notDispatched: true };
      if (admin && !takeAdminPermit(input, credential))
        return { error: apiError("CANCELLED"), notDispatched: true };
      const response = await instance.request({
        url: apiPrefix + path,
        method,
        params,
        responseType: jpeg || file || auditCsv ? "blob" : "text",
        ...(auditCsv && { maxContentLength: 5 * 1024 * 1024 }),
        ...((jpeg ||
          upi ||
          payment ||
          history ||
          card ||
          loan ||
          self ||
          password ||
          manager ||
          admin) && {
          fetchOptions: { redirect: "error", cache: "no-store" },
        }),
        validateStatus: () => true,
        transformResponse: [(data) => data],
        data:
          featureJson ??
          (staffAmount
            ? exactNumericJson(body, staffAmount, positive)
            : loanWrite?.field
              ? exactNumericJson(body, loanWrite.field, principal)
              : cardWrite
                ? cardWrite.credit
                  ? body === undefined
                    ? undefined
                    : exactNumericJson(
                        body,
                        Object.hasOwn(body, "requestedLimit")
                          ? "requestedLimit"
                          : "amount",
                        positive,
                      )
                  : cardWrite.operation === "purchases"
                    ? exactNumericJson(body, "amount", positive)
                    : exactNumericJson(body, "requestedLimit", decimal)
                : payment && body !== undefined
                  ? paymentJson(body)
                  : body),
        headers: requestHeaders,
        signal,
        withCredentials:
          session ||
          (path.startsWith("/auth/") && path !== identityPath && !credential),
      });
      const { status } = response;
      if (
        pinStatus &&
        status >= 200 &&
        status < 300 &&
        (status !== 200 ||
          !/^application\/json(?:\s*;|$)/i.test(
            response.headers["content-type"] ?? "",
          ) ||
          !/(?:^|,)\s*no-store\s*(?:,|$)/i.test(
            response.headers["cache-control"] ?? "",
          ) ||
          !/(?:^|,)\s*private\s*(?:,|$)/i.test(
            response.headers["cache-control"] ?? "",
          ))
      )
        return { error: apiError("INVALID_RESPONSE") };
      if (
        admin &&
        status >= 200 &&
        status < 300 &&
        (status !== adminSpec.status ||
          !/(?:^|,)\s*no-store\s*(?:,|$)/i.test(
            response.headers["cache-control"] ?? "",
          ) ||
          (status === 204
            ? response.data !== ""
            : !auditCsv &&
              !/^application\/json(?:\s*;|$)/i.test(
                response.headers["content-type"] ?? "",
              )))
      )
        return { error: apiError("INVALID_RESPONSE") };
      if (
        manager &&
        status >= 200 &&
        status < 300 &&
        (status !== (managerPost?.section === funding ? 201 : 200) ||
          !/(?:^|,)\s*no-store\s*(?:,|$)/i.test(
            response.headers["cache-control"] ?? "",
          ) ||
          !/^application\/json(?:\s*;|$)/i.test(
            response.headers["content-type"] ?? "",
          ))
      )
        return { error: apiError("INVALID_RESPONSE") };
      if (
        (self || password || (jpeg && role === "CUSTOMER")) &&
        status >= 200 &&
        status < 300 &&
        (!/(?:^|,)\s*no-store\s*(?:,|$)/i.test(
          response.headers["cache-control"] ?? "",
        ) ||
          ((self || password) &&
            ((password
              ? passwordStatus[passwordWrite.step] !== status
              : !expectedStatus(args).includes(status)) ||
              (status === 204 && response.data !== "") ||
              (status !== 204 &&
                !/^application\/json(?:\s*;|$)/i.test(
                  response.headers["content-type"] ?? "",
                )))))
      )
        return { error: apiError("INVALID_RESPONSE") };
      if (
        (card || loan) &&
        (cardWrite?.reveal || (status >= 200 && status < 300)) &&
        !/(?:^|,)\s*no-store\s*(?:,|$)/i.test(
          response.headers["cache-control"] ?? "",
        )
      )
        return {
          error: apiError(
            status >= 200 && status < 300 ? "INVALID_RESPONSE" : status,
          ),
        };
      if (
        cardWrite?.operation === "pin" &&
        !cardWrite.challengeId &&
        status === 200
      )
        return response.data === ""
          ? { data: null, status }
          : { error: apiError("INVALID_RESPONSE") };
      if (
        (card || loan) &&
        status >= 200 &&
        status < 300 &&
        !/^application\/json(?:\s*;|$)/i.test(
          response.headers["content-type"] ?? "",
        )
      )
        return { error: apiError("INVALID_RESPONSE") };
      if (auditCsv && status >= 200 && status < 300)
        return readAuditCsv(response);
      if (file && status >= 200 && status < 300)
        return readStatementFile(response, responseMedia);
      if (jpeg && status >= 200 && status < 300) {
        const type = response.headers["content-type"] ?? "";
        return status === 200 &&
          /^image\/jpeg(?:\s*;|$)/i.test(type) &&
          response.data instanceof Blob &&
          response.data.size > 0 &&
          (role !== "CUSTOMER" ||
            (response.data.size <= 2097152 &&
              (!response.headers["content-length"] ||
                response.headers["content-length"] ===
                  String(response.data.size))))
          ? { data: response.data, status }
          : { error: apiError("INVALID_RESPONSE") };
      }
      // Photo errors contain no presentation data. Handle them by status.
      const json =
        status === 204
          ? null
          : jpeg
            ? undefined
            : file || auditCsv
              ? await readFileError(response)
              : admin && status >= 200 && status < 300
                ? readAdminJson(response.data, adminSpec.kind)
                : (manager || managerNotice) &&
                    (status === 200 || status === 201)
                  ? readManagerJson(response.data)
                  : readJson(
                      response,
                      payment || history,
                      card,
                      credit,
                      loan && status >= 200 && status < 300
                        ? loanFields(path, loanWrite)
                        : null,
                      method === "GET" &&
                        /^\/loans\/[^/]+\/payments$/.test(path),
                    );
      // Only a bank error envelope can release a financial write lock.
      if (
        admin &&
        (financeWrite(adminSpec.kind) || adminFeatureWrite(adminSpec.kind)) &&
        status >= 400 &&
        status !== 401 &&
        (!/^application\/json(?:\s*;|$)/i.test(
          response.headers["content-type"] ?? "",
        ) ||
          !/(?:^|,)\s*no-store\s*(?:,|$)/i.test(
            response.headers["cache-control"] ?? "",
          ) ||
          !json ||
          typeof json !== "object" ||
          !Object.hasOwn(json, "code") ||
          Object.keys(json).some(
            (key) =>
              ![
                "code",
                "message",
                "details",
                "fieldErrors",
                "traceId",
              ].includes(key),
          ))
      )
        return { error: apiError("INVALID_RESPONSE") };
      if (
        method === "POST" &&
        isAcceptance(path) &&
        [200, 409].includes(status)
      ) {
        const receipt = parseAcceptance(json, status);
        if (receipt)
          return { data: receipt, status, serverDate: response.headers.date };
        if (
          status === 200 ||
          !/^[A-Z][A-Z0-9_]{0,79}$/.test(json?.code) ||
          [
            "transactionId",
            "status",
            "processedAt",
            "failureReason",
            "amount",
          ].some((key) => Object.hasOwn(json, key))
        )
          return { error: apiError("INVALID_RESPONSE") };
      }
      if (
        method === "POST" &&
        isTransferWrite(path) &&
        [201, 409].includes(status)
      ) {
        const receipt = parseReceipt(json, status);
        if (receipt) return { data: receipt, status };
        if (
          status === 201 ||
          !/^[A-Z][A-Z0-9_]{0,79}$/.test(json?.code) ||
          Object.hasOwn(json, "transactionReference") ||
          Object.hasOwn(json, "status")
        )
          return { error: apiError("INVALID_RESPONSE") };
      }
      if (status >= 200 && status < 300) {
        if (json === undefined) return { error: apiError("INVALID_RESPONSE") };
        const result = {
          data: json,
          status,
          pending: status === 202,
          ...((credit ||
            loan ||
            adminSpec?.kind === "decommission" ||
            adminSpec?.kind === "productCreate" ||
            adminSpec?.kind === "auditExport") &&
            response.headers.location !== undefined && {
              location: response.headers.location,
            }),
          ...(response.headers.date && {
            serverDate: response.headers.date,
          }),
          ...(adminSpec?.kind === "auditExportStatus" && {
            retryAt: retryTime(
              response.headers["retry-after"],
              Date.now(),
              true,
            ),
          }),
        };
        if (permit && permit.step !== "complete") {
          // A caller holding the reply cannot substitute a different challenge.
          Object.freeze(json);
          Object.freeze(result);
          issued.set(result, { source: permit.source, role, credential });
        }
        return result;
      }
      return {
        error: apiError(
          status,
          (self && !managerNotice) || password || admin
            ? {
                code: json?.code,
                ...(path.startsWith(mobile) &&
                  status === 409 &&
                  json?.code === "SCHEDULED_PAYMENT_CONFIRMATION_REQUIRED" &&
                  json.details &&
                  Object.keys(json.details).length === 1 &&
                  Number.isSafeInteger(
                    json.details.affectedScheduledPaymentCount,
                  ) &&
                  json.details.affectedScheduledPaymentCount > 0 &&
                  json.details.affectedScheduledPaymentCount <= 2147483647 && {
                    details: {
                      affectedScheduledPaymentCount:
                        json.details.affectedScheduledPaymentCount,
                    },
                  }),
              }
            : manager
              ? { code: managerErrorCode(json?.code) }
              : payment || history || card || loan
                ? { code: json?.code }
                : json,
          self ||
            password ||
            payment ||
            history ||
            card ||
            loan ||
            manager ||
            admin
            ? undefined
            : response.headers,
        ),
        invalidBearer:
          status === 401 &&
          json?.code === "AUTHENTICATION_REQUIRED" &&
          /^Bearer\s+error="invalid_token"$/i.test(
            response.headers["www-authenticate"] ?? "",
          ),
        retryAt:
          self || password || history || card || loan
            ? historyRetry(response, card || loan ? undefined : json, path)
            : retryTime(
                response.headers["retry-after"],
                Date.now(),
                admin || payment || (upi && method === "GET"),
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
