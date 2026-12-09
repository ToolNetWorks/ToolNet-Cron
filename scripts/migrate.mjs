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
const MIGRATION_VERSION = "2026-12-09-advanced-requests";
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
  last_missed_at INTEGER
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

CREATE INDEX IF NOT EXISTS idx_jobs_schedule ON jobs(enabled, next_run_at, lease_until);
CREATE INDEX IF NOT EXISTS idx_logs_job ON execution_logs(job_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_logs_cleanup ON execution_logs(created_at);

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
  ],
  execution_logs: [
    ["trigger", "TEXT NOT NULL DEFAULT 'schedule'"],
    ["attempts", "INTEGER NOT NULL DEFAULT 1"],
    ["finished_at", "INTEGER"],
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

  const after = listTables();
  console.log(`Migration complete. Added ${added} column(s).`);
  console.log("D1 tables:", [...after].sort().join(", "));
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error("Migration failed:", message.slice(0, 500));
  process.exit(1);
});
