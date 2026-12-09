import { APP_VERSION } from "../config";
import type { AlertKind, Env, ExecutionOutcome, JobRow } from "../types";
import { sendTelegramMessage, type TelegramSendResult } from "./client";
import {
  alertMessage,
  lifecycleMessage,
  missedScheduleMessage,
  testMessage,
  type LifecycleEvent,
} from "./format";

function timezone(env: Env, job?: JobRow): string {
  return job?.timezone ?? env.DISPLAY_TIMEZONE ?? "Asia/Ho_Chi_Minh";
}

async function queueFailure(
  env: Env,
  jobId: number | null,
  kind: string,
  text: string,
  result: TelegramSendResult,
  now: number,
): Promise<void> {
  if (result.sent || result.skipped) return;
  try {
    await env.DB.prepare(
      `INSERT INTO telegram_outbox (job_id, kind, text, attempts, next_attempt_at, last_error, created_at, sent_at)
       SELECT ?, ?, ?, 1, ?, ?, ?, NULL
       WHERE NOT EXISTS (
         SELECT 1 FROM telegram_outbox
         WHERE job_id IS ? AND kind = ? AND text = ? AND sent_at IS NULL
       )`,
    ).bind(
      jobId,
      kind,
      text,
      now + 5 * 60_000,
      result.error ?? "Telegram send failed",
      now,
      jobId,
      kind,
      text,
    ).run();
  } catch {
    // The primary alert path must never fail because the retry queue is down.
  }
}

async function sendWithQueue(
  env: Env,
  text: string,
  jobId: number | null,
  kind: string,
  now: number,
): Promise<TelegramSendResult> {
  const result = await sendTelegramMessage(env, text);
  await queueFailure(env, jobId, kind, text, result, now);
  return result;
}

export async function notifyOutcome(
  env: Env,
  outcome: ExecutionOutcome,
  now: number = Date.now(),
): Promise<TelegramSendResult | null> {
  if (!outcome.allowAlert || !outcome.alert.send || !outcome.alert.kind) {
    return null;
  }
  const kind: AlertKind = outcome.alert.kind;
  const text = alertMessage(
    kind,
    outcome.job,
    outcome.ping,
    outcome.alert.downDurationMs,
    timezone(env, outcome.job),
  );
  return sendWithQueue(env, text, outcome.job.id, kind, now);
}

export async function notifyLifecycle(
  env: Env,
  job: JobRow,
  event: LifecycleEvent,
  now: number = Date.now(),
): Promise<TelegramSendResult | null> {
  if (job.notifications_enabled === 0 || job.notify_lifecycle === 0) return null;
  const text = lifecycleMessage(job, event, timezone(env, job));
  return sendWithQueue(env, text, job.id, event, now);
}

export async function notifyMissed(
  env: Env,
  job: JobRow,
  dueAt: number,
  now: number,
): Promise<TelegramSendResult | null> {
  if (job.notifications_enabled === 0 || job.notify_missed === 0) return null;
  const text = missedScheduleMessage(job, dueAt, now, timezone(env, job));
  return sendWithQueue(env, text, job.id, "missed", now);
}

export async function notifyTest(env: Env): Promise<TelegramSendResult> {
  return sendTelegramMessage(env, testMessage(timezone(env), env.APP_VERSION ?? APP_VERSION));
}
