import { MAX_JOBS_PER_TICK, RUN_CONCURRENCY } from "../config";
import {
  claimScheduledJobs,
  expireJob,
  listDueJobs,
  listExpiredJobs,
  persistOutcomes,
  type DueJob,
} from "../db/jobs";
import { getSettings, setSetting } from "../db/settings";
import { isTelegramConfigured } from "../telegram/client";
import { notifyLifecycle, notifyMissed, notifyOutcome } from "../telegram/notify";
import { processTelegramOutbox } from "../telegram/outbox";
import { maybeQuotaAlerts } from "./quota";
import { nextRunForSchedule, scheduleFromRow } from "./schedule";
import type { Env } from "../types";
import { maybeCleanup } from "./cleanup";
import { executeJob } from "./execution";
import { encryptLegacyRequests } from "../db/requestMigration";
import {
  isMissedRun,
  isSchedulerActive,
  mapWithConcurrency,
  shouldSendMissedAlert,
} from "./timing";

function parseSetting(value: string | undefined): number | null {
  if (!value) {
    return null;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export async function runScheduler(env: Env, now: number = Date.now()): Promise<void> {
  const startedAt = Date.now();
  const settings = await getSettings(env.DB, ["scheduler_last_tick", "last_cleanup_at"]);
  const lastTickAt = parseSetting(settings.get("scheduler_last_tick"));
  const lastCleanupAt = parseSetting(settings.get("last_cleanup_at"));
  const active = isSchedulerActive(lastTickAt, now);
  const telegramEnabled = isTelegramConfigured(env);

  // Write the heartbeat before doing work. If this tick crashes later, the
  // next tick can still tell that the scheduler itself is running.
  await setSetting(env.DB, "scheduler_last_tick", String(now));
  try {
    await encryptLegacyRequests(env);
  } catch (error) {
    // A missing/rotated key must not stop existing jobs from running.
    console.warn(JSON.stringify({
      event: "request_encryption_failed",
      name: error instanceof Error ? error.name : "unknown",
    }));
  }

  const expiredRows = await listExpiredJobs(env.DB, now, 10);
  const expiredJobs = [];
  for (const row of expiredRows) {
    const expired = await expireJob(env.DB, row.id, now);
    if (expired) {
      expiredJobs.push(expired);
    }
  }
  if (expiredJobs.length > 0) {
    await Promise.allSettled(
      expiredJobs.map((job) => notifyLifecycle(env, job, "expired", now)),
    );
  }

  const dueRows = await listDueJobs(env.DB, now, MAX_JOBS_PER_TICK);
  const dueJobs: DueJob[] = [];
  for (const job of dueRows) {
    const nextRunAt = nextRunForSchedule(scheduleFromRow(job), now);
    if (nextRunAt === null) continue;
    dueJobs.push({
      job,
      nextRunAt,
      missed: telegramEnabled && job.notifications_enabled !== 0 && job.notify_missed !== 0 &&
        isMissedRun(job.next_run_at, now, active) &&
        shouldSendMissedAlert(job.last_missed_at, now),
    });
  }

  let claimedCount = 0;
  let alertCount = 0;
  let missedCount = 0;

  if (dueJobs.length > 0) {
    const leaseToken = crypto.randomUUID();
    const claimed = await claimScheduledJobs(env.DB, dueJobs, now, leaseToken);
    claimedCount = claimed.length;

    if (claimed.length > 0) {
      const outcomes = await mapWithConcurrency(
        claimed,
        RUN_CONCURRENCY,
        ({ job }) => executeJob(env, job, "schedule"),
      );
      await persistOutcomes(env.DB, outcomes, Date.now());

      const notifications: Promise<unknown>[] = [];
      for (const outcome of outcomes) {
        if (outcome.allowAlert && outcome.alert.send) {
          notifications.push(notifyOutcome(env, outcome));
        }
      }
      for (const item of claimed) {
        if (!item.missed) {
          continue;
        }
        missedCount += 1;
        notifications.push(notifyMissed(env, item.job, item.dueAt, now));
      }

      const results = await Promise.allSettled(notifications);
      alertCount = results.filter((result) => result.status === "fulfilled").length;
      const failed = results.filter((result) => result.status === "rejected").length;
      if (failed > 0) {
        console.warn(JSON.stringify({ event: "telegram_batch_failed", failed }));
      }
    }
  }

  const cleanup = await maybeCleanup(env.DB, lastCleanupAt, now);
  const outboxSent = await processTelegramOutbox(env, Date.now());
  const quotaAlerts = await maybeQuotaAlerts(env, Date.now()).catch(() => 0);

  console.log(JSON.stringify({
    event: "cron_tick",
    scheduler_active: active,
    due: dueRows.length,
    claimed: claimedCount,
    alerts: alertCount,
    missed: missedCount,
    expired: expiredJobs.length,
    cleanup_ran: cleanup.ran,
    cleanup_logs: cleanup.removedLogs,
    outbox_sent: outboxSent,
    quota_alerts: quotaAlerts,
    duration_ms: Date.now() - startedAt,
  }));
}
