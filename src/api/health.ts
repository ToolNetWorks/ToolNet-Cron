import { APP_VERSION } from "../config";
import { getSetting } from "../db/settings";
import { isSchedulerActive } from "../scheduler/timing";
import type { Env } from "../types";
import { jsonResponse } from "./errors";

export async function healthHandler(env: Env): Promise<Response> {
  const now = Date.now();
  try {
    await env.DB.prepare("SELECT 1 AS ok").first();
    const rawTick = await getSetting(env.DB, "scheduler_last_tick");
    const lastTick = rawTick ? Number(rawTick) : null;
    return jsonResponse({
      ok: true,
      service: "toolnet-cron",
      version: env.APP_VERSION ?? APP_VERSION,
      db: "ok",
      scheduler_last_tick: Number.isFinite(lastTick) ? lastTick : null,
      scheduler_active: isSchedulerActive(Number.isFinite(lastTick) ? lastTick : null, now),
      time: now,
    });
  } catch {
    return jsonResponse(
      {
        ok: false,
        service: "toolnet-cron",
        version: env.APP_VERSION ?? APP_VERSION,
        db: "error",
        time: now,
      },
      503,
    );
  }
}
