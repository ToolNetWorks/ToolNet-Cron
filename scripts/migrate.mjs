#!/usr/bin/env node
/**
 * Idempotent, non-destructive D1 migrator.
 *
 * The production database already contains an older jobs/execution_logs
 * schema. This script inspects it first, then only adds missing columns,
 * tables and indexes. It never drops or recreates anything.
 *
 * Usage:
 *   node scripts/migrate.mjs --check   # inspect only
 *   node scripts/migrate.mjs           # apply missing changes
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import process from "node:process";

const DATABASE = "toolnet-cron-db";
const MIGRATION_VERSION = "2026-12-10-advanced-scheduler";
const WRANGLER = resolve("node_modules/.bin/wrangler");
const TMP_SQL = "/tmp/opencode/toolnet-cron-migration.sql";
const CHECK_ONLY = process.argv.includes("--check");

if (existsSync(".env")) {
  process.loadEnvFile(".env");
}

if (!process.env.CLOUDFLARE_API_TOKEN) {
  console.error("CLOUDFLARE_API_TOKEN is not available. Load .env first.");
  process.exit(1);
}
if (!existsSync(WRANGLER)) {
  console.error("Wrangler is not installed. Run npm install.");
  process.exit(1);
}

mkdirSync(dirname(TMP_SQL), { recursive: true });

function wranglerJson(command) {
  const stdout = execFileSync(
    WRANGLER,
    ["d1", "execute", DATABASE, "--remote", "--json", "--command", command],
    { encoding: "utf8", env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" } },
  );
  const start = stdout.indexOf("[");
  const end = stdout.lastIndexOf("]");
  if (start === -1 || end === -1) {
    throw new Error("Unexpected Wrangler output.");
  }
  return JSON.parse(stdout.slice(start, end + 1));
}

function runFile(sql) {
  writeFileSync(TMP_SQL, sql, { mode: 0o600 });
  execFileSync(
    WRANGLER,
    ["d1", "execute", DATABASE, "--remote", "--file", TMP_SQL],
    { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" } },
  );
}

function resultRows(payload) {
  return payload?.[0]?.results ?? [];
}

const CREATE_TABLES = `
CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  method TEXT NOT NULL DEFAULT 'GET',
  headers TEXT NOT NULL DEFAULT '{}',
  body TEXT,
  interval_minutes INTEGER NOT NULL DEFAULT 5 CHECK(interval_minutes BETWEEN 1 AND 1440),
  timeout_ms INTEGER NOT NULL DEFAULT 10000,
  retry_count INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'pending',
  last_run_at INTEGER,
  next_run_at INTEGER NOT NULL DEFAULT 0,
  last_http_status INTEGER,
  response_ms INTEGER,
  failure_count INTEGER NOT NULL DEFAULT 0,
  lease_until INTEGER NOT NULL DEFAULT 0,
  lease_token TEXT,
  created_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0,
  total_runs INTEGER NOT NULL DEFAULT 0,
  success_runs INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  alert_state TEXT NOT NULL DEFAULT 'unknown',
  last_alert_at INTEGER,
  down_since INTEGER,
  last_missed_at INTEGER,
  request_encrypted TEXT,
  body_format TEXT NOT NULL DEFAULT 'raw',
  timezone TEXT NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  success_on_redirect INTEGER NOT NULL DEFAULT 1,
  retry_unsafe_methods INTEGER NOT NULL DEFAULT 0,
  notifications_enabled INTEGER NOT NULL DEFAULT 1,
  schedule_mode TEXT NOT NULL DEFAULT 'interval',
  schedule_config TEXT NOT NULL DEFAULT '{}',
  schedule_start_at INTEGER,
  schedule_end_at INTEGER,
  jitter_seconds INTEGER NOT NULL DEFAULT 0,
  success_status_codes TEXT NOT NULL DEFAULT '',
  capture_response_headers INTEGER NOT NULL DEFAULT 0,
  capture_response_body INTEGER NOT NULL DEFAULT 0,
  response_body_limit INTEGER NOT NULL DEFAULT 0,
  notify_offline INTEGER NOT NULL DEFAULT 1,
  notify_recovery INTEGER NOT NULL DEFAULT 1,
  notify_auth INTEGER NOT NULL DEFAULT 1,
  notify_timeout INTEGER NOT NULL DEFAULT 1,
  notify_slow INTEGER NOT NULL DEFAULT 0,
  notify_lifecycle INTEGER NOT NULL DEFAULT 1,
  notify_missed INTEGER NOT NULL DEFAULT 1,
  failure_threshold INTEGER NOT NULL DEFAULT 3,
  repeat_alert_minutes INTEGER NOT NULL DEFAULT 0,
  slow_threshold_ms INTEGER NOT NULL DEFAULT 5000,
  last_repeat_alert_at INTEGER,
  expired_notified_at INTEGER,
  last_failure_kind TEXT
);

CREATE TABLE IF NOT EXISTS execution_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL,
  status TEXT NOT NULL,
  http_status INTEGER,
  response_ms INTEGER,
  error TEXT,
  created_at INTEGER NOT NULL DEFAULT 0,
  trigger TEXT NOT NULL DEFAULT 'schedule',
  attempts INTEGER NOT NULL DEFAULT 1,
  finished_at INTEGER,
  error_kind TEXT,
  response_headers TEXT,
  response_body TEXT,
  body_truncated INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY(job_id) REFERENCES jobs(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_attempts (
  key TEXT PRIMARY KEY,
  failures INTEGER NOT NULL DEFAULT 0,
  window_start INTEGER NOT NULL,
  blocked_until INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS job_stats_daily (
  job_id INTEGER NOT NULL,
  day TEXT NOT NULL,
  total_runs INTEGER NOT NULL DEFAULT 0,
  success_runs INTEGER NOT NULL DEFAULT 0,
  failure_runs INTEGER NOT NULL DEFAULT 0,
  response_sum_ms INTEGER NOT NULL DEFAULT 0,
  response_count INTEGER NOT NULL DEFAULT 0,
  status_counts TEXT NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(job_id, day)
);

CREATE TABLE IF NOT EXISTS incidents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  failure_kind TEXT,
  http_status INTEGER,
  error TEXT,
  created_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS telegram_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at INTEGER NOT NULL DEFAULT 0,
  sent_at INTEGER
);

CREATE TABLE IF NOT EXISTS usage_daily (
  day TEXT PRIMARY KEY,
  pings INTEGER NOT NULL DEFAULT 0,
  retries INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS resource_metrics (
  period_start INTEGER NOT NULL,
  period_end INTEGER NOT NULL,
  source TEXT NOT NULL,
  worker_requests INTEGER,
  cpu_ms REAL,
  subrequests INTEGER,
  d1_rows_read INTEGER,
  d1_rows_written INTEGER,
  d1_storage_bytes INTEGER,
  captured_at INTEGER NOT NULL,
  PRIMARY KEY(period_start, period_end, source)
);

CREATE INDEX IF NOT EXISTS idx_jobs_schedule ON jobs(enabled, next_run_at, lease_until);
CREATE INDEX IF NOT EXISTS idx_logs_job ON execution_logs(job_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_logs_cleanup ON execution_logs(created_at);
CREATE INDEX IF NOT EXISTS idx_logs_status ON execution_logs(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_incidents_job ON incidents(job_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_outbox_due ON telegram_outbox(sent_at, next_attempt_at);
CREATE INDEX IF NOT EXISTS idx_stats_day ON job_stats_daily(day);

INSERT INTO schema_migrations (version, applied_at)
VALUES ('${MIGRATION_VERSION}', ${Date.now()})
ON CONFLICT(version) DO NOTHING;
`;

const ADDITIONS = {
  jobs: [
    ["request_encrypted", "TEXT"],
    ["body_format", "TEXT NOT NULL DEFAULT 'raw'"],
    ["timezone", "TEXT NOT NULL DEFAULT 'Asia/Ho_Chi_Minh'"],
    ["success_on_redirect", "INTEGER NOT NULL DEFAULT 1"],
    ["retry_unsafe_methods", "INTEGER NOT NULL DEFAULT 0"],
    ["notifications_enabled", "INTEGER NOT NULL DEFAULT 1"],
    ["headers", "TEXT NOT NULL DEFAULT '{}'"],
    ["body", "TEXT"],
    ["timeout_ms", "INTEGER NOT NULL DEFAULT 10000"],
    ["retry_count", "INTEGER NOT NULL DEFAULT 0"],
    ["lease_token", "TEXT"],
    ["updated_at", "INTEGER NOT NULL DEFAULT 0"],
    ["total_runs", "INTEGER NOT NULL DEFAULT 0"],
    ["success_runs", "INTEGER NOT NULL DEFAULT 0"],
    ["last_error", "TEXT"],
    ["alert_state", "TEXT NOT NULL DEFAULT 'unknown'"],
    ["last_alert_at", "INTEGER"],
    ["down_since", "INTEGER"],
    ["last_missed_at", "INTEGER"],
    ["schedule_mode", "TEXT NOT NULL DEFAULT 'interval'"],
    ["schedule_config", "TEXT NOT NULL DEFAULT '{}'"],
    ["schedule_start_at", "INTEGER"],
    ["schedule_end_at", "INTEGER"],
    ["jitter_seconds", "INTEGER NOT NULL DEFAULT 0"],
    ["success_status_codes", "TEXT NOT NULL DEFAULT ''"],
    ["capture_response_headers", "INTEGER NOT NULL DEFAULT 0"],
    ["capture_response_body", "INTEGER NOT NULL DEFAULT 0"],
    ["response_body_limit", "INTEGER NOT NULL DEFAULT 0"],
    ["notify_offline", "INTEGER NOT NULL DEFAULT 1"],
    ["notify_recovery", "INTEGER NOT NULL DEFAULT 1"],
    ["notify_auth", "INTEGER NOT NULL DEFAULT 1"],
    ["notify_timeout", "INTEGER NOT NULL DEFAULT 1"],
    ["notify_slow", "INTEGER NOT NULL DEFAULT 0"],
    ["notify_lifecycle", "INTEGER NOT NULL DEFAULT 1"],
    ["notify_missed", "INTEGER NOT NULL DEFAULT 1"],
    ["failure_threshold", "INTEGER NOT NULL DEFAULT 3"],
    ["repeat_alert_minutes", "INTEGER NOT NULL DEFAULT 0"],
    ["slow_threshold_ms", "INTEGER NOT NULL DEFAULT 5000"],
    ["last_repeat_alert_at", "INTEGER"],
    ["expired_notified_at", "INTEGER"],
    ["last_failure_kind", "TEXT"],
  ],
  execution_logs: [
    ["trigger", "TEXT NOT NULL DEFAULT 'schedule'"],
    ["attempts", "INTEGER NOT NULL DEFAULT 1"],
    ["finished_at", "INTEGER"],
    ["error_kind", "TEXT"],
    ["response_headers", "TEXT"],
    ["response_body", "TEXT"],
    ["body_truncated", "INTEGER NOT NULL DEFAULT 0"],
  ],
};

function listTables() {
  const payload = wranglerJson(
    "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name;",
  );
  return new Set(resultRows(payload).map((row) => row.name));
}

function listColumns(table) {
  const payload = wranglerJson(
    `SELECT name FROM pragma_table_info('${table}') ORDER BY cid;`,
  );
  return new Set(resultRows(payload).map((row) => row.name));
}

async function main() {
  const before = listTables();
  console.log("Existing D1 tables:", [...before].sort().join(", ") || "(none)");

  if (CHECK_ONLY) {
    for (const [table, additions] of Object.entries(ADDITIONS)) {
      if (!before.has(table)) {
        console.log(`- ${table}: table missing (will be created)`);
        continue;
      }
      const columns = listColumns(table);
      const missing = additions.filter(([name]) => !columns.has(name)).map(([name]) => name);
      console.log(`- ${table}: ${missing.length ? `missing ${missing.join(", ")}` : "up to date"}`);
    }
    console.log("Check only: no changes applied.");
    return;
  }

  runFile(CREATE_TABLES);
  console.log("Base tables and indexes ensured.");

  let added = 0;
  for (const [table, additions] of Object.entries(ADDITIONS)) {
    const columns = listColumns(table);
    for (const [name, definition] of additions) {
      if (columns.has(name)) continue;
      runFile(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition};`);
      console.log(`+ ${table}.${name}`);
      added += 1;
    }
  }

  // Indexes that reference columns added by ALTER TABLE must run afterwards.
  runFile("CREATE INDEX IF NOT EXISTS idx_jobs_expiry ON jobs(enabled, schedule_end_at);");

  const after = listTables();
  console.log(`Migration complete. Added ${added} column(s).`);
  console.log("D1 tables:", [...after].sort().join(", "));
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error("Migration failed:", message.slice(0, 500));
  process.exit(1);
});
