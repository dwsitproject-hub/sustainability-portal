# SLMS — Zone B pilot runbook (Phase 5)

Run these steps yourself on the Zone B servers (PuTTY). Phases 1–4 were verified locally; Phase 5 is being run on Zone B now (updated 8 Dec 2026 with what the first runs showed).
Machine labels: **[BE-B]** backend node 172.28.96.51, **[FE-B]** frontend node 172.28.96.50, **[LOCAL]** your laptop.
The pilot runs on Zone B only. Zone A and production stay untouched. Do not copy any file or secret from Zone A.

Before you start, Infra answers `HA-ZONE-B-INFRA-REQUEST.md` (ports, subnets, ALB internal listener, test hostname, NAS folder, WAF ranges).

## How to run the scripts
- The repo on both nodes is `/opt/sustainability-portal`. Always run from there:
  ```bash
  cd /opt/sustainability-portal
  bash infra/zone-b-pilot/preflight.sh be
  ```
  `bash <path>` avoids "command not found" and missing execute-bit errors. `/opt/slms-pilot` holds only settings; it is not a Git repo and the scripts are not there.
- Update the code with `git pull` **in `/opt/sustainability-portal`**, on branch `feature/ha-zone-b` (`git branch --show-current`).
- Settings are read from `/opt/slms-pilot/backend.env` and `frontend.env` (override with `SLMS_ENV_DIR`).

## 0. Stop conditions
Stop and ask the HA lead if: `docker ps -a` shows SLMS containers you did not start; `crontab -l` has SLMS entries; `STORAGE_HOST_PATH` is the production folder; `DATABASE_URL` points at the production database; `preflight.sh` shows a FAIL.

**These shared hosts already run production SLMS. Never touch it:**
- [FE-B] `slms-web-prod` on port 8000.
- [BE-B] `slms-api-prod` (8001), `slms-postgres-prod` (5000, local production database), `slms-redis-prod`, documents in `/mnt/synology/SUSTAINABILITY-PORTAL`.
The pilot uses its own project names (`slms-pilot-*`), images (`slms-api:ha`, `slms-web:ha`) and ports, so it does not collide.

## 1. Clean-state check [BE-B] and [FE-B] (done 7 Dec)
```bash
docker ps -a; crontab -l; ss -ltn; ip route
```
Result: other apps' containers and cron lines only (jps lines are disabled with `#DISABLED-ON-ZONE-B`); no SLMS cron. Foreign containers are expected on these hosts.

## 2. Get the code [BE-B] and [FE-B]
```bash
cd /opt/sustainability-portal
git fetch origin && git checkout feature/ha-zone-b && git pull
git log --oneline -3
```

## 3. Settings (outside Git)
```bash
sudo mkdir -p /opt/slms-pilot && sudo chown $USER /opt/slms-pilot
cp infra/env.example.ha.backend /opt/slms-pilot/backend.env     # BE-B
chmod 600 /opt/slms-pilot/backend.env && nano /opt/slms-pilot/backend.env
```
Values for the pilot ([BE-B]):

| Key | Value / rule |
|-----|--------------|
| `BE_PORT_1`, `BE_PORT_2` | `16051`, `16052` (free on BE-B; Infra to confirm) |
| `BIND_ADDR` | `172.28.96.51`, like the other pilots on this node |
| `SLMS_SUBNET` | `192.168.248.0/24` (no overlap with any BE-B route; Infra to register) |
| `DATABASE_URL` | The **staging** database you already use, host must be the staging server, never the production RDS or `slms-postgres-prod`. Add `&sslmode=require` if the server has TLS |
| `JWT_SECRET`, `JWT_REFRESH_SECRET`, `JWT_ADMIN_SECRET` | New, unique, `openssl rand -base64 64` each. Never reuse Zone A or production values |
| `CORS_ORIGIN` | The address users type: `http://<test hostname>`, no trailing slash, no port if 80. To also test direct on the FE node use `CORS_ORIGINS=http://<test hostname>,http://172.28.96.50:3170` (CORS_ORIGINS wins when set) |
| `TRUST_PROXY` | CSV of proxy ranges (not hop counts): ALB ranges `172.28.80.0/20,172.28.96.0/20`, plus Zone A FE range and the WAF/Cloudflare ranges from Infra. Missing hop = everyone shares one rate-limit counter |
| `STORAGE_HOST_PATH` | See section 3a |
| `SMTP_HOST` etc. | Keep `mailpit` (no real mail), `REGISTRATION_DOMAIN_RESTRICTION_ENABLED=false`, `SESSION_COOKIE_SECURE=false`, `OIDC_*` empty |

[FE-B]: `cp infra/env.example.ha.frontend /opt/slms-pilot/frontend.env`, `chmod 600`, then set `FE_PORT=3170`, `BIND_ADDR=172.28.96.50`, `SLMS_SUBNET=192.168.253.0/24`, `API_BACKEND_URL` = the ALB internal listener name and port (never localhost or an IP).

### 3a. Document storage
`STORAGE_HOST_PATH` is the folder on the server where uploads are saved; the container sees it as `/app/storage`. It must be on the NAS, the same path on every backend node, and **not** the production folder.
- BE-B mounts (CIFS from the NAS): `/mnt/synology-apps` (the whole `APPs` share), `/mnt/pm-pilot-nas` (`APPs/dev/PM-PILOT`), pct, PM, ECR. Pilot convention is `APPs/dev/<APP>-PILOT`.
- **Preferred:** Infra creates `APPs/dev/SLMS-PILOT` and mounts it at the same path on both BE nodes.
- **Use now:** a subfolder of the existing mount:
  ```bash
  ls -la /mnt/synology-apps/dev
  sudo mkdir -p /mnt/synology-apps/dev/SLMS-PILOT
  sudo touch /mnt/synology-apps/dev/SLMS-PILOT/.slms-mounted
  ```
  then `STORAGE_HOST_PATH=/mnt/synology-apps/dev/SLMS-PILOT`. The container only sees that subfolder. Zone A needs the same path for the cross-zone upload test.
- No NAS yet: a local folder (e.g. `/opt/slms-pilot/storage` plus the marker) works, but both containers share one host, so the upload-node-1 / download-node-2 test proves nothing across zones. Repeat it with the NAS.
- CIFS permissions depend on the mount's uid/gid/modes; pre-flight checks as root. If readiness fails after release, send `ls -ln <folder>` and `findmnt -o OPTIONS /mnt/synology-apps`.
- Side finding: production `/mnt/synology/SUSTAINABILITY-PORTAL` is not in the CIFS mount list. Check `findmnt /mnt/synology/SUSTAINABILITY-PORTAL`; empty output means production documents may be on local disk. Raise with Infra.

## 4. Pre-flight
```bash
bash infra/zone-b-pilot/preflight.sh be      # BE-B
bash infra/zone-b-pilot/preflight.sh fe      # FE-B
```
Every FAIL must be fixed. NOTE lines are informational:
- other containers running / crontab entries: expected on shared hosts;
- `DATABASE_URL has no sslmode=require`: connection works but TLS is not forced;
- database not named "pilot": **you** confirm it is staging. Check the host without printing the password:
  ```bash
  grep '^DATABASE_URL' /opt/slms-pilot/backend.env | sed -E 's#://[^@]*@#://***@#'
  ```
The subnet check is a real CIDR overlap check against `ip route`.

## 5. Database
The pilot reuses the existing staging database (no restore). `release.sh be --migrate` runs `prisma migrate deploy` against it and brings its schema up to this branch; this branch adds no migrations of its own, but anything else using that staging database sees the same schema.
Only if you use a fresh empty pilot database: `bash infra/zone-b-pilot/copy-db.sh <dump>` (refuses non-empty databases, and names without "pilot" unless `PILOT_DB_ALLOW_NAME` is set). Delete any dump afterwards; it holds real data.

## 6. Release
Migrations run **once**, on the first backend node only.
```bash
bash infra/zone-b-pilot/release.sh be --migrate     # BE-B
bash infra/zone-b-pilot/release.sh fe               # FE-B
bash infra/zone-b-pilot/ha-check.sh health
```
`release.sh` runs pre-flight first and stops on a FAIL. Rollback: `release.sh be|fe --rollback`. A second BE node: `release.sh be` without `--migrate`.

## 7. Tester accounts
Testers register in the UI (any e-mail works in the pilot) and open the verification link in Mailpit. Mailpit UI is on `127.0.0.1:8025` of BE-B:
```powershell
ssh -L 8025:127.0.0.1:8025 <user>@172.28.96.51
```
then `http://localhost:8025` on [LOCAL].

## 8. Pilot tests (keep the output of each)
| # | Test | How | Pass |
|---|------|-----|------|
| 1 | Health | `ha-check.sh health` | all 200 |
| 2 | Failover | `FE_URL=http://172.28.96.50:3170 ha-check.sh failover 80` | at most 2 of 80 fail |
| 3 | DB drop | `ha-check.sh dbdrop` | recovers without restart |
| 4 | Upload on node 1, download on node 2 | upload in the UI, stop `api-1`, download | same file, no 404 |
| 5 | Rate limit, one client | `ha-check.sh ratelimit http://<test hostname>` from [LOCAL] | 429 reached (counters are per node: effective limit up to 2x; the script sends 25 requests) |
| 6 | Rate limit, two clients | second machine at the same time | second machine not throttled |
| 7 | Expiry job, one run only | job runs at 01:00 on both nodes; next morning Mailpit shows each e-mail once and the audit log has one `expiry-notification-check` row (no HTTP trigger exists) | each mail once |
| 8 | Cookies over HTTP | log in on the test hostname, refresh | still logged in |

`ha-check.sh` probes `BIND_ADDR` (not 127.0.0.1) when it is set. Send the write-up to the HA lead.

## 9. ALB test hostname (after step 8, with Infra)
Checklist section E in `HA-ZONE-B-PLAN.md`. Health: FE `HEAD /health`; BE `GET /api/v1/health/ready` (the guideline's `/health/ready` plus the `/api/v1` prefix). Then a hosts-file line on [LOCAL], 40 marked requests split across both FEs, stop one FE and confirm the app still loads, remove the hosts line.

## 10. Clean-up
```bash
cd /opt/sustainability-portal
docker compose --env-file /opt/slms-pilot/backend.env -f infra/docker-compose.ha.backend.yml -f infra/docker-compose.ha.pilot.yml down
docker compose --env-file /opt/slms-pilot/frontend.env -f infra/docker-compose.ha.frontend.yml down
```
Then remove the pilot storage folder, any dumps and `/opt/slms-pilot/`, and tell Infra which ports and subnets are free again. The staging database is yours; decide whether to restore its previous state.

## Troubleshooting seen so far
| Symptom | Cause / fix |
|---------|-------------|
| `preflight.sh: command not found` | run `bash infra/zone-b-pilot/preflight.sh be` from `/opt/sustainability-portal` |
| `Permission denied` from `release.sh` | fixed in `c13a697`; `git pull` |
| `bash: infra/zone-b...: No such file` | wrong folder; you were in `/opt/slms-pilot` |
| `STORAGE_HOST_PATH ... does not exist` | the path was a guess; use a real NAS folder (3a) |
| Subnet FAIL on shared host | fixed (real CIDR overlap); `git pull` |
