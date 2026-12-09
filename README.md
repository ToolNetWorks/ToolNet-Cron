# ToolNet Cron

Serverless uptime monitoring and HTTP cron jobs on Cloudflare Workers + D1.

- Dashboard: <https://toolnet-cron.binhbongbot-vn.workers.dev>
- Worker: `toolnet-cron`
- D1 database: `toolnet-cron-db` (`08de6afe-4776-47d1-9187-69a1609a410f`)
- Schedule: `* * * * *` (one scheduler tick per minute)

## Features

- Admin dashboard with HMAC-signed sessions, login rate limiting and CSRF protection.
- Job CRUD, enable/disable, search/filter, Run Now, and execution history with
  time/status/name filters.
- Create/Edit Job is split into General, Notifications and Advanced tabs.
- Per-job schedule modes: interval, daily, weekly, monthly or 5-field cron, with
  timezone (default `Asia/Ho_Chi_Minh`), optional start/end dates, automatic
  jitter allocation and a preview of the next five runs.
- Custom timeout up to 60 seconds, up to 2 retries, custom HTTP success status
  codes/ranges, and GET/HEAD/POST/PUT/PATCH/DELETE/OPTIONS.
- Response Inspector captures status, timing, sanitized headers and a bounded
  response body; sensitive headers/fields are redacted before storage.
- Errors are classified (auth, timeout, DNS, TLS, HTTP, SSRF, network, config)
  and data-changing requests are never retried unless explicitly allowed.
- Advanced Request Configuration: HTTP Basic Auth, Bearer/Authorization,
  `X-Admin-Token`, `X-API-Key`, Content-Type, key/value custom headers, JSON or
  raw body, cURL import, and Test Run before saving.
- Per-job Telegram alert types (offline, recovery, 401/403, timeout, slow,
  lifecycle, missed), failure threshold, repeat interval and anti-spam cooldown.
  Failed Telegram sends are queued in an outbox and retried with backoff.
- Statistics page with uptime/response-time/status charts, downtime totals and
  per-job incident history backed by daily aggregates (no raw log retention).
- Resource Usage page separates real Cloudflare Analytics data (collected by a
  GitHub Actions job) from internal estimates, with 70/85/95% quota alerts.
- Safe JSON export/import with preview, duplicate detection and checksums, plus
  an AES-256-GCM encrypted backup that never exposes plaintext secrets.
- Public lightweight heartbeat plus an independent GitHub Actions watchdog that
  alerts Telegram when ToolNet Cron itself stops reporting.
- Request headers, body and Basic Auth are encrypted with AES-GCM in D1 and are
  never returned to the dashboard or written to execution logs.
- HTTP status, response time, failure count, uptime and last error tracking.
- SSRF protection: private/reserved IP blocking, DNS-over-HTTPS checks on save and every run, manual redirects, port allow-listing, header validation.
- Seven-day execution-log retention with bounded cleanup and 400-day aggregates.
- Single Worker deployment; dashboard assets are served by the Worker itself.

## Stack

- TypeScript, Cloudflare Workers, D1
- Wrangler 4
- Vitest
- No frontend build step or external runtime dependencies

## Local setup

```bash
npm install
cp .env.example .env
# Fill Cloudflare API credentials and Telegram values in .env.
# ADMIN_TOKEN is a Worker secret, not a local .env value.
npm run typecheck
npm test
npm run build
```

For local dashboard login during development:

```bash
npx wrangler dev --test-scheduled --var ADMIN_TOKEN:local-test-token
```

Then log in with `local-test-token`. Never use a production token as a local `--var`.

## D1 migration

The migration script inspects the remote schema first and only adds missing
columns, tables and indexes. It never drops or recreates data. The v1.2
migration adds schedule/alert/inspector columns plus the `job_stats_daily`,
`incidents`, `telegram_outbox`, `usage_daily` and `resource_metrics` tables.
Legacy plaintext request headers/body are encrypted in place by the Worker on
the next scheduler tick, so existing jobs keep working without re-entry.

```bash
npm run db:check    # inspect only
npm run db:migrate  # apply missing changes
```

## Deploy

Every push to `main` runs `.github/workflows/deploy.yml`: it installs
dependencies, typechecks, runs the tests and deploys with `wrangler deploy`.
The workflow can also be started manually from the GitHub Actions tab.

Required GitHub repository secrets:

- `CLOUDFLARE_API_TOKEN` — scoped to Workers Scripts Write, Workers Scripts
  Read and Account Settings Read for this account.
- `CLOUDFLARE_ACCOUNT_ID`
- `METRICS_INGEST_TOKEN` — same value as the Worker secret, used by the hourly
  Cloudflare metrics collector.

The `Collect Cloudflare Metrics` workflow reads Cloudflare Analytics with the
API token and posts the aggregates to the Worker, so the token does not need D1
write permission. The `External Watchdog` workflow checks `/api/heartbeat`
every 10 minutes and alerts Telegram if ToolNet Cron stops reporting.

Schema migrations are not run by the deploy workflow. Apply them explicitly
when the database schema changes:

```bash
npm run db:migrate
```

Manual deployment is still possible:

```bash
npm run db:migrate
npm run build
npm run deploy
```

The Worker requires these Cloudflare secrets:

- `ADMIN_TOKEN`
- `JOB_ENCRYPTION_KEY` — 32 random bytes encoded as base64, used for AES-GCM
  encryption of request credentials at rest. Generate it with
  `openssl rand -base64 32`.
- `JOB_ENCRYPTION_KEY_PREVIOUS` — optional, only during key rotation. Decryption
  falls back to it so old ciphertext keeps working; re-save jobs, then remove it.
- `TELEGRAM_BOT_TOKEN`
- `TELEGRAM_CHAT_ID`
- `METRICS_INGEST_TOKEN` — random token shared with the GitHub Actions metrics
  collector; protects the Worker metrics ingest endpoint.

`ADMIN_TOKEN` is also the session-signing key. Rotating it invalidates all
dashboard sessions. To rotate `JOB_ENCRYPTION_KEY`, set the old value as
`JOB_ENCRYPTION_KEY_PREVIOUS`, deploy the new key, re-save/import each job so it
is re-encrypted, then remove the previous key.

## API

All `/api/*` routes except health/session/login/logout require an authenticated
session cookie. State-changing requests also require the `x-requested-with:
toolnet-cron` header.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/health` | Worker/D1/scheduler health |
| GET | `/api/heartbeat` | Public minimal scheduler heartbeat |
| POST | `/api/metrics/ingest` | Token-protected Cloudflare metrics ingest |
| POST | `/api/login` | Admin login |
| POST | `/api/logout` | Clear session |
| GET | `/api/session` | Session check |
| GET | `/api/overview` | Dashboard summary |
| GET | `/api/stats` | Uptime/response/status aggregates |
| GET | `/api/resources` | Cloudflare quota + internal estimates |
| GET | `/api/history` | Execution history with filters |
| POST | `/api/schedule/preview` | Preview the next five runs |
| GET/POST | `/api/jobs` | List/create jobs |
| POST | `/api/jobs/test` | Test an unsaved request (no job/log write) |
| GET/PATCH/DELETE | `/api/jobs/:id` | Read/update/delete job |
| POST | `/api/jobs/:id/run` | Run once immediately |
| GET | `/api/jobs/:id/runs` | Execution history for one job |
| GET | `/api/jobs/export` | Safe or encrypted JSON export |
| POST | `/api/jobs/import/preview` | Validate import + detect duplicates |
| POST | `/api/jobs/import` | Import jobs |
| GET | `/api/backup/export` | Encrypted backup |
| POST | `/api/backup/restore` | Restore encrypted backup |
| POST | `/api/telegram/test` | Send a Telegram test message |

## Scheduler Tick API example

Advanced Request Configuration supports the common POST + admin-header + JSON
pattern directly:

```bash
curl -X POST https://your-scheduler.example.com/tick \
  -H "X-Admin-Token: $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"task":"tick"}'
```

Paste that command into **Advanced → Import from cURL**, run **Test Run**, then
save. Header values are masked after saving and encrypted in D1.

## Operational notes

- New or changed cron triggers can take up to 15 minutes to propagate on
  Cloudflare. The scheduler writes a heartbeat to `settings` on every tick.
- Jobs are claimed atomically with a 120-second lease. A job that is already
  running cannot be started twice by the scheduler or Run Now.
- Redirects are never followed. A 3xx response is a failure unless the job
  enables “HTTP 3xx is success” or lists the code as a custom success status.
- POST/PUT/PATCH/DELETE/OPTIONS are never retried unless the job explicitly
  enables retrying data-changing requests. GET/HEAD keep the configured retries.
- One job has a 65-second wall-clock budget including retries, below the lease.
- Test Run sends the real request but does not save the job, write execution
  history, change job status or send Telegram alerts.
- Offline alerts respect the per-job failure threshold. Recovery alerts fire on
  the transition back to healthy. Repeat alerts and a 5-minute cooldown limit
  spam; failed Telegram sends retry from the outbox with exponential backoff.
- Missed-schedule alerts are limited to one per job per 30 minutes and only while
  the scheduler heartbeat is active.
- Quota alerts use only real Cloudflare Analytics data at 70/85/95% and never
  trigger an automatic plan upgrade.
- D1 free-tier write quotas are the main scaling limit. Each job run writes one
  log row, one daily aggregate update and one usage row.

## Project layout

```
src/
  api/          HTTP routing, auth, validation, dashboard endpoints
  auth/         Session signing, CSRF, login rate limiting
  db/           D1 job/run/settings queries and DTO mappers
  http/         URL/SSRF guards, DNS, headers, HTTP ping
  scheduler/    Cron orchestration, timing, execution, cleanup
  telegram/     Telegram client, formatting, alert state machine
  ui/           Text-module dashboard assets
public/         HTML, CSS, JS and favicon
scripts/        Idempotent D1 migrator
tests/          Vitest unit tests
```
