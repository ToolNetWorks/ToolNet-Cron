# ToolNet Cron

Serverless uptime monitoring and HTTP cron jobs on Cloudflare Workers + D1.

- Dashboard: <https://toolnet-cron.binhbongbot-vn.workers.dev>
- Worker: `toolnet-cron`
- D1 database: `toolnet-cron-db` (`08de6afe-4776-47d1-9187-69a1609a410f`)
- Schedule: `* * * * *` (one scheduler tick per minute)

## Features

- Admin dashboard with HMAC-signed sessions, login rate limiting and CSRF protection.
- Job CRUD, enable/disable, search/filter, Run Now, and 30-run history.
- Per-job interval (1–1440 minutes), timeout (1–15s), up to 2 retries, GET/HEAD/POST, custom headers and POST body.
- HTTP status, response time, failure count, uptime and last error tracking.
- Telegram alerts for offline, recovered, enabled, disabled, deleted and missed schedules.
- SSRF protection: private/reserved IP blocking, DNS-over-HTTPS checks on save and cross-origin redirects, manual redirects, port allow-listing, header validation.
- Seven-day execution-log retention with bounded cleanup.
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
columns, tables and indexes. It never drops or recreates data.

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
- `TELEGRAM_BOT_TOKEN`
- `TELEGRAM_CHAT_ID`

`ADMIN_TOKEN` is also the session-signing key. Rotating it invalidates all
dashboard sessions.

## API

All `/api/*` routes except health/session/login/logout require an authenticated
session cookie. State-changing requests also require the `x-requested-with:
toolnet-cron` header.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/health` | Worker/D1/scheduler health |
| POST | `/api/login` | Admin login |
| POST | `/api/logout` | Clear session |
| GET | `/api/session` | Session check |
| GET | `/api/overview` | Dashboard summary |
| GET/POST | `/api/jobs` | List/create jobs |
| GET/PATCH/DELETE | `/api/jobs/:id` | Read/update/delete job |
| POST | `/api/jobs/:id/run` | Run once immediately |
| GET | `/api/jobs/:id/runs` | Execution history |
| POST | `/api/telegram/test` | Send a Telegram test message |

## Operational notes

- New or changed cron triggers can take up to 15 minutes to propagate on
  Cloudflare. The scheduler writes a heartbeat to `settings` on every tick.
- Jobs are claimed atomically with a 90-second lease. A job that is already
  running cannot be started twice by the scheduler or Run Now.
- Offline alerts fire once per outage. Recovery alerts fire on the transition
  back to healthy. Missed-schedule alerts are limited to one per job per 30
  minutes and only while the scheduler heartbeat is active.
- D1 free-tier write quotas are the main scaling limit. Each job run writes one
  log row and updates one job row.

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
