import {
  MAX_BODY_LENGTH,
  MAX_FAILURE_THRESHOLD,
  MAX_INTERVAL_MINUTES,
  MAX_JITTER_SECONDS,
  MAX_REPEAT_ALERT_MINUTES,
  MAX_RESPONSE_BODY_BYTES,
  MAX_RETRIES,
  MAX_SLOW_THRESHOLD_MS,
  MAX_SUCCESS_CODES,
  MAX_TIMEOUT_MS,
  MIN_INTERVAL_MINUTES,
  MIN_TIMEOUT_MS,
} from "../config";
import type {
  HttpMethod,
  JobInput,
  JobRow,
  ScheduleConfig,
  ScheduleDefinition,
  ScheduleMode,
  StoredRequest,
} from "../types";
import { isSensitiveHeader } from "../auth/requestSecrets";
import {
  DEFAULT_TIMEZONE,
  defaultJitterSeconds,
  parseCronExpression,
  parseTimeOfDay,
} from "../scheduler/schedule";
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
  existingRequest?: StoredRequest;
  resolveUrl?: HostResolver;
}

const ALLOWED_METHODS: HttpMethod[] = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];
const ALLOWED_MODES: ScheduleMode[] = ["interval", "daily", "weekly", "monthly", "cron"];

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

function parseStoredSchedule(row: JobRow | undefined): ScheduleConfig {
  if (!row?.schedule_config) return {};
  try {
    const parsed = JSON.parse(row.schedule_config) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as ScheduleConfig;
    }
  } catch {
    // Corrupt schedules fall back to interval mode below.
  }
  return {};
}

function parseScheduleMode(value: unknown, fallback: string | undefined): ScheduleMode {
  const mode = typeof value === "string" ? value : fallback ?? "interval";
  if (!ALLOWED_MODES.includes(mode as ScheduleMode)) {
    throw new ValidationError("Schedule mode không hợp lệ.");
  }
  return mode as ScheduleMode;
}

function parseScheduleConfig(
  mode: ScheduleMode,
  raw: unknown,
  existing: ScheduleConfig,
  intervalMinutes: number,
): ScheduleConfig {
  let config: ScheduleConfig = { ...existing };
  if (raw !== undefined) {
    let parsed = raw;
    if (typeof raw === "string") {
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new ValidationError("Schedule config không phải JSON hợp lệ.");
      }
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new ValidationError("Schedule config phải là object.");
    }
    config = { ...config, ...(parsed as ScheduleConfig) };
  }

  if (mode === "interval") {
    config.intervalMinutes = intervalMinutes;
    return config;
  }
  if (mode === "daily" || mode === "weekly" || mode === "monthly") {
    const time = typeof config.time === "string" ? config.time : "09:00";
    if (!parseTimeOfDay(time)) throw new ValidationError("Giờ chạy phải có dạng HH:MM.");
    config.time = time;
  }
  if (mode === "weekly") {
    const weekdays = Array.isArray(config.weekdays) ? config.weekdays : [];
    const clean = [...new Set(weekdays.map((day) => Number(day)))].sort((a, b) => a - b);
    if (clean.length === 0 || clean.some((day) => !Number.isInteger(day) || day < 0 || day > 6)) {
      throw new ValidationError("Weekdays phải là danh sách từ 0 (Chủ nhật) đến 6 (Thứ bảy).");
    }
    config.weekdays = clean;
  }
  if (mode === "monthly") {
    config.dayOfMonth = parseInteger(config.dayOfMonth ?? 1, "Ngày trong tháng", 1, 31);
  }
  if (mode === "cron") {
    const cron = typeof config.cron === "string" ? config.cron.trim() : "";
    if (!parseCronExpression(cron)) {
      throw new ValidationError("Cron expression không hợp lệ (5 trường: phút giờ ngày tháng thứ).");
    }
    config.cron = cron;
  }
  return config;
}

function parseNullableTimestamp(value: unknown, field: string): number | null {
  if (value === undefined || value === null || value === "") return null;
  const parsed = typeof value === "number" ? value : Date.parse(String(value));
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 0) {
    throw new ValidationError(`${field} không hợp lệ.`);
  }
  return parsed;
}

function parseStatusCodes(value: unknown): number[] {
  if (value === undefined || value === null || value === "") return [];
  const parts = Array.isArray(value) ? value : String(value).split(",");
  const codes = new Set<number>();
  for (const part of parts) {
    const token = String(part).trim();
    if (!token) continue;
    if (token.includes("-")) {
      const [left, right] = token.split("-");
      const start = Number(left);
      const end = Number(right);
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 100 || end > 599 || start > end) {
        throw new ValidationError("HTTP success status codes không hợp lệ.");
      }
      for (let code = start; code <= end; code += 1) codes.add(code);
      continue;
    }
    const code = Number(token);
    if (!Number.isInteger(code) || code < 100 || code > 599) {
      throw new ValidationError("HTTP success status codes không hợp lệ.");
    }
    codes.add(code);
  }
  if (codes.size > MAX_SUCCESS_CODES) {
    throw new ValidationError(`Tối đa ${MAX_SUCCESS_CODES} HTTP success status codes.`);
  }
  return [...codes].sort((left, right) => left - right);
}

function containsSensitiveKey(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some((item) => containsSensitiveKey(item));
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (isSensitiveHeader(key)) return true;
    if (containsSensitiveKey(child)) return true;
  }
  return false;
}

function bodyLooksSensitive(body: string | null, format: string): boolean {
  if (!body) return false;
  if (format === "json") {
    try {
      return containsSensitiveKey(JSON.parse(body));
    } catch {
      return false;
    }
  }
  return /(authorization|token|password|secret|api[_-]?key|cookie)\s*[:=]/i.test(body);
}

export function validateSchedulePreview(
  payload: Record<string, unknown>,
  existing?: JobRow,
): ScheduleDefinition {
  const timezone = payload.timezone ?? existing?.timezone ?? DEFAULT_TIMEZONE;
  if (typeof timezone !== "string" || timezone.length > 80) {
    throw new ValidationError("Timezone không hợp lệ.");
  }
  try {
    new Intl.DateTimeFormat("vi-VN", { timeZone: timezone });
  } catch {
    throw new ValidationError("Timezone không hợp lệ.");
  }

  const intervalMinutes = parseInteger(
    payload.interval_minutes !== undefined
      ? payload.interval_minutes
      : existing?.interval_minutes ?? 5,
    "Chu kỳ (phút)",
    MIN_INTERVAL_MINUTES,
    MAX_INTERVAL_MINUTES,
  );
  const scheduleMode = parseScheduleMode(payload.schedule_mode, existing?.schedule_mode);
  const scheduleConfig = parseScheduleConfig(
    scheduleMode,
    payload.schedule_config,
    parseStoredSchedule(existing),
    intervalMinutes,
  );
  const startAt = parseNullableTimestamp(
    payload.schedule_start_at !== undefined ? payload.schedule_start_at : existing?.schedule_start_at,
    "Ngày bắt đầu",
  );
  const endAt = parseNullableTimestamp(
    payload.schedule_end_at !== undefined ? payload.schedule_end_at : existing?.schedule_end_at,
    "Ngày hết hạn",
  );
  if (startAt !== null && endAt !== null && endAt <= startAt) {
    throw new ValidationError("Ngày hết hạn phải sau ngày bắt đầu.");
  }
  const seed = `${payload.name ?? existing?.name ?? ""}|${payload.url ?? existing?.url ?? ""}`;
  const jitterSeconds = parseInteger(
    payload.jitter_seconds !== undefined
      ? payload.jitter_seconds
      : existing?.jitter_seconds ?? defaultJitterSeconds(seed, seed),
    "Jitter (giây)",
    0,
    MAX_JITTER_SECONDS,
  );

  return {
    mode: scheduleMode,
    config: scheduleConfig,
    timezone,
    startAt,
    endAt,
    jitterSeconds,
    intervalMinutes,
  };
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

  let rawHeaders = payload.headers !== undefined
    ? payload.headers
    : existing
      ? stored.headers
      : {};
  if (rawHeaders && typeof rawHeaders === "object" && !Array.isArray(rawHeaders)) {
    rawHeaders = Object.fromEntries(Object.entries(rawHeaders).map(([headerName, value]) => {
      if (value !== null || !isSensitiveHeader(headerName)) return [headerName, value];
      const key = Object.keys(stored.headers).find(
        (storedName) => storedName.toLowerCase() === headerName.trim().toLowerCase(),
      );
      if (!key) throw new ValidationError("Không tìm thấy giá trị header đã lưu.");
      return [headerName, stored.headers[key]];
    }));
  }

  let headers: Record<string, string>;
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
  if (bodyFormat !== "raw" && bodyFormat !== "json") {
    throw new ValidationError("Body format phải là json hoặc raw.");
  }
  if (bodyFormat === "json" && body !== null) {
    try {
      JSON.parse(body);
    } catch {
      throw new ValidationError("Request body không phải JSON hợp lệ.");
    }
    if (!Object.keys(headers).some((key) => key.toLowerCase() === "content-type")) {
      headers["Content-Type"] = "application/json";
    }
  }

  let basicAuth = stored.basicAuth;
  if (hasOwn(payload, "basic_auth")) {
    if (payload.basic_auth === null) {
      basicAuth = null;
    } else {
      const auth = payload.basic_auth as Record<string, unknown>;
      if (
        !auth ||
        typeof auth !== "object" ||
        Array.isArray(auth) ||
        typeof auth.username !== "string" ||
        auth.username.length > 256 ||
        /[:\r\n\u0000]/.test(auth.username)
      ) {
        throw new ValidationError("Basic Auth username không hợp lệ.");
      }
      const password = auth.password === null ? stored.basicAuth?.password : auth.password;
      if (typeof password !== "string" || password.length > 1024 || /[\r\n\u0000]/.test(password)) {
        throw new ValidationError("Basic Auth password không hợp lệ.");
      }
      basicAuth = { username: auth.username, password };
    }
  }
  if (basicAuth && Object.keys(headers).some((key) => key.toLowerCase() === "authorization")) {
    throw new ValidationError("Chỉ chọn Basic Auth hoặc header Authorization.");
  }

  const timezone = payload.timezone ?? existing?.timezone ?? DEFAULT_TIMEZONE;
  if (typeof timezone !== "string" || timezone.length > 80) {
    throw new ValidationError("Timezone không hợp lệ.");
  }
  try {
    new Intl.DateTimeFormat("vi-VN", { timeZone: timezone });
  } catch {
    throw new ValidationError("Timezone không hợp lệ.");
  }

  const intervalMinutes = parseInteger(
    payload.interval_minutes !== undefined
      ? payload.interval_minutes
      : existing?.interval_minutes ?? 5,
    "Chu kỳ (phút)",
    MIN_INTERVAL_MINUTES,
    MAX_INTERVAL_MINUTES,
  );
  const scheduleMode = parseScheduleMode(
    payload.schedule_mode,
    existing?.schedule_mode,
  );
  const scheduleConfig = parseScheduleConfig(
    scheduleMode,
    payload.schedule_config,
    parseStoredSchedule(existing),
    intervalMinutes,
  );
  const scheduleStartAt = parseNullableTimestamp(
    payload.schedule_start_at !== undefined ? payload.schedule_start_at : existing?.schedule_start_at,
    "Ngày bắt đầu",
  );
  const scheduleEndAt = parseNullableTimestamp(
    payload.schedule_end_at !== undefined ? payload.schedule_end_at : existing?.schedule_end_at,
    "Ngày hết hạn",
  );
  if (scheduleStartAt !== null && scheduleEndAt !== null && scheduleEndAt <= scheduleStartAt) {
    throw new ValidationError("Ngày hết hạn phải sau ngày bắt đầu.");
  }
  const jitterSeconds = parseInteger(
    payload.jitter_seconds !== undefined
      ? payload.jitter_seconds
      : existing?.jitter_seconds ?? defaultJitterSeconds(name, url.toString()),
    "Jitter (giây)",
    0,
    MAX_JITTER_SECONDS,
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

  const successStatusCodes = parseStatusCodes(
    payload.success_status_codes !== undefined
      ? payload.success_status_codes
      : existing?.success_status_codes,
  );
  const captureResponseHeaders = parseBoolean(
    payload.capture_response_headers !== undefined
      ? payload.capture_response_headers
      : existing?.capture_response_headers === 1,
    "Lưu response headers",
  );
  const captureResponseBody = parseBoolean(
    payload.capture_response_body !== undefined
      ? payload.capture_response_body
      : existing?.capture_response_body === 1,
    "Lưu response body",
  );
  const responseBodyLimit = parseInteger(
    payload.response_body_limit !== undefined
      ? payload.response_body_limit
      : existing?.response_body_limit ?? (captureResponseBody ? 4_096 : 0),
    "Giới hạn response body",
    0,
    MAX_RESPONSE_BODY_BYTES,
  );

  const notificationsEnabled = parseBoolean(
    payload.notifications_enabled !== undefined
      ? payload.notifications_enabled
      : existing?.notifications_enabled !== 0,
    "Thông báo Telegram",
  );
  const notifyOffline = parseBoolean(payload.notify_offline ?? (existing?.notify_offline !== 0), "Cảnh báo offline");
  const notifyRecovery = parseBoolean(payload.notify_recovery ?? (existing?.notify_recovery !== 0), "Cảnh báo phục hồi");
  const notifyAuth = parseBoolean(payload.notify_auth ?? (existing?.notify_auth !== 0), "Cảnh báo 401/403");
  const notifyTimeout = parseBoolean(payload.notify_timeout ?? (existing?.notify_timeout !== 0), "Cảnh báo timeout");
  const notifySlow = parseBoolean(payload.notify_slow ?? (existing?.notify_slow === 1), "Cảnh báo chậm");
  const notifyLifecycle = parseBoolean(payload.notify_lifecycle ?? (existing?.notify_lifecycle !== 0), "Cảnh báo lifecycle");
  const notifyMissed = parseBoolean(payload.notify_missed ?? (existing?.notify_missed !== 0), "Cảnh báo bỏ lỡ");
  const failureThreshold = parseInteger(
    payload.failure_threshold !== undefined ? payload.failure_threshold : existing?.failure_threshold ?? 3,
    "Ngưỡng lỗi liên tiếp",
    1,
    MAX_FAILURE_THRESHOLD,
  );
  const repeatAlertMinutes = parseInteger(
    payload.repeat_alert_minutes !== undefined
      ? payload.repeat_alert_minutes
      : existing?.repeat_alert_minutes ?? 0,
    "Chu kỳ nhắc lại",
    0,
    MAX_REPEAT_ALERT_MINUTES,
  );
  const slowThresholdMs = parseInteger(
    payload.slow_threshold_ms !== undefined
      ? payload.slow_threshold_ms
      : existing?.slow_threshold_ms ?? 5_000,
    "Ngưỡng phản hồi chậm",
    0,
    MAX_SLOW_THRESHOLD_MS,
  );

  if (
    url.protocol === "http:" &&
    (basicAuth !== null ||
      Object.keys(headers).some((headerName) => isSensitiveHeader(headerName)) ||
      bodyLooksSensitive(body, bodyFormat))
  ) {
    throw new ValidationError("Không gửi credentials qua HTTP không mã hóa. Hãy dùng HTTPS.");
  }

  const schedule: ScheduleDefinition = {
    mode: scheduleMode,
    config: scheduleConfig,
    timezone,
    startAt: scheduleStartAt,
    endAt: scheduleEndAt,
    jitterSeconds,
    intervalMinutes,
  };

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
    successOnRedirect: parseBoolean(
      payload.success_on_redirect ?? (existing ? existing.success_on_redirect !== 0 : true),
      "HTTP 3xx thành công",
    ),
    retryUnsafeMethods: parseBoolean(
      payload.retry_unsafe_methods ?? (existing?.retry_unsafe_methods === 1),
      "Cho phép retry request thay đổi dữ liệu",
    ),
    notificationsEnabled,
    schedule,
    successStatusCodes,
    captureResponseHeaders,
    captureResponseBody,
    responseBodyLimit,
    notifyOffline,
    notifyRecovery,
    notifyAuth,
    notifyTimeout,
    notifySlow,
    notifyLifecycle,
    notifyMissed,
    failureThreshold,
    repeatAlertMinutes,
    slowThresholdMs,
  };
}
