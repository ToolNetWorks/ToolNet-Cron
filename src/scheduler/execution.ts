import { readStoredRequest, requestHeaders } from "../auth/requestSecrets";
import { pingUrl } from "../http/ping";
import { isTelegramConfigured } from "../telegram/client";
import { decideAlert } from "../telegram/decide";
import type { Env, ExecutionOutcome, HttpMethod, JobRow, PingResult, TriggerKind } from "../types";

export interface ExecutionDependencies {
  now?: () => number;
  fetchImpl?: typeof fetch;
}

export async function executeJob(
  env: Env,
  job: JobRow,
  trigger: TriggerKind,
  dependencies: ExecutionDependencies = {},
): Promise<ExecutionOutcome> {
  const now = dependencies.now ?? Date.now;
  const startedAt = now();
  const method = job.method as HttpMethod;

  let ping: PingResult;
  try {
    const request = await readStoredRequest(env, job);
    ping = await pingUrl(
      {
        url: job.url,
        method,
        headers: requestHeaders(request),
        body: request.body,
        timeoutMs: job.timeout_ms,
        retryCount: job.retry_count,
        successOnRedirect: job.success_on_redirect !== 0,
        retryUnsafeMethods: job.retry_unsafe_methods === 1,
        successStatusCodes: (job.success_status_codes ?? "")
          .split(",")
          .map((value) => value.trim())
          .filter((value) => value !== "")
          .map((value) => Number(value))
          .filter((value) => Number.isInteger(value)),
        captureResponseHeaders: job.capture_response_headers === 1,
        captureResponseBody: job.capture_response_body === 1,
        responseBodyLimit: job.response_body_limit ?? 0,
      },
      {
        now,
        fetchImpl: dependencies.fetchImpl,
      },
    );
  } catch {
    ping = {
      success: false,
      statusCode: null,
      responseMs: Math.max(0, now() - startedAt),
      attempts: 0,
      error: "Không thể đọc cấu hình request đã mã hóa.",
      errorKind: "config",
      finalUrl: job.url,
      responseHeaders: null,
      responseBody: null,
      bodyTruncated: false,
    };
  }

  const finishedAt = now();
  const allowAlert = job.notifications_enabled !== 0 && isTelegramConfigured(env) &&
    (trigger === "schedule" || job.enabled === 1);
  const alert = decideAlert({
    previousState: job.alert_state,
    previousDownSince: job.down_since,
    lastAlertAt: job.last_alert_at,
    lastRepeatAlertAt: job.last_repeat_alert_at ?? null,
    failureCount: job.failure_count,
    success: ping.success,
    errorKind: ping.errorKind,
    responseMs: ping.responseMs,
    alertsEnabled: allowAlert,
    notifyOffline: job.notify_offline !== 0,
    notifyRecovery: job.notify_recovery !== 0,
    notifyAuth: job.notify_auth !== 0,
    notifyTimeout: job.notify_timeout !== 0,
    notifySlow: job.notify_slow === 1,
    slowThresholdMs: job.slow_threshold_ms ?? 5_000,
    failureThreshold: job.failure_threshold ?? 3,
    repeatAlertMinutes: job.repeat_alert_minutes ?? 0,
    now: finishedAt,
  });

  return {
    job,
    trigger,
    startedAt,
    finishedAt,
    ping,
    alert,
    allowAlert,
  };
}
