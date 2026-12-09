import {
  MAX_BODY_LENGTH,
  MAX_INTERVAL_MINUTES,
  MAX_RETRIES,
  MAX_TIMEOUT_MS,
  MIN_INTERVAL_MINUTES,
  MIN_TIMEOUT_MS,
} from "../config";
import type { JobInput, JobRow, HttpMethod, StoredRequest } from "../types";
import { isSensitiveHeader } from "../auth/requestSecrets";
import { HeaderValidationError, parseHeadersInput, parseStoredHeaders } from "./headers";
import { assertPublicHttpUrl, UnsafeUrlError, type HostResolver } from "./ssrf";

export class ValidationError extends Error {
  readonly status = 400;
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

export interface ValidateJobOptions {
  existing?: JobRow;
  resolveUrl?: HostResolver;
  existingRequest?: StoredRequest;
}

const ALLOWED_METHODS: HttpMethod[] = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];

function hasOwn(object: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function parseInteger(
  value: unknown,
  field: string,
  min: number,
  max: number,
): number {
  const parsed = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof parsed !== "number" || !Number.isInteger(parsed)) {
    throw new ValidationError(`${field} phải là số nguyên.`);
  }
  if (parsed < min || parsed > max) {
    throw new ValidationError(`${field} phải nằm trong khoảng ${min}–${max}.`);
  }
  return parsed;
}

function parseBoolean(value: unknown, field: string): boolean {
  if (typeof value === "boolean") {
    return value;
  }
  if (value === 0 || value === 1) {
    return value === 1;
  }
  throw new ValidationError(`${field} phải là true hoặc false.`);
}

function parseName(value: unknown): string {
  if (typeof value !== "string") {
    throw new ValidationError("Tên job là bắt buộc.");
  }
  const name = value.trim();
  if (name.length === 0) {
    throw new ValidationError("Tên job không được để trống.");
  }
  if (name.length > 80) {
    throw new ValidationError("Tên job tối đa 80 ký tự.");
  }
  if (/[\u0000-\u001f\u007f]/.test(name)) {
    throw new ValidationError("Tên job chứa ký tự không hợp lệ.");
  }
  return name;
}

function parseMethod(value: unknown): HttpMethod {
  const method = typeof value === "string" ? value.trim().toUpperCase() : "GET";
  if (!ALLOWED_METHODS.includes(method as HttpMethod)) {
    throw new ValidationError("Phương thức chỉ hỗ trợ GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS.");
  }
  return method as HttpMethod;
}

function parseBody(value: unknown): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "string") {
    throw new ValidationError("Body phải là chuỗi.");
  }
  if (value === "") {
    return null;
  }
  if (new TextEncoder().encode(value).byteLength > MAX_BODY_LENGTH) {
    throw new ValidationError(`Body tối đa ${MAX_BODY_LENGTH} bytes.`);
  }
  return value;
}

export async function validateJobInput(
  payload: Record<string, unknown>,
  options: ValidateJobOptions = {},
): Promise<JobInput> {
  const existing = options.existing;
  const stored = options.existingRequest ?? {
    headers: existing ? parseStoredHeaders(existing.headers) : {},
    body: existing?.body ?? null,
    basicAuth: null,
  };

  const name = parseName(payload.name !== undefined ? payload.name : existing?.name);
  const rawUrl = payload.url !== undefined ? payload.url : existing?.url;
  if (typeof rawUrl !== "string") {
    throw new ValidationError("URL là bắt buộc.");
  }

  let url: URL;
  try {
    url = await assertPublicHttpUrl(rawUrl, { resolve: options.resolveUrl });
  } catch (error) {
    if (error instanceof UnsafeUrlError) {
      throw new ValidationError(error.message);
    }
    throw error;
  }

  const method = parseMethod(payload.method !== undefined ? payload.method : existing?.method);

  let headers: Record<string, string>;
  let rawHeaders = payload.headers !== undefined
    ? payload.headers
    : existing
      ? stored.headers
      : {};
  if (rawHeaders && typeof rawHeaders === "object" && !Array.isArray(rawHeaders)) {
    rawHeaders = Object.fromEntries(Object.entries(rawHeaders).map(([name, value]) => {
      if (value !== null || !isSensitiveHeader(name)) return [name, value];
      const key = Object.keys(stored.headers).find((key) => key.toLowerCase() === name.trim().toLowerCase());
      if (!key) throw new ValidationError("Không tìm thấy giá trị header đã lưu.");
      return [name, stored.headers[key]];
    }));
  }
  try {
    headers = parseHeadersInput(rawHeaders);
  } catch (error) {
    if (error instanceof HeaderValidationError) {
      throw new ValidationError(error.message);
    }
    throw error;
  }

  const rawBody = hasOwn(payload, "body") ? payload.body : stored.body;
  const body = method !== "GET" && method !== "HEAD" ? parseBody(rawBody) : null;
  const bodyFormat = payload.body_format ?? existing?.body_format ?? "raw";
  if (bodyFormat !== "raw" && bodyFormat !== "json") throw new ValidationError("Body format phải là json hoặc raw.");
  if (bodyFormat === "json" && body !== null) {
    try { JSON.parse(body); } catch { throw new ValidationError("Request body không phải JSON hợp lệ."); }
    if (!Object.keys(headers).some((key) => key.toLowerCase() === "content-type")) headers["Content-Type"] = "application/json";
  }
  let basicAuth = stored.basicAuth;
  if (hasOwn(payload, "basic_auth")) {
    if (payload.basic_auth === null) basicAuth = null;
    else {
      const auth = payload.basic_auth as Record<string, unknown>;
      if (!auth || typeof auth !== "object" || Array.isArray(auth) || typeof auth.username !== "string" || auth.username.length > 256 || /[:\r\n\u0000]/.test(auth.username)) {
        throw new ValidationError("Basic Auth username không hợp lệ.");
      }
      const password = auth.password === null ? stored.basicAuth?.password : auth.password;
      if (typeof password !== "string" || password.length > 1024 || /[\r\n\u0000]/.test(password)) throw new ValidationError("Basic Auth password không hợp lệ.");
      basicAuth = { username: auth.username, password };
    }
  }
  if (basicAuth && Object.keys(headers).some((key) => key.toLowerCase() === "authorization")) {
    throw new ValidationError("Chỉ chọn Basic Auth hoặc header Authorization.");
  }
  const timezone = payload.timezone ?? existing?.timezone ?? "Asia/Ho_Chi_Minh";
  if (typeof timezone !== "string" || timezone.length > 80) throw new ValidationError("Timezone không hợp lệ.");
  try { new Intl.DateTimeFormat("vi-VN", { timeZone: timezone }); } catch { throw new ValidationError("Timezone không hợp lệ."); }

  const intervalMinutes = parseInteger(
    payload.interval_minutes !== undefined
      ? payload.interval_minutes
      : existing?.interval_minutes ?? 5,
    "Chu kỳ (phút)",
    MIN_INTERVAL_MINUTES,
    MAX_INTERVAL_MINUTES,
  );
  const timeoutMs = parseInteger(
    payload.timeout_ms !== undefined ? payload.timeout_ms : existing?.timeout_ms ?? 10_000,
    "Timeout (ms)",
    MIN_TIMEOUT_MS,
    MAX_TIMEOUT_MS,
  );
  const retryCount = parseInteger(
    payload.retry_count !== undefined ? payload.retry_count : existing?.retry_count ?? 0,
    "Số lần retry",
    0,
    MAX_RETRIES,
  );
  const enabled = parseBoolean(
    payload.enabled !== undefined ? payload.enabled : existing ? existing.enabled === 1 : true,
    "Trạng thái bật/tắt",
  );

  return {
    name,
    url: url.toString(),
    method,
    headers,
    body,
    intervalMinutes,
    timeoutMs,
    retryCount,
    enabled,
    basicAuth,
    bodyFormat,
    timezone,
    successOnRedirect: parseBoolean(payload.success_on_redirect ?? (existing ? existing.success_on_redirect !== 0 : true), "HTTP 3xx thành công"),
    retryUnsafeMethods: parseBoolean(payload.retry_unsafe_methods ?? (existing?.retry_unsafe_methods === 1), "Cho phép retry request thay đổi dữ liệu"),
    notificationsEnabled: parseBoolean(payload.notifications_enabled ?? (existing?.notifications_enabled !== 0), "Thông báo Telegram"),
  };
}
