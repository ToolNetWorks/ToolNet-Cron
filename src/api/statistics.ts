import type { Env } from "../types";
import { listJobs } from "../db/jobs";
import { jsonResponse } from "./errors";

interface Bucket {
  start: number;
  end: number;
  total: number;
  success: number;
  failure: number;
  response_sum: number;
  response_count: number;
  statuses: Record<string, number>;
  downtime_ms: number;
  incidents: number;
}

interface IncidentRow {
  id: number;
  job_id: number;
  job_name?: string;
  started_at: number;
  ended_at: number | null;
  failure_kind: string | null;
  http_status: number | null;
  error: string | null;
}

const HOUR = 3_600_000;
const DAY = 86_400_000;

function startOfUtcDay(ms: number): number {
  return Math.floor(ms / DAY) * DAY;
}

function rangeConfig(range: string, now: number): { from: number; to: number; bucketMs: number; mode: "hour" | "day" } {
  if (range === "7d") {
    return { from: startOfUtcDay(now) - 6 * DAY, to: now, bucketMs: DAY, mode: "day" };
  }
  if (range === "30d") {
    return { from: startOfUtcDay(now) - 29 * DAY, to: now, bucketMs: DAY, mode: "day" };
  }
  return { from: Math.floor(now / HOUR) * HOUR - 23 * HOUR, to: now, bucketMs: HOUR, mode: "hour" };
}

function makeBuckets(from: number, to: number, bucketMs: number): Bucket[] {
  const buckets: Bucket[] = [];
  const first = Math.floor(from / bucketMs) * bucketMs;
  for (let start = first; start <= to; start += bucketMs) {
    buckets.push({
      start,
      end: start + bucketMs,
      total: 0,
      success: 0,
      failure: 0,
      response_sum: 0,
      response_count: 0,
      statuses: {},
      downtime_ms: 0,
      incidents: 0,
    });
  }
  return buckets;
}

function bucketFor(buckets: Bucket[], timestamp: number): Bucket | null {
  return buckets.find((bucket) => timestamp >= bucket.start && timestamp < bucket.end) ?? null;
}

function overlapMs(start: number, end: number, bucketStart: number, bucketEnd: number): number {
  return Math.max(0, Math.min(end, bucketEnd) - Math.max(start, bucketStart));
}

function addStatus(target: Record<string, number>, status: string | number, count = 1): void {
  const key = String(status);
  target[key] = (target[key] ?? 0) + count;
}

export async function statisticsHandler(env: Env, request: Request): Promise<Response> {
  const url = new URL(request.url);
  const range = url.searchParams.get("range") ?? "24h";
  const now = Date.now();
  const config = rangeConfig(range, now);
  const buckets = makeBuckets(config.from, config.to, config.bucketMs);
  const jobIdRaw = url.searchParams.get("job_id");
  const jobId = jobIdRaw ? Number(jobIdRaw) : null;
  const statusFilter = url.searchParams.get("status") ?? "all";
  const query = (url.searchParams.get("q") ?? "").trim().toLowerCase();

  const jobs = await listJobs(env.DB);
  const allowedJobIds = new Set(
    jobs
      .filter((job) => (jobId === null || job.id === jobId) && (!query || job.name.toLowerCase().includes(query)))
      .map((job) => job.id),
  );
  const jobNames = new Map(jobs.map((job) => [job.id, job.name]));

  if (config.mode === "hour") {
    const rows = await env.DB.prepare(
      `SELECT job_id, (created_at / ?) * ? AS bucket, http_status, status, response_ms
       FROM execution_logs WHERE created_at >= ? AND created_at < ?`,
    ).bind(HOUR, HOUR, config.from, config.to).all<{
      job_id: number;
      bucket: number;
      http_status: number | null;
      status: string;
      response_ms: number | null;
    }>();
    for (const row of rows.results ?? []) {
      if (!allowedJobIds.has(row.job_id)) continue;
      const bucket = bucketFor(buckets, row.bucket);
      if (!bucket) continue;
      bucket.total += 1;
      if (row.status === "success") {
        bucket.success += 1;
        bucket.response_sum += row.response_ms ?? 0;
        bucket.response_count += 1;
      } else {
        bucket.failure += 1;
      }
      addStatus(bucket.statuses, row.http_status ?? "none");
    }
  } else {
    const dayStart = new Date(config.from).toISOString().slice(0, 10);
    const rows = await env.DB.prepare(
      `SELECT job_id, day, total_runs, success_runs, failure_runs, response_sum_ms,
              response_count, status_counts
       FROM job_stats_daily WHERE day >= ?`,
    ).bind(dayStart).all<{
      job_id: number;
      day: string;
      total_runs: number;
      success_runs: number;
      failure_runs: number;
      response_sum_ms: number;
      response_count: number;
      status_counts: string;
    }>();
    for (const row of rows.results ?? []) {
      if (!allowedJobIds.has(row.job_id)) continue;
      const timestamp = Date.parse(`${row.day}T00:00:00Z`);
      const bucket = bucketFor(buckets, timestamp);
      if (!bucket) continue;
      bucket.total += row.total_runs;
      bucket.success += row.success_runs;
      bucket.failure += row.failure_runs;
      bucket.response_sum += row.response_sum_ms;
      bucket.response_count += row.response_count;
      try {
        const statuses = JSON.parse(row.status_counts) as Record<string, unknown>;
        for (const [status, count] of Object.entries(statuses)) {
          addStatus(bucket.statuses, status, Number(count) || 0);
        }
      } catch {
        // Ignore corrupt aggregate status counts.
      }
    }
  }

  const incidentRows = await env.DB.prepare(
    `SELECT id, job_id, started_at, ended_at, failure_kind, http_status, error
     FROM incidents
     WHERE started_at < ? AND (ended_at IS NULL OR ended_at > ?)
     ORDER BY started_at DESC LIMIT 500`,
  ).bind(config.to, config.from).all<IncidentRow>();

  const incidents: IncidentRow[] = [];
  for (const row of incidentRows.results ?? []) {
    if (!allowedJobIds.has(row.job_id)) continue;
    const end = row.ended_at ?? now;
    const bucket = bucketFor(buckets, row.started_at);
    if (bucket) {
      bucket.downtime_ms += overlapMs(row.started_at, end, bucket.start, bucket.end);
      bucket.incidents += 1;
    }
    incidents.push({ ...row, job_name: jobNames.get(row.job_id) });
  }

  const totals = buckets.reduce(
    (sum, bucket) => ({
      total: sum.total + bucket.total,
      success: sum.success + bucket.success,
      failure: sum.failure + bucket.failure,
      response_sum: sum.response_sum + bucket.response_sum,
      response_count: sum.response_count + bucket.response_count,
      downtime_ms: sum.downtime_ms + bucket.downtime_ms,
      incidents: sum.incidents + bucket.incidents,
    }),
    { total: 0, success: 0, failure: 0, response_sum: 0, response_count: 0, downtime_ms: 0, incidents: 0 },
  );

  const statusTotals: Record<string, number> = {};
  for (const bucket of buckets) {
    for (const [status, count] of Object.entries(bucket.statuses)) {
      addStatus(statusTotals, status, count);
    }
  }

  const filteredBuckets = statusFilter === "success" || statusFilter === "failure"
    ? buckets.map((bucket) => ({
        ...bucket,
        total: statusFilter === "success" ? bucket.success : bucket.failure,
      }))
    : buckets;

  const uptimePct = config.to > config.from
    ? Math.round(((config.to - config.from - totals.downtime_ms) / (config.to - config.from)) * 1_000) / 10
    : null;
  const successRatePct = totals.total > 0
    ? Math.round((totals.success / totals.total) * 1_000) / 10
    : null;

  return jsonResponse({
    ok: true,
    range,
    from: config.from,
    to: config.to,
    bucket_ms: config.bucketMs,
    totals: {
      ...totals,
      avg_response_ms: totals.response_count > 0
        ? Math.round(totals.response_sum / totals.response_count)
        : null,
      uptime_pct: uptimePct,
      success_rate_pct: successRatePct,
    },
    buckets: filteredBuckets,
    status_counts: statusTotals,
    incidents: incidents.slice(0, 100),
    jobs: jobs
      .filter((job) => allowedJobIds.has(job.id))
      .map((job) => ({ id: job.id, name: job.name })),
  });
}
