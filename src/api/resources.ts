import { FREE_PLAN_LIMITS, QUOTA_ALERT_LEVELS } from "../config";
import { listJobs } from "../db/jobs";
import type { Env } from "../types";
import { jsonResponse } from "./errors";

interface UsageRow {
  day: string;
  pings: number;
  retries: number;
  failures: number;
}

interface MetricRow {
  period_start: number;
  period_end: number;
  source: string;
  worker_requests: number | null;
  cpu_ms: number | null;
  subrequests: number | null;
  d1_rows_read: number | null;
  d1_rows_written: number | null;
  d1_storage_bytes: number | null;
  captured_at: number;
}

function percent(value: number | null, limit: number): number | null {
  if (value === null || limit <= 0) return null;
  return Math.round((value / limit) * 1_000) / 10;
}

export async function resourcesHandler(env: Env, request: Request): Promise<Response> {
  const url = new URL(request.url);
  const days = Math.max(1, Math.min(31, Number(url.searchParams.get("days") ?? "30") || 30));
  const now = Date.now();
  const from = new Date(now - days * 86_400_000).toISOString().slice(0, 10);

  const [usageResult, metricResult, jobs] = await Promise.all([
    env.DB.prepare(
      `SELECT day, pings, retries, failures FROM usage_daily
       WHERE day >= ? ORDER BY day ASC`,
    ).bind(from).all<UsageRow>(),
    env.DB.prepare(
      `SELECT period_start, period_end, source, worker_requests, cpu_ms, subrequests,
              d1_rows_read, d1_rows_written, d1_storage_bytes, captured_at
       FROM resource_metrics ORDER BY period_end DESC LIMIT 1`,
    ).first<MetricRow>(),
    listJobs(env.DB),
  ]);

  const usage = usageResult.results ?? [];
  const totals = usage.reduce(
    (sum, row) => ({
      pings: sum.pings + row.pings,
      retries: sum.retries + row.retries,
      failures: sum.failures + row.failures,
    }),
    { pings: 0, retries: 0, failures: 0 },
  );
  const activeJobs = jobs.filter((job) => job.enabled === 1).length;
  const observedDays = Math.max(1, usage.length);
  const estimatedWorkerRequests = totals.pings + observedDays * 1_440;
  const estimatedSubrequests = totals.pings + totals.retries;
  const estimatedRowsRead = totals.pings * 12 + observedDays * 1_440 * 2;
  const estimatedRowsWritten = totals.pings * 4 + observedDays * 1_440;

  const actual = metricResult
    ? {
        source: metricResult.source,
        period_start: metricResult.period_start,
        period_end: metricResult.period_end,
        captured_at: metricResult.captured_at,
        worker_requests: metricResult.worker_requests,
        cpu_ms: metricResult.cpu_ms,
        subrequests: metricResult.subrequests,
        d1_rows_read: metricResult.d1_rows_read,
        d1_rows_written: metricResult.d1_rows_written,
        d1_storage_bytes: metricResult.d1_storage_bytes,
      }
    : null;

  const quota = actual
    ? [
        { key: "worker_requests", label: "Worker Requests", used: actual.worker_requests, limit: FREE_PLAN_LIMITS.worker_requests_day, unit: "requests" },
        { key: "cpu_ms", label: "CPU Time", used: actual.cpu_ms, limit: FREE_PLAN_LIMITS.cpu_ms_day, unit: "ms" },
        { key: "subrequests", label: "Subrequests", used: actual.subrequests, limit: FREE_PLAN_LIMITS.subrequests_day, unit: "requests" },
        { key: "d1_rows_read", label: "D1 Rows Read", used: actual.d1_rows_read, limit: FREE_PLAN_LIMITS.d1_rows_read_day, unit: "rows" },
        { key: "d1_rows_written", label: "D1 Rows Written", used: actual.d1_rows_written, limit: FREE_PLAN_LIMITS.d1_rows_written_day, unit: "rows" },
        { key: "d1_storage_bytes", label: "D1 Storage", used: actual.d1_storage_bytes, limit: FREE_PLAN_LIMITS.d1_storage_bytes, unit: "bytes" },
      ].map((item) => ({
        ...item,
        percent: percent(item.used, item.limit),
        level: item.used === null ? null : QUOTA_ALERT_LEVELS.filter((level) => percent(item.used, item.limit) !== null && (percent(item.used, item.limit) as number) >= level).pop() ?? null,
      }))
    : [];

  return jsonResponse({
    ok: true,
    days,
    from,
    source: actual ? "cloudflare_api_cache" : "internal_estimate",
    actual,
    internal: {
      pings: totals.pings,
      retries: totals.retries,
      failures: totals.failures,
      active_jobs: activeJobs,
      observed_days: observedDays,
      estimated_worker_requests: estimatedWorkerRequests,
      estimated_subrequests: estimatedSubrequests,
      estimated_d1_rows_read: estimatedRowsRead,
      estimated_d1_rows_written: estimatedRowsWritten,
      estimated_daily: {
        pings: Math.round(totals.pings / observedDays),
        retries: Math.round(totals.retries / observedDays),
        worker_requests: Math.round(estimatedWorkerRequests / observedDays),
        subrequests: Math.round(estimatedSubrequests / observedDays),
      },
      estimated_monthly: {
        pings: Math.round((totals.pings / observedDays) * 30),
        retries: Math.round((totals.retries / observedDays) * 30),
        worker_requests: Math.round((estimatedWorkerRequests / observedDays) * 30),
        subrequests: Math.round((estimatedSubrequests / observedDays) * 30),
      },
    },
    quota,
    quota_levels: QUOTA_ALERT_LEVELS,
    daily: usage,
    limits: FREE_PLAN_LIMITS,
    note: actual
      ? "Số liệu Cloudflare lấy từ cache collector bên ngoài Worker."
      : "Chưa có số liệu Cloudflare Analytics. Các số pings/retries là số thực tế nội bộ; Worker/CPU/D1 là ước tính và không dùng để gửi cảnh báo quota.",
  });
}
