import { MAX_JOBS, MAX_RUNS_LIMIT } from "../config";
import {
  claimManualJob,
  countJobs,
  createJob,
  deleteJob,
  getJobById,
  listJobs,
  persistOutcomes,
  updateJob,
} from "../db/jobs";
import { toJobDetailDto, toJobSummaryDto, toRunDto } from "../db/mappers";
import { listRuns } from "../db/runs";
import { resolvePublicHost } from "../http/dns";
import { validateJobInput, ValidationError } from "../http/validation";
import { executeJob } from "../scheduler/execution";
import { notifyLifecycle, notifyOutcome } from "../telegram/notify";
import type { Env } from "../types";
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
  return jsonResponse({ ok: true, job: toJobDetailDto(job) });
}

export async function createJobHandler({ env }: Context, request: Request): Promise<Response> {
  const payload = await readJsonObject(request);
  const count = await countJobs(env.DB);
  if (count >= MAX_JOBS) {
    throw new ApiError(409, `Đã đạt giới hạn ${MAX_JOBS} job.`, "job_limit_reached");
  }

  const input = await validateJobInput(payload, { resolveUrl: resolvePublicHost });
  const job = await createJob(env.DB, input, Date.now());
  return jsonResponse({ ok: true, job: toJobDetailDto(job) }, 201);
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
  const rawUrl = payload.url;
  const urlChanged = typeof rawUrl === "string" && rawUrl.trim() !== existing.url;
  const input = await validateJobInput(payload, {
    existing,
    resolveUrl: urlChanged ? resolvePublicHost : undefined,
  });
  const updated = await updateJob(env.DB, existing, input, Date.now());

  if (existing.enabled === 1 && updated.enabled === 0) {
    ctx.waitUntil(notifyLifecycle(env, updated, "disabled"));
  } else if (existing.enabled === 0 && updated.enabled === 1) {
    ctx.waitUntil(notifyLifecycle(env, updated, "enabled"));
  }

  return jsonResponse({ ok: true, job: toJobDetailDto(updated) });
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
      attempts: outcome.ping.attempts,
      trigger: "manual",
      started_at: outcome.startedAt,
      finished_at: outcome.finishedAt,
    },
    job: fresh ? toJobSummaryDto(fresh) : null,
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
