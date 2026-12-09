import type { Env } from "../types";
import { ValidationError } from "../http/validation";
import { readJsonObject } from "./body";
import { ApiError, jsonResponse } from "./errors";

function safeEqual(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let index = 0; index < left.length; index += 1) {
    diff |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return diff === 0;
}

function nonNegativeInteger(value: unknown, field: string): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new ValidationError(`${field} không hợp lệ.`);
  }
  return Math.round(parsed);
}

/**
 * Accepts pre-aggregated Cloudflare Analytics from the external collector.
 * Protected by a dedicated token so the GitHub Actions token never needs D1
 * write permission. Values are stored as real (`cloudflare_api`) data.
 */
export async function metricsIngestHandler(env: Env, request: Request): Promise<Response> {
  const expected = env.METRICS_INGEST_TOKEN;
  if (!expected) {
    throw new ApiError(503, "Metrics ingest chưa được cấu hình.", "metrics_disabled");
  }
  const provided = request.headers.get("x-metrics-token") ?? "";
  if (!safeEqual(provided, expected)) {
    throw new ApiError(401, "Metrics token không hợp lệ.", "unauthorized");
  }

  const payload = await readJsonObject(request);
  const day = typeof payload.day === "string" ? payload.day.trim() : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    throw new ValidationError("day không hợp lệ.");
  }
  const periodStart = Date.parse(`${day}T00:00:00Z`);
  if (!Number.isFinite(periodStart)) {
    throw new ValidationError("day không hợp lệ.");
  }

  const now = Date.now();
  const workerRequests = nonNegativeInteger(payload.worker_requests, "worker_requests");
  const cpuMs = nonNegativeInteger(payload.cpu_ms, "cpu_ms");
  const subrequests = nonNegativeInteger(payload.subrequests, "subrequests");
  const rowsRead = nonNegativeInteger(payload.d1_rows_read, "d1_rows_read");
  const rowsWritten = nonNegativeInteger(payload.d1_rows_written, "d1_rows_written");
  const storageBytes = nonNegativeInteger(payload.d1_storage_bytes, "d1_storage_bytes");

  await env.DB.prepare(
    `INSERT INTO resource_metrics (
       period_start, period_end, source, worker_requests, cpu_ms, subrequests,
       d1_rows_read, d1_rows_written, d1_storage_bytes, captured_at
     ) VALUES (?, ?, 'cloudflare_api', ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(period_start, period_end, source) DO UPDATE SET
       worker_requests = excluded.worker_requests,
       cpu_ms = excluded.cpu_ms,
       subrequests = excluded.subrequests,
       d1_rows_read = excluded.d1_rows_read,
       d1_rows_written = excluded.d1_rows_written,
       d1_storage_bytes = excluded.d1_storage_bytes,
       captured_at = excluded.captured_at`,
  ).bind(
    periodStart,
    now,
    workerRequests,
    cpuMs,
    subrequests,
    rowsRead,
    rowsWritten,
    storageBytes,
    now,
  ).run();

  return jsonResponse({
    ok: true,
    stored: true,
    day,
    period_start: periodStart,
    captured_at: now,
  });
}
