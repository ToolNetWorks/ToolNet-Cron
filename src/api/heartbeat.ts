import { APP_VERSION } from "../config";
import { isSchedulerActive } from "../scheduler/timing";
import type { Env } from "../types";
import { jsonResponse } from "./errors";

/** Minimal public heartbeat. Contains no job URLs, credentials or secrets. */
export async function heartbeatHandler(env: Env): Promise<Response> {
  const now = Date.now();
  try {
    const [tick, jobs] = await Promise.all([
      env.DB.prepare("SELECT value FROM settings WHERE key = 'scheduler_last_tick'")
        .first<{ value: string }>(),
      env.DB.prepare("SELECT COUNT(*) AS enabled FROM jobs WHERE enabled = 1")
        .first<{ enabled: number }>(),
    ]);
    const lastTick = tick ? Number(tick.value) : null;
    return jsonResponse({
      ok: true,
      service: "toolnet-cron",
      version: env.APP_VERSION ?? APP_VERSION,
      scheduler_last_tick: Number.isFinite(lastTick) ? lastTick : null,
      scheduler_active: isSchedulerActive(Number.isFinite(lastTick) ? lastTick : null, now),
      enabled_jobs: jobs?.enabled ?? 0,
      time: now,
    });
  } catch {
    return jsonResponse(
      {
        ok: false,
        service: "toolnet-cron",
        version: env.APP_VERSION ?? APP_VERSION,
        scheduler_active: false,
        time: now,
      },
      503,
    );
  }
}
