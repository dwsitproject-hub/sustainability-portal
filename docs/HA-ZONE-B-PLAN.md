# SLMS — HA implementation plan and checklist (Zone B first)

Based on *HA, API GW, Redis & DRC — Application Team Guideline v4* (1 Dec 2026).
Branch: `feature/ha-zone-b`. Target: isolated Zone B pilot, then ALB onboarding with a test hostname. Production cutover is out of scope for this branch.

## 1. Target shape

```
User -> Cloudflare/WAF -> ALB (HTTP:80, host rule) -> FE x2 (Zone A, Zone B)   [web, Next.js :3000]
FE (/api/v1/*) -> ALB internal listener (frontend-only port) -> BE x2 (both zones) [api, NestJS :3001]
BE -> ApsaraDB Postgres (by hostname, TLS) | Synology mount (same path on every BE)
```

Rules that apply: ALB reaches FE only; BE ports open only to the ALB; no app ends TLS; no IPs in app config; Hub SSO stays private (public users keep email + password login).

## 2. Scorecard R1–R10 (from the code, 7 Dec 2026)

| # | Status | Finding (file) | Fix |
|---|--------|----------------|-----|
| R1 | Gap | No `trust proxy` in `apps/api/src/main.ts`. Behind WAF/ALB/FE every client looks like one IP, so `ThrottlerGuard` throttles everyone together. `auth-cookies.ts` reads `X-Forwarded-Proto` by hand. TLS is not terminated in the app (nginx SSL docs in `infra/nginx/` are host-nginx only). | `TRUST_PROXY` (hop count) env in `main.ts`; default = today's behaviour. |
| R2 | Gap | `container_name` and `ports: 8000:3000` in `infra/docker-compose.prod.frontend.yml`. Image is stateless (Next standalone). | New `docker-compose.ha.frontend.yml`: no `container_name`, pinned subnet, port from env. |
| R3 | Fixed behind a flag | The FE already had a runtime proxy (`apps/web/src/app/api/v1/[...path]/route.ts`), but `next.config.js` `rewrites()` bakes `API_BACKEND_URL` into the image at build time, and **tested: the rewrite wins, so the route handler was dead code** and a runtime `API_BACKEND_URL` was ignored. BE already serves only `/api/v1/*` (404 at `/`, Swagger off in production). | Make the runtime route handler the only proxy (drop the build-time rewrite when `API_PROXY_RUNTIME=true`), point `API_BACKEND_URL` at the ALB internal listener, remove the `slms-api` fallback behind the flag. |
| R4 | OK | Auth is JWT + cookies, refresh tokens hashed in DB, OIDC PKCE state in a cookie. Files go to `STORAGE_ROOT_PATH` (Synology CIFS mount). Rate limiting is now applied in memory per node (see Phase 1); counters are not shared, so with two backends the effective limit is up to 2x. | Verify the mount is identical on both BE nodes. |
| R5 | **Gap (critical)** | `ExpiryNotificationTask` `@Cron('0 1 * * *')` runs on every BE. `isRunning` is per process, so two nodes send duplicate expiry emails and audit rows. | Postgres advisory lock around `processExpiryNotifications()`; skip if lock not obtained. |
| R6 | Resolved by removal | No `InjectQueue` producer existed anywhere, so BullMQ/Redis did nothing. Redis, BullMQ, `ioredis`, the `queues` module, all Redis env vars and the Redis compose services are removed. | None. |
| R7 | Gap | `DATABASE_URL` is by hostname and ApsaraDB-ready. `docker-entrypoint.sh` runs `prisma migrate deploy` on every container start (two BEs race; Prisma's advisory lock makes it safe but not "once"). No pool size control. | `RUN_MIGRATIONS` env (default `true`); release script runs migrations once as a one-off, then starts BEs with `false`. Set `connection_limit` in `DATABASE_URL`; check RDS `max_connections`. |
| R8 | Gap | `container_name` in all prod compose files; default Docker networks (172.17–31.x) overlap the VPC; hard-coded `172.28.80.x` in `infra/env.example` and nginx docs. | Pin a `/24` per compose network outside `172.16.0.0/12` and office ranges (register with Infra). Replace IPs with DNS names in examples. |
| R9 | Gap | Env files live in `infra/` next to the checkout; storage check at boot only logs. | Settings in `/opt/slms-pilot/` (outside checkout). Readiness fails when the mount is missing. Entrypoint stays idempotent. |
| R10 | Gap | Separate dev and prod compose files with different shapes. | One HA compose file per tier, env file per environment, same key names (diff the keys). |

Also required by the guideline:

- **Health:** BE has `/api/v1/health/live` and `/ready`. `ready` throws on DB failure (500, not 503) and does not check the file store. FE `/health` is added in Phase 2.
- **Graceful stop:** `main.ts` has no `app.enableShutdownHooks()`; there is no "fail ready, drain, close pool" sequence.
- **Weak secrets:** already refused in production/UAT (`config/configuration.ts`). Keep, and use identical JWT secrets on every node.
- **Cookies on HTTP:** Phase 1 ALB listener is HTTP:80, so `SESSION_COOKIE_SECURE` must follow the real scheme until the WAF/HTTPS listener exists.

## 3. Implementation plan

Every change sits behind an env setting whose default is today's behaviour.

### Phase 0 — Decisions and prerequisites (no code)
1. Confirm with Infra: Zone B servers are clean (not clones), internet/SNAT works, Synology route from Zone B, ports free (`ss -ltn`), Docker `/24` registered for SLMS.
2. Confirm D3 (internal ALB listener port/name for FE→BE) for SLMS; agree the pilot test hostname `slms-pilot.kpndomain.com` (placeholder).
3. ~~Confirm whether BullMQ/Redis is used~~ Done: unused, removed.

### Phase 1 — Backend changes (`apps/api`)
1. `main.ts`: `TRUST_PROXY`, `app.enableShutdownHooks()`, SIGTERM handler that flips a `shuttingDown` flag.
2. `health.controller.ts`: `ready` returns 503 when DB or the storage mount is unavailable, or when shutting down; keep `live` trivial.
3. `expiry-notification.task.ts`: advisory lock (`pg_try_advisory_lock`) with a stable key; release in `finally`.
4. `docker-entrypoint.sh`: honour `RUN_MIGRATIONS=false`.
5. Rate limiting: `ThrottlerModule` now has a real default (`THROTTLE_LIMIT`, default 600 per `THROTTLE_TTL` ms, default 60000) per client IP, plus `@StrictThrottle()` (`AUTH_THROTTLE_LIMIT`, default 10 per minute) on register, login, resend-verification, forgot-password, reset-password and admin login. Health routes are exempt. `RATE_LIMIT_ENABLED=false` switches it off. Counters are in memory per node.
5b. Redis removed (API code, dependencies, config, compose files, env examples, CI, scripts, main docs).
6. Storage readiness lives in `modules/health/storage-readiness.ts` (not in `upload.service.ts`, which has uncommitted work, see section 6).
7. `env.validation.ts`/`env.example`: `TRUST_PROXY`, `PG_POOL_MAX` (as `connection_limit`), `READINESS_REQUIRE_STORAGE`, `STORAGE_MOUNT_MARKER`, `JOB_LOCK_ENABLED`, `SHUTDOWN_DRAIN_MS`, `SHUTDOWN_FORCE_EXIT_MS`; `RUN_MIGRATIONS` is read by the entrypoint.

**Status: Phase 1 implemented on this branch (uncommitted), typecheck and `nest build` clean, 26 new tests pass.**

**Rate limiting depends on `TRUST_PROXY`.** The client IP is `req.ip`. Chain: client, WAF, ALB, FE proxy, ALB internal listener, BE. If the hop count is wrong, every user shares one counter and gets throttled together (login: 10 per minute for the whole site). Set `TRUST_PROXY` (CSV of proxy ranges) in the settings file and verify in the pilot with `ha-check.sh ratelimit` from one laptop (429 after about 10 wrong logins) while a second machine is unaffected.

### Phase 2 — Frontend changes (`apps/web`) — implemented and tested locally
1. Added `GET/HEAD /health` (200, no API call) and excluded it from the auth middleware.
2. `API_PROXY_RUNTIME=true` at build (Dockerfile ARG, `docker-compose.prod.frontend.yml` build arg, `next.config.js`) drops the build-time rewrite. `/api/v1/*` is then served by the route handler, which reads `API_BACKEND_URL` of the running container. Unset keeps today's behaviour. Point `API_BACKEND_URL` at the ALB internal listener, never at a host IP.
3. The route handler is now byte-safe: request bodies are forwarded as raw bytes and responses are not parsed as text, so documents and images are not corrupted (the old code used `text()`). The `slms-api:3001` Docker fallback applies only when `API_BACKEND_URL` is unset. `X-Forwarded-For` is passed through unchanged (Next adds the peer).
4. Audit result: the other route handlers (`auth/*`, `admin/*`, OIDC, SSR helpers) already read `API_BACKEND_URL` at run time; no other hard-coded API hosts besides the local-compose fallbacks.

**Local test (built with `API_PROXY_RUNTIME=true`, build-time upstream :19991, run-time upstream :19992, fake backends):** `/health` 200; `/api/v1/*` went to :19992 (run time wins); non-UTF-8 binary response identical; JSON and binary POST bodies arrived byte for byte; 204 preserved; `Set-Cookie` preserved. Without the flag the build-time upstream (:19991) won, as before. Not tested in Docker or behind a real ALB (the Windows build fails at the standalone symlink step, after compilation).

**Rate limiting and `TRUST_PROXY`:** hop counts differ by path (public: client, WAF, ALB, FE; office: no WAF), so use a CSV of the proxy ranges (`172.28.80.0/20,172.28.96.0/20` plus the WAF ranges) instead of a number.

### Phase 3 — Infra files (`infra/`) — DONE (files written; compose validated, scripts syntax-checked, not yet run on a Zone B host)
1. `docker-compose.ha.backend.yml`: no `container_name`, no local postgres, pinned subnet (`SLMS_SUBNET`), ports from env, `STORAGE_HOST_PATH` required, healthcheck on `/api/v1/health/ready`, `stop_grace_period: 30s`.
2. `docker-compose.ha.frontend.yml`: same rules, healthcheck on `/health`.
3. `infra/zone-b-pilot/`: `preflight.sh` (unfilled values, taken ports, subnet vs routes, DB/internet access), `copy-db.sh`, `release.sh be|fe` (build, keep `:prev`, migrate once, rolling replace), `ha-check.sh health|failover|dbdrop|ratelimit`, `lib.sh` (shared). `docker-compose.ha.pilot.yml` adds Mailpit for the pilot.
4. `infra/env.example.ha.*` with the same keys for staging and production; no IPs.

### Phase 4 — Tests — DONE (local, two BE containers + one Postgres + nginx stand-in for the ALB; FE tier not run locally)
1. Unit/integration: advisory lock (two concurrent runs, one executes), `ready` 503 cases, trust-proxy IP.
2. Two-node local test: two BE containers on one DB and one storage folder, nginx in front. Results: both nodes healthy with the storage marker check on; `ha-check.sh failover` 60/60 OK while api-1 was stopped; `dbdrop` recovered in 2 s without a restart; `ratelimit` reached 429 (counters are per node, so the effective limit is up to 2x; the script sends 25 requests). Real-Postgres lock test: `job-lock.integration.spec.ts` (needs `TEST_DATABASE_URL`, skipped otherwise): one of two nodes runs the job, lock released after success or error.

### Phase 5 — Zone B pilot (isolated), then ALB test hostname — PREPARED, NOT EXECUTED (runbook: `HA-ZONE-B-PILOT-RUNBOOK.md`; Infra questions: `HA-ZONE-B-INFRA-REQUEST.md`; needs Infra answers and your access to Zone B)
Follow section 5 below.

## 4. Checklist

### A. Readiness (R1–R10)
- [ ] R1 `TRUST_PROXY` added; throttling keyed on the real client IP; no TLS in the app
- [ ] R2 FE image identical on both nodes; no `container_name`, no host-IP port binds
- [ ] R3 FE image built with `API_PROXY_RUNTIME=true`; BE serves only `/api/v1/*` + health (`curl http://<BE>:<port>/` returns 404); FE proxies `/api` at runtime to the ALB internal listener
- [ ] R4 No state in memory or on local disk (throttler moved or accepted); uploads on the Synology mount, same path on both BEs
- [ ] R5 Expiry job runs once across nodes (advisory lock tested with two nodes)
- [x] R6 Redis removed (code, deps, compose, env); nothing to fail over
- [ ] R7 DB by hostname with TLS; app recovers after `pg_terminate_backend`; migrations run once
- [ ] R8 No fixed IPs in code/config; Docker subnet pinned and registered
- [ ] R9 Fresh server + image + env starts the app; settings under `/opt/slms-pilot/`
- [ ] R10 Staging and production env files have identical keys

### B. Also required
- [ ] BE `/health/live` and `/health/ready` (503 on DB, mount or shutdown); FE `/health`
- [ ] Graceful stop: ready fails, in-flight requests finish, pool closes, exit within ~25 s
- [ ] Connection budget: `connection_limit` x BE containers fits RDS `max_connections`
- [ ] JWT secrets identical on all nodes and not defaults
- [ ] Hostnames, CORS origins, redirect and OIDC URLs all from env; list sent to Infra
- [ ] Cookie `Secure` behaviour verified over the ALB HTTP listener

### C. Pilot isolation (Zone B)
- [ ] `docker ps -a` and `crontab -l` clean on both Zone B nodes
- [ ] Own database (`slms_pilot`) restored from a production dump on the staging RDS
- [ ] Mailpit for e-mail, UI on `127.0.0.1:8025` only
- [ ] Hub SSO off (`OIDC_*` unset); testers use a local password
- [ ] Own Synology folder (never the production share)
- [ ] Ports checked with `ss -ltn`; Docker subnet checked against routes
- [ ] Settings in `/opt/slms-pilot/`; no secrets in Git; no secrets copied from Zone A

### D. Pilot tests (keep the output)
- [ ] App checks inside the image pass
- [ ] Failover: loop requests through the FE, stop one BE container, none fail (PM: 80 of 80)
- [ ] DB drop: kill DB sessions, next request works
- [ ] Upload on node 1, download on node 2
- [ ] Expiry job triggered: Mailpit shows each e-mail once
- [ ] Rate limiting: 11 rapid wrong logins from one laptop get 429; a second client (other IP) is unaffected; run `ha-check.sh ratelimit` from both clients to prove it
- [ ] Write-up sent to the HA lead

### E. ALB onboarding (test hostname)
- [ ] Server group `slms-web` with both FE servers, `HEAD /health`, timeout 2 s, interval 2 s, thresholds 2, drain 30 s, no persistence
- [ ] Listener rule on HTTP:80 for the test hostname; default action untouched
- [ ] Internal listener (FE-only port) to BE group, `GET /health/ready`, same health settings, request timeout 120 s, idle timeout 75 s; FE nginx/proxy keepalive shorter (about 10 s)
- [ ] Security groups: FE port from `172.28.80.0/20` and `172.28.96.0/20`; BE ports only from the ALB; ALB group with Allow then Deny
- [ ] Hosts-file test from office/VPN; 40 marked requests split across both FEs; one FE stopped and the app still loads
- [ ] Remove the hosts line afterwards; clean up the pilot (drop DB, dumps, containers, `/opt/slms-pilot/`)

## 5. Zone B pilot runbook (summary)

1. On both nodes: `docker ps -a`, `crontab -l`; stop anything copied from Zone A.
2. Clone the repo to `/opt/slms`, check out `feature/ha-zone-b`; copy example settings to `/opt/slms-pilot/` and fill them.
3. `preflight.sh be|fe`.
4. `copy-db.sh` (create empty `slms_pilot`, dump production, restore).
5. `release.sh be`, then `release.sh fe` (migrations run once).
6. Create a local tester account; run section D checks; write up; clean up.

## 6. Open points and cautions

- Uncommitted changes carried onto this branch from `chore/apsara-db-prod-cutover` (Synology storage and ApsaraDB work): `public.controller.ts`, `upload.service.ts`, `docker-compose.prod.backend.yml`, `env.example.backend`, `PROD_DEPLOY_PUTTY_DETAILED.md`. Review and commit them separately before HA edits touch the same files.
- Pilot values still to fill: FE/BE ports, Docker `/24`, ALB internal listener port, test hostname.
- Status per the guideline: production cutover waits on the Zone B Synology route and the WAF.
- API Gateway: SLMS has no external-system callers identified; list routes only if any exist.
