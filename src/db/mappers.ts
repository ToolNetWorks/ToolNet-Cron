import type {
  ErrorKind,
  JobDetailDto,
  JobRow,
  JobStatus,
  JobSummaryDto,
  RunDto,
  RunRow,
  ScheduleConfig,
  ScheduleMode,
  StoredRequest,
} from "../types";
import { parseStoredHeaders } from "../http/headers";
import { isSensitiveHeader } from "../auth/requestSecrets";
import { nextRunsForSchedule, scheduleFromRow } from "../scheduler/schedule";

function jobStatus(row: JobRow): JobStatus {
  if (row.status === "up" || row.status === "down") {
    return row.status;
  }
  return "pending";
}

function uptimePercent(row: JobRow): number | null {
  if (row.total_runs <= 0) {
    return null;
  }
  return Math.round((row.success_runs / row.total_runs) * 1_000) / 10;
}

function parseScheduleConfig(row: JobRow): ScheduleConfig {
  try {
    const parsed = JSON.parse(row.schedule_config ?? "{}") as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as ScheduleConfig;
    }
  } catch {
    // Fall through to an empty config; scheduleFromRow also defaults safely.
  }
  return {};
}

function parseSuccessCodes(value: string | undefined): string {
  return value ?? "";
}

function parseErrorKind(value: string | null | undefined): ErrorKind {
  const allowed: ErrorKind[] = ["none", "auth", "timeout", "dns", "tls", "http", "ssrf", "network", "config"];
  return allowed.includes(value as ErrorKind) ? value as ErrorKind : "none";
}

function parseResponseHeaders(value: string | null | undefined): Record<string, string> | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, string>;
    }
  } catch {
    // Ignore corrupt stored inspector data.
  }
  return null;
}

export function toJobSummaryDto(row: JobRow): JobSummaryDto {
  const mode = (row.schedule_mode ?? "interval") as ScheduleMode;
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    method: row.method,
    interval_minutes: row.interval_minutes,
    timeout_ms: row.timeout_ms,
    retry_count: row.retry_count,
    enabled: row.enabled === 1,
    status: jobStatus(row),
    last_run_at: row.last_run_at,
    next_run_at: row.next_run_at,
    last_http_status: row.last_http_status,
    response_ms: row.response_ms,
    failure_count: row.failure_count,
    total_runs: row.total_runs,
    success_runs: row.success_runs,
    uptime_pct: uptimePercent(row),
    last_error: row.last_error,
    created_at: row.created_at,
    updated_at: row.updated_at,
    body_format: row.body_format ?? "raw",
    timezone: row.timezone ?? "Asia/Ho_Chi_Minh",
    success_on_redirect: row.success_on_redirect !== 0,
    retry_unsafe_methods: row.retry_unsafe_methods === 1,
    notifications_enabled: row.notifications_enabled !== 0,
    schedule_mode: mode,
    schedule_config: parseScheduleConfig(row),
    schedule_start_at: row.schedule_start_at ?? null,
    schedule_end_at: row.schedule_end_at ?? null,
    jitter_seconds: row.jitter_seconds ?? 0,
    success_status_codes: parseSuccessCodes(row.success_status_codes),
    capture_response_headers: row.capture_response_headers === 1,
    capture_response_body: row.capture_response_body === 1,
    response_body_limit: row.response_body_limit ?? 0,
    notify_offline: row.notify_offline !== 0,
    notify_recovery: row.notify_recovery !== 0,
    notify_auth: row.notify_auth !== 0,
    notify_timeout: row.notify_timeout !== 0,
    notify_slow: row.notify_slow === 1,
    notify_lifecycle: row.notify_lifecycle !== 0,
    notify_missed: row.notify_missed !== 0,
    failure_threshold: row.failure_threshold ?? 3,
    repeat_alert_minutes: row.repeat_alert_minutes ?? 0,
    slow_threshold_ms: row.slow_threshold_ms ?? 5_000,
    last_failure_kind: row.last_failure_kind ?? null,
  };
}

export function toJobDetailDto(
  row: JobRow,
  request: StoredRequest = {
    headers: parseStoredHeaders(row.headers),
    body: row.body,
    basicAuth: null,
  },
  now: number = Date.now(),
): JobDetailDto {
  const schedule = scheduleFromRow(row);
  return {
    ...toJobSummaryDto(row),
    headers: Object.fromEntries(
      Object.entries(request.headers).map(([name, value]) => [
        name,
        isSensitiveHeader(name) ? null : value,
      ]),
    ),
    body: null,
    body_saved: request.body !== null,
    basic_auth: request.basicAuth
      ? { username: request.basicAuth.username, password: null }
      : null,
    next_runs: nextRunsForSchedule(schedule, now, 5),
  };
}

export function toRunDto(row: RunRow): RunDto {
  return {
    id: row.id,
    job_id: row.job_id,
    status: row.status === "success" ? "success" : "failure",
    success: row.status === "success",
    http_status: row.http_status,
    response_ms: row.response_ms,
    error: row.error,
    started_at: row.created_at,
    finished_at: row.finished_at,
    trigger: row.trigger,
    attempts: row.attempts,
    error_kind: parseErrorKind(row.error_kind),
    response_headers: parseResponseHeaders(row.response_headers),
    response_body: row.response_body ?? null,
    body_truncated: row.body_truncated === 1,
  };
}
