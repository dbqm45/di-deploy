#!/bin/sh
# Start of the model gateway container (compose.yaml, model-gateway): checks every value, fills them into a copy of
# envoy.yaml that only Envoy can read, and runs Envoy as its own user. The key never goes on a command line (awk
# reads it from ENVIRON) and is never printed.
set -eu

fail() { echo "model-gateway: $1" >&2; exit 1; }

: "${ID_DOMAIN:=}" "${SUITE_ORGANIZATION:=}" "${ANTHROPIC_API_KEY:=}"
: "${MODEL_GATEWAY_REQUESTS_PER_MINUTE:=60}" "${MODEL_GATEWAY_JWKS_CA:=/etc/ssl/certs/ca-certificates.crt}"

printf '%s' "$ID_DOMAIN" | grep -Eqx '[a-z0-9]([a-z0-9.-]*[a-z0-9])?' || fail "ID_DOMAIN must be a host name"
printf '%s' "$SUITE_ORGANIZATION" | grep -Eqx '[a-z0-9]([a-z0-9-]*[a-z0-9])?' \
  || fail "SUITE_ORGANIZATION must be the alias of the suite's organization"
[ -n "$ANTHROPIC_API_KEY" ] || fail "ANTHROPIC_API_KEY is empty in env/model-gateway.env"
printf '%s' "$ANTHROPIC_API_KEY" | grep -Eqx '[A-Za-z0-9_-]{20,200}' \
  || fail "ANTHROPIC_API_KEY has characters an Anthropic key does not have"
printf '%s' "$MODEL_GATEWAY_REQUESTS_PER_MINUTE" | grep -Eqx '[1-9][0-9]{0,4}' \
  || fail "MODEL_GATEWAY_REQUESTS_PER_MINUTE must be a whole number from 1 to 99999"
[ -r "$MODEL_GATEWAY_JWKS_CA" ] || fail "MODEL_GATEWAY_JWKS_CA ($MODEL_GATEWAY_JWKS_CA) cannot be read"

umask 077
config=/tmp/envoy.yaml
export ID_DOMAIN SUITE_ORGANIZATION ANTHROPIC_API_KEY MODEL_GATEWAY_REQUESTS_PER_MINUTE MODEL_GATEWAY_JWKS_CA
awk '{
  gsub(/@ID_DOMAIN@/, ENVIRON["ID_DOMAIN"]);
  gsub(/@SUITE_ORGANIZATION@/, ENVIRON["SUITE_ORGANIZATION"]);
  gsub(/@ANTHROPIC_API_KEY@/, ENVIRON["ANTHROPIC_API_KEY"]);
  gsub(/@REQUESTS_PER_MINUTE@/, ENVIRON["MODEL_GATEWAY_REQUESTS_PER_MINUTE"]);
  gsub(/@JWKS_CA@/, ENVIRON["MODEL_GATEWAY_JWKS_CA"]);
  print
}' /etc/model-gateway/envoy.yaml > "$config"
grep -q '@[A-Z_]*@' "$config" && fail "envoy.yaml has a value start.sh does not fill"
chown envoy:envoy "$config"
unset ANTHROPIC_API_KEY

echo "model-gateway: organization $SUITE_ORGANIZATION, issuer https://$ID_DOMAIN/realms/suite," \
  "at most $MODEL_GATEWAY_REQUESTS_PER_MINUTE requests a minute"
exec /docker-entrypoint.sh envoy -c "$config" --log-level warn
