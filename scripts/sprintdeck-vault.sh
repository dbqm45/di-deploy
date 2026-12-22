#!/bin/sh
# Puts SPRINTDECK_ORG_SECRET from env/sprintdeck.env into the Vault of Sprintdeck's Supabase project as
# `sprintdeck_org_secret`, where its database checks the organizations the app signs at sign-in (README.md,
# "Sprintdeck"). Run it once before the first Sprintdeck image with organizations, after scripts/init.sh. It asks for
# the project's connection string (Supabase: Connect → Session pooler) without showing it, or reads
# SPRINTDECK_DATABASE_URL; neither value is printed or put on a command line (psql runs in the postgres image and reads
# both from its environment). Like every script here it never replaces a value: a Vault secret that differs from the
# file is reported, not overwritten.
set -eu
cd "$(dirname "$0")/.."
. scripts/lib.sh

SPRINTDECK_ORG_SECRET="$(env_get env/sprintdeck.env SPRINTDECK_ORG_SECRET)"
if [ -z "$SPRINTDECK_ORG_SECRET" ]; then
  echo "env/sprintdeck.env has no SPRINTDECK_ORG_SECRET: run scripts/init.sh first" >&2
  exit 1
fi
if [ -z "${SPRINTDECK_DATABASE_URL:-}" ]; then
  printf "Sprintdeck's Supabase connection string (not shown): " >&2
  stty -echo 2>/dev/null || true
  read -r SPRINTDECK_DATABASE_URL || true
  stty echo 2>/dev/null || true
  echo >&2
fi
if [ -z "$SPRINTDECK_DATABASE_URL" ]; then
  echo "no connection string given" >&2
  exit 1
fi
export SPRINTDECK_ORG_SECRET SPRINTDECK_DATABASE_URL

state="$(docker run --rm -i -e SPRINTDECK_DATABASE_URL -e SPRINTDECK_ORG_SECRET postgres:16-alpine \
  sh -c 'exec psql "$SPRINTDECK_DATABASE_URL" -X -q -At -v ON_ERROR_STOP=1' <<'SQL'
\getenv v SPRINTDECK_ORG_SECRET
select count(*) = 0 as missing, coalesce(bool_and(decrypted_secret = :'v'), false) as same
  from vault.decrypted_secrets where name = 'sprintdeck_org_secret' \gset
\if :missing
  select vault.create_secret(:'v', 'sprintdeck_org_secret', 'Sprintdeck organizations (di-deploy SPRINTDECK_ORG_SECRET)') \g /dev/null
  \echo created
\elif :same
  \echo same
\else
  \echo different
\endif
SQL
)"
case "$state" in
  created) echo "sprintdeck_org_secret: stored in the Vault" ;;
  same) echo "sprintdeck_org_secret: already in the Vault with this value" ;;
  different)
    echo "sprintdeck_org_secret: the Vault holds another value; left as it is. Put the Vault's value in" >&2
    echo "  env/sprintdeck.env, or delete the Vault secret in the Supabase dashboard and run this again" >&2
    exit 3 ;;
  *) echo "sprintdeck_org_secret: unexpected answer from the database" >&2; exit 1 ;;
esac
