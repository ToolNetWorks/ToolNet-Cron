import { describe, expect, it } from "vitest";
import { validateJobInput, ValidationError } from "../src/http/validation";
import type { JobRow } from "../src/types";

const RESOLVE_PUBLIC = async () => ["93.184.216.34"];

function existingJob(overrides: Partial<JobRow> = {}): JobRow {
  return {
    id: 1,
    name: "Existing API",
    url: "https://example.com/health",
    method: "GET",
    headers: '{"Authorization":"Bearer existing"}',
    body: null,
    interval_minutes: 5,
    timeout_ms: 8_000,
    retry_count: 1,
    enabled: 1,
    status: "up",
    last_run_at: 1_700_000_000_000,
    next_run_at: 1_700_000_300_000,
    last_http_status: 200,
    response_ms: 120,
    failure_count: 0,
    lease_until: 0,
    lease_token: null,
    created_at: 1_700_000_000_000,
    updated_at: 1_700_000_000_000,
    total_runs: 10,
    success_runs: 10,
    last_error: null,
    alert_state: "up",
    last_alert_at: null,
    down_since: null,
    last_missed_at: null,
    ...overrides,
  };
}

describe("job validation", () => {
  it("applies safe defaults for a new job", async () => {
    const input = await validateJobInput(
      { name: "My API", url: "https://example.com/health" },
      { resolveUrl: RESOLVE_PUBLIC },
    );
    expect(input).toMatchObject({
      name: "My API",
      url: "https://example.com/health",
      method: "GET",
      headers: {},
      body: null,
      intervalMinutes: 5,
      timeoutMs: 10_000,
      retryCount: 0,
      enabled: true,
    });
  });

  it("normalizes methods and accepts POST bodies", async () => {
    const input = await validateJobInput(
      {
        name: "Webhook",
        url: "https://example.com/hook",
        method: "post",
        interval_minutes: "15",
        timeout_ms: 5_000,
        retry_count: 2,
        enabled: 0,
        body: '{"hello":"world"}',
        headers: { "Content-Type": "application/json" },
      },
      { resolveUrl: RESOLVE_PUBLIC },
    );
    expect(input.method).toBe("POST");
    expect(input.intervalMinutes).toBe(15);
    expect(input.retryCount).toBe(2);
    expect(input.enabled).toBe(false);
    expect(input.body).toBe('{"hello":"world"}');
    expect(input.headers).toEqual({ "Content-Type": "application/json" });
  });

  it("drops bodies for GET and HEAD", async () => {
    const input = await validateJobInput(
      {
        name: "Get",
        url: "https://example.com/",
        method: "HEAD",
        body: "ignored",
      },
      { resolveUrl: RESOLVE_PUBLIC },
    );
    expect(input.body).toBeNull();
  });

  it("preserves existing fields when patching only enabled", async () => {
    const input = await validateJobInput(
      { enabled: false },
      { existing: existingJob() },
    );
    expect(input).toMatchObject({
      name: "Existing API",
      url: "https://example.com/health",
      method: "GET",
      intervalMinutes: 5,
      timeoutMs: 8_000,
      retryCount: 1,
      enabled: false,
      headers: { Authorization: "Bearer existing" },
    });
  });

  it("rejects invalid names, methods, intervals, timeouts and retries", async () => {
    const base = { name: "API", url: "https://example.com/" };
    await expect(validateJobInput({ ...base, name: " " }, { resolveUrl: RESOLVE_PUBLIC })).rejects.toBeInstanceOf(ValidationError);
    await expect(validateJobInput({ ...base, method: "DELETE" }, { resolveUrl: RESOLVE_PUBLIC })).rejects.toThrow(/GET, HEAD/i);
    await expect(validateJobInput({ ...base, interval_minutes: 0 }, { resolveUrl: RESOLVE_PUBLIC })).rejects.toThrow(/Chu kỳ/i);
    await expect(validateJobInput({ ...base, interval_minutes: 1441 }, { resolveUrl: RESOLVE_PUBLIC })).rejects.toThrow(/Chu kỳ/i);
    await expect(validateJobInput({ ...base, timeout_ms: 999 }, { resolveUrl: RESOLVE_PUBLIC })).rejects.toThrow(/Timeout/i);
    await expect(validateJobInput({ ...base, timeout_ms: 15_001 }, { resolveUrl: RESOLVE_PUBLIC })).rejects.toThrow(/Timeout/i);
    await expect(validateJobInput({ ...base, retry_count: 3 }, { resolveUrl: RESOLVE_PUBLIC })).rejects.toThrow(/retry/i);
    await expect(validateJobInput({ ...base, enabled: "yes" }, { resolveUrl: RESOLVE_PUBLIC })).rejects.toThrow(/true hoặc false/i);
  });

  it("rejects private destinations and invalid headers", async () => {
    await expect(
      validateJobInput(
        { name: "Internal", url: "http://10.0.0.1/" },
        { resolveUrl: RESOLVE_PUBLIC },
      ),
    ).rejects.toThrow(/SSRF|không được phép/i);

    await expect(
      validateJobInput(
        { name: "Headers", url: "https://example.com/", headers: { Host: "evil" } },
        { resolveUrl: RESOLVE_PUBLIC },
      ),
    ).rejects.toThrow(/bị chặn/i);
  });

  it("rejects DNS results that point at private addresses", async () => {
    await expect(
      validateJobInput(
        { name: "Rebind", url: "https://rebind.example.org/" },
        { resolveUrl: async () => ["10.1.2.3"] },
      ),
    ).rejects.toThrow(/nội bộ/i);
  });

  it("enforces the body byte limit", async () => {
    await expect(
      validateJobInput(
        {
          name: "Big",
          url: "https://example.com/",
          method: "POST",
          body: "x".repeat(8_193),
        },
        { resolveUrl: RESOLVE_PUBLIC },
      ),
    ).rejects.toThrow(/tối đa/i);
  });
});
