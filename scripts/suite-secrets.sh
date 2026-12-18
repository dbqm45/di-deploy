#!/bin/sh
# After `configure` (README.md): writes the client secrets Keycloak generated into env/identity.env
# (SUITE_CLIENT_SECRET_<CLIENT>, di-identity's own `secrets` command) and hands each app its own one:
# DI Release (env/shipscope.env) and DI Channels (env/channels.env, with DI_IDENTITY_URL: the three go together) as
# SUITE_CLIENT_SECRET with SUITE_ISSUER; DI Definition (env/definition.env, CI_SUITE_*) and DI Release Control
# (env/release-control.env, OIDC_*) and Sprintdeck (env/sprintdeck.env, SUITE_*; its issuer from compose.yaml) also
# with the organization, SUITE_ORGANIZATION from .env; DI Definition also gets
# CI_PDI_URL (its copy of the suite decisions from pdi's read API, with its own service account) and
# CI_SUITE_MODEL_CLIENT_SECRET (the di-definition-model client, no role, for the organization's model gateway). DI Channels
# gets the same for its suggestions and summaries (AN14): SUITE_MODEL_CLIENT_SECRET (the di-channels-model client) and
# SUITE_MODEL_SECRET, the AI model page's pair with MODEL_SECRET_DI_CHANNELS in env/identity.env, generated here and not
# in scripts/init.sh because DI Channels takes it only with the suite link and the organization. DI Decision's console
# (env/pdi.env) gets PDI_SUITE_CLIENT_SECRET and PDI_SUITE_MODEL_CLIENT_SECRET (the di-decision-model client, no role:
# the gateway token pdi's receiver hands to tf's second review, AN14), DI Quality (env/quality.env) OIDC_CLIENT_SECRET and SUITE_MODEL_CLIENT_SECRET
# (the di-quality-model client, no role: the gateway token it hands to `qa --assist`, AN14). Then restart those apps:
#   docker compose up -d identity shipscope-web shipscope-worker channels definition release-control-api pdi-console \
#     sprintdeck quality pdi-receiver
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
env_fill env/pdi.env PDI_SUITE_CLIENT_SECRET "$(env_get env/identity.env SUITE_CLIENT_SECRET_DI_DECISION)"
env_fill env/pdi.env PDI_SUITE_MODEL_CLIENT_SECRET "$(env_get env/identity.env SUITE_CLIENT_SECRET_DI_DECISION_MODEL)"
env_fill env/quality.env OIDC_CLIENT_SECRET "$(env_get env/identity.env SUITE_CLIENT_SECRET_DI_QUALITY)"
env_fill env/quality.env SUITE_MODEL_CLIENT_SECRET "$(env_get env/identity.env SUITE_CLIENT_SECRET_DI_QUALITY_MODEL)"
organization="$(env_get .env SUITE_ORGANIZATION)"
if [ -n "$organization" ]; then
  env_fill env/definition.env CI_SUITE_ISSUER "$issuer"
  env_fill env/definition.env CI_SUITE_ORGANIZATION "$organization"
  env_fill env/definition.env CI_SUITE_CLIENT_SECRET "$(env_get env/identity.env SUITE_CLIENT_SECRET_DI_DEFINITION)"
  env_fill env/definition.env CI_PDI_URL "https://$(env_get .env MCP_DOMAIN)"
  env_fill env/definition.env CI_SUITE_MODEL_CLIENT_SECRET "$(env_get env/identity.env SUITE_CLIENT_SECRET_DI_DEFINITION_MODEL)"
  shared x env/identity.env MODEL_SECRET_DI_CHANNELS env/channels.env SUITE_MODEL_SECRET
  env_fill env/channels.env SUITE_MODEL_CLIENT_SECRET "$(env_get env/identity.env SUITE_CLIENT_SECRET_DI_CHANNELS_MODEL)"
  env_fill env/release-control.env OIDC_ISSUER "$issuer"
  env_fill env/release-control.env OIDC_ORGANIZATION "$organization"
  env_fill env/release-control.env OIDC_CLIENT_SECRET "$(env_get env/identity.env SUITE_CLIENT_SECRET_DI_RELEASE_CONTROL)"
  env_fill env/sprintdeck.env SUITE_ORGANIZATION "$organization"
  env_fill env/sprintdeck.env SUITE_CLIENT_SECRET "$(env_get env/identity.env SUITE_CLIENT_SECRET_SPRINTDECK)"
else
  echo "  (DI Definition, DI Channels' AI model, DI Release Control and Sprintdeck: set SUITE_ORGANIZATION in .env, then run this again)"
fi
