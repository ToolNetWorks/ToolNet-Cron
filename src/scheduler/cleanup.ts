import {
  CLEANUP_BATCH_SIZE,
  CLEANUP_INTERVAL_MS,
  LOG_RETENTION_MS,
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

  await db
    .prepare("DELETE FROM auth_attempts WHERE window_start < ?")
    .bind(now - 24 * 60 * 60 * 1000)
    .run();
  await setSetting(db, "last_cleanup_at", String(now));

  return { ran: true, removedLogs };
}
