import { MAX_RUNS_LIMIT } from "../config";
import type { Env } from "../types";
import { jsonResponse } from "./errors";
import { ValidationError } from "../http/validation";

interface HistoryRow {
  id: number;
  job_id: number;
  job_name: string;
  status: string;
  http_status: number | null;
  response_ms: number | null;
  error: string | null;
  error_kind: string | null;
  created_at: number;
  finished_at: number | null;
  trigger: string;
  attempts: number;
}

export async function historyHandler(env: Env, request: Request): Promise<Response> {
  const url = new URL(request.url);
  const limitRaw = Number(url.searchParams.get("limit") ?? "50");
  if (!Number.isInteger(limitRaw) || limitRaw < 1 || limitRaw > MAX_RUNS_LIMIT) {
    throw new ValidationError(`limit phải nằm trong khoảng 1–${MAX_RUNS_LIMIT}.`);
  }
  const offsetRaw = Number(url.searchParams.get("offset") ?? "0");
  if (!Number.isInteger(offsetRaw) || offsetRaw < 0) {
    throw new ValidationError("offset không hợp lệ.");
  }
  const jobIdRaw = url.searchParams.get("job_id");
  const jobId = jobIdRaw ? Number(jobIdRaw) : null;
  if (jobId !== null && (!Number.isSafeInteger(jobId) || jobId <= 0)) {
    throw new ValidationError("job_id không hợp lệ.");
  }
  const status = url.searchParams.get("status") ?? "all";
  if (!["all", "success", "failure"].includes(status)) {
    throw new ValidationError("status không hợp lệ.");
  }
  const query = (url.searchParams.get("q") ?? "").trim().toLowerCase();
  const fromRaw = url.searchParams.get("from");
  const toRaw = url.searchParams.get("to");
  const from = fromRaw ? Date.parse(fromRaw) : null;
  const to = toRaw ? Date.parse(toRaw) : null;
  if ((from !== null && !Number.isFinite(from)) || (to !== null && !Number.isFinite(to))) {
    throw new ValidationError("Khoảng thời gian không hợp lệ.");
  }

  const clauses: string[] = ["1 = 1"];
  const binds: unknown[] = [];
  if (jobId !== null) {
    clauses.push("l.job_id = ?");
    binds.push(jobId);
  }
  if (status !== "all") {
    clauses.push("l.status = ?");
    binds.push(status);
  }
  if (from !== null) {
    clauses.push("l.created_at >= ?");
    binds.push(from);
  }
  if (to !== null) {
    clauses.push("l.created_at <= ?");
    binds.push(to);
  }
  if (query) {
    clauses.push("lower(j.name) LIKE ?");
    binds.push(`%${query}%`);
  }
  const where = clauses.join(" AND ");

  const [rows, count] = await Promise.all([
    env.DB.prepare(
      `SELECT l.id, l.job_id, j.name AS job_name, l.status, l.http_status,
              l.response_ms, l.error, l.error_kind, l.created_at, l.finished_at,
              l.trigger, l.attempts
       FROM execution_logs l JOIN jobs j ON j.id = l.job_id
       WHERE ${where}
       ORDER BY l.created_at DESC, l.id DESC LIMIT ? OFFSET ?`,
    ).bind(...binds, limitRaw, offsetRaw).all<HistoryRow>(),
    env.DB.prepare(
      `SELECT COUNT(*) AS total FROM execution_logs l JOIN jobs j ON j.id = l.job_id WHERE ${where}`,
    ).bind(...binds).first<{ total: number }>(),
  ]);

  return jsonResponse({
    ok: true,
    total: count?.total ?? 0,
    limit: limitRaw,
    offset: offsetRaw,
    runs: (rows.results ?? []).map((row) => ({
      id: row.id,
      job_id: row.job_id,
      job_name: row.job_name,
      status: row.status,
      success: row.status === "success",
      http_status: row.http_status,
      response_ms: row.response_ms,
      error: row.error,
      error_kind: row.error_kind ?? "none",
      started_at: row.created_at,
      finished_at: row.finished_at,
      trigger: row.trigger,
      attempts: row.attempts,
    })),
  });
}
