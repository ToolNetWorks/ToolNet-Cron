#!/usr/bin/env node
/**
 * Collects real Cloudflare analytics for ToolNet Cron and stores them in D1.
 * Runs from GitHub Actions, not inside the Worker, so the API token never
 * becomes a Worker environment variable.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";

const DATABASE = "toolnet-cron-db";
const SCRIPT = "toolnet-cron";
const DATABASE_ID = "08de6afe-4776-47d1-9187-69a1609a410f";
const WRANGLER = resolve("node_modules/.bin/wrangler");
const DRY_RUN = process.argv.includes("--dry-run");

if (existsSync(".env")) process.loadEnvFile(".env");
const token = process.env.CLOUDFLARE_API_TOKEN;
const account = process.env.CLOUDFLARE_ACCOUNT_ID;
if (!token || !account) {
  console.error("CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are required.");
  process.exit(1);
}
if (!existsSync(WRANGLER)) {
  console.error("Wrangler is not installed. Run npm install.");
  process.exit(1);
}

const now = Date.now();
const day = new Date(now).toISOString().slice(0, 10);
const from = new Date(now - 2 * 86_400_000).toISOString().slice(0, 10);
const periodStart = Date.parse(`${day}T00:00:00Z`);

const query = `
query Metrics($account: String!, $from: String!, $to: String!, $script: String!, $database: String!) {
  viewer {
    accounts(filter: { accountTag: $account }) {
      workers: workersInvocationsAdaptive(
        limit: 1000
        filter: { scriptName: $script, date_geq: $from, date_leq: $to }
      ) {
        sum { requests errors subrequests cpuTimeUs }
      }
      d1: d1AnalyticsAdaptiveGroups(
        limit: 1000
        filter: { databaseId: $database, date_geq: $from, date_leq: $to }
      ) {
        sum { rowsRead rowsWritten }
      }
      storage: d1StorageAdaptiveGroups(
        limit: 1000
        filter: { databaseId: $database, date_geq: $from, date_leq: $to }
      ) {
        max { databaseSizeBytes }
        dimensions { date }
      }
    }
  }
}`;

const response = await fetch("https://api.cloudflare.com/client/v4/graphql", {
  method: "POST",
  headers: {
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
  },
  body: JSON.stringify({
    query,
    variables: { account, from, to: day, script: SCRIPT, database: DATABASE_ID },
  }),
});
const payload = await response.json();
if (!response.ok || payload.errors?.length) {
  console.error(JSON.stringify({ status: response.status, errors: payload.errors?.map((error) => error.message) }));
  process.exit(1);
}
const accountData = payload.data?.viewer?.accounts?.[0];
if (!accountData) {
  console.error("Cloudflare analytics returned no account data.");
  process.exit(1);
}

const workers = accountData.workers ?? [];
const d1 = accountData.d1 ?? [];
const storage = accountData.storage ?? [];
const sum = (rows, path) => rows.reduce((total, row) => total + Number(path(row) ?? 0), 0);
const workerRequests = sum(workers, (row) => row.sum?.requests);
const subrequests = sum(workers, (row) => row.sum?.subrequests);
const cpuMs = Math.round(sum(workers, (row) => row.sum?.cpuTimeUs) / 1000);
const rowsRead = sum(d1, (row) => row.sum?.rowsRead);
const rowsWritten = sum(d1, (row) => row.sum?.rowsWritten);
const storageBytes = storage.reduce(
  (max, row) => Math.max(max, Number(row.max?.databaseSizeBytes ?? 0)),
  0,
);

const sql = `INSERT INTO resource_metrics (
  period_start, period_end, source, worker_requests, cpu_ms, subrequests,
  d1_rows_read, d1_rows_written, d1_storage_bytes, captured_at
) VALUES (${periodStart}, ${now}, 'cloudflare_api', ${workerRequests}, ${cpuMs},
  ${subrequests}, ${rowsRead}, ${rowsWritten}, ${storageBytes}, ${now})
ON CONFLICT(period_start, period_end, source) DO UPDATE SET
  worker_requests = excluded.worker_requests,
  cpu_ms = excluded.cpu_ms,
  subrequests = excluded.subrequests,
  d1_rows_read = excluded.d1_rows_read,
  d1_rows_written = excluded.d1_rows_written,
  d1_storage_bytes = excluded.d1_storage_bytes,
  captured_at = excluded.captured_at;`;

console.log(JSON.stringify({
  source: "cloudflare_api",
  day,
  worker_requests: workerRequests,
  cpu_ms: cpuMs,
  subrequests,
  d1_rows_read: rowsRead,
  d1_rows_written: rowsWritten,
  d1_storage_bytes: storageBytes,
  dry_run: DRY_RUN,
}));

if (DRY_RUN) process.exit(0);

execFileSync(
  WRANGLER,
  ["d1", "execute", DATABASE, "--remote", "--command", sql],
  { stdio: "inherit", env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" } },
);
console.log("Cloudflare metrics stored in D1.");
