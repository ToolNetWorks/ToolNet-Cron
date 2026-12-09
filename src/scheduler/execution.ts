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
    },
    {
      now,
      fetchImpl: dependencies.fetchImpl,
    },
  );
  } catch {
    ping = { success: false, statusCode: null, responseMs: Math.max(0, now() - startedAt), attempts: 0,
      error: "Không thể đọc cấu hình request đã mã hóa.", finalUrl: job.url };
  }

  const finishedAt = now();
  const allowAlert = job.notifications_enabled !== 0 && isTelegramConfigured(env) &&
    (trigger === "schedule" || job.enabled === 1);
  const alert = decideAlert({
    previousState: job.alert_state,
    previousDownSince: job.down_since,
    lastAlertAt: job.last_alert_at,
    success: ping.success,
    alertsEnabled: allowAlert,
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
