import { describe, expect, it } from "vitest";
import {
  calculateNextRun,
  isMissedRun,
  isSchedulerActive,
  mapWithConcurrency,
  shouldSendMissedAlert,
} from "../src/scheduler/timing";
import { MISSED_ALERT_COOLDOWN_MS, MISSED_GRACE_MS, SCHEDULER_ACTIVE_WINDOW_MS } from "../src/config";

describe("scheduler timing", () => {
  const now = 1_800_000_000_000;

  it("detects an active scheduler within the heartbeat window", () => {
    expect(isSchedulerActive(now - 1_000, now)).toBe(true);
    expect(isSchedulerActive(now - SCHEDULER_ACTIVE_WINDOW_MS + 1, now)).toBe(true);
    expect(isSchedulerActive(now - SCHEDULER_ACTIVE_WINDOW_MS, now)).toBe(false);
    expect(isSchedulerActive(now - SCHEDULER_ACTIVE_WINDOW_MS - 1, now)).toBe(false);
    expect(isSchedulerActive(null, now)).toBe(false);
    expect(isSchedulerActive(now + 10_000, now)).toBe(false);
  });

  it("only reports missed runs after the grace period and while active", () => {
    expect(isMissedRun(now - MISSED_GRACE_MS, now, true)).toBe(false);
    expect(isMissedRun(now - MISSED_GRACE_MS - 1, now, true)).toBe(true);
    expect(isMissedRun(now - MISSED_GRACE_MS - 1, now, false)).toBe(false);
    expect(isMissedRun(0, now, true)).toBe(false);
  });

  it("rate-limits missed schedule alerts", () => {
    expect(shouldSendMissedAlert(null, now)).toBe(true);
    expect(shouldSendMissedAlert(now - MISSED_ALERT_COOLDOWN_MS + 1, now)).toBe(false);
    expect(shouldSendMissedAlert(now - MISSED_ALERT_COOLDOWN_MS, now)).toBe(true);
  });

  it("calculates the next run from the claim time", () => {
    expect(calculateNextRun(now, 5)).toBe(now + 300_000);
  });

  it("maps work with bounded concurrency while preserving order", async () => {
    let active = 0;
    let maxActive = 0;
    const items = [1, 2, 3, 4, 5, 6, 7];
    const results = await mapWithConcurrency(items, 3, async (item) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return item * 2;
    });
    expect(results).toEqual([2, 4, 6, 8, 10, 12, 14]);
    expect(maxActive).toBeLessThanOrEqual(3);
  });

  it("handles empty work", async () => {
    await expect(mapWithConcurrency([], 3, async () => 1)).resolves.toEqual([]);
  });
});
