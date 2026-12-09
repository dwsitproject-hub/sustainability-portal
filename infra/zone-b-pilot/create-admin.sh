#!/usr/bin/env bash
# Create (or reset) an admin-portal account in the pilot database.
# Admins live in their own table (admins) with their own login (/admin-auth), separate from normal users.
#
# Usage (on a backend node):
#   bash infra/zone-b-pilot/create-admin.sh <email> [ADMIN|SUPER_ADMIN] [full name]
# The password is asked for without echo. It is hashed with bcrypt inside the running backend container
# (same library and cost as the app), so the plain password never touches the command line or disk.
# Running it again for an existing e-mail resets that admin's password and role and sets it ACTIVE.
set -euo pipefail
# shellcheck source=lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
select_tier be

EMAIL="${1:-}"; ROLE="${2:-ADMIN}"; NAME="${3:-Pilot Admin}"
[ -n "$EMAIL" ] || die "usage: $0 <email> [ADMIN|SUPER_ADMIN] [full name]"
case "$EMAIL" in *[!A-Za-z0-9._%+@-]*) die "e-mail contains unusual characters" ;; esac
case "$ROLE" in ADMIN|SUPER_ADMIN) ;; *) die "role must be ADMIN or SUPER_ADMIN" ;; esac

CONTAINER="${BACKEND_CONTAINER:-slms-pilot-backend-api-1-1}"
docker inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null | grep -q true \
  || die "container $CONTAINER is not running (set BACKEND_CONTAINER to override)"

read -r -s -p "Password for $EMAIL: " PASS; echo
read -r -s -p "Repeat password: " PASS2; echo
[ "$PASS" = "$PASS2" ] || die "passwords differ"
[ "${#PASS}" -ge 10 ] || die "password needs at least 10 characters"

log "hashing the password inside $CONTAINER"
HASH="$(printf '%s' "$PASS" | docker exec -i "$CONTAINER" node -e \
  "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>require('bcrypt').hash(s,10).then(h=>process.stdout.write(h)))")"
case "$HASH" in '$2'*) ;; *) die "could not create the password hash" ;; esac

URL="$(pg_url "$(get_env DATABASE_URL)")"
log "writing $ROLE $EMAIL to the pilot database"
cat <<'SQL' | pg_run "$URL" sh -c 'psql "$PGURL" -v ON_ERROR_STOP=1 -v email="$0" -v name="$1" -v role="$2" -v hash="$3"' "$EMAIL" "$NAME" "$ROLE" "$HASH"
INSERT INTO admins (id, email, name, password_hash, role, status, created_at, updated_at)
VALUES (gen_random_uuid()::text, lower(:'email'), :'name', :'hash', :'role', 'ACTIVE', now(), now())
ON CONFLICT (email) DO UPDATE
  SET password_hash = EXCLUDED.password_hash, role = EXCLUDED.role, status = 'ACTIVE', updated_at = now()
RETURNING email, role, status;
SQL

log "done. Sign in to the admin portal with $EMAIL."
