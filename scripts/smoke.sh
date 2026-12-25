#!/bin/sh
# After every start or update (README.md): checks each app from outside, through Caddy and TLS, by its public domain,
# including what must NOT be public. Exit 1 on the first difference. SMOKE_CACERT points curl at another CA (the
# rehearsal's local Caddy CA); on a server Let's Encrypt is trusted as is.
set -eu
cd "$(dirname "$0")/.."
. scripts/lib.sh

failed=0
check() { # check EXPECTED_STATUS URL [what]
  got="$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 ${SMOKE_CACERT:+--cacert "$SMOKE_CACERT"} "$2" || true)"
  if [ "$got" = "$1" ]; then echo "ok   $got $2${3:+  ($3)}"; else echo "FAIL $got (want $1) $2${3:+  ($3)}"; failed=1; fi
}
signin() { # signin URL what: the sign-in redirects to the suite realm and asks for the roles of every organization
  loc="$(curl -s -o /dev/null -w '%{redirect_url}' --max-time 15 ${SMOKE_CACERT:+--cacert "$SMOKE_CACERT"} "$1" || true)"
  if printf '%s' "$loc" | grep -q "^$id/realms/suite/protocol/openid-connect/auth?" && printf '%s' "$loc" | grep -Eq 'scope=[^&]*organization(%3A|:)(%2A|\*)'; then
    echo "ok   sign-in asks for organization:* $1  ($2)"
  else echo "FAIL sign-in does not go to the suite realm with organization:* $1  ($2)"; failed=1; fi
}

id="https://$(env_get .env ID_DOMAIN)"
check 200 "$id/realms/suite/.well-known/openid-configuration" "suite realm"
check 200 "$id/health" "di-identity"
check 404 "$id/admin/master/console/" "Keycloak admin console is not public"
check 404 "$id/realms/master/protocol/openid-connect/token" "master realm is not public"
check 302 "$id/admin/login" "Admin Console sign-in"

check 200 "https://$(env_get .env SHIPSCOPE_DOMAIN)/health" "DI Release"
check 405 "https://$(env_get .env PDI_DOMAIN)/" "DI Decision receiver (POST only)"

mcp="https://$(env_get .env MCP_DOMAIN)"
check 200 "$mcp/.well-known/oauth-protected-resource/mcp" "MCP resource metadata"
resource="$(curl -s --max-time 15 ${SMOKE_CACERT:+--cacert "$SMOKE_CACERT"} "$mcp/.well-known/oauth-protected-resource/mcp" | sed -n 's/.*"resource":"\([^"]*\)".*/\1/p')"
if [ "$resource" = "$mcp/mcp" ]; then echo "ok   MCP resource is $resource"; else echo "FAIL MCP resource is '$resource' (want $mcp/mcp)"; failed=1; fi

decide="https://$(env_get .env DECIDE_DOMAIN)"
loc="$(curl -s -o /dev/null -D - --max-time 15 ${SMOKE_CACERT:+--cacert "$SMOKE_CACERT"} "$decide/" | tr -d '\r' | sed -n 's/^[Ll]ocation: //p')"
if [ "$loc" = "/login" ]; then echo "ok   $decide/ sends a guest to /login  (DI Decision console)"
else echo "FAIL $decide/ sends a guest to '$loc' (want /login)  (DI Decision console)"; failed=1; fi

check 200 "https://$(env_get .env CHANNELS_DOMAIN)/health" "DI Channels"
check 200 "https://$(env_get .env DEFINITION_DOMAIN)/api/health" "DI Definition"
check 401 "https://$(env_get .env DEFINITION_DOMAIN)/api/items" "DI Definition reads need a login"
control="https://$(env_get .env RELEASE_CONTROL_DOMAIN)"
check 200 "$control/" "DI Release Control dashboard"
check 200 "$control/api/health" "DI Release Control API"
check 401 "$control/api/me" "DI Release Control needs a login"
sprintdeck="https://$(env_get .env SPRINTDECK_DOMAIN)"
check 200 "$sprintdeck/api/health" "Sprintdeck"
quality="https://$(env_get .env QUALITY_DOMAIN)"
check 200 "$quality/health" "DI Quality"
check 302 "$quality/o/any" "DI Quality pages need a login"

# The model gateway of the suite's organization, when its address is set (with COMPOSE_PROFILES=model-gateway):
# nothing without a suite token.
ai="$(env_get .env AI_DOMAIN)"
if [ -n "$ai" ]; then
  check 401 "https://$ai/v1/models" "model gateway needs a suite token"
fi

# The suite's own address, when set: a temporary redirect to the sign-in and the Admin Console.
root="$(env_get .env ROOT_DOMAIN)"
if [ -n "$root" ]; then
  loc="$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' --max-time 15 ${SMOKE_CACERT:+--cacert "$SMOKE_CACERT"} "https://$root/" || true)"
  if [ "$loc" = "302 $id/admin" ]; then echo "ok   https://$root/ sends everyone to $id/admin  (suite address)"
  else echo "FAIL https://$root/ answers '$loc' (want 302 $id/admin)  (suite address)"; failed=1; fi
fi

# Roles are held per organization: an app that does not ask for organization:* sees no role at all.
signin "$id/admin/login" "Admin Console"
signin "https://$(env_get .env SHIPSCOPE_DOMAIN)/auth/suite/login" "DI Release"
signin "https://$(env_get .env DEFINITION_DOMAIN)/api/auth/suite/login" "DI Definition"
signin "$control/api/auth/login" "DI Release Control"
signin "$sprintdeck/auth/suite/login" "Sprintdeck"
signin "$quality/login" "DI Quality"

[ "$failed" = 0 ] && echo "smoke: all ok" || { echo "smoke: failed" >&2; exit 1; }
