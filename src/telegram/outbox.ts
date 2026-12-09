import {
  TELEGRAM_OUTBOX_BATCH,
  TELEGRAM_OUTBOX_MAX_ATTEMPTS,
} from "../config";
import type { Env } from "../types";
import { isTelegramConfigured, sendTelegramMessage } from "./client";

interface OutboxRow {
  id: number;
  attempts: number;
  text: string;
}

/** Retries failed Telegram messages with bounded exponential backoff. */
export async function processTelegramOutbox(env: Env, now: number): Promise<number> {
  if (!isTelegramConfigured(env)) return 0;
  const rows = await env.DB.prepare(
    `SELECT id, attempts, text FROM telegram_outbox
     WHERE sent_at IS NULL AND next_attempt_at <= ? AND attempts < ?
     ORDER BY next_attempt_at ASC, id ASC LIMIT ?`,
  ).bind(now, TELEGRAM_OUTBOX_MAX_ATTEMPTS, TELEGRAM_OUTBOX_BATCH)
    .all<OutboxRow>();

  let sent = 0;
  for (const row of rows.results ?? []) {
    const result = await sendTelegramMessage(env, row.text);
    if (result.sent) {
      sent += 1;
      await env.DB.prepare(
        "UPDATE telegram_outbox SET sent_at = ?, attempts = attempts + 1, last_error = NULL WHERE id = ?",
      ).bind(now, row.id).run();
      continue;
    }
    const attempts = row.attempts + 1;
    const backoff = Math.min(60, 5 * 2 ** attempts) * 60_000;
    await env.DB.prepare(
      "UPDATE telegram_outbox SET attempts = ?, next_attempt_at = ?, last_error = ? WHERE id = ?",
    ).bind(attempts, now + backoff, result.error ?? "send failed", row.id).run();
  }
  return sent;
}
