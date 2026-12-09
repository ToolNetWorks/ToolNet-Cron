import { MAX_HEADERS, MAX_HEADERS_JSON_BYTES, MAX_HEADER_VALUE_LENGTH } from "../config";

const HEADER_NAME_PATTERN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const FORBIDDEN_HEADERS = new Set([
  "host",
  "content-length",
  "connection",
  "transfer-encoding",
  "upgrade",
  "keep-alive",
  "proxy-connection",
  "proxy-authorization",
  "te",
  "trailer",
  "expect",
]);

export class HeaderValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HeaderValidationError";
  }
}

export function parseHeadersInput(value: unknown): Record<string, string> {
  if (value === undefined || value === null) {
    return {};
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new HeaderValidationError("Headers phải là một object JSON.");
  }

  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > MAX_HEADERS) {
    throw new HeaderValidationError(`Tối đa ${MAX_HEADERS} header.`);
  }

  const result: Record<string, string> = {};
  const seen = new Set<string>();
  for (const [rawName, rawValue] of entries) {
    const name = rawName.trim();
    if (!HEADER_NAME_PATTERN.test(name)) {
      throw new HeaderValidationError(`Tên header không hợp lệ: ${rawName}`);
    }
    const lower = name.toLowerCase();
    if (FORBIDDEN_HEADERS.has(lower)) {
      throw new HeaderValidationError(`Header bị chặn: ${name}`);
    }
    if (seen.has(lower)) {
      throw new HeaderValidationError(`Header bị trùng: ${name}`);
    }
    if (typeof rawValue !== "string") {
      throw new HeaderValidationError(`Giá trị header "${name}" phải là chuỗi.`);
    }
    const value = rawValue.trim();
    if (value.length > MAX_HEADER_VALUE_LENGTH) {
      throw new HeaderValidationError(`Giá trị header "${name}" quá dài.`);
    }
    if (/[\r\n\u0000]/.test(value)) {
      throw new HeaderValidationError(`Giá trị header "${name}" chứa ký tự không hợp lệ.`);
    }
    seen.add(lower);
    result[name] = value;
  }

  const json = JSON.stringify(result);
  if (new TextEncoder().encode(json).byteLength > MAX_HEADERS_JSON_BYTES) {
    throw new HeaderValidationError("Tổng dung lượng headers quá lớn.");
  }
  return result;
}

export function parseStoredHeaders(json: string): Record<string, string> {
  try {
    const parsed = JSON.parse(json) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const result: Record<string, string> = {};
      for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof value === "string") {
          result[key] = value;
        }
      }
      return result;
    }
  } catch {
    // Corrupt stored headers are treated as empty rather than crashing a run.
  }
  return {};
}

export function buildRequestHeaders(custom: Record<string, string>): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(custom)) {
    headers.set(name, value);
  }
  if (!headers.has("user-agent")) {
    headers.set("user-agent", "ToolNet-Cron/1.1 (+https://toolnet-cron.binhbongbot-vn.workers.dev)");
  }
  return headers;
}
