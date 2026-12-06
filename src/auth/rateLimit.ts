import { LOGIN_BLOCK_MS, LOGIN_MAX_FAILURES, LOGIN_WINDOW_MS } from "../config";

export interface RateLimitState {
  blocked: boolean;
  retryAfterSeconds: number;
}

interface AttemptRow {
  failures: number;
  window_start: number;
  blocked_until: number;
}

export async function checkLoginRateLimit(
  db: D1Database,
  key: string,
  now: number,
): Promise<RateLimitState> {
  const row = await db
    .prepare("SELECT failures, window_start, blocked_until FROM auth_attempts WHERE key = ?")
    .bind(key)
    .first<AttemptRow>();
  if (!row) {
    return { blocked: false, retryAfterSeconds: 0 };
  }
  if (row.blocked_until > now) {
    return {
      blocked: true,
      retryAfterSeconds: Math.max(1, Math.ceil((row.blocked_until - now) / 1_000)),
    };
  }
  return { blocked: false, retryAfterSeconds: 0 };
}

export async function recordLoginFailure(
  db: D1Database,
  key: string,
  now: number,
): Promise<RateLimitState> {
  const row = await db
    .prepare("SELECT failures, window_start, blocked_until FROM auth_attempts WHERE key = ?")
    .bind(key)
    .first<AttemptRow>();

  const windowExpired = !row || now - row.window_start > LOGIN_WINDOW_MS;
  const failures = windowExpired ? 1 : row.failures + 1;
  const windowStart = windowExpired ? now : row.window_start;
  const blockedUntil = failures >= LOGIN_MAX_FAILURES ? now + LOGIN_BLOCK_MS : 0;

  await db
    .prepare(
      `INSERT INTO auth_attempts (key, failures, window_start, blocked_until)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET
         failures = excluded.failures,
         window_start = excluded.window_start,
         blocked_until = excluded.blocked_until`,
    )
    .bind(key, failures, windowStart, blockedUntil)
    .run();

  return {
    blocked: blockedUntil > now,
    retryAfterSeconds: blockedUntil > now ? Math.ceil((blockedUntil - now) / 1_000) : 0,
  };
}

export async function clearLoginFailures(db: D1Database, key: string): Promise<void> {
  await db.prepare("DELETE FROM auth_attempts WHERE key = ?").bind(key).run();
}
