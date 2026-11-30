#!/bin/sh
# First step on a new machine (README.md): creates .env and env/<app>.env from env.example/ where missing and fills in
# every value that is only a random secret. Never replaces a value already set, so it is safe to run again.
# What stays for a person: domains, Google, GitHub App, Atlassian, Slack, DI Definition, organization (listed at the end).
set -eu
cd "$(dirname "$0")/.."
. scripts/lib.sh

umask 077
mkdir -p env
[ -f .env ] || cp env.example/root.env .env
for app in identity shipscope shipscope-worker pdi channels; do
  [ -f "env/$app.env" ] || cp "env.example/$app.env" "env/$app.env"
done

echo "Generated:"
for key in POSTGRES_PASSWORD KEYCLOAK_DB_PASSWORD IDENTITY_DB_PASSWORD SHIPSCOPE_DB_PASSWORD KEYCLOAK_ADMIN_PASSWORD; do
  env_fill .env "$key" "$(random_hex 24)"
done
env_fill env/identity.env DI_EVENTS_SECRET "$(random_hex 32)"
env_fill env/shipscope.env TOKEN_ENCRYPTION_KEY "$(openssl rand -base64 32)"
# One secret, two ends: pdi signs the messages DI Channels checks.
shared="$(env_get env/pdi.env PDI_CHANNELS_SIGNING_SECRET)"
[ -n "$shared" ] || shared="$(env_get env/channels.env PDI_CHANNELS_SIGNING_SECRET)"
[ -n "$shared" ] || shared="$(random_hex 32)"
env_fill env/pdi.env PDI_CHANNELS_SIGNING_SECRET "$shared"
env_fill env/channels.env PDI_CHANNELS_SIGNING_SECRET "$shared"

# The sealing key pair of ShipScope, from its own image: the public half for both processes, the private half for
# the worker only. Skipped when the image is not built yet (run again after `docker compose build`).
if [ -z "$(env_get env/shipscope.env SECRETS_PUBLIC_KEY)" ]; then
  if keys="$(docker compose run --rm --no-deps -T --entrypoint node shipscope-migrate server/scripts/sealing-keys.js 2>/dev/null)"; then
    env_fill env/shipscope.env SECRETS_PUBLIC_KEY "$(printf '%s\n' "$keys" | sed -n 's/^SECRETS_PUBLIC_KEY=//p')"
    env_fill env/shipscope-worker.env SECRETS_PRIVATE_KEY "$(printf '%s\n' "$keys" | sed -n 's/^SECRETS_PRIVATE_KEY=//p')"
  else
    echo "  (ShipScope sealing keys: build the images first, then run this again)"
  fi
fi

echo "To fill in by hand:"
for pair in ".env ID_DOMAIN" ".env SHIPSCOPE_DOMAIN" ".env PDI_DOMAIN" ".env MCP_DOMAIN" ".env CHANNELS_DOMAIN" \
  "env/identity.env GOOGLE_CLIENT_ID" "env/shipscope.env GITHUB_APP_CLIENT_ID" "env/pdi.env PDI_SUITE_ORGANIZATION" \
  "env/channels.env SLACK_SIGNING_SECRET"; do
  set -- $pair
  value="$(env_get "$1" "$2")"
  case "$value" in "" | *example.com*) echo "  $1: $2" ;; esac
done
