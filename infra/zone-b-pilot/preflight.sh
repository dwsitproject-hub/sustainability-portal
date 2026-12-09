#!/usr/bin/env bash
# Pre-flight check before the first deploy on a Zone B node. Fails (exit 1) on:
#   unfilled values, taken ports, a Docker subnet that clashes with a route, missing Internet,
#   unreachable database, missing storage share or marker, leftovers copied from another zone.
#
# Usage:  infra/zone-b-pilot/preflight.sh be|fe
set -euo pipefail
# shellcheck source=lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
select_tier "${1:-}"

FAILS=0
ok()   { echo -e "  ${GREEN}OK${NC}    $*"; }
bad()  { echo -e "  ${RED}FAIL${NC}  $*"; FAILS=$((FAILS + 1)); }
note() { echo -e "  ${YELLOW}NOTE${NC}  $*"; }

echo "Pre-flight ($TIER) using $ENV_FILE"

echo "1. Settings"
if grep -nE '=CHANGE_ME' "$ENV_FILE" >/dev/null; then
  bad "unfilled values: $(grep -E '=CHANGE_ME' "$ENV_FILE" | cut -d= -f1 | tr '\n' ' ')"
else ok "no CHANGE_ME left"; fi
[ "$(stat -c '%a' "$ENV_FILE" 2>/dev/null || echo 600)" -le 640 ] && ok "file permissions" || bad "chmod 600 $ENV_FILE"
case "$ENV_FILE" in "$REPO_ROOT"/*) bad "settings are inside the git checkout; move them to $SLMS_ENV_DIR" ;; *) ok "settings outside the checkout" ;; esac

echo "2. Docker and leftovers"
docker info >/dev/null 2>&1 && ok "docker daemon reachable" || bad "docker daemon not reachable"
RUNNING="$(docker ps --format '{{.Names}}' | grep -vE '^(slms-pilot|slms-ha)' || true)"
[ -z "$RUNNING" ] && ok "no foreign containers running" || note "other containers running (expected if the host serves other apps): $(echo "$RUNNING" | tr '\n' ' ')"
if crontab -l 2>/dev/null | grep -vE '^\s*(#|$)' | grep -q .; then
  note "crontab has entries; confirm none were copied from Zone A: $(crontab -l | grep -vE '^\s*(#|$)' | wc -l) line(s)"
else ok "crontab empty"; fi

echo "3. Ports"
if [ "$TIER" = "be" ]; then PORTS="$(get_env BE_PORT_1) $(get_env BE_PORT_2)"; else PORTS="$(get_env FE_PORT)"; fi
for p in $PORTS; do
  case "$p" in ''|*[!0-9]*) bad "port '$p' is not a number"; continue ;; esac
  if ss -ltn 2>/dev/null | awk '{print $4}' | grep -qE "[:.]$p$"; then
    # Our own container from a previous run is fine.
    docker ps --format '{{.Ports}}' | grep -q ":$p->" && note "port $p is used by an SLMS container already" || bad "port $p is already in use"
  else ok "port $p is free"; fi
done

echo "4. Docker subnet"
SUBNET="$(get_env SLMS_SUBNET)"
if echo "$SUBNET" | grep -qE '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+/[0-9]+$'; then
  IFS=. read -r a b _ _ <<<"${SUBNET%/*}"
  if [ "$a" = "172" ] && [ "$b" -ge 16 ] && [ "$b" -le 31 ]; then bad "$SUBNET lies inside 172.16.0.0/12 (VPC range)"; else ok "$SUBNET is outside 172.16.0.0/12"; fi
  CLASH=""
  while read -r r; do
    [ -z "$r" ] || [ "$r" = "default" ] && continue
    cidr_overlap "$SUBNET" "$r" && CLASH="$CLASH $r"
  done < <(ip route 2>/dev/null | awk '{print $1}' | sort -u)
  # Our own project's bridge may already hold this subnet; that is fine, anything else is a clash.
  OWN="$(docker network ls --filter "label=com.docker.compose.project=$(get_env COMPOSE_PROJECT)" -q | xargs -r docker network inspect -f '{{range .IPAM.Config}}{{.Subnet}} {{end}}' 2>/dev/null || true)"
  for r in $CLASH; do case " $OWN " in *" $r "*) ;; *) BADCLASH="${BADCLASH:-} $r" ;; esac; done
  if [ -n "${BADCLASH:-}" ]; then bad "$SUBNET overlaps existing route(s):$BADCLASH"; else ok "no route overlaps $SUBNET"; fi
else bad "SLMS_SUBNET is not a CIDR: '$SUBNET'"; fi

echo "5. Internet"
curl -fsS -m 8 -o /dev/null -I https://registry-1.docker.io/v2/ 2>/dev/null || [ "$(curl -s -m 8 -o /dev/null -w '%{http_code}' https://registry-1.docker.io/v2/ || true)" = "401" ] \
  && ok "Docker registry reachable" || bad "no Internet access (SNAT entry for this zone's vSwitch?)"
git -C "$REPO_ROOT" ls-remote --heads origin >/dev/null 2>&1 && ok "git remote reachable" || bad "git remote not reachable"

if [ "$TIER" = "be" ]; then
  echo "6. Database"
  URL="$(pg_url "$(get_env DATABASE_URL)")"
  DB="${URL%%\?*}"; DB="${DB##*/}"
  echo "$URL" | grep -qE 'sslmode=(require|verify)' && ok "TLS requested (sslmode)" || note "DATABASE_URL has no sslmode=require (traffic to the database is not forced to use TLS)"
  case "$DB" in *pilot*) ok "database name '$DB' looks like a pilot database" ;; *) note "database '$DB' is not named like a pilot database. Confirm it is STAGING, not production; release.sh --migrate will change its schema." ;; esac
  if docker run --rm "$PG_IMAGE" pg_isready -d "$URL" -t 8 >/dev/null 2>&1; then ok "database reachable"; else bad "database not reachable from this host"; fi

  echo "7. Document storage"
  SH="$(get_env STORAGE_HOST_PATH)"; MK="$(get_env STORAGE_MOUNT_MARKER)"
  if [ -d "$SH" ]; then
    FST="$(findmnt -n -o FSTYPE -T "$SH" 2>/dev/null || true)"
    case "$FST" in
      cifs|smb3|nfs|nfs4) ok "$SH is on a network share ($FST)" ;;
      *) if [ "$(get_env STORAGE_ALLOW_LOCAL)" = "true" ]; then note "$SH is on local disk ($FST): uploads will NOT be shared between nodes (STORAGE_ALLOW_LOCAL=true)"
         else bad "$SH is on local disk ($FST), not the Synology. Mount the share first. A marker file created by hand on the local disk proves nothing (set STORAGE_ALLOW_LOCAL=true only for a single-node test)"; fi ;;
    esac
    [ -w "$SH" ] && ok "writable" || bad "not writable by this user"
    [ -z "$MK" ] || { [ -e "$SH/$MK" ] && ok "marker $MK present" || bad "marker $SH/$MK missing (create it on the share once)"; }
  else bad "STORAGE_HOST_PATH '$SH' does not exist"; fi
else
  echo "6. Backend address"
  AB="$(get_env API_BACKEND_URL)"
  if echo "$AB" | grep -qE '^https?://(localhost|127\.)'; then bad "API_BACKEND_URL '$AB' is localhost; use the ALB internal listener address"
  elif ! echo "$AB" | grep -qE '^https?://[^/]+:[0-9]+'; then bad "API_BACKEND_URL '$AB' needs the scheme and the listener port, e.g. http://<ALB private address>:13500"
  elif echo "$AB" | grep -qE '^https?://[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+'; then note "API_BACKEND_URL uses an address ($AB): fine if it is the ALB's PRIVATE address (internal listener), never a backend server or a public EIP"
  else ok "API_BACKEND_URL is a name"; fi
  curl -s -m 8 -o /dev/null "$AB/api/v1/health/live" && ok "ALB internal listener answers" || note "ALB internal listener not answering yet (set it up before the pilot tests)"
fi

echo
if [ "$FAILS" -eq 0 ]; then log "pre-flight passed"; else die "$FAILS check(s) failed"; fi
