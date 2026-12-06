import { describe, expect, it } from "vitest";
import type { Env, JobRow, PingResult } from "../src/types";
import { decideAlert } from "../src/telegram/decide";
import { sendTelegramMessage } from "../src/telegram/client";
import {
  clip,
  escapeHtml,
  formatDuration,
  lifecycleMessage,
  missedScheduleMessage,
  offlineMessage,
  recoveryMessage,
  testMessage,
} from "../src/telegram/format";

function job(overrides: Partial<JobRow> = {}): JobRow {
  return {
    id: 7,
    name: "Payments <API>",
    url: "https://example.com/health?token=<abc>&x=1",
    method: "GET",
    headers: "{}",
    body: null,
    interval_minutes: 5,
    timeout_ms: 5_000,
    retry_count: 0,
    enabled: 1,
    status: "down",
    last_run_at: 1_800_000_000_000,
    next_run_at: 1_800_000_300_000,
    last_http_status: 500,
    response_ms: 250,
    failure_count: 1,
    lease_until: 0,
    lease_token: null,
    created_at: 1_800_000_000_000,
    updated_at: 1_800_000_000_000,
    total_runs: 3,
    success_runs: 2,
    last_error: "HTTP 500",
    alert_state: "down",
    last_alert_at: null,
    down_since: 1_800_000_000_000,
    last_missed_at: null,
    ...overrides,
  };
}

function ping(overrides: Partial<PingResult> = {}): PingResult {
  return {
    success: false,
    statusCode: 500,
    responseMs: 250,
    attempts: 1,
    error: "HTTP 500",
    finalUrl: "https://example.com/health",
    ...overrides,
  };
}

const configuredEnv = {
  TELEGRAM_BOT_TOKEN: "secret-bot-token",
  TELEGRAM_CHAT_ID: "chat-id",
} as unknown as Env;

describe("alert state machine", () => {
  const now = 1_800_000_000_000;

  it("does not alert on the first successful run", () => {
    const decision = decideAlert({
      previousState: "unknown",
      previousDownSince: null,
      lastAlertAt: null,
      success: true,
      alertsEnabled: true,
      now,
    });
    expect(decision).toMatchObject({ send: false, kind: null, nextAlertState: "up" });
  });

  it("alerts once when the first failure occurs", () => {
    const decision = decideAlert({
      previousState: "up",
      previousDownSince: null,
      lastAlertAt: null,
      success: false,
      alertsEnabled: true,
      now,
    });
    expect(decision.send).toBe(true);
    expect(decision.kind).toBe("offline");
    expect(decision.nextAlertState).toBe("down");
    expect(decision.nextDownSince).toBe(now);
  });

  it("does not repeat offline alerts while still down", () => {
    const decision = decideAlert({
      previousState: "down",
      previousDownSince: now - 100,
      lastAlertAt: now - 100,
      success: false,
      alertsEnabled: true,
      now,
    });
    expect(decision.send).toBe(false);
  });

  it("alerts on recovery with downtime", () => {
    const decision = decideAlert({
      previousState: "down",
      previousDownSince: now - 12_000,
      lastAlertAt: now - 12_000,
      success: true,
      alertsEnabled: true,
      now,
    });
    expect(decision).toMatchObject({
      send: true,
      kind: "recovery",
      nextAlertState: "up",
      nextDownSince: null,
      downDurationMs: 12_000,
    });
  });

  it("suppresses flapping inside the cooldown", () => {
    const decision = decideAlert({
      previousState: "up",
      previousDownSince: null,
      lastAlertAt: now - 30_000,
      success: false,
      alertsEnabled: true,
      now,
    });
    expect(decision.send).toBe(false);
    expect(decision.nextAlertState).toBe("up");
  });

  it("does not mutate alert state when Telegram is disabled or a manual job is paused", () => {
    const decision = decideAlert({
      previousState: "down",
      previousDownSince: 123,
      lastAlertAt: 100,
      success: true,
      alertsEnabled: false,
      now,
    });
    expect(decision).toMatchObject({
      send: false,
      nextAlertState: "down",
      nextDownSince: 123,
    });
  });
});

describe("Telegram formatting", () => {
  it("escapes HTML in user-controlled content", () => {
    expect(escapeHtml("<script>&\"'")).toBe("&lt;script&gt;&amp;&quot;&#39;");
  });

  it("builds an offline message with escaped details", () => {
    const text = offlineMessage(job(), ping(), "Asia/Ho_Chi_Minh");
    expect(text).toContain("API OFFLINE");
    expect(text).toContain("Payments &lt;API&gt;");
    expect(text).toContain("HTTP 500");
    expect(text).not.toContain("<abc>");
  });

  it("builds recovery, lifecycle, missed and test messages", () => {
    expect(recoveryMessage(job(), ping({ success: true, statusCode: 200 }), 65_000, "Asia/Ho_Chi_Minh")).toContain("ĐÃ PHỤC HỒI");
    expect(lifecycleMessage(job(), "disabled", "Asia/Ho_Chi_Minh")).toContain("JOB ĐÃ TẮT");
    expect(lifecycleMessage(job(), "enabled", "Asia/Ho_Chi_Minh")).toContain("JOB ĐÃ BẬT");
    expect(lifecycleMessage(job(), "deleted", "Asia/Ho_Chi_Minh")).toContain("JOB ĐÃ XÓA");
    expect(missedScheduleMessage(job(), 1_800_000_000_000, 1_800_000_240_000, "Asia/Ho_Chi_Minh")).toContain("BỎ LỠ LỊCH");
    expect(testMessage("Asia/Ho_Chi_Minh", "1.0.0")).toContain("Telegram test");
  });

  it("formats durations and clips long strings", () => {
    expect(formatDuration(5_000)).toContain("giây");
    expect(formatDuration(3_600_000)).toContain("giờ");
    expect(formatDuration(90_000_000)).toContain("ngày");
    expect(clip("abcdefgh", 5)).toBe("ab...");
  });
});

describe("Telegram client", () => {
  it("skips when secrets are absent", async () => {
    const result = await sendTelegramMessage({} as Env, "hello");
    expect(result).toMatchObject({ sent: false, skipped: true });
  });

  it("sends and reports success", async () => {
    let capturedBody = "";
    const fakeFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      capturedBody = String(init?.body ?? "");
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;
    const result = await sendTelegramMessage(configuredEnv, "<b>hello</b>", fakeFetch);
    expect(result.sent).toBe(true);
    expect(capturedBody).toContain("chat-id");
    expect(capturedBody).toContain("parse_mode");
  });

  it("returns a safe error without the bot token", async () => {
    const fakeFetch = (async () =>
      new Response(JSON.stringify({ ok: false, description: "chat not found" }), { status: 400 })) as typeof fetch;
    const result = await sendTelegramMessage(configuredEnv, "hello", fakeFetch);
    expect(result.sent).toBe(false);
    expect(result.error).toContain("chat not found");
    expect(result.error).not.toContain("secret-bot-token");
  });

  it("does not throw on network errors", async () => {
    const fakeFetch = (async () => {
      throw new Error("network down");
    }) as typeof fetch;
    const result = await sendTelegramMessage(configuredEnv, "hello", fakeFetch);
    expect(result.sent).toBe(false);
    expect(result.error).toContain("Telegram");
  });
});
