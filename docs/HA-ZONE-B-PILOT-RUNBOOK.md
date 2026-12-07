# SLMS — Zone B pilot runbook (Phase 5)

Run these steps yourself on the Zone B servers (PuTTY). Nothing here has been run on Zone B yet: Phases 1–4 were verified locally only (see `HA-ZONE-B-PLAN.md`).
Machine labels: **[BE-B]** the Zone B backend node, **[FE-B]** the Zone B frontend node, **[LOCAL]** your laptop.
Two-zone note: the pilot runs on Zone B only. Zone A and production stay untouched. Do not copy any file or secret from Zone A.

Before you start, Infra must have answered `HA-ZONE-B-INFRA-REQUEST.md` (ports, subnets, ALB internal listener, test hostname, Synology folder, SNAT).

## 0. Stop conditions
Stop and ask the HA lead if any of these is true: `docker ps -a` shows containers you did not start; `crontab -l` has entries; the pilot database name does not contain `pilot`; the storage folder is the production share; `preflight.sh` fails.

## 1. Clean-state check [BE-B] and [FE-B]
```bash
docker ps -a
crontab -l
ss -ltn
ip route
```
Write down what you see. Stop anything that was copied from Zone A (ask first).

## 2. Get the code [BE-B] and [FE-B]
```bash
sudo mkdir -p /opt/slms && sudo chown $USER /opt/slms
git clone <repo-url> /opt/slms && cd /opt/slms
git checkout feature/ha-zone-b && git log --oneline -3
```

## 3. Settings (outside Git) [BE-B]
```bash
sudo mkdir -p /opt/slms-pilot && sudo chown $USER /opt/slms-pilot
cp infra/env.example.ha.backend /opt/slms-pilot/backend.env
chmod 600 /opt/slms-pilot/backend.env
nano /opt/slms-pilot/backend.env
```
Fill every `CHANGE_ME`:
- `BE_PORT_1`, `BE_PORT_2`, `SLMS_SUBNET`: from Infra (checked free).
- `DATABASE_URL`: the pilot database on the **staging** RDS, name `slms_pilot`, `sslmode=require`, URL-encoded password.
- `JWT_SECRET`, `JWT_REFRESH_SECRET`, `JWT_ADMIN_SECRET`: new, `openssl rand -base64 64` each. Never reuse Zone A or production values.
- `CORS_ORIGIN`: `http://<test hostname>`.
- `TRUST_PROXY`: CSV of the ALB/FE ranges plus the WAF ranges Infra gives you. Wrong value = all users share one rate-limit counter.
- `STORAGE_HOST_PATH`: the **pilot** Synology folder, mounted at the same path on both BE nodes. Create the marker once: `touch <path>/.slms-mounted`.
- Keep `SMTP_HOST=mailpit`, `REGISTRATION_DOMAIN_RESTRICTION_ENABLED=false`, `SESSION_COOKIE_SECURE=false` (HTTP test hostname), `OIDC_*` empty.

[FE-B]: `cp infra/env.example.ha.frontend /opt/slms-pilot/frontend.env`, `chmod 600`, then fill `FE_PORT`, `SLMS_SUBNET` (a different /24 if the FE and BE share a host), and `API_BACKEND_URL` (the ALB internal listener name and port, never localhost or an IP).

## 4. Pre-flight
```bash
infra/zone-b-pilot/preflight.sh be     # on BE-B
infra/zone-b-pilot/preflight.sh fe     # on FE-B
```
Every line must be OK. Fix, rerun. Do not go on with a FAIL.

## 5. Pilot database [BE-B]
1. Ask the DBA (or use the staging RDS console) to create an empty `slms_pilot` database.
2. Make a dump with the existing script (`scripts/migrate-prod-to-staging.sh dump`), keep it in a private folder.
3. `infra/zone-b-pilot/copy-db.sh /path/to/dump.sql.gz` (refuses non-pilot or non-empty databases).
4. Delete the dump when the pilot ends. It holds real user data.

## 6. Release
Migrations run **once**, on the first backend node only.
```bash
infra/zone-b-pilot/release.sh be --migrate     # BE-B, first node
infra/zone-b-pilot/release.sh fe               # FE-B
infra/zone-b-pilot/ha-check.sh health
```
If the Zone B pilot also has a second BE node, run `release.sh be` (no `--migrate`) there.
Rollback if needed: `release.sh be|fe --rollback`.

## 7. Tester accounts
Testers register in the UI (any e-mail works in the pilot), then open the verification link in Mailpit. Read mail through an SSH tunnel to `127.0.0.1:8025` on BE-B:
```powershell
ssh -L 8025:127.0.0.1:8025 <user>@<BE-B>
```
Then open `http://localhost:8025` on [LOCAL].

## 8. Pilot tests (keep the output of each)
| # | Test | How | Pass |
|---|------|-----|------|
| 1 | Health | `ha-check.sh health` | all 200 |
| 2 | Failover | `FE_URL=http://127.0.0.1:<FE_PORT> ha-check.sh failover 80` | at most 2 of 80 fail (PM expects 80/80 through the ALB) |
| 3 | DB drop | `ha-check.sh dbdrop` | recovers without restart |
| 4 | Upload on node 1, download on node 2 | upload a file through the UI, then stop `api-1` and download it | file identical, no 404 |
| 5 | Rate limit, one client | `ha-check.sh ratelimit http://<test hostname>` from [LOCAL] | 429 reached |
| 6 | Rate limit, two clients | run it from a second machine at once | second machine is **not** throttled by the first |
| 7 | Expiry job, one run only | the job runs at 01:00 on both nodes; next morning Mailpit must show each e-mail once, and the audit log one `expiry-notification-check` row. There is no HTTP trigger, so this is checked overnight | each mail once |
| 8 | Cookies over HTTP | log in on the test hostname; refresh; still logged in | OK |

Send the write-up (outputs plus the clean-state notes) to the HA lead.

## 9. ALB test hostname (after step 8 passes, with Infra)
Follow checklist section E in `HA-ZONE-B-PLAN.md`. Health URLs behind the app prefix: FE `HEAD /health`; BE `GET /api/v1/health/ready` (the guideline's `/health/ready` plus the `/api/v1` global prefix). Then:
1. Add a hosts-file line on [LOCAL] for the test hostname only.
2. Open the site; send 40 marked requests; confirm both FEs answer.
3. Stop one FE container; the app still loads.
4. Remove the hosts line.

## 10. Clean-up
```bash
cd /opt/slms
docker compose --env-file /opt/slms-pilot/backend.env -f infra/docker-compose.ha.backend.yml -f infra/docker-compose.ha.pilot.yml down
docker compose --env-file /opt/slms-pilot/frontend.env -f infra/docker-compose.ha.frontend.yml down
```
Then drop `slms_pilot`, delete dumps, remove `/opt/slms-pilot/`, and tell Infra which ports and subnet are free again.
