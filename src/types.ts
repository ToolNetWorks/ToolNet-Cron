export interface Env {
  DB: D1Database;
  ADMIN_TOKEN: string;
  JOB_ENCRYPTION_KEY?: string;
  JOB_ENCRYPTION_KEY_PREVIOUS?: string;
  METRICS_INGEST_TOKEN?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;
  APP_VERSION?: string;
  DISPLAY_TIMEZONE?: string;
}

export type HttpMethod = "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS";
export interface StoredRequest {
  headers: Record<string, string>;
  body: string | null;
  basicAuth: { username: string; password: string } | null;
}
export type ScheduleMode = "interval" | "daily" | "weekly" | "monthly" | "cron";
export interface ScheduleConfig {
  intervalMinutes?: number;
  time?: string;
  weekdays?: number[];
  dayOfMonth?: number;
  cron?: string;
}
export interface ScheduleDefinition {
  mode: ScheduleMode;
  config: ScheduleConfig;
  timezone: string;
  startAt: number | null;
  endAt: number | null;
  jitterSeconds: number;
  intervalMinutes: number;
}
export type ErrorKind =
  | "none"
  | "auth"
  | "timeout"
  | "dns"
  | "tls"
  | "http"
  | "ssrf"
  | "network"
  | "config";
export type AlertKind =
  | "offline"
  | "recovery"
  | "auth"
  | "timeout"
  | "slow"
  | "repeat"
  | "expired"
  | "enabled"
  | "disabled"
  | "deleted";
export type JobStatus = "pending" | "up" | "down";
export type AlertState = "unknown" | "up" | "down";
export type RunStatus = "success" | "failure";
export type TriggerKind = "schedule" | "manual";

export interface JobRow {
  id: number;
  name: string;
  url: string;
  method: string;
  headers: string;
  body: string | null;
  interval_minutes: number;
  timeout_ms: number;
  retry_count: number;
  enabled: number;
  status: string;
  last_run_at: number | null;
  next_run_at: number;
  last_http_status: number | null;
  response_ms: number | null;
  failure_count: number;
  lease_until: number;
  lease_token: string | null;
  created_at: number;
  updated_at: number;
  total_runs: number;
  success_runs: number;
  last_error: string | null;
  alert_state: string;
  last_alert_at: number | null;
  down_since: number | null;
  last_missed_at: number | null;
  request_encrypted?: string | null;
  body_format?: "raw" | "json";
  timezone?: string;
  success_on_redirect?: number;
  retry_unsafe_methods?: number;
  notifications_enabled?: number;
  schedule_mode?: string;
  schedule_config?: string;
  schedule_start_at?: number | null;
  schedule_end_at?: number | null;
  jitter_seconds?: number;
  success_status_codes?: string;
  capture_response_headers?: number;
  capture_response_body?: number;
  response_body_limit?: number;
  notify_offline?: number;
  notify_recovery?: number;
  notify_auth?: number;
  notify_timeout?: number;
  notify_slow?: number;
  notify_lifecycle?: number;
  notify_missed?: number;
  failure_threshold?: number;
  repeat_alert_minutes?: number;
  slow_threshold_ms?: number;
  last_repeat_alert_at?: number | null;
  expired_notified_at?: number | null;
  last_failure_kind?: string | null;
}

export interface RunRow {
  id: number;
  job_id: number;
  status: string;
  http_status: number | null;
  response_ms: number | null;
  error: string | null;
  created_at: number;
  trigger: string;
  attempts: number;
  finished_at: number | null;
  error_kind?: string | null;
  response_headers?: string | null;
  response_body?: string | null;
  body_truncated?: number;
}

export interface JobConfig extends StoredRequest {
  name: string;
  url: string;
  method: HttpMethod;
  headers: Record<string, string>;
  body: string | null;
  intervalMinutes: number;
  timeoutMs: number;
  retryCount: number;
  enabled: boolean;
  bodyFormat: "raw" | "json";
  timezone: string;
  successOnRedirect: boolean;
  retryUnsafeMethods: boolean;
  notificationsEnabled: boolean;
  schedule: ScheduleDefinition;
  successStatusCodes: number[];
  captureResponseHeaders: boolean;
  captureResponseBody: boolean;
  responseBodyLimit: number;
  notifyOffline: boolean;
  notifyRecovery: boolean;
  notifyAuth: boolean;
  notifyTimeout: boolean;
  notifySlow: boolean;
  notifyLifecycle: boolean;
  notifyMissed: boolean;
  failureThreshold: number;
  repeatAlertMinutes: number;
  slowThresholdMs: number;
}

export type JobInput = JobConfig;

export interface PingResult {
  success: boolean;
  statusCode: number | null;
  responseMs: number;
  attempts: number;
  error: string | null;
  errorKind: ErrorKind;
  finalUrl: string;
  responseHeaders: Record<string, string> | null;
  responseBody: string | null;
  bodyTruncated: boolean;
}

export interface AlertDecision {
  send: boolean;
  kind: AlertKind | null;
  nextAlertState: AlertState;
  nextDownSince: number | null;
  downDurationMs: number | null;
  repeat: boolean;
}

export interface ExecutionOutcome {
  job: JobRow;
  trigger: TriggerKind;
  startedAt: number;
  finishedAt: number;
  ping: PingResult;
  alert: AlertDecision;
  allowAlert: boolean;
}

export interface JobSummaryDto {
  id: number;
  name: string;
  url: string;
  method: string;
  interval_minutes: number;
  timeout_ms: number;
  retry_count: number;
  enabled: boolean;
  status: JobStatus;
  last_run_at: number | null;
  next_run_at: number;
  last_http_status: number | null;
  response_ms: number | null;
  failure_count: number;
  total_runs: number;
  success_runs: number;
  uptime_pct: number | null;
  last_error: string | null;
  created_at: number;
  updated_at: number;
  body_format: "raw" | "json";
  timezone: string;
  success_on_redirect: boolean;
  retry_unsafe_methods: boolean;
  notifications_enabled: boolean;
  schedule_mode: ScheduleMode;
  schedule_config: ScheduleConfig;
  schedule_start_at: number | null;
  schedule_end_at: number | null;
  jitter_seconds: number;
  success_status_codes: string;
  capture_response_headers: boolean;
  capture_response_body: boolean;
  response_body_limit: number;
  notify_offline: boolean;
  notify_recovery: boolean;
  notify_auth: boolean;
  notify_timeout: boolean;
  notify_slow: boolean;
  notify_lifecycle: boolean;
  notify_missed: boolean;
  failure_threshold: number;
  repeat_alert_minutes: number;
  slow_threshold_ms: number;
  last_failure_kind: string | null;
}

export interface JobDetailDto extends JobSummaryDto {
  headers: Record<string, string | null>;
  body: string | null;
  body_saved: boolean;
  basic_auth: { username: string; password: null } | null;
  next_runs: number[];
}

export interface RunDto {
  id: number;
  job_id: number;
  status: RunStatus;
  success: boolean;
  http_status: number | null;
  response_ms: number | null;
  error: string | null;
  started_at: number;
  finished_at: number | null;
  trigger: string;
  attempts: number;
  error_kind: ErrorKind;
  response_headers: Record<string, string> | null;
  response_body: string | null;
  body_truncated: boolean;
}
