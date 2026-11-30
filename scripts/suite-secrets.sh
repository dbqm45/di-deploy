#!/bin/sh
# After `configure` (README.md): writes the client secrets Keycloak generated into env/identity.env
# (SUITE_CLIENT_SECRET_<CLIENT>, di-identity's own `secrets` command) and hands each app its own one:
# DI Release → env/shipscope.env, DI Channels → env/channels.env, both as SUITE_CLIENT_SECRET with SUITE_ISSUER
# (and DI_IDENTITY_URL for DI Channels: the three go together).
# Then restart those apps: docker compose up -d identity shipscope-web shipscope-worker channels
set -eu
cd "$(dirname "$0")/.."
. scripts/lib.sh

# The image runs as `node` without write access to /app: the env folder goes in as a volume, written as root.
docker compose --profile admin run --rm -u root -v "$PWD/env:/out" identity-admin secrets --env-file /out/identity.env

issuer="https://$(env_get .env ID_DOMAIN)/realms/suite"
echo "Handed over:"
env_fill env/shipscope.env SUITE_ISSUER "$issuer"
env_fill env/shipscope.env SUITE_CLIENT_SECRET "$(env_get env/identity.env SUITE_CLIENT_SECRET_DI_RELEASE)"
env_fill env/channels.env SUITE_ISSUER "$issuer"
env_fill env/channels.env SUITE_CLIENT_SECRET "$(env_get env/identity.env SUITE_CLIENT_SECRET_DI_CHANNELS)"
env_fill env/channels.env DI_IDENTITY_URL "https://$(env_get .env ID_DOMAIN)"
