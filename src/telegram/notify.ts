import { APP_VERSION } from "../config";
import type { Env, ExecutionOutcome, JobRow } from "../types";
import { sendTelegramMessage, type TelegramSendResult } from "./client";
import {
  lifecycleMessage,
  missedScheduleMessage,
  offlineMessage,
  recoveryMessage,
  testMessage,
  type LifecycleEvent,
} from "./format";

function timezone(env: Env): string {
  return env.DISPLAY_TIMEZONE ?? "Asia/Ho_Chi_Minh";
}

export async function notifyOutcome(env: Env, outcome: ExecutionOutcome): Promise<TelegramSendResult | null> {
  if (!outcome.allowAlert || !outcome.alert.send) {
    return null;
  }
  const zone = timezone(env);
  const text = outcome.alert.kind === "recovery"
    ? recoveryMessage(outcome.job, outcome.ping, outcome.alert.downDurationMs, zone)
    : offlineMessage(outcome.job, outcome.ping, zone);
  return sendTelegramMessage(env, text);
}

export async function notifyLifecycle(
  env: Env,
  job: JobRow,
  event: LifecycleEvent,
): Promise<TelegramSendResult | null> {
  return sendTelegramMessage(env, lifecycleMessage(job, event, timezone(env)));
}

export async function notifyMissed(
  env: Env,
  job: JobRow,
  dueAt: number,
  now: number,
): Promise<TelegramSendResult | null> {
  return sendTelegramMessage(env, missedScheduleMessage(job, dueAt, now, timezone(env)));
}

export async function notifyTest(env: Env): Promise<TelegramSendResult> {
  return sendTelegramMessage(env, testMessage(timezone(env), env.APP_VERSION ?? APP_VERSION));
}
