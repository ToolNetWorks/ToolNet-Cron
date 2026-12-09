#!/usr/bin/env node
/**
 * Collects real Cloudflare analytics for ToolNet Cron and sends them to the
 * Worker's token-protected ingest endpoint. The Cloudflare API token stays in
 * GitHub Actions and never needs D1 write permission.
 */
import { existsSync } from "node:fs";
import process from "node:process";

const SCRIPT = "toolnet-cron";
const DATABASE_ID = "08de6afe-4776-47d1-9187-69a1609a410f";
const DEFAULT_INGEST_URL = "https://toolnet-cron.binhbongbot-vn.workers.dev";
const DRY_RUN = process.argv.includes("--dry-run");

if (existsSync(".env")) process.loadEnvFile(".env");
const token = process.env.CLOUDFLARE_API_TOKEN;
const account = process.env.CLOUDFLARE_ACCOUNT_ID;
const ingestToken = process.env.METRICS_INGEST_TOKEN;
const ingestUrl = (process.env.METRICS_INGEST_URL || DEFAULT_INGEST_URL).replace(/\/$/, "");

if (!token || !account) {
  console.error("CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are required.");
  process.exit(1);
}
if (!DRY_RUN && !ingestToken) {
  console.error("METRICS_INGEST_TOKEN is required unless --dry-run is used.");
  process.exit(1);
}

const now = Date.now();
const day = new Date(now).toISOString().slice(0, 10);
const from = new Date(now - 2 * 86_400_000).toISOString().slice(0, 10);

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
const metrics = {
  day,
  worker_requests: sum(workers, (row) => row.sum?.requests),
  cpu_ms: Math.round(sum(workers, (row) => row.sum?.cpuTimeUs) / 1000),
  subrequests: sum(workers, (row) => row.sum?.subrequests),
  d1_rows_read: sum(d1, (row) => row.sum?.rowsRead),
  d1_rows_written: sum(d1, (row) => row.sum?.rowsWritten),
  d1_storage_bytes: storage.reduce(
    (max, row) => Math.max(max, Number(row.max?.databaseSizeBytes ?? 0)),
    0,
  ),
};

console.log(JSON.stringify({ source: "cloudflare_api", ...metrics, dry_run: DRY_RUN }));

if (DRY_RUN) process.exit(0);

const ingest = await fetch(`${ingestUrl}/api/metrics/ingest`, {
  method: "POST",
  headers: {
    "content-type": "application/json",
    "x-requested-with": "toolnet-cron",
    "x-metrics-token": ingestToken,
  },
  body: JSON.stringify(metrics),
});
const result = await ingest.json().catch(() => null);
if (!ingest.ok || !result?.ok) {
  console.error(JSON.stringify({ status: ingest.status, error: result?.error ?? "ingest failed" }));
  process.exit(1);
}
console.log("Cloudflare metrics stored via Worker ingest.");
