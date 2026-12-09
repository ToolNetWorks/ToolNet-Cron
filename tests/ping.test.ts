import { describe, expect, it, vi } from "vitest";
import { pingUrl } from "../src/http/ping";

const URL = "https://93.184.216.34/hook";

function redirectResponse(status = 302): Response {
  return new Response(null, { status, headers: { location: "https://example.com/next" } });
}

describe("HTTP ping redirects and retries", () => {
  it("does not follow redirects and treats 3xx as failure by default", async () => {
    const fetchImpl = vi.fn(async () => redirectResponse());
    const result = await pingUrl(
      { url: URL, method: "GET", headers: {}, body: null, timeoutMs: 2_000, retryCount: 0 },
      { fetchImpl },
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0]?.[1]?.redirect).toBe("manual");
    expect(result.statusCode).toBe(302);
    expect(result.success).toBe(false);
  });

  it("treats 3xx as success when the admin enables it", async () => {
    const result = await pingUrl(
      {
        url: URL, method: "GET", headers: {}, body: null, timeoutMs: 2_000,
        retryCount: 0, successOnRedirect: true,
      },
      { fetchImpl: async () => redirectResponse(307) },
    );
    expect(result.statusCode).toBe(307);
    expect(result.success).toBe(true);
  });

  it("never retries POST unless explicitly allowed", async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 500 }));
    const result = await pingUrl(
      {
        url: URL, method: "POST", headers: { "Content-Type": "application/json" },
        body: '{"tick":true}', timeoutMs: 2_000, retryCount: 2,
      },
      { fetchImpl, sleep: async () => {} },
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(result.attempts).toBe(1);
    expect(result.success).toBe(false);
  });

  it("retries POST when retryUnsafeMethods is enabled", async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 503 }));
    const result = await pingUrl(
      {
        url: URL, method: "POST", headers: {}, body: "{}", timeoutMs: 2_000,
        retryCount: 2, retryUnsafeMethods: true,
      },
      { fetchImpl, sleep: async () => {} },
    );
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(result.attempts).toBe(3);
  });

  it("retries GET on retryable statuses", async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    const result = await pingUrl(
      { url: URL, method: "GET", headers: {}, body: null, timeoutMs: 2_000, retryCount: 1 },
      { fetchImpl, sleep: async () => {} },
    );
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(result.success).toBe(true);
    expect(result.statusCode).toBe(200);
  });

  it("sends the configured method, headers and body", async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 200 }));
    await pingUrl(
      {
        url: URL, method: "PATCH",
        headers: { "X-Admin-Token": "secret", "Content-Type": "application/json" },
        body: '{"tick":true}', timeoutMs: 2_000, retryCount: 0,
      },
      { fetchImpl },
    );
    const init = fetchImpl.mock.calls[0]?.[1];
    expect(init?.method).toBe("PATCH");
    expect(init?.body).toBe('{"tick":true}');
    expect(new Headers(init?.headers).get("x-admin-token")).toBe("secret");
  });
});
