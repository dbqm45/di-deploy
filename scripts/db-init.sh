#!/bin/sh
# After adding an app to compose.yaml on a running machine: creates the roles and databases postgres/init.sql
# names that do not exist yet (it runs by itself only when the volume is created). Existing ones stay as they are.
set -eu
cd "$(dirname "$0")/.."
docker compose up -d db
until docker compose exec -T db pg_isready -U postgres > /dev/null 2>&1; do sleep 1; done
# From the host on stdin: the file as it is now in this checkout, whatever the container has mounted.
docker compose exec -T db psql -U postgres -q -f - < postgres/init.sql
docker compose exec -T db psql -U postgres -tAc "select datname || ' (' || pg_get_userbyid(datdba) || ')' from pg_database where not datistemplate and datname <> 'postgres' order by 1"
