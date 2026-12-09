import type { AlertKind, JobRow, PingResult } from "../types";

export type LifecycleEvent = "enabled" | "disabled" | "deleted" | "expired";

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function clip(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, Math.max(0, max - 3))}...` : value;
}

export function formatVietnamTime(
  epochMs: number,
  timezone: string = "Asia/Ho_Chi_Minh",
): string {
  try {
    return new Intl.DateTimeFormat("vi-VN", {
      timeZone: timezone,
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).format(new Date(epochMs));
  } catch {
    return new Date(epochMs).toISOString();
  }
}

export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1_000));
  if (seconds < 60) {
    return `${seconds} giây`;
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes} phút ${seconds % 60} giây`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours} giờ ${minutes % 60} phút`;
  }
  const days = Math.floor(hours / 24);
  return `${days} ngày ${hours % 24} giờ`;
}

export function formatResponseTime(ms: number | null): string {
  if (ms === null) {
    return "—";
  }
  return ms >= 1_000 ? `${(ms / 1_000).toFixed(2)}s` : `${ms}ms`;
}

function jobHeader(job: JobRow): string {
  return [
    `<b>${escapeHtml(clip(job.name, 80))}</b>`,
    `<code>${escapeHtml(job.method)} ${escapeHtml(clip(job.url, 240))}</code>`,
  ].join("\n");
}

export function offlineMessage(
  job: JobRow,
  ping: PingResult,
  timezone: string,
): string {
  const reason = ping.statusCode !== null
    ? `HTTP ${ping.statusCode}`
    : clip(ping.error ?? "Không có phản hồi", 240);
  return [
    "🔴 <b>API OFFLINE</b>",
    "",
    jobHeader(job),
    "",
    `<b>Lỗi:</b> ${escapeHtml(reason)}`,
    `<b>Phân loại:</b> ${escapeHtml(ping.errorKind ?? "unknown")}`,
    `<b>Thời gian phản hồi:</b> ${formatResponseTime(ping.responseMs)}`,
    `<b>Thời điểm:</b> ${formatVietnamTime(Date.now(), timezone)}`,
  ].join("\n");
}

export function authErrorMessage(job: JobRow, ping: PingResult, timezone: string): string {
  return [
    "🔐 <b>LỖI XÁC THỰC API</b>",
    "",
    jobHeader(job),
    "",
    `<b>HTTP:</b> ${ping.statusCode ?? "—"}`,
    "<b>Gợi ý:</b> kiểm tra Basic Auth, Authorization, X-Admin-Token hoặc X-API-Key.",
    `<b>Thời điểm:</b> ${formatVietnamTime(Date.now(), timezone)}`,
  ].join("\n");
}

export function timeoutMessage(job: JobRow, ping: PingResult, timezone: string): string {
  return [
    "⏱️ <b>REQUEST TIMEOUT</b>",
    "",
    jobHeader(job),
    "",
    `<b>Thời gian chờ:</b> ${formatResponseTime(ping.responseMs)}`,
    `<b>Timeout cấu hình:</b> ${job.timeout_ms}ms`,
    `<b>Thời điểm:</b> ${formatVietnamTime(Date.now(), timezone)}`,
  ].join("\n");
}

export function slowMessage(job: JobRow, ping: PingResult, timezone: string): string {
  return [
    "🐢 <b>PHẢN HỒI CHẬM</b>",
    "",
    jobHeader(job),
    "",
    `<b>HTTP:</b> ${ping.statusCode ?? "—"}`,
    `<b>Thời gian phản hồi:</b> ${formatResponseTime(ping.responseMs)}`,
    `<b>Ngưỡng:</b> ${job.slow_threshold_ms ?? 5_000}ms`,
    `<b>Thời điểm:</b> ${formatVietnamTime(Date.now(), timezone)}`,
  ].join("\n");
}

export function repeatMessage(
  job: JobRow,
  ping: PingResult,
  downDurationMs: number | null,
  timezone: string,
): string {
  return [
    "🔁 <b>SỰ CỐ CHƯA KHẮC PHỤC</b>",
    "",
    jobHeader(job),
    "",
    `<b>Lỗi:</b> ${escapeHtml(ping.error ?? (ping.statusCode ? `HTTP ${ping.statusCode}` : "Không có phản hồi"))}`,
    `<b>Đã gián đoạn:</b> ${formatDuration(downDurationMs ?? 0)}`,
    `<b>Thời điểm:</b> ${formatVietnamTime(Date.now(), timezone)}`,
  ].join("\n");
}

export function expiredMessage(job: JobRow, timezone: string): string {
  return [
    "⌛ <b>JOB ĐÃ HẾT HẠN</b>",
    "",
    jobHeader(job),
    "",
    `<b>Hết hạn:</b> ${formatVietnamTime(job.schedule_end_at ?? Date.now(), timezone)}`,
    "<b>Trạng thái:</b> đã tự động tắt",
  ].join("\n");
}

export function alertMessage(
  kind: AlertKind,
  job: JobRow,
  ping: PingResult,
  downDurationMs: number | null,
  timezone: string,
): string {
  switch (kind) {
    case "auth":
      return authErrorMessage(job, ping, timezone);
    case "timeout":
      return timeoutMessage(job, ping, timezone);
    case "slow":
      return slowMessage(job, ping, timezone);
    case "repeat":
      return repeatMessage(job, ping, downDurationMs, timezone);
    case "expired":
      return expiredMessage(job, timezone);
    case "recovery":
      return recoveryMessage(job, ping, downDurationMs, timezone);
    case "offline":
    default:
      return offlineMessage(job, ping, timezone);
  }
}

export function recoveryMessage(
  job: JobRow,
  ping: PingResult,
  downDurationMs: number | null,
  timezone: string,
): string {
  return [
    "🟢 <b>API ĐÃ PHỤC HỒI</b>",
    "",
    jobHeader(job),
    "",
    `<b>HTTP:</b> ${ping.statusCode ?? "—"}`,
    `<b>Thời gian phản hồi:</b> ${formatResponseTime(ping.responseMs)}`,
    `<b>Gián đoạn:</b> ${formatDuration(downDurationMs ?? 0)}`,
    `<b>Thời điểm:</b> ${formatVietnamTime(Date.now(), timezone)}`,
  ].join("\n");
}

export function lifecycleMessage(
  job: JobRow,
  event: LifecycleEvent,
  timezone: string,
): string {
  const meta: Record<LifecycleEvent, { icon: string; title: string }> = {
    enabled: { icon: "▶️", title: "JOB ĐÃ BẬT" },
    disabled: { icon: "⏸️", title: "JOB ĐÃ TẮT" },
    deleted: { icon: "🗑️", title: "JOB ĐÃ XÓA" },
    expired: { icon: "⌛", title: "JOB ĐÃ HẾT HẠN" },
  };
  const selected = meta[event];
  return [
    `${selected.icon} <b>${selected.title}</b>`,
    "",
    jobHeader(job),
    "",
    `<b>Chu kỳ:</b> ${job.interval_minutes} phút`,
    `<b>Thời điểm:</b> ${formatVietnamTime(Date.now(), timezone)}`,
  ].join("\n");
}

export function missedScheduleMessage(
  job: JobRow,
  dueAt: number,
  now: number,
  timezone: string,
): string {
  return [
    "⏰ <b>BỎ LỠ LỊCH CHẠY</b>",
    "",
    jobHeader(job),
    "",
    `<b>Lịch dự kiến:</b> ${formatVietnamTime(dueAt, timezone)}`,
    `<b>Trễ:</b> ${formatDuration(now - dueAt)}`,
    "<b>Scheduler:</b> vẫn hoạt động",
    "",
    "Job đang được chạy bù ngay bây giờ.",
  ].join("\n");
}

export function testMessage(timezone: string, version: string): string {
  return [
    "✅ <b>ToolNet Cron — Telegram test</b>",
    "",
    "Kênh cảnh báo đã được kết nối thành công.",
    `<b>Phiên bản:</b> ${escapeHtml(version)}`,
    `<b>Thời điểm:</b> ${formatVietnamTime(Date.now(), timezone)}`,
  ].join("\n");
}
