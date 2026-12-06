import { TELEGRAM_MAX_LENGTH, TELEGRAM_TIMEOUT_MS } from "../config";
import type { Env } from "../types";
import { clip } from "./format";

export interface TelegramSendResult {
  sent: boolean;
  skipped: boolean;
  error?: string;
}

interface TelegramApiResponse {
  ok?: boolean;
  description?: string;
  parameters?: { retry_after?: number };
}

export function isTelegramConfigured(env: Env): boolean {
  return Boolean(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID);
}

export async function sendTelegramMessage(
  env: Env,
  text: string,
  fetchImpl: typeof fetch = fetch,
): Promise<TelegramSendResult> {
  if (!isTelegramConfigured(env)) {
    return { sent: false, skipped: true, error: "Telegram chưa được cấu hình." };
  }

  const body = JSON.stringify({
    chat_id: env.TELEGRAM_CHAT_ID,
    text: clip(text, TELEGRAM_MAX_LENGTH),
    parse_mode: "HTML",
    disable_web_page_preview: true,
  });

  try {
    const response = await fetchImpl(
      `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        signal: AbortSignal.timeout(TELEGRAM_TIMEOUT_MS),
      },
    );

    let payload: TelegramApiResponse = {};
    try {
      payload = (await response.json()) as TelegramApiResponse;
    } catch {
      // A non-JSON response is still a failure; never echo the request URL.
    }

    if (response.ok && payload.ok) {
      return { sent: true, skipped: false };
    }

    const description = payload.description?.replace(/[\r\n]+/g, " ").slice(0, 200);
    console.warn(JSON.stringify({
      event: "telegram_send_failed",
      status: response.status,
      description: description ?? "unknown",
      retry_after: payload.parameters?.retry_after ?? null,
    }));
    return { sent: false, skipped: false, error: description ?? `Telegram HTTP ${response.status}` };
  } catch (error) {
    console.warn(JSON.stringify({
      event: "telegram_send_error",
      error: error instanceof Error ? error.name : "unknown",
    }));
    return { sent: false, skipped: false, error: "Không kết nối được Telegram." };
  }
}
