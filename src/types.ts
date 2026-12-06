export interface Env {
  DB: D1Database;
  ADMIN_TOKEN: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;
  APP_VERSION?: string;
  DISPLAY_TIMEZONE?: string;
}

export type HttpMethod = "GET" | "HEAD" | "POST";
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
}

export interface JobConfig {
  name: string;
  url: string;
  method: HttpMethod;
  headers: Record<string, string>;
  body: string | null;
  intervalMinutes: number;
  timeoutMs: number;
  retryCount: number;
  enabled: boolean;
}

export interface JobInput {
  name: string;
  url: string;
  method: HttpMethod;
  headers: Record<string, string>;
  body: string | null;
  intervalMinutes: number;
  timeoutMs: number;
  retryCount: number;
  enabled: boolean;
}

export interface PingResult {
  success: boolean;
  statusCode: number | null;
  responseMs: number;
  attempts: number;
  error: string | null;
  finalUrl: string;
}

export interface AlertDecision {
  send: boolean;
  kind: "offline" | "recovery" | null;
  nextAlertState: AlertState;
  nextDownSince: number | null;
  downDurationMs: number | null;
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
}

export interface JobDetailDto extends JobSummaryDto {
  headers: Record<string, string>;
  body: string | null;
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
}
