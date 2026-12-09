# 05 — Deployment and Operations

## 1. Topology

| Component | Typical host | Notes |
|---|---|---|
| API (`server.js`) | Any Node 26 host (the reference deployment uses Render) | Stateless; scale horizontally once rate limiting is moved to a shared store |
| Worker (`worker.js`) | Same repository, separate process | Needs Redis and Playwright Chromium; scale per queue |
| PostgreSQL | Managed Postgres | Source of truth; schema applied with `prisma migrate deploy` |
| Redis | Managed Redis (persistence/AOF recommended) | BullMQ queues; without it discovery, matching, apply and analytics jobs never run |
| Web app | Static host (the reference deployment uses Vercel) | `client/vercel.json` rewrites `/api/*` to the API origin, so the browser sees one origin |
| Mobile | EAS Build / EAS Update | `.github/workflows/mobile-release.yml` |
| Reminders | In-process scheduler, or GitHub Actions cron | See §5 |

## 2. Release checklist (API + worker)

1. Set the environment ([docs/03 §4](03_Setup_Installation_and_Contributing.md)). In production `CLIENT_URL` is mandatory and `NODE_ENV=production`.
2. Build step: `npm ci && npm run prisma:generate` (`npm run build` does the generate).
3. Release step, before starting the new version: `npx prisma migrate deploy` (`npm run release`). Never `migrate dev`.
4. Start the API (`npm start`) and the worker (`npm run worker`).
5. Check `GET /health` → `{"status":"ok"}`, then the boot log: `[schema-check]` messages mean a missing `prisma generate` or an unapplied migration (they log; they do not crash the process).
6. Create or confirm an administrator (`npm run make-admin -- you@example.com`).

Migrations are additive and idempotent, so old and new API versions can overlap during a rolling deploy.

## 3. Configuration that matters in production

| Concern | Setting |
|---|---|
| CORS | `CLIENT_URL` lists the exact HTTPS web origins; mobile and the extension are not browser-origin dependent |
| Cookies | Web refresh cookie is `HttpOnly`, `Secure`, `SameSite=None` when served over HTTPS (cross-site API) |
| Proxy | `trust proxy` is set so rate limits see client IPs behind the host's proxy |
| Secrets | `JWT_SECRET`, Google, Resend, LLM and Expo keys only in the host's secret store |
| Error exposure | `NODE_ENV=production` replaces every 5xx body with a generic message |
| Session lifetime | `ACCESS_TOKEN_TTL_SECONDS` (900), `REFRESH_TOKEN_TTL_DAYS` (60); expired sessions are purged at boot |
| Redis | Enable persistence so queued jobs survive restarts |
| Playwright | Install Chromium on the worker host only |

## 4. Operations

- **Logs**: structured by prefix (`[auth]`, `[admin-audit]`, `[schema-check]`, `[ingestWorker]`). Request bodies, tokens and error messages that may echo user data are not logged; only error classes/codes are. Admin block/unblock/delete actions write an `[admin-audit] admin#<id> <action> user#<id>` line.
- **Queues**: BullMQ keeps failed jobs (`removeOnFail: false`) for inspection and retry. Ingest retries 5 times with exponential backoff.
- **Worker down**: discovery runs stay `queued`; the UI says so after 45 s. Nothing is lost; runs proceed when a worker starts.
- **Account actions**: block is the reversible first response to abuse; delete is permanent ([docs/11](11_Roles_Permissions_Platforms_and_Release_Notes.md)).
- **Backups**: rely on the managed database's backups; account deletion is irreversible by design.

## 5. Reminders, push, and 30-day deleted-job cleanup

Reminders run via an in-process scheduler (`REMINDERS_ENABLED`, `REMINDER_INTERVAL_MINUTES`). On hosts that sleep when idle, set `REMINDERS_ENABLED=false`, set `CRON_SECRET`, and let `.github/workflows/reminders-cron.yml` call `POST /api/notifications/run-reminders` every 15 minutes (repository secrets `API_URL` and `CRON_SECRET`; the workflow skips itself when they are absent). Sends are exactly-once per user and reminder through a unique key, so two instances or overlapping runs cannot double-notify.

Soft-deleted jobs are retained for **30 days** (`deleted_at <= current_utc_time - 30 days`) before automatic permanent deletion. The in-process scheduler (`server/services/deletedJobCleanupService.js`) runs shortly after boot and every 12 hours (`DELETED_JOB_CLEANUP_INTERVAL_HOURS`, opt out with `DELETED_JOB_CLEANUP_ENABLED=false`). On hosts that sleep when idle, set `DELETED_JOB_CLEANUP_ENABLED=false` and configure `API_URL` + `CRON_SECRET` so `.github/workflows/deleted-jobs-cleanup-cron.yml` calls `POST /api/jobs/cleanup-expired` daily at `02:00 UTC`. Row-level locking (`FOR UPDATE SKIP LOCKED`) and transactional compare-and-swap prevent overlapping runs or concurrent restore races.

## 6. CI/CD

`.github/workflows/ci.yml` runs four independent jobs on pull requests and pushes to `main` when application code, workflow files, package manifests/lockfiles, Node configuration, Docker files, Prisma migrations, or server scripts change:

| Job | Verification |
|---|---|
| Web | `npm ci`, ESLint, Vitest, Vite production build |
| Server | `npm ci`, Playwright Chromium install, Prisma client generation, migrations against PostgreSQL 19, complete Node test suite |
| Mobile | `npm ci`, Expo lint, TypeScript check, complete Node test suite, Android/iOS Metro bundle verification, staging/production Expo config sanity |
| Extension | `npm ci`, complete Node test suite |

The server job installs Chromium explicitly so the 20 Playwright discovery E2E checks are not silently skipped. The PostgreSQL service enables the database-gated tests. The mobile `test:critical` script is a focused role/capability contract suite; CI runs the full `npm test` suite.

The mobile test suite includes role/capability, deep-link, navigation, and shared-backend integration assertions. Server/extension tests also verify that the server-side extractor copy matches the extension's extractor. These are cross-client contract checks, not a formal generated OpenAPI schema.

### Deployment workflow

`.github/workflows/deploy.yml` is a manual deployment entry point. It:
1. Checks that a successful CI workflow run exists for the exact selected commit.
2. Triggers the Render API and worker deploy hooks.
3. Optionally deploys the web client to Vercel.
4. Polls the configured API health URL and fails if it does not become healthy.

Create GitHub Environments named `staging` and `production`. Add environment-specific secrets. The deployment workflow must be dispatched from `main` after the feature branch has been reviewed and merged:

| Secret | Purpose |
|---|---|
| `RENDER_API_DEPLOY_HOOK` | Render API service deploy hook |
| `RENDER_WORKER_DEPLOY_HOOK` | Render worker service deploy hook |
| `API_HEALTH_URL` | Public `/health` endpoint |
| `VERCEL_TOKEN` | Vercel deployment token |
| `VERCEL_ORG_ID` | Vercel team/user ID |
| `VERCEL_PROJECT_ID` | Vercel web project ID |

Configure required reviewers on the production environment. The workflow does not create hosting resources or secrets. Render deploy hooks must point at the intended service/branch. Confirm the service's auto-deploy configuration and migration/release command before enabling production use.

The API and worker are deployed independently because the Compose topology runs them as separate processes. Database migrations must run before the new API/worker version starts; configure the Render API service's pre-deploy command as `npm run release` (or an equivalent one-off migration job) and do not run `prisma migrate dev` in production. The health check verifies the API only; worker health and queue processing still require operational monitoring.

Mobile OTA/store release remains in `.github/workflows/mobile-release.yml`. It requires `EXPO_TOKEN`, EAS environments and a protected GitHub `production` environment for production actions.

## 7. Scaling notes (what is true today)

- API instances are stateless apart from rate-limit counters (per process). To run several instances, move the limiter to Redis.
- Workers scale independently by queue; Playwright (CPU and memory heavy) is the first bottleneck.
- Per-request cost of authentication is one primary-key lookup; ownership columns are indexed.
- Analytics are computed live per user. That is cheap for personal-sized data; at much larger scale, add caching or per-user rollups.
- No load testing has been performed; this document makes no throughput claims.
