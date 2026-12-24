#!/bin/sh
# Restore test of a backup, read only for the running suite: restores every dump of a backup folder (default the
# newest in backups/) into a throwaway Postgres and unpacks the registry tar, then checks what must be there.
# After the first backup and every quarter: scripts/restore-check.sh [backups/<date>]
set -eu
cd "$(dirname "$0")/.."

dir="${1:-$(ls -d "${BACKUP_DIR:-backups}"/*/ 2>/dev/null | sort | tail -n 1)}"
dir="${dir%/}"
for f in keycloak.dump identity.dump shipscope.dump definition.dump release_control.dump quality.dump pdi-registry.tar; do
  [ -n "$dir" ] && [ -s "$dir/$f" ] || { echo "restore-check: $f missing in '${dir:-backups/}'" >&2; exit 1; }
done

name="di-restore-check-$$"
trap 'docker rm -f "$name" > /dev/null 2>&1 || true' EXIT
docker run -d --name "$name" -e POSTGRES_PASSWORD=restore-check "${RESTORE_IMAGE:-postgres:16-alpine}" > /dev/null
until docker exec "$name" pg_isready -U postgres > /dev/null 2>&1; do sleep 1; done
sleep 2 # the image restarts Postgres once after its first start

for db in keycloak identity shipscope definition release_control quality; do
  docker exec "$name" createdb -U postgres "$db"
  docker exec -i "$name" pg_restore -U postgres --dbname "$db" --no-owner --no-privileges --exit-on-error < "$dir/$db.dump"
done
q() { docker exec "$name" psql -U postgres -d "$1" -tAc "$2"; }
[ "$(q keycloak "select count(*) from realm where name = 'suite'")" = 1 ] || { echo "restore-check: no suite realm" >&2; exit 1; }
[ "$(q identity "select count(*) from information_schema.tables where table_schema = 'public'")" -gt 0 ] || { echo "restore-check: no identity tables" >&2; exit 1; }
migrations="$(q shipscope "select count(*) from schema_migrations")"
[ "$migrations" -gt 0 ] || { echo "restore-check: no ShipScope migrations" >&2; exit 1; }
[ "$(q definition "select count(*) from ci_schema_migrations")" -gt 0 ] || { echo "restore-check: no DI Definition schema" >&2; exit 1; }
[ "$(q release_control "select count(*) from _prisma_migrations")" -gt 0 ] || { echo "restore-check: no DI Release Control schema" >&2; exit 1; }
[ "$(q quality "select count(*) from schema_migrations")" -gt 0 ] || { echo "restore-check: no DI Quality schema" >&2; exit 1; }
decisions="$(tar -tf "$dir/pdi-registry.tar" | grep -c 'DEC-[0-9]*\.md$' || true)"
# Backups before the further organizations' volume have no pdi-registries.tar; when there, it must be a readable tar.
if [ -f "$dir/pdi-registries.tar" ]; then
  tar -tf "$dir/pdi-registries.tar" > /dev/null || { echo "restore-check: pdi-registries.tar is unreadable" >&2; exit 1; }
fi

echo "restore-check: $dir ok (realm suite, ShipScope at $migrations migrations, DI Definition, DI Release Control and DI Quality schemas, $decisions decisions in the registry)"
