import { describe, expect, it } from "vitest";
import {
  encryptRequest,
  readStoredRequest,
  requestHeaders,
} from "../src/auth/requestSecrets";
import type { JobRow } from "../src/types";

const KEY = Buffer.alloc(32, 7).toString("base64");

function env(key: string | undefined = KEY) {
  return { JOB_ENCRYPTION_KEY: key };
}

function job(overrides: Partial<JobRow> = {}): JobRow {
  return {
    id: 1,
    name: "Job",
    url: "https://example.com/",
    method: "POST",
    headers: "{}",
    body: null,
    interval_minutes: 5,
    timeout_ms: 10_000,
    retry_count: 0,
    enabled: 1,
    status: "pending",
    last_run_at: null,
    next_run_at: 0,
    last_http_status: null,
    response_ms: null,
    failure_count: 0,
    lease_until: 0,
    lease_token: null,
    created_at: 0,
    updated_at: 0,
    total_runs: 0,
    success_runs: 0,
    last_error: null,
    alert_state: "unknown",
    last_alert_at: null,
    down_since: null,
    last_missed_at: null,
    request_encrypted: null,
    body_format: "json",
    timezone: "Asia/Ho_Chi_Minh",
    success_on_redirect: 1,
    retry_unsafe_methods: 0,
    notifications_enabled: 1,
    ...overrides,
  };
}

describe("encrypted request configuration", () => {
  it("round-trips headers, body and Basic Auth", async () => {
    const original = {
      headers: { "X-Admin-Token": "admin-secret", "Content-Type": "application/json" },
      body: '{"tick":true}',
      basicAuth: { username: "admin", password: "p@ss" },
    };
    const encrypted = await encryptRequest(env(), original);
    expect(encrypted.startsWith("v1.")).toBe(true);
    expect(encrypted).not.toContain("admin-secret");
    expect(encrypted).not.toContain("p@ss");

    const decrypted = await readStoredRequest(env(), job({ request_encrypted: encrypted }));
    expect(decrypted).toEqual(original);
  });

  it("uses a fresh IV for each encryption", async () => {
    const request = { headers: { "X-API-Key": "same" }, body: null, basicAuth: null };
    const first = await encryptRequest(env(), request);
    const second = await encryptRequest(env(), request);
    expect(first).not.toBe(second);
  });

  it("falls back to legacy columns when no encrypted request exists", async () => {
    const legacy = await readStoredRequest(env(), job({
      headers: '{"X-Admin-Token":"legacy"}',
      body: '{"legacy":true}',
    }));
    expect(legacy).toEqual({
      headers: { "X-Admin-Token": "legacy" },
      body: '{"legacy":true}',
      basicAuth: null,
    });
  });

  it("refuses to decrypt without a valid key", async () => {
    const encrypted = await encryptRequest(env(), { headers: {}, body: null, basicAuth: null });
    await expect(readStoredRequest(env(""), job({ request_encrypted: encrypted })))
      .rejects.toThrow(/encryption key/i);
  });

  it("builds a Basic Authorization header at request time", () => {
    const headers = requestHeaders({
      headers: { "X-Admin-Token": "admin" },
      body: null,
      basicAuth: { username: "user", password: "pass" },
    });
    expect(headers.Authorization).toBe(`Basic ${Buffer.from("user:pass").toString("base64")}`);
    expect(headers["X-Admin-Token"]).toBe("admin");
  });
});
