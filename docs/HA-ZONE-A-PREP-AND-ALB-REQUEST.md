# SLMS — Zone A Test preparation and ALB request

Status 8 Dec 2026: Zone B pilot is deployed (FE `172.28.96.50:3170`, BE `172.28.96.51:16051/16052`). One instance for Zone A is ready. Guideline v4 (phases 1–9) puts one FE and one BE container per zone; replace `<ZA-FE>` / `<ZA-BE>` below with the Zone A instance address(es) (guideline test example: FE `172.28.85.50`, BE `172.28.85.51`).
If one Zone A instance runs both tiers, use the same address for both and different ports.

## Part 1 — Prepare Zone A (App team)

### 1. Check the server (same four commands as Zone B)
```bash
hostname; ip -4 addr show eth0 | grep inet      # first line must be the server you meant
docker ps -a; crontab -l; ss -ltn; ip route
ip route get 172.30.1.94                        # Synology: must say "via <Zone A gateway> dev eth0"
ip route get 172.30.61.190                      # any office laptop: via <gateway> dev eth0, never dev br-...
```
Stop and ask the HA lead if it is a clone of production (guideline phase 2 step 1): stopped production containers, host nginx, copied cron lines or `/etc/fstab` mounts.
Send me the output and I will pick the free ports and Docker /24 for Zone A.

### 2. Code and settings
```bash
cd /opt && git clone git@github.com:dwsitproject-hub/sustainability-portal.git
cd sustainability-portal && git checkout feature/ha-zone-b
sudo mkdir -p /opt/slms-pilot && sudo chmod 700 /opt/slms-pilot
```
Copy the settings from Zone B and change **only** what differs (guideline phase 5 step 4):

| Key | Zone A BE | Rule |
|-----|-----------|------|
| `BIND_ADDR` | `<ZA-BE>` | the server's own IP |
| `BE_PORT_1` | free port from step 1 | a single backend container per server in the final layout |
| `BE_PORT_2` | unused here | the Zone A node runs one container; start only `api-1` (see below) |
| `SLMS_SUBNET` | a free /24 | from preflight on this server |
| `SMTP_HOST` | `172.28.96.51` | Zone B BE runs the shared Mailpit; no mail catcher on Zone A |
| `MAILPIT_SMTP_BIND` | not used | only on Zone B (set it there to `172.28.96.51`) |
| `JWT_SECRET`, `JWT_REFRESH_SECRET`, `JWT_ADMIN_SECRET` | **identical to Zone B** | else a sign-in in one zone is rejected by the other |
| `DATABASE_URL`, `CORS_ORIGIN`, `TRUST_PROXY`, `PG_POOL_MAX` | identical to Zone B | one shared database |
| `STORAGE_HOST_PATH` | the **same path as Zone B** | same Synology folder on both backends |

FE Zone A: `BIND_ADDR=<ZA-FE>`, `FE_PORT`, `SLMS_SUBNET`, and the same `API_BACKEND_URL` as Zone B. Settings files: `chmod 600`.

### 3. Shared files (same folder as Zone B)
Zone B uses `/mnt/synology-apps/dev/SLMS-PILOT` (the `APPs` share mounted at `/mnt/synology-apps`). Zone A needs the same path:
```bash
findmnt /mnt/synology-apps || echo "not mounted: ask Infra or follow guideline phase 3 (fstab, nofail, noserverino)"
ls -la /mnt/synology-apps/dev/SLMS-PILOT
```
Done when a file created on one backend is listed on the other:
```bash
touch /mnt/synology-apps/dev/SLMS-PILOT/from-zone-a     # then ls on Zone B, then rm
```

### 4. Mailpit on Zone B for the Zone A backend
On BE Zone B set `MAILPIT_SMTP_BIND=172.28.96.51` in `backend.env`, then `bash infra/zone-b-pilot/release.sh be` (recreates Mailpit with SMTP published on the private IP). Infra opens TCP 1025 on BE Zone B from `<ZA-BE>/32` only (request item 6).

### 5. Pre-flight and release
```bash
bash infra/zone-b-pilot/preflight.sh be     # or fe
bash infra/zone-b-pilot/release.sh be       # NO --migrate: migrations ran once on Zone B
```
Run the backend release without `--migrate`. On the Zone A backend start only one container:
```bash
docker compose --env-file /opt/slms-pilot/backend.env -f infra/docker-compose.ha.backend.yml up -d --no-deps api-1
```
(`release.sh` currently recreates both `api-1` and `api-2`; for a one-container node stop `api-2` afterwards, or tell me and I will add a `SERVICES` option.)
Check: `curl -s http://<ZA-BE>:<port>/api/v1/health/ready`, and `/` and `/docs` must be 404.

Phase done when both backends and both frontends answer health, and a file created on one backend is visible on the other.

## Part 2 — Request to Infra: ALB (send now, in parallel)

Do not wait for Zone A. Servers can be added to a group later.

| # | Item | Value |
|---|------|-------|
| 1 | Server group `slms-web` | FE Zone A `<ZA-FE>:<FE port>` and FE Zone B `172.28.96.50:3170`, weight 100 each. Health check HTTP **HEAD `/health`**, timeout 2 s, interval 2 s, healthy 2, unhealthy 2, `http_2xx` only. Connection draining on, 30 s. Session persistence off |
| 2 | Server group `slms-api` | BE Zone A `<ZA-BE>:<BE port>` and BE Zone B `172.28.96.51:16051` (add `16052` only if both Zone B containers stay), weight 100. Health check HTTP **GET `/api/v1/health/ready`**, same 2 s / 2 s / 2 / 2, `http_2xx`, draining on 30 s. Note the `/api/v1` prefix |
| 3 | Internal listener | HTTP, a port reserved for SLMS (PM uses 13000; please assign, I suggest 13300), name `slms-api-internal`, default action forward to `slms-api`. Request timeout 120 s, idle timeout 75 s, X-Forwarded-For add |
| 4 | ALB security group (the ALB's own group) | Priority 1 Allow TCP `<port>` from `<ZA-FE>/32`; priority 1 Allow from `172.28.96.50/32`; priority 100 **Deny** TCP `<port>` from `0.0.0.0/0`. Do not put the Deny in the shared KPN-EUP group |
| 5 | Hostname rule on HTTP:80 | Domain `slms-pilot.kpndomain.com` forward to `slms-web`. Leave the default action alone. No DNS record; testers use a hosts-file line |
| 6 | Server security group | FE port from `172.28.80.0/20` and `172.28.96.0/20` (ALB). BE ports from `172.28.80.0/20` and `172.28.96.0/20`. **Optional:** FE port `3170` and BE ports from `172.30.0.0/16` (office) for direct admin tests. TCP 1025 on BE Zone B from `<ZA-BE>/32` |
| 7 | RDS whitelist | `<ZA-BE>` on the staging RDS (connection budget: 2 backends x `PG_POOL_MAX` must fit `max_connections`) |
| 8 | Port and Docker subnet register | Zone B FE `3170`, BE `16051/16052`, subnets `192.168.253.0/24` (FE) and `192.168.248.0/24` (BE). Zone A values to follow |
| 9 | Synology | SMB access from `<ZA-BE>` to the `APPs` share, folder `dev/SLMS-PILOT` |
| 10 | Answer back | The ALB-Local addresses (guideline test values 172.28.92.68 in Zone A, 172.28.103.207 in Zone B) and the internal listener port, for `API_BACKEND_URL` |

After Infra answers, set on both frontends `API_BACKEND_URL=http://<ALB address>:<internal port>`, then run the Phase 7 checks and tests T1–T11 from the guideline.
