import type { RunRow } from "../types";

export async function listRuns(
  db: D1Database,
  jobId: number,
  limit: number,
): Promise<RunRow[]> {
  const result = await db
    .prepare(
      `SELECT id, job_id, status, http_status, response_ms, error, created_at,
              trigger, attempts, finished_at, error_kind, response_headers,
              response_body, body_truncated
       FROM execution_logs
       WHERE job_id = ?
       ORDER BY created_at DESC, id DESC
       LIMIT ?`,
    )
    .bind(jobId, limit)
    .all<RunRow>();
  return result.results ?? [];
}
