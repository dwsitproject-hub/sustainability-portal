#!/usr/bin/env bash
# Rolling release on one node.
#   be: build image, (optionally) run migrations ONCE, recreate api-1 then api-2, one at a time.
#   fe: build image, recreate web.
# The previous image is kept as :prev for rollback (see --rollback).
#
# Usage:
#   infra/zone-b-pilot/release.sh be [--migrate]
#   infra/zone-b-pilot/release.sh fe
#   infra/zone-b-pilot/release.sh be|fe --rollback
#
# Migrations run on ONE node only, from a one-off container. Never pass --migrate on both nodes.
set -euo pipefail
# shellcheck source=lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
select_tier "${1:-}"
shift || true

MIGRATE=false; ROLLBACK=false
for a in "$@"; do
  case "$a" in
    --migrate)  MIGRATE=true ;;
    --rollback) ROLLBACK=true ;;
    *) die "unknown option: $a" ;;
  esac
done

TAG="$(get_env IMAGE_TAG)"; TAG="${TAG:-ha}"
if [ "$TIER" = "be" ]; then IMAGE="slms-api"; SERVICES=(api-1 api-2); else IMAGE="slms-web"; SERVICES=(web); fi

bash "$(dirname "${BASH_SOURCE[0]}")/preflight.sh" "$TIER" || die "pre-flight failed; fix it before releasing"

if $ROLLBACK; then
  docker image inspect "$IMAGE:prev" >/dev/null 2>&1 || die "no $IMAGE:prev image to roll back to"
  log "rolling back: $IMAGE:prev -> $IMAGE:$TAG"
  docker tag "$IMAGE:prev" "$IMAGE:$TAG"
else
  if docker image inspect "$IMAGE:$TAG" >/dev/null 2>&1; then
    log "keeping the current image as $IMAGE:prev"
    docker tag "$IMAGE:$TAG" "$IMAGE:prev"
  fi
  log "building $IMAGE:$TAG ($(git -C "$REPO_ROOT" rev-parse --short HEAD))"
  dc build "${SERVICES[0]}"
  if $MIGRATE; then
    [ "$TIER" = "be" ] || die "--migrate only applies to the backend"
    log "running migrations once (one-off container)"
    dc run --rm --no-deps -e RUN_MIGRATIONS=false --entrypoint sh api-1 -c 'cd /app/apps/api && npx prisma migrate deploy'
  fi
fi

# Rolling recreate, one container at a time, wait until each is healthy before touching the next.
for svc in "${SERVICES[@]}"; do
  log "recreating $svc"
  dc up -d --no-build --no-deps --force-recreate "$svc"
  wait_healthy "$svc" 150 || { dc logs --tail 60 "$svc" || true; die "$svc did not become healthy; the other container was NOT touched"; }
done

if [ "$TIER" = "be" ] && [ "$(get_env SMTP_HOST)" = "mailpit" ]; then dc up -d --no-deps mailpit; fi

log "release done:"
dc ps
