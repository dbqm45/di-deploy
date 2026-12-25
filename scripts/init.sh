#!/bin/sh
# First step on a new machine (README.md): creates .env and env/<app>.env from env.example/ where missing and fills in
# every value that is only a random secret, the secrets two apps share, and (once the domains are real) the addresses
# the apps use to reach each other. Never replaces a value already set, so it is safe to run again.
# What stays for a person is listed at the end.
set -eu
cd "$(dirname "$0")/.."
. scripts/lib.sh

umask 077
mkdir -p env agent-keys
[ -f .env ] || cp env.example/root.env .env
for app in identity shipscope shipscope-worker pdi channels definition release-control sprintdeck quality model-gateway; do
  [ -f "env/$app.env" ] || cp "env.example/$app.env" "env/$app.env"
done

echo "Generated:"
for key in POSTGRES_PASSWORD KEYCLOAK_DB_PASSWORD IDENTITY_DB_PASSWORD SHIPSCOPE_DB_PASSWORD DEFINITION_DB_PASSWORD \
  RELEASE_CONTROL_DB_PASSWORD QUALITY_DB_PASSWORD KEYCLOAK_ADMIN_PASSWORD; do
  env_fill .env "$key" "$(random_hex 24)"
done
env_fill env/identity.env DI_EVENTS_SECRET "$(random_hex 32)"
# DI Quality (qa-platform) runs in a project's CI, not here: it signs its tests.completed with this secret, so the same
# value goes to that CI as QA_PDI_SIGNING_SECRET (README.md, "DI Quality").
env_fill env/pdi.env PDI_DI_QUALITY_SIGNING_SECRET "$(random_hex 32)"
# tf's runs (the sdlc-phase.yml template in a project's repository) sign their events, the agents' audit log and the
# second review's GET /model with this one; without it the receiver serves none of the three (README.md, "tf").
env_fill env/pdi.env PDI_TF_SIGNING_SECRET "$(random_hex 32)"
# Sprintdeck signs a person's organizations with this; its database checks them with the same value in its Supabase
# Vault, which scripts/sprintdeck-vault.sh puts there (README.md, "Sprintdeck").
env_fill env/sprintdeck.env SPRINTDECK_ORG_SECRET "$(random_hex 32)"
env_fill env/shipscope.env TOKEN_ENCRYPTION_KEY "$(openssl rand -base64 32)"
# DI Decision seals the connections of further organizations with this (32 bytes, base64); its copy is kept apart from
# the backups (scripts/backup.sh never takes env/).
env_fill env/pdi.env PDI_CONNECTIONS_KEY "$(openssl rand -base64 32)"
# DI Channels seals the bot tokens of Slack workspaces connected from the Admin Console with this (32 bytes, base64).
env_fill env/channels.env DI_CHANNELS_TOKEN_KEY "$(openssl rand -base64 32)"
# DI Quality seals each organization's DI Definition criteria token with this (32 bytes, base64; a new one makes the
# stored tokens unreadable, and admins store them again).
env_fill env/quality.env QUALITY_TOKEN_KEY "$(openssl rand -base64 32)"
for key in CI_ENCRYPTION_KEY CI_ADMIN_TOKEN CI_WEBHOOK_SECRET CI_USAGE_SECRET; do
  env_fill env/definition.env "$key" "$(random_hex 32)"
done
# The Admin Console asks each app for the state of its connections (Connections page); one secret per pair.
shared x env/identity.env CONNECTIONS_SECRET_DI_RELEASE env/shipscope.env SUITE_CONNECTIONS_SECRET
shared x env/identity.env CONNECTIONS_SECRET_DI_DEFINITION env/definition.env CI_SUITE_CONNECTIONS_SECRET
shared x env/identity.env CONNECTIONS_SECRET_DI_DECISION env/pdi.env PDI_SUITE_CONNECTIONS_SECRET
shared x env/identity.env CONNECTIONS_SECRET_DI_CHANNELS env/channels.env SUITE_CONNECTIONS_SECRET
# The Admin Console reads and changes DI Decision's operating model (AC3): its own pair, not the connections one.
shared x env/identity.env OPERATING_MODEL_SECRET_DI_DECISION env/pdi.env PDI_SUITE_ADMIN_SECRET
# ... and asks DI Definition about the organization's model (AN14): its own pair too.
shared x env/identity.env MODEL_SECRET_DI_DEFINITION env/definition.env CI_SUITE_MODEL_SECRET
# ... and DI Channels' notification rules (AC4): again its own pair. (DI Channels' AI model pair comes from
# scripts/suite-secrets.sh: DI Channels takes it only together with the suite link that script writes.)
shared x env/identity.env CHANNELS_ADMIN_SECRET_DI_CHANNELS env/channels.env SUITE_ADMIN_SECRET
# pdi signs what DI Channels and DI Definition check, and checks what DI Definition sends: one secret per pair.
shared x env/pdi.env PDI_CHANNELS_SIGNING_SECRET env/channels.env PDI_CHANNELS_SIGNING_SECRET
shared x env/pdi.env PDI_CI_FOR_SDLC_SIGNING_SECRET env/definition.env PDI_SIGNING_SECRET
shared x env/channels.env CI_CHANNELS_SIGNING_SECRET env/definition.env CI_CHANNELS_SIGNING_SECRET
# DI Decision signs the agenda it hands to a Sprintdeck room, and Sprintdeck the results it sends back.
shared x env/pdi.env PDI_SPRINTDECK_SECRET env/sprintdeck.env PDI_SPRINTDECK_SECRET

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

# Addresses between apps, once the domains are real (run again after setting them).
domain() { d="$(env_get .env "$1")"; case "$d" in "" | *example.com) return 1 ;; esac; printf '%s' "$d"; }
if id="$(domain ID_DOMAIN)" && pdi="$(domain PDI_DOMAIN)" && channels="$(domain CHANNELS_DOMAIN)" \
  && definition="$(domain DEFINITION_DOMAIN)" && control="$(domain RELEASE_CONTROL_DOMAIN)" && shipscope="$(domain SHIPSCOPE_DOMAIN)" \
  && decide="$(domain DECIDE_DOMAIN)"; then
  echo "Linked:"
  env_fill env/pdi.env PDI_CHANNELS_URL "https://$channels"
  env_fill env/pdi.env PDI_CI_FOR_SDLC_URL "https://$definition"
  env_fill env/pdi.env PDI_CONSOLE_URL "https://$decide"
  env_fill env/definition.env PDI_EVENTS_URL "https://$pdi"
  env_fill env/channels.env DI_DEFINITION_URL "https://$definition"
  env_fill env/identity.env REDIRECT_DI_RELEASE "https://$shipscope/*"
  env_fill env/identity.env REDIRECT_DI_DEFINITION "https://$definition/*"
  env_fill env/identity.env REDIRECT_DI_RELEASE_CONTROL "https://$control/*"
  env_fill env/identity.env REDIRECT_DI_ADMIN "https://$id/*"
  env_fill env/identity.env REDIRECT_DI_DECISION "https://$decide/callback"
  # Admin Console "Applications" (AC2): each app's address, for its "Open settings" link.
  env_fill env/identity.env APP_URL_DI_RELEASE "https://$shipscope"
  env_fill env/identity.env APP_URL_DI_RELEASE_CONTROL "https://$control"
  env_fill env/identity.env APP_URL_DI_DEFINITION "https://$definition"
  # DI Decision's two addresses (its receiver and its console) come from compose.yaml.
  env_fill env/identity.env APP_URL_DI_CHANNELS "https://$channels"
  # Slack OAuth (the Admin Console's "Connect Slack"): DI Channels takes its address only with the app's client id and
  # secret, so it is added once a person has set both (README.md, "DI Channels: Slack z konsoli").
  if [ -n "$(env_get env/channels.env SLACK_CLIENT_ID)" ] && [ -n "$(env_get env/channels.env SLACK_CLIENT_SECRET)" ]; then
    env_fill env/channels.env DI_CHANNELS_PUBLIC_URL "https://$channels"
  fi
fi
# Sprintdeck: its tile in the app switcher, its sign-in redirect and DI Decision's "Discuss with team" room.
if sprintdeck="$(domain SPRINTDECK_DOMAIN)"; then
  env_fill env/identity.env APP_URL_SPRINTDECK "https://$sprintdeck"
  env_fill env/identity.env REDIRECT_SPRINTDECK "https://$sprintdeck/auth/suite/callback"
  env_fill env/pdi.env PDI_SPRINTDECK_URL "https://$sprintdeck"
fi
# DI Quality: its tile in the app switcher and its sign-in redirect.
if quality="$(domain QUALITY_DOMAIN)"; then
  env_fill env/identity.env APP_URL_DI_QUALITY "https://$quality"
  env_fill env/identity.env REDIRECT_DI_QUALITY "https://$quality/callback"
fi

echo "To copy elsewhere: env/pdi.env PDI_DI_QUALITY_SIGNING_SECRET → the CI that runs DI Quality, as QA_PDI_SIGNING_SECRET"
echo "To copy elsewhere: env/pdi.env PDI_TF_SIGNING_SECRET → the repository running tf's phases, as the secret PDI_TF_SIGNING_SECRET"
echo "To copy elsewhere: env/pdi.env PDI_CONNECTIONS_KEY → a safe place apart from the backups (without it DI Decision cannot read further organizations' connections)"
echo "To copy elsewhere: env/sprintdeck.env SPRINTDECK_ORG_SECRET → Sprintdeck's Supabase Vault, with scripts/sprintdeck-vault.sh"
echo "To fill in by hand:"
for pair in ".env ID_DOMAIN" ".env SHIPSCOPE_DOMAIN" ".env PDI_DOMAIN" ".env MCP_DOMAIN" ".env DECIDE_DOMAIN" ".env CHANNELS_DOMAIN" \
  ".env DEFINITION_DOMAIN" ".env RELEASE_CONTROL_DOMAIN" ".env SPRINTDECK_DOMAIN" ".env QUALITY_DOMAIN" "env/identity.env GOOGLE_CLIENT_ID" \
  "env/shipscope.env GITHUB_APP_CLIENT_ID" ".env SUITE_ORGANIZATION" "env/channels.env SLACK_SIGNING_SECRET" \
  "env/definition.env CI_BOOTSTRAP_EMAIL" "env/definition.env ATLASSIAN_CLIENT_ID"; do
  set -- $pair
  value="$(env_get "$1" "$2")"
  case "$value" in "" | *example.com*) echo "  $1: $2" ;; esac
done
