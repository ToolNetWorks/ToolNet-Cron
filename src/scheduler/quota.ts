import { FREE_PLAN_LIMITS, QUOTA_ALERT_LEVELS } from "../config";
import { getSetting, setSetting } from "../db/settings";
import type { Env } from "../types";
import { isTelegramConfigured, sendTelegramMessage } from "../telegram/client";

interface MetricRow {
  worker_requests: number | null;
  cpu_ms: number | null;
  subrequests: number | null;
  d1_rows_read: number | null;
  d1_rows_written: number | null;
  d1_storage_bytes: number | null;
  period_end: number;
}

function dayKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function percentage(used: number | null, limit: number): number | null {
  if (used === null) return null;
  return Math.round((used / limit) * 1_000) / 10;
}

/** Alerts only from actual Cloudflare metrics; never invents quota data. */
export async function maybeQuotaAlerts(env: Env, now: number): Promise<number> {
  if (!isTelegramConfigured(env)) return 0;
  const row = await env.DB.prepare(
    `SELECT worker_requests, cpu_ms, subrequests, d1_rows_read, d1_rows_written,
            d1_storage_bytes, period_end
     FROM resource_metrics ORDER BY period_end DESC LIMIT 1`,
  ).first<MetricRow>();
  if (!row) return 0;

  const metrics = [
    { key: "worker_requests", label: "Worker Requests", used: row.worker_requests, limit: FREE_PLAN_LIMITS.worker_requests_day },
    { key: "cpu_ms", label: "CPU Time", used: row.cpu_ms, limit: FREE_PLAN_LIMITS.cpu_ms_day },
    { key: "subrequests", label: "Subrequests", used: row.subrequests, limit: FREE_PLAN_LIMITS.subrequests_day },
    { key: "d1_rows_read", label: "D1 Rows Read", used: row.d1_rows_read, limit: FREE_PLAN_LIMITS.d1_rows_read_day },
    { key: "d1_rows_written", label: "D1 Rows Written", used: row.d1_rows_written, limit: FREE_PLAN_LIMITS.d1_rows_written_day },
    { key: "d1_storage_bytes", label: "D1 Storage", used: row.d1_storage_bytes, limit: FREE_PLAN_LIMITS.d1_storage_bytes },
  ];

  const day = dayKey(now);
  let sent = 0;
  for (const metric of metrics) {
    const pct = percentage(metric.used, metric.limit);
    if (pct === null) continue;
    for (const level of QUOTA_ALERT_LEVELS) {
      if (pct < level) continue;
      const settingKey = `quota_alert:${day}:${metric.key}:${level}`;
      if (await getSetting(env.DB, settingKey)) continue;
      const text = [
        `⚠️ <b>CLOUDFLARE QUOTA ${level}%</b>`,
        "",
        `<b>${metric.label}:</b> ${pct}%`,
        `<b>Đã dùng:</b> ${metric.used} / ${metric.limit}`,
        `<b>Kỳ dữ liệu:</b> ${new Date(row.period_end).toISOString()}`,
        "",
        "Đây là số liệu thực tế từ Cloudflare Analytics collector.",
      ].join("\n");
      const result = await sendTelegramMessage(env, text);
      if (result.sent) {
        sent += 1;
        await setSetting(env.DB, settingKey, String(now));
        continue;
      }
      await env.DB.prepare(
        `INSERT INTO telegram_outbox (job_id, kind, text, attempts, next_attempt_at, last_error, created_at, sent_at)
         VALUES (NULL, ?, ?, 1, ?, ?, ?, NULL)`,
      ).bind(`quota-${level}`, text, now + 5 * 60_000, result.error ?? "send failed", now).run();
      await setSetting(env.DB, settingKey, String(now));
    }
  }
  return sent;
}
