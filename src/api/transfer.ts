import { MAX_JOBS } from "../config";
import {
  decryptRequest,
  encryptRequest,
  isSensitiveHeader,
  readStoredRequest,
} from "../auth/requestSecrets";
import { createJob, getJobById, listJobs, updateJob } from "../db/jobs";
import { resolvePublicHost } from "../http/dns";
import { validateJobInput, ValidationError } from "../http/validation";
import type { Env, JobInput, JobRow, ScheduleConfig } from "../types";
import { readJsonObject } from "./body";
import { ApiError, jsonResponse } from "./errors";

const MAX_IMPORT_JOBS = 20;

interface ExportJob {
  name: string;
  url: string;
  method: string;
  interval_minutes: number;
  timeout_ms: number;
  retry_count: number;
  enabled: boolean;
  body_format: string;
  timezone: string;
  success_on_redirect: boolean;
  retry_unsafe_methods: boolean;
  notifications_enabled: boolean;
  schedule_mode: string;
  schedule_config: ScheduleConfig;
  schedule_start_at: number | null;
  schedule_end_at: number | null;
  jitter_seconds: number;
  success_status_codes: string;
  capture_response_headers: boolean;
  capture_response_body: boolean;
  response_body_limit: number;
  notify_offline: boolean;
  notify_recovery: boolean;
  notify_auth: boolean;
  notify_timeout: boolean;
  notify_slow: boolean;
  notify_lifecycle: boolean;
  notify_missed: boolean;
  failure_threshold: number;
  repeat_alert_minutes: number;
  slow_threshold_ms: number;
  headers?: Record<string, string | null>;
  body?: string | null;
  body_saved?: boolean;
  basic_auth?: { username: string; password: null } | null;
  request_encrypted?: string;
}

function hex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function checksum(jobs: ExportJob[]): Promise<string> {
  if (!Array.isArray(jobs)) throw new ValidationError("Danh sách job không hợp lệ.");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(jobs)));
  return hex(new Uint8Array(digest));
}

function baseExport(row: JobRow): ExportJob {
  let scheduleConfig: ScheduleConfig = {};
  try {
    const parsed = JSON.parse(row.schedule_config ?? "{}") as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      scheduleConfig = parsed as ScheduleConfig;
    }
  } catch {
    scheduleConfig = {};
  }
  return {
    name: row.name,
    url: row.url,
    method: row.method,
    interval_minutes: row.interval_minutes,
    timeout_ms: row.timeout_ms,
    retry_count: row.retry_count,
    enabled: row.enabled === 1,
    body_format: row.body_format ?? "raw",
    timezone: row.timezone ?? "Asia/Ho_Chi_Minh",
    success_on_redirect: row.success_on_redirect !== 0,
    retry_unsafe_methods: row.retry_unsafe_methods === 1,
    notifications_enabled: row.notifications_enabled !== 0,
    schedule_mode: row.schedule_mode ?? "interval",
    schedule_config: scheduleConfig,
    schedule_start_at: row.schedule_start_at ?? null,
    schedule_end_at: row.schedule_end_at ?? null,
    jitter_seconds: row.jitter_seconds ?? 0,
    success_status_codes: row.success_status_codes ?? "",
    capture_response_headers: row.capture_response_headers === 1,
    capture_response_body: row.capture_response_body === 1,
    response_body_limit: row.response_body_limit ?? 0,
    notify_offline: row.notify_offline !== 0,
    notify_recovery: row.notify_recovery !== 0,
    notify_auth: row.notify_auth !== 0,
    notify_timeout: row.notify_timeout !== 0,
    notify_slow: row.notify_slow === 1,
    notify_lifecycle: row.notify_lifecycle !== 0,
    notify_missed: row.notify_missed !== 0,
    failure_threshold: row.failure_threshold ?? 3,
    repeat_alert_minutes: row.repeat_alert_minutes ?? 0,
    slow_threshold_ms: row.slow_threshold_ms ?? 5_000,
  };
}

async function exportRow(env: Env, row: JobRow, encrypted: boolean): Promise<ExportJob> {
  const base = baseExport(row);
  if (encrypted) {
    return {
      ...base,
      request_encrypted: row.request_encrypted ?? undefined,
      body_saved: row.request_encrypted ? true : Boolean(row.body),
    };
  }
  const request = await readStoredRequest(env, row);
  const headers: Record<string, string | null> = {};
  for (const [name, value] of Object.entries(request.headers)) {
    headers[name] = isSensitiveHeader(name) ? null : value;
  }
  return {
    ...base,
    headers,
    body: null,
    body_saved: request.body !== null,
    basic_auth: request.basicAuth ? { username: request.basicAuth.username, password: null } : null,
  };
}

export async function exportJobsHandler({ env }: { env: Env }, request: Request): Promise<Response> {
  const mode = new URL(request.url).searchParams.get("mode") === "encrypted" ? "encrypted" : "safe";
  const rows = await listJobs(env.DB);
  const jobs = await Promise.all(rows.map((row) => exportRow(env, row, mode === "encrypted")));
  return jsonResponse({
    ok: true,
    version: "1.2.1",
    mode,
    secrets_included: mode === "encrypted",
    exported_at: Date.now(),
    jobs,
    checksum: await checksum(jobs),
    note: mode === "encrypted"
      ? "Chỉ chứa ciphertext AES-256-GCM; cần đúng JOB_ENCRYPTION_KEY để phục hồi."
      : "Token, password và body không được xuất plaintext. Job import sẽ thiếu các secret này.",
  });
}

function findDuplicate(rows: JobRow[], job: ExportJob): JobRow | null {
  return rows.find((row) =>
    row.url === job.url && row.method.toUpperCase() === String(job.method).toUpperCase(),
  ) ?? null;
}

async function buildInput(
  env: Env,
  job: ExportJob,
  existing: JobRow | null,
): Promise<{ input: JobInput; warnings: string[] }> {
  const warnings: string[] = [];
  const payload: Record<string, unknown> = {
    ...job,
    headers: job.headers ?? {},
    body_format: job.body_format,
    schedule_config: job.schedule_config,
  };
  if (job.body !== undefined) payload.body = job.body;
  if (job.request_encrypted) {
    const request = await decryptRequest(env, job.request_encrypted);
    payload.headers = request.headers;
    payload.body = request.body;
    payload.basic_auth = request.basicAuth;
  } else if (job.body_saved && job.body === undefined) {
    if (existing) {
      delete payload.body;
      warnings.push("Body đã lưu không có trong file; giữ body hiện có.");
    } else {
      warnings.push("Body đã lưu không có trong file và sẽ không được phục hồi.");
    }
  }
  if (!job.request_encrypted && existing) {
    const existingRequest = await readStoredRequest(env, existing);
    const headers = { ...(job.headers ?? {}) };
    for (const name of Object.keys(existingRequest.headers)) {
      if (!isSensitiveHeader(name)) continue;
      if (Object.keys(headers).some((key) => key.toLowerCase() === name.toLowerCase())) continue;
      headers[name] = null;
    }
    payload.headers = headers;
    if (job.basic_auth === undefined && existingRequest.basicAuth) {
      delete payload.basic_auth;
    }
  }
  if (!job.request_encrypted && !existing) {
    const headers = Object.fromEntries(
      Object.entries(job.headers ?? {}).filter(([, value]) => value !== null),
    );
    if (Object.keys(headers).length !== Object.keys(job.headers ?? {}).length) {
      warnings.push("Header nhạy cảm không có trong file export và đã bị bỏ qua.");
    }
    payload.headers = headers;
    if (job.basic_auth && job.basic_auth.password === null) {
      delete payload.basic_auth;
      warnings.push("Basic Auth password không có trong file export và đã bị bỏ qua.");
    }
  }
  if (job.body === undefined && existing) {
    delete payload.body;
  }
  if (!job.request_encrypted && Object.values(job.headers ?? {}).some((value) => value === null)) {
    warnings.push("Một số header nhạy cảm không có trong file export.");
  }
  const input = await validateJobInput(payload, {
    existing: existing ?? undefined,
    existingRequest: existing ? await readStoredRequest(env, existing) : undefined,
    resolveUrl: undefined,
  });
  return { input, warnings };
}

async function previewImport(env: Env, jobs: ExportJob[]) {
  if (!Array.isArray(jobs) || jobs.length === 0) {
    throw new ValidationError("Danh sách job import rỗng.");
  }
  if (jobs.length > MAX_IMPORT_JOBS) {
    throw new ValidationError(`Tối đa ${MAX_IMPORT_JOBS} job mỗi lần import.`);
  }
  const rows = await listJobs(env.DB);
  const seen = new Set<string>();
  const items = [];
  for (let index = 0; index < jobs.length; index += 1) {
    const job = jobs[index];
    if (!job || typeof job !== "object") {
      items.push({ index, valid: false, errors: ["Job không phải object."], warnings: [], duplicate: false });
      continue;
    }
    const duplicate = findDuplicate(rows, job);
    const key = `${job.method} ${job.url}`.toLowerCase();
    const duplicateInFile = seen.has(key);
    seen.add(key);
    try {
      const built = await buildInput(env, job, duplicate);
      items.push({
        index,
        name: built.input.name,
        url: built.input.url,
        valid: true,
        errors: [],
        warnings: built.warnings,
        duplicate: Boolean(duplicate) || duplicateInFile,
        duplicate_job_id: duplicate?.id ?? null,
        duplicate_in_file: duplicateInFile,
      });
    } catch (error) {
      items.push({
        index,
        name: job.name ?? null,
        url: job.url ?? null,
        valid: false,
        errors: [error instanceof Error ? error.message : "Job không hợp lệ."],
        warnings: [],
        duplicate: Boolean(duplicate) || duplicateInFile,
        duplicate_job_id: duplicate?.id ?? null,
        duplicate_in_file: duplicateInFile,
      });
    }
  }
  return items;
}

export async function importPreviewHandler({ env }: { env: Env }, request: Request): Promise<Response> {
  const payload = await readJsonObject(request);
  const jobs = payload.jobs as ExportJob[];
  const checksumValue = typeof payload.checksum === "string" ? payload.checksum : null;
  if (checksumValue && checksumValue !== await checksum(jobs)) {
    throw new ValidationError("Checksum backup không khớp. File có thể đã bị sửa.");
  }
  const items = await previewImport(env, jobs);
  return jsonResponse({
    ok: true,
    checksum_valid: checksumValue ? true : null,
    valid: items.filter((item) => item.valid).length,
    invalid: items.filter((item) => !item.valid).length,
    duplicates: items.filter((item) => item.duplicate).length,
    items,
  });
}

export async function importJobsHandler({ env }: { env: Env }, request: Request): Promise<Response> {
  const payload = await readJsonObject(request);
  const jobs = payload.jobs as ExportJob[];
  const checksumValue = typeof payload.checksum === "string" ? payload.checksum : null;
  if (checksumValue && checksumValue !== await checksum(jobs)) {
    throw new ValidationError("Checksum backup không khớp. File có thể đã bị sửa.");
  }
  const mode = payload.on_duplicate === "update" ? "update" : "skip";
  const items = await previewImport(env, jobs);
  if (items.some((item) => !item.valid)) {
    throw new ValidationError("Có job không hợp lệ. Hãy xem preview trước khi import.");
  }
  const count = await env.DB.prepare("SELECT COUNT(*) AS total FROM jobs").first<{ total: number }>();
  const existingCount = count?.total ?? 0;
  let created = 0;
  let updated = 0;
  let skipped = 0;
  const rows = await listJobs(env.DB);
  const importedKeys = new Set<string>();
  for (const item of items) {
    const job = jobs[item.index];
    if (!job) continue;
    const key = `${job.method} ${job.url}`.toLowerCase();
    if (importedKeys.has(key)) {
      skipped += 1;
      continue;
    }
    importedKeys.add(key);
    const duplicate = findDuplicate(rows, job);
    if (duplicate && mode === "skip") {
      skipped += 1;
      continue;
    }
    if (!duplicate && existingCount + created >= MAX_JOBS) {
      throw new ApiError(409, `Đã đạt giới hạn ${MAX_JOBS} job.`, "job_limit_reached");
    }
    const built = await buildInput(env, job, duplicate);
    const encrypted = await encryptRequest(env, {
      headers: built.input.headers,
      body: built.input.body,
      basicAuth: built.input.basicAuth,
    });
    if (duplicate) {
      await updateJob(env.DB, duplicate, built.input, Date.now(), encrypted);
      updated += 1;
    } else {
      await createJob(env.DB, built.input, Date.now(), encrypted);
      created += 1;
    }
  }
  return jsonResponse({ ok: true, created, updated, skipped });
}

export async function backupRestoreHandler({ env }: { env: Env }, request: Request): Promise<Response> {
  return importJobsHandler({ env }, request);
}

export async function backupExportHandler({ env }: { env: Env }): Promise<Response> {
  return exportJobsHandler({ env }, new Request("https://local/backup?mode=encrypted"));
}
