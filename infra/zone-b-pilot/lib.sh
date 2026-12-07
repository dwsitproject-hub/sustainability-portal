#!/usr/bin/env bash
# Shared helpers for the Zone B pilot scripts. Source it; do not run it.
#
# Settings live OUTSIDE the git checkout (default /opt/slms-pilot):
#   backend.env   (from infra/env.example.ha.backend)
#   frontend.env  (from infra/env.example.ha.frontend)
# Override the folder with SLMS_ENV_DIR.

set -euo pipefail

LIB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$LIB_DIR/../.." && pwd)"
SLMS_ENV_DIR="${SLMS_ENV_DIR:-/opt/slms-pilot}"
PG_IMAGE="${PG_IMAGE:-postgres:18}"

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; NC='\033[0m'
log()  { echo -e "${GREEN}[$(date '+%H:%M:%S')]${NC} $*"; }
warn() { echo -e "${YELLOW}[$(date '+%H:%M:%S')] WARN:${NC} $*" >&2; }
die()  { echo -e "${RED}[$(date '+%H:%M:%S')] ERROR:${NC} $*" >&2; exit 1; }

# tier: be | fe  -> sets TIER, ENV_FILE, COMPOSE_ARGS
select_tier() {
  TIER="${1:-}"
  case "$TIER" in
    be) ENV_FILE="$SLMS_ENV_DIR/backend.env";  COMPOSE_ARGS=(-f "$REPO_ROOT/infra/docker-compose.ha.backend.yml") ;;
    fe) ENV_FILE="$SLMS_ENV_DIR/frontend.env"; COMPOSE_ARGS=(-f "$REPO_ROOT/infra/docker-compose.ha.frontend.yml") ;;
    *)  die "first argument must be 'be' or 'fe'" ;;
  esac
  [ -f "$ENV_FILE" ] || die "settings file not found: $ENV_FILE (copy infra/env.example.ha.* there and fill it)"
  # Pilot mail catcher goes with the backend when SMTP_HOST=mailpit.
  if [ "$TIER" = "be" ] && [ "$(get_env SMTP_HOST)" = "mailpit" ]; then
    COMPOSE_ARGS+=(-f "$REPO_ROOT/infra/docker-compose.ha.pilot.yml")
  fi
}

# Read KEY from the env file without sourcing it (values may contain $ or quotes).
get_env() {
  local v
  v="$(grep -E "^$1=" "$ENV_FILE" 2>/dev/null | tail -n1 | cut -d= -f2- || true)"
  v="${v%\"}"; v="${v#\"}"; v="${v%\'}"; v="${v#\'}"
  printf '%s' "$v"
}

dc() { (cd "$REPO_ROOT" && docker compose --env-file "$ENV_FILE" "${COMPOSE_ARGS[@]}" "$@"); }

# Wait until a compose service's container reports healthy (or fail after $2 seconds, default 120).
wait_healthy() {
  local svc="$1" timeout="${2:-120}" cid status i=0
  while [ "$i" -lt "$timeout" ]; do
    cid="$(dc ps -q "$svc" 2>/dev/null | head -n1 || true)"
    if [ -n "$cid" ]; then
      status="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$cid" 2>/dev/null || echo unknown)"
      [ "$status" = "healthy" ] && { log "$svc is healthy"; return 0; }
    fi
    sleep 2; i=$((i + 2))
  done
  return 1
}

# DATABASE_URL -> a URL libpq accepts (drops Prisma-only query params such as schema, connection_limit).
pg_url() {
  local url="$1" base query kept=""
  base="${url%%\?*}"; query=""
  [ "$base" != "$url" ] && query="${url#*\?}"
  local IFS='&' p
  for p in $query; do
    case "$p" in schema=*|connection_limit=*|pool_timeout=*|pgbouncer=*) ;; *) kept="${kept:+$kept&}$p" ;; esac
  done
  printf '%s%s' "$base" "${kept:+?$kept}"
}

# Run a command in a PostgreSQL client container. $1 = libpq URL, rest = command (stdin passes through).
pg_run() {
  local url="$1"; shift
  docker run --rm -i -e "PGURL=$url" "$PG_IMAGE" "$@"
}

# CIDR overlap helpers (pure bash). cidr_overlap A B -> 0 when the two ranges share addresses.
ip2int() { local IFS=.; local a b c d; read -r a b c d <<<"$1"; echo $(( (a << 24) | (b << 16) | (c << 8) | d )); }
cidr_overlap() {
  local ai="${1%/*}" bi="${2%/*}" al=32 bl=32 m mask
  [[ "$1" == */* ]] && al="${1#*/}"
  [[ "$2" == */* ]] && bl="${2#*/}"
  m=$(( al < bl ? al : bl ))
  mask=$(( m == 0 ? 0 : (0xFFFFFFFF << (32 - m)) & 0xFFFFFFFF ))
  (( ($(ip2int "$ai") & mask) == ($(ip2int "$bi") & mask) ))
}
