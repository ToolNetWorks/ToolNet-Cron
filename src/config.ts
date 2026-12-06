export const APP_VERSION = "1.0.0";

export const SESSION_COOKIE = "tnc_admin";
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
export const CSRF_HEADER = "x-requested-with";
export const CSRF_VALUE = "toolnet-cron";

export const MIN_INTERVAL_MINUTES = 1;
export const MAX_INTERVAL_MINUTES = 1440;
export const MIN_TIMEOUT_MS = 1_000;
export const MAX_TIMEOUT_MS = 15_000;
export const MAX_RETRIES = 2;
export const MAX_TOTAL_PING_MS = 20_000;
export const MIN_PORT = 1024;
export const MAX_JOBS = 100;
export const MAX_HEADERS = 20;
export const MAX_HEADER_VALUE_LENGTH = 1024;
export const MAX_HEADERS_JSON_BYTES = 4_096;
export const MAX_URL_LENGTH = 2_048;
export const MAX_BODY_LENGTH = 8_192;
export const MAX_RUNS_LIMIT = 100;
export const MAX_JOBS_PER_TICK = 6;
export const RUN_CONCURRENCY = 6;
export const LEASE_MS = 90_000;
/** Cron ticks can arrive a few seconds before a job's exact next_run time. */
export const SCHEDULE_EARLY_TOLERANCE_MS = 5_000;

export const SCHEDULER_ACTIVE_WINDOW_MS = 180_000;
export const MISSED_GRACE_MS = 120_000;
export const MISSED_ALERT_COOLDOWN_MS = 30 * 60 * 1000;
export const ALERT_COOLDOWN_MS = 5 * 60 * 1000;

export const LOG_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const CLEANUP_INTERVAL_MS = 6 * 60 * 60 * 1000;
export const CLEANUP_BATCH_SIZE = 1_000;

export const LOGIN_MAX_FAILURES = 8;
export const LOGIN_WINDOW_MS = 10 * 60 * 1000;
export const LOGIN_BLOCK_MS = 15 * 60 * 1000;

export const TELEGRAM_TIMEOUT_MS = 8_000;
export const TELEGRAM_MAX_LENGTH = 3_900;
export const DNS_TIMEOUT_MS = 5_000;
export const DNS_ENDPOINT = "https://cloudflare-dns.com/dns-query";
