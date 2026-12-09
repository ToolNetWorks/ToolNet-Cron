import { MAX_SCHEDULE_DAYS } from "../config";
import type { ScheduleConfig, ScheduleDefinition, ScheduleMode } from "../types";

export const DEFAULT_TIMEZONE = "Asia/Ho_Chi_Minh";
const WEEKDAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: number;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

export function parseTimeOfDay(value: string): { hour: number; minute: number } | null {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
  if (!match) return null;
  return { hour: Number(match[1]), minute: Number(match[2]) };
}

export function formatTimeOfDay(hour: number, minute: number): string {
  return `${pad(hour)}:${pad(minute)}`;
}

export function localParts(epochMs: number, timezone: string): LocalParts {
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    weekday: "short",
    hourCycle: "h23",
  });
  const parts = formatter.formatToParts(new Date(epochMs));
  const get = (type: string): string => parts.find((part) => part.type === type)?.value ?? "0";
  return {
    year: Number(get("year")),
    month: Number(get("month")),
    day: Number(get("day")),
    hour: Number(get("hour")),
    minute: Number(get("minute")),
    second: Number(get("second")),
    weekday: Math.max(0, WEEKDAY_NAMES.indexOf(get("weekday"))),
  };
}

export function localDateKey(epochMs: number, timezone: string): string {
  const parts = localParts(epochMs, timezone);
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`;
}

function localToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timezone: string,
): number {
  const target = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let guess = target;
  for (let iteration = 0; iteration < 3; iteration += 1) {
    const parts = localParts(guess, timezone);
    const represented = Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour,
      parts.minute,
      parts.second,
    );
    const offset = represented - guess;
    const next = target - offset;
    if (next === guess) break;
    guess = next;
  }
  return guess;
}

function addLocalDays(parts: LocalParts, days: number): { year: number; month: number; day: number } {
  const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days, 12, 0, 0));
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  };
}

function withJitter(base: number, jitterSeconds: number): number {
  return base + Math.max(0, jitterSeconds) * 1_000;
}

export function nextIntervalRun(from: number, intervalMinutes: number, jitterSeconds: number): number {
  const period = Math.max(60_000, intervalMinutes * 60_000);
  const offset = (Math.max(0, jitterSeconds) * 1_000) % period;
  return Math.floor((from - offset) / period) * period + period + offset;
}

export function nextDailyRun(
  from: number,
  time: string,
  timezone: string,
  jitterSeconds: number,
): number | null {
  const parsed = parseTimeOfDay(time);
  if (!parsed) return null;
  const local = localParts(from, timezone);
  for (let offset = 0; offset <= MAX_SCHEDULE_DAYS; offset += 1) {
    const date = addLocalDays(local, offset);
    const candidate = withJitter(
      localToUtc(date.year, date.month, date.day, parsed.hour, parsed.minute, timezone),
      jitterSeconds,
    );
    if (candidate > from) return candidate;
  }
  return null;
}

export function nextWeeklyRun(
  from: number,
  time: string,
  weekdays: number[],
  timezone: string,
  jitterSeconds: number,
): number | null {
  const parsed = parseTimeOfDay(time);
  if (!parsed || weekdays.length === 0) return null;
  const allowed = new Set(weekdays.filter((day) => Number.isInteger(day) && day >= 0 && day <= 6));
  if (allowed.size === 0) return null;
  const local = localParts(from, timezone);
  for (let offset = 0; offset <= MAX_SCHEDULE_DAYS; offset += 1) {
    const date = addLocalDays(local, offset);
    const candidateLocal = localParts(
      localToUtc(date.year, date.month, date.day, 12, 0, timezone),
      timezone,
    );
    if (!allowed.has(candidateLocal.weekday)) continue;
    const candidate = withJitter(
      localToUtc(date.year, date.month, date.day, parsed.hour, parsed.minute, timezone),
      jitterSeconds,
    );
    if (candidate > from) return candidate;
  }
  return null;
}

export function nextMonthlyRun(
  from: number,
  time: string,
  dayOfMonth: number,
  timezone: string,
  jitterSeconds: number,
): number | null {
  const parsed = parseTimeOfDay(time);
  if (!parsed || dayOfMonth < 1 || dayOfMonth > 31) return null;
  const local = localParts(from, timezone);
  for (let monthOffset = 0; monthOffset <= 24; monthOffset += 1) {
    const monthDate = new Date(Date.UTC(local.year, local.month - 1 + monthOffset, 1, 12, 0, 0));
    const year = monthDate.getUTCFullYear();
    const month = monthDate.getUTCMonth() + 1;
    const daysInMonth = new Date(Date.UTC(year, month, 0, 12, 0, 0)).getUTCDate();
    if (dayOfMonth > daysInMonth) continue;
    const candidate = withJitter(
      localToUtc(year, month, dayOfMonth, parsed.hour, parsed.minute, timezone),
      jitterSeconds,
    );
    if (candidate > from) return candidate;
  }
  return null;
}

interface CronSpec {
  minutes: number[];
  hours: number[];
  daysOfMonth: number[];
  months: number[];
  daysOfWeek: number[];
  domRestricted: boolean;
  dowRestricted: boolean;
}

function parseCronNumber(value: string, names?: string[]): number | null {
  if (names) {
    const index = names.findIndex((name) => name.toLowerCase() === value.toLowerCase());
    if (index >= 0) return index;
  }
  if (!/^\d+$/.test(value)) return null;
  return Number(value);
}

function parseCronField(
  raw: string,
  min: number,
  max: number,
  names?: string[],
): number[] | null {
  const values = new Set<number>();
  for (const part of raw.split(",")) {
    const segment = part.trim();
    if (!segment) return null;
    const [rangePart, stepPart] = segment.split("/");
    const step = stepPart === undefined ? 1 : Number(stepPart);
    if (!Number.isInteger(step) || step < 1) return null;
    let start: number;
    let end: number;
    if (!rangePart || rangePart === "*") {
      start = min;
      end = max;
    } else if (rangePart.includes("-")) {
      const [left, right] = rangePart.split("-");
      const parsedLeft = parseCronNumber(left ?? "", names);
      const parsedRight = parseCronNumber(right ?? "", names);
      if (parsedLeft === null || parsedRight === null) return null;
      start = parsedLeft;
      end = parsedRight;
    } else {
      const parsed = parseCronNumber(rangePart, names);
      if (parsed === null) return null;
      start = parsed;
      end = stepPart === undefined ? parsed : max;
    }
    if (start < min || end > max || start > end) return null;
    for (let value = start; value <= end; value += step) values.add(value);
  }
  return [...values].sort((left, right) => left - right);
}

export function parseCronExpression(expression: string): CronSpec | null {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const minutes = parseCronField(fields[0] ?? "", 0, 59);
  const hours = parseCronField(fields[1] ?? "", 0, 23);
  const daysOfMonth = parseCronField(fields[2] ?? "", 1, 31);
  const months = parseCronField(fields[3] ?? "", 1, 12, MONTH_NAMES);
  const daysOfWeek = parseCronField(fields[4] ?? "", 0, 6, WEEKDAY_NAMES);
  if (!minutes || !hours || !daysOfMonth || !months || !daysOfWeek) return null;
  return {
    minutes,
    hours,
    daysOfMonth,
    months,
    daysOfWeek,
    domRestricted: (fields[2] ?? "") !== "*",
    dowRestricted: (fields[4] ?? "") !== "*",
  };
}

function cronDayMatches(spec: CronSpec, year: number, month: number, day: number): boolean {
  if (!spec.months.includes(month)) return false;
  const weekday = new Date(Date.UTC(year, month - 1, day, 12, 0, 0)).getUTCDay();
  const domMatch = spec.daysOfMonth.includes(day);
  const dowMatch = spec.daysOfWeek.includes(weekday);
  if (spec.domRestricted && spec.dowRestricted) return domMatch || dowMatch;
  if (spec.domRestricted) return domMatch;
  if (spec.dowRestricted) return dowMatch;
  return true;
}

export function nextCronRun(from: number, expression: string, timezone: string): number | null {
  const spec = parseCronExpression(expression);
  if (!spec) return null;
  const local = localParts(from, timezone);
  for (let dayOffset = 0; dayOffset <= MAX_SCHEDULE_DAYS; dayOffset += 1) {
    const date = addLocalDays(local, dayOffset);
    if (!cronDayMatches(spec, date.year, date.month, date.day)) continue;
    for (const hour of spec.hours) {
      for (const minute of spec.minutes) {
        const candidate = localToUtc(date.year, date.month, date.day, hour, minute, timezone);
        if (candidate > from) return candidate;
      }
    }
  }
  return null;
}

export function nextRunForSchedule(
  schedule: ScheduleDefinition,
  from: number,
): number | null {
  if (schedule.startAt !== null && from < schedule.startAt) {
    return schedule.startAt;
  }
  let candidate: number | null;
  switch (schedule.mode) {
    case "daily":
      candidate = nextDailyRun(
        from,
        schedule.config.time ?? "09:00",
        schedule.timezone,
        schedule.jitterSeconds,
      );
      break;
    case "weekly":
      candidate = nextWeeklyRun(
        from,
        schedule.config.time ?? "09:00",
        schedule.config.weekdays ?? [1],
        schedule.timezone,
        schedule.jitterSeconds,
      );
      break;
    case "monthly":
      candidate = nextMonthlyRun(
        from,
        schedule.config.time ?? "09:00",
        schedule.config.dayOfMonth ?? 1,
        schedule.timezone,
        schedule.jitterSeconds,
      );
      break;
    case "cron":
      candidate = nextCronRun(from, schedule.config.cron ?? "* * * * *", schedule.timezone);
      break;
    case "interval":
    default:
      candidate = nextIntervalRun(
        from,
        schedule.config.intervalMinutes ?? schedule.intervalMinutes,
        schedule.jitterSeconds,
      );
      break;
  }
  if (candidate === null) return null;
  if (schedule.endAt !== null && candidate > schedule.endAt) return null;
  return candidate;
}

export function nextRunsForSchedule(
  schedule: ScheduleDefinition,
  from: number,
  count = 5,
): number[] {
  const runs: number[] = [];
  let cursor = from;
  for (let index = 0; index < count; index += 1) {
    const next = nextRunForSchedule(schedule, cursor);
    if (next === null) break;
    runs.push(next);
    cursor = next;
  }
  return runs;
}

export function scheduleFromRow(row: {
  schedule_mode?: string;
  schedule_config?: string;
  timezone?: string;
  schedule_start_at?: number | null;
  schedule_end_at?: number | null;
  jitter_seconds?: number;
  interval_minutes: number;
}): ScheduleDefinition {
  let config: ScheduleConfig = {};
  try {
    const parsed = JSON.parse(row.schedule_config ?? "{}") as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      config = parsed as ScheduleConfig;
    }
  } catch {
    config = {};
  }
  const mode = (["interval", "daily", "weekly", "monthly", "cron"] as ScheduleMode[])
    .includes(row.schedule_mode as ScheduleMode)
    ? row.schedule_mode as ScheduleMode
    : "interval";
  return {
    mode,
    config,
    timezone: row.timezone ?? DEFAULT_TIMEZONE,
    startAt: row.schedule_start_at ?? null,
    endAt: row.schedule_end_at ?? null,
    jitterSeconds: row.jitter_seconds ?? 0,
    intervalMinutes: row.interval_minutes,
  };
}

export function defaultJitterSeconds(name: string, url: string): number {
  let hash = 0;
  const input = `${name}\u0000${url}`;
  for (let index = 0; index < input.length; index += 1) {
    hash = (hash * 31 + input.charCodeAt(index)) >>> 0;
  }
  return hash % 60;
}
