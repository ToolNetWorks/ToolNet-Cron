import type {
  JobDetailDto,
  JobRow,
  JobStatus,
  JobSummaryDto,
  RunDto,
  RunRow,
  StoredRequest,
} from "../types";
import { parseStoredHeaders } from "../http/headers";
import { isSensitiveHeader } from "../auth/requestSecrets";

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

export function toJobSummaryDto(row: JobRow): JobSummaryDto {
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
  };
}

export function toJobDetailDto(row: JobRow, request: StoredRequest = { headers: parseStoredHeaders(row.headers), body: row.body, basicAuth: null }): JobDetailDto {
  return {
    ...toJobSummaryDto(row),
    headers: Object.fromEntries(Object.entries(request.headers).map(([name, value]) => [name, isSensitiveHeader(name) ? null : value])),
    body: null,
    body_saved: request.body !== null,
    basic_auth: request.basicAuth ? { username: request.basicAuth.username, password: null } : null,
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
  };
}
