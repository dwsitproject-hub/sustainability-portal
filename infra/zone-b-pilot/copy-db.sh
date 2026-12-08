#!/usr/bin/env bash
# Restore an existing dump (made by scripts/migrate-prod-to-staging.sh dump, or pg_dump) into the
# EMPTY pilot database named in backend.env. Refuses to touch any database whose name lacks "pilot".
#
# Usage:  infra/zone-b-pilot/copy-db.sh /path/to/dump.sql.gz|.sql|.dump [--yes]
# The dump contains real user data: keep it off shared folders and delete it after the restore.
set -euo pipefail
# shellcheck source=lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
select_tier be

DUMP="${1:-}"; YES="${2:-}"
[ -f "$DUMP" ] || die "usage: $0 <dump.sql.gz|dump.sql|dump.dump> [--yes]"

URL="$(pg_url "$(get_env DATABASE_URL)")"
DB="${URL%%\?*}"; DB="${DB##*/}"
case "$DB" in *pilot*) ;; *) [ "$(get_env PILOT_DB_ALLOW_NAME)" = "$DB" ] || die "refusing: database '$DB' does not contain 'pilot'" ;; esac

log "target database: $DB"
COUNT="$(pg_run "$URL" sh -c 'psql "$PGURL" -Atc "select count(*) from information_schema.tables where table_schema='"'"'public'"'"'"' | tr -d '[:space:]')"
[ "$COUNT" = "0" ] || die "database '$DB' is not empty ($COUNT tables). Drop and recreate it first; this script never overwrites."

if [ "$YES" != "--yes" ]; then
  read -r -p "Restore $(basename "$DUMP") into '$DB'? [y/N] " ans
  [ "$ans" = "y" ] || die "cancelled"
fi

case "$DUMP" in
  *.sql.gz) log "restoring (gzip SQL)"; gunzip -c "$DUMP" | pg_run "$URL" sh -c 'psql "$PGURL" -v ON_ERROR_STOP=1 -q' ;;
  *.sql)    log "restoring (plain SQL)"; pg_run "$URL" sh -c 'psql "$PGURL" -v ON_ERROR_STOP=1 -q' < "$DUMP" ;;
  *.dump)   log "restoring (custom format)"; pg_run "$URL" sh -c 'pg_restore --no-owner --no-privileges -d "$PGURL"' < "$DUMP" ;;
  *) die "unknown dump type (expected .sql.gz, .sql or .dump)" ;;
esac

log "tables now: $(pg_run "$URL" sh -c 'psql "$PGURL" -Atc "select count(*) from information_schema.tables where table_schema='"'"'public'"'"'"')"
log "done. Next: scrub or disable real users' e-mail (pilot SMTP is mailpit, so nothing is delivered), then release.sh be."
