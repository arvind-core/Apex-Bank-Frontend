import { fileMedia } from "./history-paths";
import { apiError } from "./errors";

const limit = 4 * 1024 * 1024;
async function validCsv(blob) {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(
    await blob.arrayBuffer(),
  );
  if (
    !text.trim() ||
    Array.from(text).some(
      (char) =>
        char.charCodeAt(0) === 127 ||
        (char.charCodeAt(0) < 32 && !"\r\n\t".includes(char)),
    ) ||
    /^\s*(?:<|%PDF|MZ|#!|[[{])/.test(text)
  )
    return false;
  // Parse field boundaries only. The original bytes stay intact, including embedded newlines.
  let quoted = false,
    closed = false,
    start = true,
    separated = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') i++;
        else {
          quoted = false;
          closed = true;
        }
      }
    } else if (char === "," || char === "\r" || char === "\n") {
      separated = true;
      start = true;
      closed = false;
    } else if (closed) return false;
    else if (char === '"') {
      if (!start) return false;
      quoted = true;
      start = false;
    } else start = false;
  }
  return !quoted && separated;
}

export async function readFileError(response) {
  const { data, headers } = response;
  if (
    !(data instanceof Blob) ||
    data.size > 16384 ||
    !/^application\/json(?:\s*;|$)/i.test(headers["content-type"] ?? "")
  )
    return;
  try {
    return JSON.parse(await data.text());
  } catch {
    return;
  }
}

export async function readStatementFile(response, format) {
  const { data, headers, status } = response;
  const length = headers["content-length"];
  const type = headers["content-type"]?.split(";")[0].trim().toLowerCase();
  const cache = headers["cache-control"]?.toLowerCase().split(/\s*,\s*/) ?? [];
  const invalid = { error: apiError("INVALID_RESPONSE") };
  if (
    status !== 200 ||
    !(data instanceof Blob) ||
    !data.size ||
    data.size > limit ||
    (length !== undefined && String(data.size) !== String(length)) ||
    type !== fileMedia(format) ||
    !/^attachment(?:\s*;|$)/i.test(headers["content-disposition"] ?? "") ||
    !cache.includes("no-store") ||
    !cache.includes("private") ||
    headers["x-content-type-options"]?.toLowerCase() !== "nosniff"
  )
    return invalid;
  try {
    const valid =
      format === "PDF"
        ? (await data.slice(0, 5).text()) === "%PDF-" &&
          /%%EOF\s*$/.test(await data.slice(-64).text())
        : await validCsv(data);
    return valid ? { data, status, serverDate: headers.date } : invalid;
  } catch {
    return invalid;
  }
}
