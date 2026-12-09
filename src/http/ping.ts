import { MAX_TOTAL_PING_MS } from "../config";
import type { HttpMethod, PingResult } from "../types";
import { buildRequestHeaders } from "./headers";
import { resolvePublicHost } from "./dns";
import { assertPublicHttpUrl, type HostResolver } from "./ssrf";

export interface PingConfig {
  url: string;
  method: HttpMethod;
  headers: Record<string, string>;
  body: string | null;
  timeoutMs: number;
  retryCount: number;
  successOnRedirect?: boolean;
  retryUnsafeMethods?: boolean;
}

export interface PingDependencies {
  fetchImpl?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  resolveUrl?: HostResolver;
}

// Never include fetch exception messages, response content or request values in logs.
async function runAttempt(config: PingConfig, timeoutMs: number, fetchImpl: typeof fetch) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(config.url, {
      method: config.method,
      headers: buildRequestHeaders(config.headers),
      body: config.method === "GET" || config.method === "HEAD" ? undefined : config.body ?? undefined,
      redirect: "manual",
      signal: controller.signal,
    });
    const statusCode = response.status;
    // Do not wait for or persist response bodies (they can echo credentials).
    if (response.body) void response.body.cancel().catch(() => {});
    const success = (statusCode >= 200 && statusCode < 300) ||
      (config.successOnRedirect === true && statusCode >= 300 && statusCode < 400);
    return {
      success, statusCode,
      error: success ? null : `HTTP ${statusCode}`,
      retryable: statusCode === 408 || statusCode === 425 || statusCode === 429 || statusCode >= 500,
    };
  } catch {
    return {
      success: false, statusCode: null,
      error: controller.signal.aborted ? `Timeout sau ${timeoutMs}ms` : "Lỗi kết nối HTTP/TLS hoặc DNS.",
      retryable: true,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function pingUrl(config: PingConfig, dependencies: PingDependencies = {}): Promise<PingResult> {
  const fetchImpl = dependencies.fetchImpl ?? fetch;
  const now = dependencies.now ?? Date.now;
  const sleep = dependencies.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const startedAt = now();
  const deadline = startedAt + MAX_TOTAL_PING_MS;
  const canRetry = config.method === "GET" || config.method === "HEAD" || config.retryUnsafeMethods === true;
  const maxAttempts = canRetry ? Math.max(1, Math.min(config.retryCount + 1, 3)) : 1;

  try {
    // Recheck DNS on every execution, including saved jobs and Test Run.
    await assertPublicHttpUrl(config.url, { resolve: dependencies.resolveUrl ?? resolvePublicHost });
  } catch {
    return {
      success: false, statusCode: null, responseMs: Math.max(0, now() - startedAt), attempts: 0,
      error: "URL hoặc DNS không an toàn / không thể phân giải (chống SSRF).", finalUrl: config.url,
    };
  }

  let last: { success: boolean; statusCode: number | null; error: string | null; retryable: boolean } = {
    success: false, statusCode: null, error: "Vượt quá tổng thời gian cho phép của lần kiểm tra.", retryable: false,
  };
  let attempts = 0;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const remaining = deadline - now();
    if (remaining <= 0) break;
    attempts = attempt;
    last = await runAttempt(config, Math.min(config.timeoutMs, remaining), fetchImpl);
    if (last.success || !last.retryable || attempt >= maxAttempts) break;
    const delay = 300 * attempt;
    if (deadline - now() <= delay + 100) break;
    await sleep(delay);
  }
  return {
    success: last.success, statusCode: last.statusCode,
    responseMs: Math.max(0, Math.round(now() - startedAt)), attempts,
    error: last.success ? null : last.error, finalUrl: config.url,
  };
}
