const messages = {
  400: "Check the request and try again.",
  401: "Your session could not be verified.",
  403: "You do not have access to this resource.",
  404: "This resource is unavailable.",
  409: "The request conflicts with the current state.",
  422: "Check the values and try again.",
  429: "Too many requests. Please wait before trying again.",
  NETWORK: "The service could not be reached.",
  CANCELLED: "The request was cancelled.",
  INVALID_RESPONSE: "The service returned an unexpected response.",
};

const code = (value) =>
  typeof value === "string" && /^[A-Z][A-Z0-9_]{0,79}$/.test(value)
    ? value
    : undefined;

function safeText(value) {
  return typeof value === "string" &&
    value.trim() &&
    value.length <= 300 &&
    !/[<>]/.test(value) &&
    !Array.from(value).some((character) => character.charCodeAt(0) < 32)
    ? value
    : undefined;
}

function structured(value, depth = 0) {
  if (depth > 3) return null;
  if (typeof value === "boolean" || Number.isFinite(value)) return value;
  if (typeof value === "string") return safeText(value) ?? null;
  if (Array.isArray(value))
    return value.slice(0, 15).map((item) => structured(item, depth + 1));
  if (!value || typeof value !== "object") return null;
  return Object.fromEntries(
    Object.entries(value)
      .filter(
        ([key]) =>
          /^[a-z][a-z0-9_]{0,39}$/i.test(key) &&
          !/proto|constructor|token|password|secret|credential|cookie|authorization|pin|otp|stack/i.test(
            key,
          ),
      )
      .slice(0, 15)
      .map(([key, item]) => [key, structured(item, depth + 1)]),
  );
}

export function apiError(status, payload, headers) {
  const trace = payload?.traceId ?? headers?.["x-trace-id"];
  const fieldErrors = Array.isArray(payload?.fieldErrors)
    ? payload.fieldErrors.slice(0, 20).flatMap((item) =>
        typeof item?.field === "string" &&
        /^[\w.[\]-]{1,80}$/.test(item.field) &&
        safeText(item.message)
          ? [
              {
                field: item.field,
                code: code(item.code) ?? "INVALID_FIELD",
                message: item.message,
              },
            ]
          : [],
      )
    : [];
  return {
    status,
    code:
      code(payload?.code) ??
      (typeof status === "number" ? `HTTP_${status}` : status),
    message:
      safeText(payload?.message) ??
      messages[status] ??
      "The service is temporarily unavailable.",
    details: structured(payload?.details),
    fieldErrors,
    traceId:
      typeof trace === "string" && /^[\w-]{1,80}$/.test(trace) ? trace : null,
  };
}

const httpDate =
  /^(?:[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT|[A-Z][a-z]+, \d{2}-[A-Z][a-z]{2}-\d{2} \d{2}:\d{2}:\d{2} GMT|[A-Z][a-z]{2} [A-Z][a-z]{2} (?: \d|\d{2}) \d{2}:\d{2}:\d{2} \d{4})(?![\s\S])/;

export function retryTime(header, now = Date.now(), strictHttpDate = false) {
  if (!header) return 0;
  if (/^\d{1,9}(?![\s\S])/.test(header)) return now + Number(header) * 1000;
  if (strictHttpDate && !httpDate.test(header)) return 0;
  const date = Date.parse(header);
  return Number.isFinite(date) && (!strictHttpDate || date > now)
    ? Math.max(date, now)
    : 0;
}
