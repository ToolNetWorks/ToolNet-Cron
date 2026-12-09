import {
  CLEANUP_BATCH_SIZE,
  CLEANUP_INTERVAL_MS,
  LOG_RETENTION_MS,
  STATS_RETENTION_DAYS,
} from "../config";
import { setSetting } from "../db/settings";

export interface CleanupResult {
  ran: boolean;
  removedLogs: number;
}

/**
 * Deletes execution logs older than seven days in bounded chunks so a single
 * cron tick never performs an unbounded write. Runs at most every six hours.
 */
export async function maybeCleanup(
  db: D1Database,
  lastCleanupAt: number | null,
  now: number,
): Promise<CleanupResult> {
  if (lastCleanupAt !== null && now - lastCleanupAt < CLEANUP_INTERVAL_MS) {
    return { ran: false, removedLogs: 0 };
  }

  const cutoff = now - LOG_RETENTION_MS;
  // Backfill only days that have no aggregate yet. v1.2 runs already write
  // daily stats, so this is idempotent and never double-counts.
  await db.prepare(
    `INSERT INTO job_stats_daily (
       job_id, day, total_runs, success_runs, failure_runs, response_sum_ms,
       response_count, status_counts, updated_at
     )
     SELECT job_id,
            date(created_at / 1000, 'unixepoch') AS day,
            COUNT(*),
            SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END),
            SUM(CASE WHEN status = 'failure' THEN 1 ELSE 0 END),
            SUM(CASE WHEN status = 'success' THEN COALESCE(response_ms, 0) ELSE 0 END),
            SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END),
            '{}',
            ?
     FROM execution_logs
     WHERE created_at < ?
     GROUP BY job_id, day
     ON CONFLICT(job_id, day) DO NOTHING`,
  ).bind(now, cutoff).run();

  let removedLogs = 0;
  for (let batch = 0; batch < 5; batch += 1) {
    const result = await db
      .prepare(
        `DELETE FROM execution_logs
         WHERE id IN (
           SELECT id FROM execution_logs
           WHERE created_at < ?
           ORDER BY created_at ASC
           LIMIT ?
         )`,
      )
      .bind(cutoff, CLEANUP_BATCH_SIZE)
      .run();
    const changed = result.meta.changes ?? 0;
    removedLogs += changed;
    if (changed < CLEANUP_BATCH_SIZE) {
      break;
    }
  }

  await db.batch([
    db.prepare("DELETE FROM auth_attempts WHERE window_start < ?")
      .bind(now - 24 * 60 * 60 * 1000),
    db.prepare("DELETE FROM job_stats_daily WHERE day < ?")
      .bind(new Date(now - STATS_RETENTION_DAYS * 86_400_000).toISOString().slice(0, 10)),
    db.prepare("DELETE FROM incidents WHERE started_at < ?")
      .bind(now - STATS_RETENTION_DAYS * 86_400_000),
    db.prepare("DELETE FROM telegram_outbox WHERE sent_at IS NOT NULL AND sent_at < ?")
      .bind(now - 7 * 86_400_000),
  ]);
  await setSetting(db, "last_cleanup_at", String(now));

  return { ran: true, removedLogs };
}
