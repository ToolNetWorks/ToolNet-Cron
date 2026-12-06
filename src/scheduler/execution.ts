import { parseStoredHeaders } from "../http/headers";
import { pingUrl } from "../http/ping";
import { isTelegramConfigured } from "../telegram/client";
import { decideAlert } from "../telegram/decide";
import type { Env, ExecutionOutcome, HttpMethod, JobRow, TriggerKind } from "../types";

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
  const method = (job.method === "HEAD" || job.method === "POST" ? job.method : "GET") as HttpMethod;

  const ping = await pingUrl(
    {
      url: job.url,
      method,
      headers: parseStoredHeaders(job.headers),
      body: job.body,
      timeoutMs: job.timeout_ms,
      retryCount: job.retry_count,
    },
    {
      now,
      fetchImpl: dependencies.fetchImpl,
    },
  );

  const finishedAt = now();
  const allowAlert = isTelegramConfigured(env) &&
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
