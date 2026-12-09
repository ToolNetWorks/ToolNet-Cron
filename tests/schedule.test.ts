import { describe, expect, it } from "vitest";
import {
  nextCronRun,
  nextDailyRun,
  nextIntervalRun,
  nextMonthlyRun,
  nextRunsForSchedule,
  nextRunForSchedule,
  nextWeeklyRun,
  parseCronExpression,
  parseTimeOfDay,
} from "../src/scheduler/schedule";
import type { ScheduleDefinition } from "../src/types";

const ICT = "Asia/Ho_Chi_Minh";

function schedule(overrides: Partial<ScheduleDefinition> = {}): ScheduleDefinition {
  return {
    mode: "interval",
    config: { intervalMinutes: 5 },
    timezone: ICT,
    startAt: null,
    endAt: null,
    jitterSeconds: 0,
    intervalMinutes: 5,
    ...overrides,
  };
}

describe("schedule calculations", () => {
  it("parses HH:MM and rejects invalid times", () => {
    expect(parseTimeOfDay("09:30")).toEqual({ hour: 9, minute: 30 });
    expect(parseTimeOfDay("9:05")).toEqual({ hour: 9, minute: 5 });
    expect(parseTimeOfDay("24:00")).toBeNull();
    expect(parseTimeOfDay("09:60")).toBeNull();
  });

  it("advances interval runs with jitter applied", () => {
    const from = Date.parse("2026-12-09T00:00:00Z");
    expect(nextIntervalRun(from, 5, 0)).toBe(from + 5 * 60_000);
    const jittered = nextIntervalRun(from, 5, 30);
    expect(jittered).toBeGreaterThan(from);
    expect((jittered - 30_000) % (5 * 60_000)).toBe(0);
  });

  it("computes the next daily run in Asia/Ho_Chi_Minh", () => {
    const from = Date.parse("2026-12-09T00:00:00Z");
    // 09:00 ICT is 02:00 UTC.
    expect(nextDailyRun(from, "09:00", ICT, 0)).toBe(Date.parse("2026-12-09T02:00:00Z"));
  });

  it("computes the next weekly run for Monday", () => {
    const from = Date.parse("2026-12-09T00:00:00Z"); // Wednesday
    expect(nextWeeklyRun(from, "09:00", [1], ICT, 0)).toBe(Date.parse("2026-12-14T02:00:00Z"));
  });

  it("computes the next monthly run and skips the current month", () => {
    const from = Date.parse("2026-12-09T00:00:00Z");
    expect(nextMonthlyRun(from, "09:00", 1, ICT, 0)).toBe(Date.parse("2027-01-01T02:00:00Z"));
  });

  it("parses and advances a cron expression", () => {
    expect(parseCronExpression("0 9 * * 1-5")).not.toBeNull();
    expect(parseCronExpression("bad")).toBeNull();
    const from = Date.parse("2026-12-09T00:00:30Z");
    expect(nextCronRun(from, "* * * * *", ICT)).toBe(Date.parse("2026-12-09T00:01:00Z"));
  });

  it("returns five future runs for interval schedules", () => {
    const from = Date.parse("2026-12-09T00:00:00Z");
    const runs = nextRunsForSchedule(schedule(), from, 5);
    expect(runs).toHaveLength(5);
    expect(runs[0]).toBe(from + 5 * 60_000);
    expect(runs[4] - runs[0]).toBe(20 * 60_000);
  });

  it("respects start and end boundaries", () => {
    const from = Date.parse("2026-12-09T00:00:00Z");
    const startAt = from + 60 * 60_000;
    expect(nextRunForSchedule(schedule({ mode: "daily", config: { time: "09:00" }, startAt }), from))
      .toBe(startAt);
    const endAt = from + 2 * 60_000;
    expect(nextRunForSchedule(schedule({ endAt }), from)).toBeNull();
  });
});
