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
    await expect(validateJobInput({ ...base, method: "TRACE" }, { resolveUrl: RESOLVE_PUBLIC })).rejects.toThrow(/GET, HEAD/i);
    await expect(validateJobInput({ ...base, interval_minutes: 0 }, { resolveUrl: RESOLVE_PUBLIC })).rejects.toThrow(/Chu kỳ/i);
    await expect(validateJobInput({ ...base, interval_minutes: 1441 }, { resolveUrl: RESOLVE_PUBLIC })).rejects.toThrow(/Chu kỳ/i);
    await expect(validateJobInput({ ...base, timeout_ms: 999 }, { resolveUrl: RESOLVE_PUBLIC })).rejects.toThrow(/Timeout/i);
    await expect(validateJobInput({ ...base, timeout_ms: 60_001 }, { resolveUrl: RESOLVE_PUBLIC })).rejects.toThrow(/Timeout/i);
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

  it("accepts every supported HTTP method", async () => {
    for (const method of ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
      const input = await validateJobInput(
        { name: method, url: "https://example.com/", method },
        { resolveUrl: RESOLVE_PUBLIC },
      );
      expect(input.method).toBe(method);
    }
  });

  it("supports Basic Auth and rejects mixing it with Authorization", async () => {
    const input = await validateJobInput(
      {
        name: "Basic",
        url: "https://example.com/",
        basic_auth: { username: "admin", password: "secret" },
      },
      { resolveUrl: RESOLVE_PUBLIC },
    );
    expect(input.basicAuth).toEqual({ username: "admin", password: "secret" });

    await expect(
      validateJobInput(
        {
          name: "Conflict",
          url: "https://example.com/",
          basic_auth: { username: "admin", password: "secret" },
          headers: { Authorization: "Bearer token" },
        },
        { resolveUrl: RESOLVE_PUBLIC },
      ),
    ).rejects.toThrow(/Basic Auth hoặc header Authorization/i);
  });

  it("keeps masked sensitive headers and the saved password", async () => {
    const existing = existingJob({
      headers: '{"Authorization":"Bearer stored","X-Admin-Token":"admin-secret"}',
      body: '{"saved":true}',
    });
    const input = await validateJobInput(
      {
        name: "Existing API",
        url: existing.url,
        method: "POST",
        headers: { Authorization: null, "X-Admin-Token": null },
      },
      { existing, resolveUrl: RESOLVE_PUBLIC },
    );
    expect(input.headers).toEqual({
      Authorization: "Bearer stored",
      "X-Admin-Token": "admin-secret",
    });
    expect(input.body).toBe('{"saved":true}');
  });

  it("validates JSON bodies, adds Content-Type and defaults to Vietnam time", async () => {
    const input = await validateJobInput(
      {
        name: "JSON",
        url: "https://example.com/",
        method: "POST",
        body_format: "json",
        body: '{"tick":true}',
      },
      { resolveUrl: RESOLVE_PUBLIC },
    );
    expect(input.bodyFormat).toBe("json");
    expect(input.headers["Content-Type"]).toBe("application/json");
    expect(input.timezone).toBe("Asia/Ho_Chi_Minh");
    expect(input.successOnRedirect).toBe(true);
    expect(input.retryUnsafeMethods).toBe(false);
    expect(input.notificationsEnabled).toBe(true);

    await expect(
      validateJobInput(
        {
          name: "Bad JSON",
          url: "https://example.com/",
          method: "POST",
          body_format: "json",
          body: "{broken",
        },
        { resolveUrl: RESOLVE_PUBLIC },
      ),
    ).rejects.toThrow(/JSON hợp lệ/i);
  });

  it("rejects invalid timezones", async () => {
    await expect(
      validateJobInput(
        { name: "Zone", url: "https://example.com/", timezone: "Mars/Olympus" },
        { resolveUrl: RESOLVE_PUBLIC },
      ),
    ).rejects.toThrow(/Timezone/i);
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
