import type { JobRow, PingResult } from "../types";

export function utcDayKey(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 10);
}

export function buildRunStatStatements(
  db: D1Database,
  job: JobRow,
  ping: PingResult,
  finishedAt: number,
): D1PreparedStatement[] {
  const day = utcDayKey(finishedAt);
  const status = ping.statusCode === null ? "none" : String(ping.statusCode);
  return [
    db.prepare(
      `INSERT INTO job_stats_daily (
         job_id, day, total_runs, success_runs, failure_runs, response_sum_ms,
         response_count, status_counts, updated_at
       ) VALUES (?, ?, 1, ?, ?, ?, ?, json_object(?, 1), ?)
       ON CONFLICT(job_id, day) DO UPDATE SET
         total_runs = job_stats_daily.total_runs + 1,
         success_runs = job_stats_daily.success_runs + excluded.success_runs,
         failure_runs = job_stats_daily.failure_runs + excluded.failure_runs,
         response_sum_ms = job_stats_daily.response_sum_ms + excluded.response_sum_ms,
         response_count = job_stats_daily.response_count + excluded.response_count,
         status_counts = json_set(
           job_stats_daily.status_counts,
           '$."' || ? || '"',
           COALESCE(json_extract(job_stats_daily.status_counts, '$."' || ? || '"'), 0) + 1
         ),
         updated_at = excluded.updated_at`,
    ).bind(
      job.id,
      day,
      ping.success ? 1 : 0,
      ping.success ? 0 : 1,
      ping.success ? ping.responseMs : 0,
      ping.success ? 1 : 0,
      status,
      finishedAt,
      status,
      status,
    ),
    db.prepare(
      `INSERT INTO usage_daily (day, pings, retries, failures, updated_at)
       VALUES (?, 1, ?, ?, ?)
       ON CONFLICT(day) DO UPDATE SET
         pings = usage_daily.pings + 1,
         retries = usage_daily.retries + excluded.retries,
         failures = usage_daily.failures + excluded.failures,
         updated_at = excluded.updated_at`,
    ).bind(
      day,
      Math.max(0, ping.attempts - 1),
      ping.success ? 0 : 1,
      finishedAt,
    ),
  ];
}

export function buildIncidentStatements(
  db: D1Database,
  job: JobRow,
  ping: PingResult,
  finishedAt: number,
): D1PreparedStatement[] {
  if (!ping.success && job.status !== "down") {
    return [
      db.prepare(
        `INSERT INTO incidents (
           job_id, started_at, ended_at, failure_kind, http_status, error, created_at, updated_at
         ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?)`,
      ).bind(
        job.id,
        finishedAt,
        ping.errorKind,
        ping.statusCode,
        ping.error,
        finishedAt,
        finishedAt,
      ),
    ];
  }
  if (ping.success && job.status === "down") {
    return [
      db.prepare(
        `UPDATE incidents SET ended_at = ?, updated_at = ?
         WHERE id = (
           SELECT id FROM incidents
           WHERE job_id = ? AND ended_at IS NULL
           ORDER BY started_at DESC LIMIT 1
         )`,
      ).bind(finishedAt, finishedAt, job.id),
    ];
  }
  return [];
}
