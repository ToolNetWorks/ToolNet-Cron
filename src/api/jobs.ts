import { MAX_JOBS, MAX_RUNS_LIMIT } from "../config";
import { encryptRequest, readStoredRequest, requestHeaders } from "../auth/requestSecrets";
import {
  claimManualJob,
  countJobs,
  createJob,
  deleteJob,
  getJobById,
  listJobs,
  persistOutcomes,
  releaseJobLease,
  updateJob,
} from "../db/jobs";
import { toJobDetailDto, toJobSummaryDto, toRunDto } from "../db/mappers";
import { listRuns } from "../db/runs";
import { resolvePublicHost } from "../http/dns";
import { pingUrl } from "../http/ping";
import { validateJobInput, ValidationError } from "../http/validation";
import { executeJob } from "../scheduler/execution";
import { notifyLifecycle, notifyOutcome } from "../telegram/notify";
import type { Env, JobRow, PingResult } from "../types";
import { readJsonObject } from "./body";
import { ApiError, jsonResponse } from "./errors";

interface Context {
  env: Env;
  ctx: ExecutionContext;
}

export async function listJobsHandler({ env }: Context): Promise<Response> {
  const rows = await listJobs(env.DB);
  return jsonResponse({ ok: true, jobs: rows.map(toJobSummaryDto) });
}

export async function getJobHandler({ env }: Context, id: number): Promise<Response> {
  const job = await getJobById(env.DB, id);
  if (!job) {
    throw new ApiError(404, "Không tìm thấy job.", "job_not_found");
  }
  return jsonResponse({ ok: true, job: toJobDetailDto(job, await readStoredRequest(env, job)) });
}

export async function createJobHandler({ env }: Context, request: Request): Promise<Response> {
  const payload = await readJsonObject(request);
  const count = await countJobs(env.DB);
  if (count >= MAX_JOBS) {
    throw new ApiError(409, `Đã đạt giới hạn ${MAX_JOBS} job.`, "job_limit_reached");
  }

  const input = await validateJobInput(payload, { resolveUrl: resolvePublicHost });
  const encrypted = await encryptRequest(env, {
    headers: input.headers,
    body: input.body,
    basicAuth: input.basicAuth,
  });
  const job = await createJob(env.DB, input, Date.now(), encrypted);
  return jsonResponse({ ok: true, job: toJobDetailDto(job, input) }, 201);
}

export async function updateJobHandler(
  { env, ctx }: Context,
  request: Request,
  id: number,
): Promise<Response> {
  const existing = await getJobById(env.DB, id);
  if (!existing) {
    throw new ApiError(404, "Không tìm thấy job.", "job_not_found");
  }

  const payload = await readJsonObject(request);
  const existingRequest = await readStoredRequest(env, existing);
  const rawUrl = payload.url;
  const urlChanged = typeof rawUrl === "string" && rawUrl.trim() !== existing.url;
  const input = await validateJobInput(payload, {
    existing,
    existingRequest,
    resolveUrl: urlChanged ? resolvePublicHost : undefined,
  });
  const encrypted = await encryptRequest(env, {
    headers: input.headers,
    body: input.body,
    basicAuth: input.basicAuth,
  });
  const updated = await updateJob(env.DB, existing, input, Date.now(), encrypted);

  if (existing.enabled === 1 && updated.enabled === 0) {
    ctx.waitUntil(notifyLifecycle(env, updated, "disabled"));
  } else if (existing.enabled === 0 && updated.enabled === 1) {
    ctx.waitUntil(notifyLifecycle(env, updated, "enabled"));
  }

  return jsonResponse({ ok: true, job: toJobDetailDto(updated, input) });
}

export async function deleteJobHandler({ env, ctx }: Context, id: number): Promise<Response> {
  const existing = await getJobById(env.DB, id);
  if (!existing) {
    throw new ApiError(404, "Không tìm thấy job.", "job_not_found");
  }
  const removed = await deleteJob(env.DB, id);
  if (!removed) {
    throw new ApiError(404, "Không tìm thấy job.", "job_not_found");
  }
  ctx.waitUntil(notifyLifecycle(env, existing, "deleted"));
  return jsonResponse({ ok: true });
}

export async function runJobHandler({ env, ctx }: Context, id: number): Promise<Response> {
  const now = Date.now();
  const leaseToken = crypto.randomUUID();
  const claimed = await claimManualJob(env.DB, id, now, leaseToken);
  if (!claimed) {
    const existing = await getJobById(env.DB, id);
    if (!existing) {
      throw new ApiError(404, "Không tìm thấy job.", "job_not_found");
    }
    throw new ApiError(409, "Job đang được chạy. Vui lòng thử lại sau.", "job_locked", {
      "retry-after": "5",
    });
  }

  const outcome = await executeJob(env, claimed, "manual");
  await persistOutcomes(env.DB, [outcome], Date.now());
  ctx.waitUntil(notifyOutcome(env, outcome));

  const fresh = await getJobById(env.DB, id);
  return jsonResponse({
    ok: true,
    run: {
      success: outcome.ping.success,
      http_status: outcome.ping.statusCode,
      response_ms: outcome.ping.responseMs,
      error: outcome.ping.error,
      error_kind: outcome.ping.errorKind,
      attempts: outcome.ping.attempts,
      trigger: "manual",
      started_at: outcome.startedAt,
      finished_at: outcome.finishedAt,
    },
    job: fresh ? toJobSummaryDto(fresh) : null,
  });
}

/**
 * Tests an unsaved request configuration. It never writes job or execution
 * history, never sends alerts and never retries unsafe methods by default.
 */
export async function testJobHandler({ env }: Context, request: Request): Promise<Response> {
  const payload = await readJsonObject(request);
  let existing: JobRow | null = null;
  if (payload.id !== undefined) {
    const id = Number(payload.id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new ValidationError("ID job không hợp lệ.");
    }
    existing = await getJobById(env.DB, id);
    if (!existing) {
      throw new ApiError(404, "Không tìm thấy job.", "job_not_found");
    }
  }

  const existingRequest = existing ? await readStoredRequest(env, existing) : undefined;
  const input = await validateJobInput(payload, {
    existing: existing ?? undefined,
    existingRequest,
    resolveUrl: resolvePublicHost,
  });

  // Reuse the same lease as scheduler/Run Now so a test cannot overlap a
  // scheduled execution of the same job. No config or history is written.
  let leaseToken: string | null = null;
  if (existing) {
    const token = crypto.randomUUID();
    const claimed = await claimManualJob(env.DB, existing.id, Date.now(), token);
    if (!claimed) {
      throw new ApiError(409, "Job đang được chạy. Vui lòng thử lại sau.", "job_locked", {
        "retry-after": "5",
      });
    }
    leaseToken = token;
  }

  const startedAt = Date.now();
  let ping: PingResult;
  try {
    ping = await pingUrl(
      {
        url: input.url,
        method: input.method,
        headers: requestHeaders({
          headers: input.headers,
          body: input.body,
          basicAuth: input.basicAuth,
        }),
        body: input.body,
        timeoutMs: input.timeoutMs,
        retryCount: input.retryCount,
        successOnRedirect: input.successOnRedirect,
        retryUnsafeMethods: input.retryUnsafeMethods,
        successStatusCodes: input.successStatusCodes,
        forceInspect: true,
        responseBodyLimit: 16_384,
      },
      { resolveUrl: resolvePublicHost },
    );
  } finally {
    if (existing && leaseToken) {
      await releaseJobLease(env.DB, existing.id, leaseToken, Date.now());
    }
  }

  return jsonResponse({
    ok: true,
    test: {
      success: ping.success,
      http_status: ping.statusCode,
      response_ms: ping.responseMs,
      error: ping.error,
      error_kind: ping.errorKind,
      attempts: ping.attempts,
      method: input.method,
      url: input.url,
      response_headers: ping.responseHeaders,
      response_body: ping.responseBody,
      body_truncated: ping.bodyTruncated,
      started_at: startedAt,
      finished_at: Date.now(),
    },
  });
}

export async function listRunsHandler({ env }: Context, request: Request, id: number): Promise<Response> {
  const job = await getJobById(env.DB, id);
  if (!job) {
    throw new ApiError(404, "Không tìm thấy job.", "job_not_found");
  }
  const rawLimit = new URL(request.url).searchParams.get("limit") ?? "30";
  const limit = Number(rawLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_RUNS_LIMIT) {
    throw new ValidationError(`limit phải nằm trong khoảng 1–${MAX_RUNS_LIMIT}.`);
  }
  const runs = await listRuns(env.DB, id, limit);
  return jsonResponse({ ok: true, runs: runs.map(toRunDto) });
}
