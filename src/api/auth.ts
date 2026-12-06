import { SESSION_TTL_MS } from "../config";
import {
  checkLoginRateLimit,
  clearLoginFailures,
  recordLoginFailure,
} from "../auth/rateLimit";
import {
  buildLogoutCookie,
  buildSessionCookie,
  constantTimeEqual,
  createSessionToken,
  hashIdentifier,
  hasValidSession,
} from "../auth/session";
import { isTelegramConfigured } from "../telegram/client";
import { notifyTest } from "../telegram/notify";
import type { Env } from "../types";
import { readJsonObject } from "./body";
import { ApiError, jsonResponse } from "./errors";

function secureCookie(request: Request): boolean {
  return new URL(request.url).protocol === "https:";
}

function clientKey(request: Request): string {
  const ip = request.headers.get("cf-connecting-ip")?.trim() || "unknown";
  return `login:${ip}`;
}

export async function loginHandler(request: Request, env: Env): Promise<Response> {
  if (!env.ADMIN_TOKEN) {
    throw new ApiError(500, "Worker chưa được cấu hình ADMIN_TOKEN.", "not_configured");
  }
  const body = await readJsonObject(request);
  const rawToken = body.token;
  if (typeof rawToken !== "string" || rawToken.length === 0 || rawToken.length > 512) {
    throw new ApiError(400, "Mã quản trị không hợp lệ.");
  }
  const token = rawToken.trim();
  const now = Date.now();
  const key = await hashIdentifier(clientKey(request));

  const rate = await checkLoginRateLimit(env.DB, key, now);
  if (rate.blocked) {
    throw new ApiError(
      429,
      "Quá nhiều lần đăng nhập sai. Vui lòng thử lại sau.",
      "rate_limited",
      { "retry-after": String(rate.retryAfterSeconds) },
    );
  }

  const valid = await constantTimeEqual(token, env.ADMIN_TOKEN);
  if (!valid) {
    const failure = await recordLoginFailure(env.DB, key, now);
    if (failure.blocked) {
      throw new ApiError(
        429,
        "Quá nhiều lần đăng nhập sai. Vui lòng thử lại sau.",
        "rate_limited",
        { "retry-after": String(failure.retryAfterSeconds) },
      );
    }
    throw new ApiError(401, "Mã quản trị không đúng.", "invalid_credentials");
  }

  await clearLoginFailures(env.DB, key);
  const session = await createSessionToken(env.ADMIN_TOKEN, now, SESSION_TTL_MS);
  return jsonResponse(
    { ok: true },
    200,
    {
      "set-cookie": buildSessionCookie(
        session,
        secureCookie(request),
        Math.floor(SESSION_TTL_MS / 1_000),
      ),
    },
  );
}

export async function logoutHandler(request: Request): Promise<Response> {
  return jsonResponse(
    { ok: true },
    200,
    { "set-cookie": buildLogoutCookie(secureCookie(request)) },
  );
}

export async function sessionHandler(request: Request, env: Env): Promise<Response> {
  if (!(await hasValidSession(request, env.ADMIN_TOKEN))) {
    return jsonResponse(
      { ok: false, error: "Chưa đăng nhập.", code: "unauthorized" },
      401,
    );
  }
  return jsonResponse({ ok: true, authenticated: true });
}

export async function telegramTestHandler(env: Env): Promise<Response> {
  if (!isTelegramConfigured(env)) {
    throw new ApiError(
      400,
      "Telegram chưa được cấu hình. Hãy kiểm tra secrets TELEGRAM_BOT_TOKEN và TELEGRAM_CHAT_ID.",
      "telegram_not_configured",
    );
  }
  const result = await notifyTest(env);
  if (!result.sent) {
    throw new ApiError(
      502,
      result.error ?? "Không gửi được tin nhắn Telegram.",
      "telegram_send_failed",
    );
  }
  return jsonResponse({ ok: true, sent: true });
}
