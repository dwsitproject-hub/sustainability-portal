#!/usr/bin/env bash
# Create a tester account for the pilot, ready to log in.
#   1. registers through the backend API on this node (normal sign-up path: bcrypt, PublicReader role)
#   2. marks the account ACTIVE and e-mail verified in the pilot database (so no e-mail link is needed)
#
# Usage (on a backend node):
#   bash infra/zone-b-pilot/create-tester.sh <email> [full name]
# The password is asked for without echo (never typed on the command line).
# Password rules: at least 10 characters with upper case, lower case, a digit and a symbol.
set -euo pipefail
# shellcheck source=lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
select_tier be

EMAIL="${1:-}"; NAME="${2:-Pilot Tester}"
[ -n "$EMAIL" ] || die "usage: $0 <email> [full name]"
case "$EMAIL" in *[!A-Za-z0-9._%+@-]*|"") die "e-mail contains unusual characters" ;; esac
case "$NAME" in *[\"\\]*) die "name must not contain quotes or backslashes" ;; esac

read -r -s -p "Password for $EMAIL: " PASS; echo
read -r -s -p "Repeat password: " PASS2; echo
[ "$PASS" = "$PASS2" ] || die "passwords differ"
[ "${#PASS}" -ge 10 ] || die "password needs at least 10 characters"

H="$(get_env BIND_ADDR)"; case "$H" in ""|0.0.0.0) H=127.0.0.1 ;; esac
BASE="http://$H:$(get_env BE_PORT_1)/api/v1"

# JSON-escape the password (backslash and double quote)
PJ="${PASS//\\/\\\\}"; PJ="${PJ//\"/\\\"}"
BODY="{\"fullName\":\"$NAME\",\"email\":\"$EMAIL\",\"password\":\"$PJ\"}"

log "registering $EMAIL through $BASE"
CODE="$(printf '%s' "$BODY" | curl -s -o /tmp/create-tester.out -m 20 -w '%{http_code}' \
  -H 'Content-Type: application/json' --data-binary @- "$BASE/auth/register" || true)"
case "$CODE" in
  200|201) log "registered ($CODE)" ;;
  409)     warn "user already exists; only marking it verified" ;;
  *)       cat /tmp/create-tester.out 2>/dev/null || true; echo; rm -f /tmp/create-tester.out; die "register failed with HTTP $CODE" ;;
esac
rm -f /tmp/create-tester.out

URL="$(pg_url "$(get_env DATABASE_URL)")"
log "marking $EMAIL active and verified in the database"
printf "UPDATE users SET status='ACTIVE', email_verified=true, email_verified_at=now(), updated_at=now() WHERE email=lower(:'email') RETURNING email, status, email_verified;\n" \
  | pg_run "$URL" sh -c 'psql "$PGURL" -v ON_ERROR_STOP=1 -v email="$0"' "$EMAIL"

log "done. Log in at the pilot hostname with $EMAIL and the password you typed."
