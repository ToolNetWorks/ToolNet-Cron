import { MAX_JOBS, MAX_INTERVAL_MINUTES, MAX_RETRIES, MAX_TIMEOUT_MS, MIN_INTERVAL_MINUTES, MIN_TIMEOUT_MS } from "../config";
import { listJobs } from "../db/jobs";
import { toJobSummaryDto } from "../db/mappers";
import { getSetting } from "../db/settings";
import { isSchedulerActive } from "../scheduler/timing";
import { isTelegramConfigured } from "../telegram/client";
import type { Env } from "../types";

export async function buildOverview(env: Env, now: number): Promise<Record<string, unknown>> {
  const [rows, lastTickRaw] = await Promise.all([
    listJobs(env.DB),
    getSetting(env.DB, "scheduler_last_tick"),
  ]);
  const jobs = rows.map(toJobSummaryDto);

  let enabled = 0;
  let down = 0;
  let paused = 0;
  let totalRuns = 0;
  let successRuns = 0;
  let responseSum = 0;
  let responseCount = 0;

  for (const row of rows) {
    if (row.enabled === 1) {
      enabled += 1;
      if (row.status === "down") {
        down += 1;
      }
    } else {
      paused += 1;
    }
    totalRuns += row.total_runs;
    successRuns += row.success_runs;
    if (row.response_ms !== null && row.response_ms >= 0) {
      responseSum += row.response_ms;
      responseCount += 1;
    }
  }

  const uptime = totalRuns > 0
    ? Math.round((successRuns / totalRuns) * 1_000) / 10
    : null;
  const lastTick = lastTickRaw ? Number(lastTickRaw) : null;

  return {
    ok: true,
    server_time: now,
    jobs,
    summary: {
      total: rows.length,
      enabled,
      paused,
      down,
      uptime_pct: uptime,
      avg_response_ms: responseCount > 0 ? Math.round(responseSum / responseCount) : null,
      total_runs: totalRuns,
      success_runs: successRuns,
    },
    scheduler: {
      last_tick: Number.isFinite(lastTick) ? lastTick : null,
      active: isSchedulerActive(Number.isFinite(lastTick) ? lastTick : null, now),
      interval_seconds: 60,
    },
    telegram_configured: isTelegramConfigured(env),
    limits: {
      max_jobs: MAX_JOBS,
      min_interval_minutes: MIN_INTERVAL_MINUTES,
      max_interval_minutes: MAX_INTERVAL_MINUTES,
      min_timeout_ms: MIN_TIMEOUT_MS,
      max_timeout_ms: MAX_TIMEOUT_MS,
      max_retries: MAX_RETRIES,
    },
  };
}
