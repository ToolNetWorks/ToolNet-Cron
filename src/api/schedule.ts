import { nextRunsForSchedule } from "../scheduler/schedule";
import { validateSchedulePreview } from "../http/validation";
import type { Env } from "../types";
import { readJsonObject } from "./body";
import { jsonResponse } from "./errors";

export async function schedulePreviewHandler(_env: Env, request: Request): Promise<Response> {
  const payload = await readJsonObject(request);
  const schedule = validateSchedulePreview(payload);
  const now = Date.now();
  return jsonResponse({
    ok: true,
    schedule,
    timezone: schedule.timezone,
    next_runs: nextRunsForSchedule(schedule, now, 5),
  });
}
