#!/usr/bin/env bash
# HA acceptance checks for the pilot. Run on the backend node (or any host that can reach the ports).
#
#   ha-check.sh health                 FE and both BE containers answer their health URLs
#   ha-check.sh failover [N]           N requests through the FE while one BE container is stopped (default 80)
#   ha-check.sh dbdrop                 kill the BE's DB sessions; readiness must recover without a restart
#   ha-check.sh ratelimit [BASE_URL]   wrong logins from this client must end in 429 (counters are per node: needs 2x limit+1)
#
# Environment:
#   FE_URL   where requests enter (default http://127.0.0.1:$FE_PORT from frontend.env, else BASE_URL)
set -euo pipefail
# shellcheck source=lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

CMD="${1:-}"; shift || true

be_env()  { ENV_FILE="$SLMS_ENV_DIR/backend.env"; }
fe_env()  { ENV_FILE="$SLMS_ENV_DIR/frontend.env"; }
code()    { curl -s -o /dev/null -m 8 -w '%{http_code}' "$1" || true; }
expect()  { local want="$1" url="$2" got; got="$(code "$url")"; if [ "$got" = "$want" ]; then log "OK   $url -> $got"; else warn "FAIL $url -> $got (wanted $want)"; FAIL=1; fi; }
FAIL=0
be_host() { local h; h="$(get_env BIND_ADDR)"; case "$h" in ""|0.0.0.0) echo 127.0.0.1 ;; *) echo "$h" ;; esac; }

case "$CMD" in
  health)
    # Check whichever tier has a settings file on this node (a frontend-only node has no backend.env).
    [ -f "$SLMS_ENV_DIR/backend.env" ] || [ -f "$SLMS_ENV_DIR/frontend.env" ] || die "no backend.env or frontend.env in $SLMS_ENV_DIR"
    if [ -f "$SLMS_ENV_DIR/backend.env" ]; then
      be_env; P1="$(get_env BE_PORT_1)"; P2="$(get_env BE_PORT_2)"; H="$(be_host)"
      for p in "$P1" "$P2"; do
        [ -n "$p" ] || continue
        expect 200 "http://$H:$p/api/v1/health/live"
        expect 200 "http://$H:$p/api/v1/health/ready"
      done
    fi
    if [ -f "$SLMS_ENV_DIR/frontend.env" ]; then
      fe_env; H="$(be_host)"
      log "frontend on $H (this node's own address from BIND_ADDR; must be THIS server's IP, not another zone's)"
      expect 200 "http://$H:$(get_env FE_PORT)/health"
    fi
    ;;

  failover)
    N="${1:-80}"
    be_env; select_tier be
    if [ -f "$SLMS_ENV_DIR/frontend.env" ] && [ -z "${FE_URL:-}" ]; then FE_URL="http://$(ENV_FILE="$SLMS_ENV_DIR/frontend.env" be_host):$(ENV_FILE="$SLMS_ENV_DIR/frontend.env" get_env FE_PORT)"; fi
    FE_URL="${FE_URL:-http://$(be_host):$(get_env BE_PORT_1)}"
    ENDPOINT="$FE_URL/api/v1/health/ready"
    log "sending $N requests to $ENDPOINT; stopping api-1 after request $((N / 4))"
    ok=0; bad=0
    for i in $(seq 1 "$N"); do
      [ "$i" -eq $((N / 4)) ] && { log "stopping api-1"; dc stop api-1 >/dev/null; }
      [ "$i" -eq $((N * 3 / 4)) ] && { log "starting api-1 again"; dc start api-1 >/dev/null; }
      c="$(code "$ENDPOINT")"; if [ "$c" = "200" ]; then ok=$((ok + 1)); else bad=$((bad + 1)); fi
      sleep 0.5
    done
    wait_healthy api-1 120 || FAIL=1
    log "result: $ok ok, $bad failed of $N"
    # A load balancer with health checks may lose a request or two at the switch; more than that is a miss.
    [ "$bad" -le 2 ] || { warn "too many failed requests during failover"; FAIL=1; }
    ;;

  dbdrop)
    be_env; select_tier be
    URL="$(pg_url "$(get_env DATABASE_URL)")"; P1="$(get_env BE_PORT_1)"
    expect 200 "http://$(be_host):$P1/api/v1/health/ready"
    log "terminating the application's DB sessions"
    pg_run "$URL" sh -c 'psql "$PGURL" -Atc "select count(pg_terminate_backend(pid)) from pg_stat_activity where datname=current_database() and pid<>pg_backend_pid()"' >/dev/null || true
    for i in $(seq 1 15); do sleep 2; [ "$(code "http://$(be_host):$P1/api/v1/health/ready")" = "200" ] && { log "OK   recovered after $((i * 2))s without a restart"; break; }; [ "$i" = 15 ] && { warn "FAIL did not recover in 30s"; FAIL=1; }; done
    ;;

  ratelimit)
    BASE="${1:-${FE_URL:-}}"
    if [ -z "$BASE" ]; then be_env; BASE="http://$(be_host):$(get_env BE_PORT_1)"; fi
    log "up to ${RATELIMIT_REQUESTS:-25} wrong logins against $BASE/api/v1/auth/login (limit is AUTH_THROTTLE_LIMIT per minute per node; 2 nodes need up to 2x+1)"
    got429=0; codes=""
    for i in $(seq 1 "${RATELIMIT_REQUESTS:-25}"); do
      c="$(curl -s -o /dev/null -m 8 -w '%{http_code}' -H 'Content-Type: application/json' \
            -d '{"email":"ratelimit-probe@example.invalid","password":"wrong-password"}' "$BASE/api/v1/auth/login" || echo 000)"
      codes="$codes $c"; [ "$c" = "429" ] && got429=1
    done
    log "codes:$codes"
    [ "$got429" = 1 ] && log "OK   429 reached" || { warn "FAIL no 429: rate limiting is off or counters are not per client"; FAIL=1; }
    log "Now run it from a SECOND machine at once: it must NOT get 429 on its first attempts. If it does, TRUST_PROXY is wrong and all users share one counter."
    ;;

  *) die "usage: $0 health | failover [N] | dbdrop | ratelimit [BASE_URL]" ;;
esac

[ "$FAIL" = 0 ] && log "PASS: $CMD" || die "FAIL: $CMD"
