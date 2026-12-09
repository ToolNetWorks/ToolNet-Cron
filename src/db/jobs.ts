import { LEASE_MS, SCHEDULE_EARLY_TOLERANCE_MS } from "../config";
import { nextRunForSchedule } from "../scheduler/schedule";
import { buildIncidentStatements, buildRunStatStatements } from "./stats";
import type { ExecutionOutcome, JobInput, JobRow } from "../types";

const JOB_COLUMNS = `id, name, url, method, headers, body, interval_minutes, timeout_ms,
  retry_count, enabled, status, last_run_at, next_run_at, last_http_status, response_ms,
  failure_count, lease_until, lease_token, created_at, updated_at, total_runs,
  success_runs, last_error, alert_state, last_alert_at, down_since, last_missed_at,
  request_encrypted, body_format, timezone, success_on_redirect, retry_unsafe_methods, notifications_enabled,
  schedule_mode, schedule_config, schedule_start_at, schedule_end_at, jitter_seconds,
  success_status_codes, capture_response_headers, capture_response_body, response_body_limit,
  notify_offline, notify_recovery, notify_auth, notify_timeout, notify_slow, notify_lifecycle, notify_missed,
  failure_threshold, repeat_alert_minutes, slow_threshold_ms, last_repeat_alert_at, expired_notified_at, last_failure_kind`;

export async function listJobs(db: D1Database): Promise<JobRow[]> {
  const result = await db
    .prepare(`SELECT ${JOB_COLUMNS} FROM jobs ORDER BY created_at DESC, id DESC`)
    .all<JobRow>();
  return result.results ?? [];
}

export async function getJobById(db: D1Database, id: number): Promise<JobRow | null> {
  return db
    .prepare(`SELECT ${JOB_COLUMNS} FROM jobs WHERE id = ?`)
    .bind(id)
    .first<JobRow>();
}

export async function countJobs(db: D1Database): Promise<number> {
  const row = await db.prepare("SELECT COUNT(*) AS total FROM jobs").first<{ total: number }>();
  return row?.total ?? 0;
}

export async function createJob(
  db: D1Database,
  input: JobInput,
  now: number,
  encryptedRequest: string,
): Promise<JobRow> {
  const firstRunAt = input.enabled && input.schedule.mode !== "interval"
    ? nextRunForSchedule(input.schedule, now) ?? now
    : now;
  const result = await db
    .prepare(
      `INSERT INTO jobs (
        name, url, method, headers, body, interval_minutes, timeout_ms, retry_count,
        enabled, status, last_run_at, next_run_at, last_http_status, response_ms,
        failure_count, lease_until, lease_token, created_at, updated_at, total_runs,
        success_runs, last_error, alert_state, last_alert_at, down_since, last_missed_at,
        request_encrypted, body_format, timezone, success_on_redirect, retry_unsafe_methods, notifications_enabled,
        schedule_mode, schedule_config, schedule_start_at, schedule_end_at, jitter_seconds,
        success_status_codes, capture_response_headers, capture_response_body, response_body_limit,
        notify_offline, notify_recovery, notify_auth, notify_timeout, notify_slow, notify_lifecycle, notify_missed,
        failure_threshold, repeat_alert_minutes, slow_threshold_ms, last_repeat_alert_at, expired_notified_at, last_failure_kind
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?,
        ?, 'pending', NULL, ?, NULL, NULL,
        0, 0, NULL, ?, ?, 0,
        0, NULL, 'unknown', NULL, NULL, NULL,
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, NULL, NULL, NULL
      )`,
    )
    .bind(
      input.name,
      input.url,
      input.method,
      "{}",
      null,
      input.intervalMinutes,
      input.timeoutMs,
      input.retryCount,
      input.enabled ? 1 : 0,
      firstRunAt,
      now,
      now,
      encryptedRequest,
      input.bodyFormat,
      input.timezone,
      input.successOnRedirect ? 1 : 0,
      input.retryUnsafeMethods ? 1 : 0,
      input.notificationsEnabled ? 1 : 0,
      input.schedule.mode,
      JSON.stringify(input.schedule.config),
      input.schedule.startAt,
      input.schedule.endAt,
      input.schedule.jitterSeconds,
      input.successStatusCodes.join(","),
      input.captureResponseHeaders ? 1 : 0,
      input.captureResponseBody ? 1 : 0,
      input.responseBodyLimit,
      input.notifyOffline ? 1 : 0,
      input.notifyRecovery ? 1 : 0,
      input.notifyAuth ? 1 : 0,
      input.notifyTimeout ? 1 : 0,
      input.notifySlow ? 1 : 0,
      input.notifyLifecycle ? 1 : 0,
      input.notifyMissed ? 1 : 0,
      input.failureThreshold,
      input.repeatAlertMinutes,
      input.slowThresholdMs,
    )
    .run();

  const id = Number(result.meta.last_row_id);
  const job = await getJobById(db, id);
  if (!job) {
    throw new Error("Không thể đọc job vừa tạo.");
  }
  return job;
}

export async function updateJob(
  db: D1Database,
  existing: JobRow,
  input: JobInput,
  now: number,
  encryptedRequest: string,
): Promise<JobRow> {
  const urlChanged = existing.url !== input.url;
  const reenabled = existing.enabled === 0 && input.enabled;
  const intervalChanged = existing.interval_minutes !== input.intervalMinutes;
  const scheduleChanged = existing.schedule_mode !== input.schedule.mode ||
    existing.schedule_config !== JSON.stringify(input.schedule.config) ||
    (existing.schedule_start_at ?? null) !== input.schedule.startAt ||
    (existing.schedule_end_at ?? null) !== input.schedule.endAt ||
    (existing.timezone ?? "Asia/Ho_Chi_Minh") !== input.timezone ||
    (existing.jitter_seconds ?? 0) !== input.schedule.jitterSeconds;
  const resetHealth = urlChanged;
  const resetAlert = urlChanged || reenabled;

  const reschedule = resetHealth || reenabled || intervalChanged || scheduleChanged;
  const scheduledNext = input.schedule.mode === "interval"
    ? now
    : nextRunForSchedule(input.schedule, now) ?? now;
  const nextRunAt = input.enabled && reschedule ? scheduledNext : existing.next_run_at;

  await db
    .prepare(
      `UPDATE jobs SET
        name = ?, url = ?, method = ?, headers = ?, body = ?, interval_minutes = ?,
        timeout_ms = ?, retry_count = ?, enabled = ?, status = ?, last_run_at = ?,
        next_run_at = ?, last_http_status = ?, response_ms = ?, failure_count = ?,
        total_runs = ?, success_runs = ?, last_error = ?, alert_state = ?,
        last_alert_at = ?, down_since = ?, last_missed_at = ?, updated_at = ?,
        request_encrypted = ?, body_format = ?, timezone = ?, success_on_redirect = ?,
        retry_unsafe_methods = ?, notifications_enabled = ?,
        schedule_mode = ?, schedule_config = ?, schedule_start_at = ?, schedule_end_at = ?,
        jitter_seconds = ?, success_status_codes = ?, capture_response_headers = ?,
        capture_response_body = ?, response_body_limit = ?, notify_offline = ?,
        notify_recovery = ?, notify_auth = ?, notify_timeout = ?, notify_slow = ?,
        notify_lifecycle = ?, notify_missed = ?, failure_threshold = ?,
        repeat_alert_minutes = ?, slow_threshold_ms = ?, last_repeat_alert_at = ?,
        expired_notified_at = ?, last_failure_kind = ?
      WHERE id = ?`,
    )
    .bind(
      input.name,
      input.url,
      input.method,
      "{}",
      null,
      input.intervalMinutes,
      input.timeoutMs,
      input.retryCount,
      input.enabled ? 1 : 0,
      resetHealth ? "pending" : existing.status,
      resetHealth ? null : existing.last_run_at,
      nextRunAt,
      resetHealth ? null : existing.last_http_status,
      resetHealth ? null : existing.response_ms,
      resetAlert ? 0 : existing.failure_count,
      resetHealth ? 0 : existing.total_runs,
      resetHealth ? 0 : existing.success_runs,
      resetHealth ? null : existing.last_error,
      resetAlert ? "unknown" : existing.alert_state,
      resetAlert ? null : existing.last_alert_at,
      resetAlert ? null : existing.down_since,
      resetAlert ? null : existing.last_missed_at,
      now,
      encryptedRequest,
      input.bodyFormat,
      input.timezone,
      input.successOnRedirect ? 1 : 0,
      input.retryUnsafeMethods ? 1 : 0,
      input.notificationsEnabled ? 1 : 0,
      input.schedule.mode,
      JSON.stringify(input.schedule.config),
      input.schedule.startAt,
      input.schedule.endAt,
      input.schedule.jitterSeconds,
      input.successStatusCodes.join(","),
      input.captureResponseHeaders ? 1 : 0,
      input.captureResponseBody ? 1 : 0,
      input.responseBodyLimit,
      input.notifyOffline ? 1 : 0,
      input.notifyRecovery ? 1 : 0,
      input.notifyAuth ? 1 : 0,
      input.notifyTimeout ? 1 : 0,
      input.notifySlow ? 1 : 0,
      input.notifyLifecycle ? 1 : 0,
      input.notifyMissed ? 1 : 0,
      input.failureThreshold,
      input.repeatAlertMinutes,
      input.slowThresholdMs,
      resetAlert ? null : existing.last_repeat_alert_at,
      resetAlert ? null : existing.expired_notified_at,
      resetAlert ? null : existing.last_failure_kind,
      existing.id,
    )
    .run();

  const updated = await getJobById(db, existing.id);
  if (!updated) {
    throw new Error("Không thể đọc job sau khi cập nhật.");
  }
  return updated;
}

export async function deleteJob(db: D1Database, id: number): Promise<boolean> {
  const results = await db.batch([
    db.prepare("DELETE FROM execution_logs WHERE job_id = ?").bind(id),
    db.prepare("DELETE FROM incidents WHERE job_id = ?").bind(id),
    db.prepare("DELETE FROM job_stats_daily WHERE job_id = ?").bind(id),
    db.prepare("DELETE FROM telegram_outbox WHERE job_id = ?").bind(id),
    db.prepare("DELETE FROM jobs WHERE id = ?").bind(id),
  ]);
  return (results[4]?.meta.changes ?? 0) > 0;
}

export interface DueJob {
  job: JobRow;
  missed: boolean;
  nextRunAt: number;
}

export async function listDueJobs(
  db: D1Database,
  now: number,
  limit: number,
): Promise<JobRow[]> {
  const result = await db
    .prepare(
      `SELECT ${JOB_COLUMNS} FROM jobs
       WHERE enabled = 1 AND next_run_at <= ? AND lease_until <= ?
       ORDER BY next_run_at ASC, id ASC
       LIMIT ?`,
    )
    .bind(now + SCHEDULE_EARLY_TOLERANCE_MS, now, limit)
    .all<JobRow>();
  return result.results ?? [];
}

export async function listExpiredJobs(
  db: D1Database,
  now: number,
  limit: number,
): Promise<JobRow[]> {
  const result = await db
    .prepare(
      `SELECT ${JOB_COLUMNS} FROM jobs
       WHERE enabled = 1 AND schedule_end_at IS NOT NULL AND schedule_end_at <= ?
       ORDER BY schedule_end_at ASC LIMIT ?`,
    )
    .bind(now, limit)
    .all<JobRow>();
  return result.results ?? [];
}

export async function expireJob(
  db: D1Database,
  id: number,
  now: number,
): Promise<JobRow | null> {
  return db
    .prepare(
      `UPDATE jobs SET enabled = 0, next_run_at = 0, expired_notified_at = ?,
         status = CASE WHEN status = 'down' THEN status ELSE 'pending' END, updated_at = ?
       WHERE id = ? AND enabled = 1
       RETURNING ${JOB_COLUMNS}`,
    )
    .bind(now, now, id)
    .first<JobRow>();
}

export interface ClaimedScheduledJob {
  job: JobRow;
  dueAt: number;
  missed: boolean;
}

export async function claimScheduledJobs(
  db: D1Database,
  dueJobs: DueJob[],
  now: number,
  leaseToken: string,
): Promise<ClaimedScheduledJob[]> {
  if (dueJobs.length === 0) {
    return [];
  }
  const leaseUntil = now + LEASE_MS;
  const statements = dueJobs.map(({ job, missed, nextRunAt }) => {
    return db
      .prepare(
        `UPDATE jobs SET
           next_run_at = ?, lease_until = ?, lease_token = ?,
           last_missed_at = COALESCE(?, last_missed_at), updated_at = ?
         WHERE id = ? AND enabled = 1 AND next_run_at = ? AND lease_until <= ?
         RETURNING ${JOB_COLUMNS}`,
      )
      .bind(
        nextRunAt,
        leaseUntil,
        leaseToken,
        missed ? now : null,
        now,
        job.id,
        job.next_run_at,
        now,
      );
  });

  const results = await db.batch<JobRow>(statements);
  const claimed: ClaimedScheduledJob[] = [];
  for (let index = 0; index < dueJobs.length; index += 1) {
    const source = dueJobs[index];
    const row = results[index]?.results?.[0];
    if (source && row) {
      claimed.push({ job: row, dueAt: source.job.next_run_at, missed: source.missed });
    }
  }
  return claimed;
}

export async function claimManualJob(
  db: D1Database,
  id: number,
  now: number,
  leaseToken: string,
): Promise<JobRow | null> {
  return db
    .prepare(
      `UPDATE jobs SET lease_until = ?, lease_token = ?, updated_at = ?
       WHERE id = ? AND lease_until <= ?
       RETURNING ${JOB_COLUMNS}`,
    )
    .bind(now + LEASE_MS, leaseToken, now, id, now)
    .first<JobRow>();
}

export async function releaseJobLease(
  db: D1Database,
  id: number,
  leaseToken: string,
  now: number,
): Promise<void> {
  await db
    .prepare(
      "UPDATE jobs SET lease_until = 0, lease_token = NULL, updated_at = ? WHERE id = ? AND lease_token = ?",
    )
    .bind(now, id, leaseToken)
    .run();
}

export async function persistOutcomes(
  db: D1Database,
  outcomes: ExecutionOutcome[],
  now: number,
): Promise<void> {
  if (outcomes.length === 0) {
    return;
  }

  const statements: D1PreparedStatement[] = [];
  for (const outcome of outcomes) {
    const { job, ping, alert, trigger, startedAt, finishedAt } = outcome;
    const status = ping.success ? "up" : "down";
    const runStatus = ping.success ? "success" : "failure";
    const failureCount = ping.success ? 0 : job.failure_count + 1;
    const lastAlertAt = alert.send ? finishedAt : job.last_alert_at;
    const lastRepeatAlertAt = alert.repeat
      ? finishedAt
      : job.last_repeat_alert_at ?? null;

    statements.push(
      db
        .prepare(
          `INSERT INTO execution_logs (
             job_id, status, http_status, response_ms, error, created_at,
             trigger, attempts, finished_at, error_kind, response_headers,
             response_body, body_truncated
           )
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
           WHERE EXISTS (SELECT 1 FROM jobs WHERE id = ?)`,
        )
        .bind(
          job.id,
          runStatus,
          ping.statusCode,
          ping.responseMs,
          ping.error,
          startedAt,
          trigger,
          ping.attempts,
          finishedAt,
          ping.errorKind,
          ping.responseHeaders ? JSON.stringify(ping.responseHeaders) : null,
          ping.responseBody,
          ping.bodyTruncated ? 1 : 0,
          job.id,
        ),
    );

    statements.push(
      db
        .prepare(
          `UPDATE jobs SET
             last_run_at = ?, last_http_status = ?, response_ms = ?, failure_count = ?,
             status = ?, total_runs = total_runs + 1,
             success_runs = success_runs + ?, last_error = ?, alert_state = ?,
             down_since = ?, last_alert_at = ?, last_repeat_alert_at = ?,
             last_failure_kind = ?, lease_until = 0, lease_token = NULL,
             updated_at = ?
           WHERE id = ? AND lease_token = ?`,
        )
        .bind(
          finishedAt,
          ping.statusCode,
          ping.responseMs,
          failureCount,
          status,
          ping.success ? 1 : 0,
          ping.success ? null : ping.error,
          alert.nextAlertState,
          alert.nextDownSince,
          lastAlertAt,
          lastRepeatAlertAt,
          ping.success ? null : ping.errorKind,
          now,
          job.id,
          job.lease_token,
        ),
    );

    statements.push(...buildIncidentStatements(db, job, ping, finishedAt));
    statements.push(...buildRunStatStatements(db, job, ping, finishedAt));
  }

  await db.batch(statements);
}
