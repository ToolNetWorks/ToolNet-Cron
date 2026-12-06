import { MAX_TOTAL_PING_MS } from "../config";
import type { HttpMethod, PingResult } from "../types";
import { buildRequestHeaders } from "./headers";
import { resolvePublicHost } from "./dns";
import { assertPublicHttpUrl, UnsafeUrlError } from "./ssrf";

export interface PingConfig {
  url: string;
  method: HttpMethod;
  headers: Record<string, string>;
  body: string | null;
  timeoutMs: number;
  retryCount: number;
}

export interface PingDependencies {
  fetchImpl?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const MAX_REDIRECTS = 3;
const RETRY_BASE_DELAY_MS = 300;

function isRedirect(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

function truncateError(message: string): string {
  const clean = message.replace(/[\r\n]+/g, " ").trim();
  return clean.length > 300 ? `${clean.slice(0, 297)}...` : clean;
}

async function discardBody(response: Response): Promise<void> {
  if (!response.body) {
    return;
  }
  try {
    await response.body.cancel();
  } catch {
    // The body may already be closed; this must never fail a health check.
  }
}

interface AttemptResult {
  success: boolean;
  statusCode: number | null;
  error: string | null;
  finalUrl: string;
  retryable: boolean;
}

async function runAttempt(
  config: PingConfig,
  timeoutMs: number,
  fetchImpl: typeof fetch,
): Promise<AttemptResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let timedOut = false;
  const onAbort = () => {
    timedOut = true;
  };
  controller.signal.addEventListener("abort", onAbort, { once: true });

  let currentUrl = config.url;
  let method: HttpMethod = config.method;
  let body = method === "POST" ? config.body : null;
  let redirects = 0;
  let statusCode: number | null = null;

  try {
    while (true) {
      let response: Response;
      try {
        response = await fetchImpl(currentUrl, {
          method,
          headers: buildRequestHeaders(config.headers),
          body: body ?? undefined,
          redirect: "manual",
          signal: controller.signal,
        });
      } catch (error) {
        const message = timedOut
          ? `Timeout sau ${timeoutMs}ms`
          : error instanceof Error
            ? error.message
            : "Lỗi mạng không xác định";
        return {
          success: false,
          statusCode,
          error: truncateError(message),
          finalUrl: currentUrl,
          retryable: true,
        };
      }

      statusCode = response.status;
      const location = response.headers.get("location");
      if (!isRedirect(response.status) || !location || redirects >= MAX_REDIRECTS) {
        await discardBody(response);
        if (isRedirect(response.status) && location && redirects >= MAX_REDIRECTS) {
          return {
            success: false,
            statusCode,
            error: "Quá nhiều chuyển hướng (tối đa 3).",
            finalUrl: currentUrl,
            retryable: false,
          };
        }
        const success = response.status >= 200 && response.status < 400;
        return {
          success,
          statusCode,
          error: success ? null : `HTTP ${response.status}`,
          finalUrl: currentUrl,
          retryable: isRetryableStatus(response.status),
        };
      }

      await discardBody(response);
      redirects += 1;

      let nextUrl: URL;
      try {
        nextUrl = new URL(location, currentUrl);
      } catch {
        return {
          success: false,
          statusCode,
          error: "Header Location của redirect không hợp lệ.",
          finalUrl: currentUrl,
          retryable: false,
        };
      }

      const currentOrigin = new URL(currentUrl).origin;
      try {
        const safeUrl = nextUrl.origin === currentOrigin
          ? await assertPublicHttpUrl(nextUrl.toString())
          : await assertPublicHttpUrl(nextUrl.toString(), { resolve: resolvePublicHost });
        currentUrl = safeUrl.toString();
      } catch (error) {
        return {
          success: false,
          statusCode,
          error: error instanceof UnsafeUrlError ? error.message : "Redirect không an toàn.",
          finalUrl: currentUrl,
          retryable: false,
        };
      }

      if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === "POST")) {
        method = "GET";
        body = null;
      }
    }
  } finally {
    clearTimeout(timer);
    controller.signal.removeEventListener("abort", onAbort);
  }
}

export async function pingUrl(
  config: PingConfig,
  dependencies: PingDependencies = {},
): Promise<PingResult> {
  const fetchImpl = dependencies.fetchImpl ?? fetch;
  const now = dependencies.now ?? Date.now;
  const sleep = dependencies.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const startedAt = now();
  const deadline = startedAt + MAX_TOTAL_PING_MS;
  const maxAttempts = Math.max(1, Math.min(config.retryCount + 1, 3));

  try {
    await assertPublicHttpUrl(config.url);
  } catch (error) {
    return {
      success: false,
      statusCode: null,
      responseMs: 0,
      attempts: 0,
      error: error instanceof Error ? error.message : "URL không an toàn.",
      finalUrl: config.url,
    };
  }

  let last: AttemptResult = {
    success: false,
    statusCode: null,
    error: "Chưa thực hiện được yêu cầu.",
    finalUrl: config.url,
    retryable: false,
  };
  let attempts = 0;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const remaining = deadline - now();
    if (remaining <= 0) {
      last = {
        success: false,
        statusCode: last.statusCode,
        error: "Vượt quá tổng thời gian cho phép của lần kiểm tra.",
        finalUrl: last.finalUrl,
        retryable: false,
      };
      break;
    }

    attempts = attempt;
    last = await runAttempt(config, Math.min(config.timeoutMs, remaining), fetchImpl);
    if (last.success || !last.retryable || attempt >= maxAttempts) {
      break;
    }

    const delay = RETRY_BASE_DELAY_MS * attempt;
    if (deadline - now() <= delay + 100) {
      break;
    }
    await sleep(delay);
  }

  return {
    success: last.success,
    statusCode: last.statusCode,
    responseMs: Math.max(0, Math.round(now() - startedAt)),
    attempts,
    error: last.success ? null : last.error,
    finalUrl: last.finalUrl,
  };
}
