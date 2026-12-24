#!/bin/sh
# Daily backup of the suite's data (README.md, cron): every database (keycloak, identity, shipscope, definition,
# release_control, quality) with pg_dump and
# the pdi decision registry volume as a tar, into backups/<date>/. Keeps BACKUP_KEEP_DAYS (14) days; with
# BACKUP_REMOTE (an rsync target) copies the folder off the machine. Dumps hold client secrets and keys: the folder is
# 0700 and the remote must be private. Check a backup with scripts/restore-check.sh.
# Settings come from the environment, else from .env (as in monitor.sh): BACKUP_DIR (backups), BACKUP_KEEP_DAYS (14),
# BACKUP_REMOTE (none).
set -eu
cd "$(dirname "$0")/.."
. scripts/lib.sh

# setting NAME DEFAULT — from the environment, else .env, else DEFAULT.
setting() {
  eval "v=\${$1:-}"
  [ -n "$v" ] || v="$(env_get .env "$1")"
  printf '%s' "${v:-$2}"
}

dir="$(setting BACKUP_DIR backups)"
keep_days="$(setting BACKUP_KEEP_DAYS 14)"
remote="$(setting BACKUP_REMOTE '')"
out="$dir/$(date -u +%Y-%m-%dT%H%MZ)"
umask 077
mkdir -p "$out"

for db in keycloak identity shipscope definition release_control quality; do
  docker compose exec -T db pg_dump --username postgres --dbname "$db" --format custom > "$out/$db.dump"
  [ -s "$out/$db.dump" ] || { echo "backup: $db.dump is empty" >&2; exit 1; }
done
# The registry is files (and maybe a git repo): read through the receiver, which mounts the volume.
docker compose exec -T pdi-receiver tar -C /data/registry -cf - . > "$out/pdi-registry.tar"
# Further organizations' registries (empty until PDI_REGISTRIES_PATH is set). Their connections file is sealed with
# PDI_CONNECTIONS_KEY, which stays in env/pdi.env and is never in this folder: keep a copy of env/ elsewhere.
docker compose exec -T pdi-receiver tar -C /data/registries -cf - . > "$out/pdi-registries.tar"
echo "backup: $out ($(du -sh "$out" | cut -f1))"

find "$dir" -mindepth 1 -maxdepth 1 -type d -mtime +"$keep_days" -exec rm -rf {} +
if [ -n "$remote" ]; then
  rsync -a --delete "$dir/" "$remote/"
  echo "backup: copied to $remote"
fi
