import {
  MISSED_ALERT_COOLDOWN_MS,
  MISSED_GRACE_MS,
  SCHEDULER_ACTIVE_WINDOW_MS,
} from "../config";

export function isSchedulerActive(lastTickAt: number | null, now: number): boolean {
  return lastTickAt !== null && lastTickAt <= now &&
    now - lastTickAt < SCHEDULER_ACTIVE_WINDOW_MS;
}

export function isMissedRun(
  dueAt: number,
  now: number,
  schedulerActive: boolean,
): boolean {
  return schedulerActive && dueAt > 0 && now - dueAt > MISSED_GRACE_MS;
}

export function shouldSendMissedAlert(lastMissedAt: number | null, now: number): boolean {
  return lastMissedAt === null || now - lastMissedAt >= MISSED_ALERT_COOLDOWN_MS;
}

export function calculateNextRun(
  scheduleBase: number,
  intervalMinutes: number,
): number {
  return scheduleBase + intervalMinutes * 60_000;
}

export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) {
    return [];
  }
  const results = new Array<R>(items.length);
  let cursor = 0;
  const runners = Array.from(
    { length: Math.max(1, Math.min(limit, items.length)) },
    async () => {
      while (cursor < items.length) {
        const index = cursor;
        cursor += 1;
        const item = items[index];
        if (item === undefined) {
          continue;
        }
        results[index] = await worker(item, index);
      }
    },
  );
  await Promise.all(runners);
  return results;
}
