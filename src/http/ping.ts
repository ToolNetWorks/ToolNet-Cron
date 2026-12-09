import { MAX_TOTAL_PING_MS } from "../config";
import { isSensitiveHeader } from "../auth/requestSecrets";
import type { ErrorKind, HttpMethod, PingResult } from "../types";
import { buildRequestHeaders } from "./headers";
import { resolvePublicHost } from "./dns";
import { readLimitedBody, sanitizeHeaders } from "./inspector";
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
  successStatusCodes?: number[];
  captureResponseHeaders?: boolean;
  captureResponseBody?: boolean;
  responseBodyLimit?: number;
  /** Test Run always inspects a bounded response without persisting it. */
  forceInspect?: boolean;
}

export interface PingDependencies {
  fetchImpl?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  resolveUrl?: HostResolver;
}

interface AttemptResult {
  success: boolean;
  statusCode: number | null;
  error: string | null;
  errorKind: ErrorKind;
  retryable: boolean;
  responseHeaders: Record<string, string> | null;
  responseBody: string | null;
  bodyTruncated: boolean;
}

function emptyAttempt(error: string, errorKind: ErrorKind, retryable: boolean): AttemptResult {
  return {
    success: false,
    statusCode: null,
    error,
    errorKind,
    retryable,
    responseHeaders: null,
    responseBody: null,
    bodyTruncated: false,
  };
}

function classifyFetchError(error: unknown, timedOut: boolean): { kind: ErrorKind; message: string } {
  if (timedOut) return { kind: "timeout", message: "Timeout khi kết nối hoặc chờ phản hồi." };
  const message = error instanceof Error ? error.message : "";
  const lower = message.toLowerCase();
  if (/(dns|getaddrinfo|name_not_resolved|resolve)/.test(lower)) {
    return { kind: "dns", message: "Không phân giải được tên miền (DNS)." };
  }
  if (/(tls|ssl|certificate|cert|handshake)/.test(lower)) {
    return { kind: "tls", message: "Lỗi TLS/SSL hoặc chứng chỉ." };
  }
  return { kind: "network", message: "Lỗi kết nối mạng hoặc request bị chặn." };
}

function isSuccessStatus(config: PingConfig, status: number): boolean {
  if (config.successStatusCodes && config.successStatusCodes.length > 0) {
    return config.successStatusCodes.includes(status);
  }
  if (status >= 200 && status < 300) return true;
  return config.successOnRedirect === true && status >= 300 && status < 400;
}

function failureKind(status: number | null): ErrorKind {
  if (status === 401 || status === 403) return "auth";
  if (status !== null) return "http";
  return "network";
}

async function runAttempt(
  config: PingConfig,
  timeoutMs: number,
  fetchImpl: typeof fetch,
): Promise<AttemptResult> {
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
    const success = isSuccessStatus(config, statusCode);
    const inspect = Boolean(config.forceInspect || config.captureResponseHeaders || config.captureResponseBody);
    let responseHeaders: Record<string, string> | null = null;
    let responseBody: string | null = null;
    let bodyTruncated = false;
    if (inspect) {
      if (config.forceInspect || config.captureResponseHeaders) {
        responseHeaders = sanitizeHeaders(response.headers);
      }
      if (config.forceInspect || config.captureResponseBody) {
        const limit = config.responseBodyLimit && config.responseBodyLimit > 0
          ? config.responseBodyLimit
          : 4_096;
        const read = await readLimitedBody(response, config.method === "HEAD" ? 0 : limit);
        responseBody = read.body;
        bodyTruncated = read.truncated;
      } else if (response.body) {
        void response.body.cancel().catch(() => {});
      }
    } else if (response.body) {
      void response.body.cancel().catch(() => {});
    }

    if (success) {
      return {
        success: true,
        statusCode,
        error: null,
        errorKind: "none",
        retryable: false,
        responseHeaders,
        responseBody,
        bodyTruncated,
      };
    }
    return {
      success: false,
      statusCode,
      error: `HTTP ${statusCode}`,
      errorKind: failureKind(statusCode),
      retryable: statusCode === 408 || statusCode === 425 || statusCode === 429 || statusCode >= 500,
      responseHeaders,
      responseBody,
      bodyTruncated,
    };
  } catch (error) {
    const classified = classifyFetchError(error, controller.signal.aborted);
    return emptyAttempt(classified.message, classified.kind, true);
  } finally {
    clearTimeout(timer);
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
  const canRetry = config.method === "GET" || config.method === "HEAD" || config.retryUnsafeMethods === true;
  const maxAttempts = canRetry ? Math.max(1, Math.min(config.retryCount + 1, 3)) : 1;

  if (
    config.url.startsWith("http:") &&
    Object.keys(config.headers).some((name) => isSensitiveHeader(name))
  ) {
    return {
      success: false,
      statusCode: null,
      responseMs: 0,
      attempts: 0,
      error: "Từ chối gửi credentials qua HTTP không mã hóa.",
      errorKind: "config",
      finalUrl: config.url,
      responseHeaders: null,
      responseBody: null,
      bodyTruncated: false,
    };
  }

  try {
    // Recheck DNS on every execution, including saved jobs and Test Run.
    await assertPublicHttpUrl(config.url, { resolve: dependencies.resolveUrl ?? resolvePublicHost });
  } catch (error) {
    const message = error instanceof Error ? error.message : "URL không an toàn.";
    const kind: ErrorKind = /phân giải|DNS/i.test(message) ? "dns" : "ssrf";
    return {
      success: false,
      statusCode: null,
      responseMs: Math.max(0, now() - startedAt),
      attempts: 0,
      error: message.slice(0, 300),
      errorKind: kind,
      finalUrl: config.url,
      responseHeaders: null,
      responseBody: null,
      bodyTruncated: false,
    };
  }

  let last: AttemptResult = emptyAttempt(
    "Vượt quá tổng thời gian cho phép của lần kiểm tra.",
    "timeout",
    false,
  );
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
    success: last.success,
    statusCode: last.statusCode,
    responseMs: Math.max(0, Math.round(now() - startedAt)),
    attempts,
    error: last.success ? null : last.error,
    errorKind: last.success ? "none" : last.errorKind,
    finalUrl: config.url,
    responseHeaders: last.responseHeaders,
    responseBody: last.responseBody,
    bodyTruncated: last.bodyTruncated,
  };
}
