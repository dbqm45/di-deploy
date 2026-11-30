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

check 200 "https://$(env_get .env CHANNELS_DOMAIN)/health" "DI Channels"

[ "$failed" = 0 ] && echo "smoke: all ok" || { echo "smoke: failed" >&2; exit 1; }
