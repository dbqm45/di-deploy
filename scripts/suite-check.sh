#!/bin/sh
# After smoke.sh, on a running suite (README.md, "Sprawdzenie całości"): what smoke.sh cannot see from outside.
#   scripts/suite-check.sh <organization alias>
# 1. Admin Console asks every app for the organization's connections over the suite network, signed (Connections 1b):
#    each app must answer ("unavailable" or an app left out for want of a secret or address is a FAIL; "not_reported"
#    only means the app is not linked to the organization yet, e.g. a DI Release workspace).
# 2. DI Release reaches the DI Decision receiver by its public address (safeFetch refuses private addresses), as the
#    events it sends do.
# Exit 1 on any problem. Reads no secret itself: the console uses its own environment inside the container.
set -eu
cd "$(dirname "$0")/.."
. scripts/lib.sh

org="${1:-}"
[ -n "$org" ] || { echo "usage: scripts/suite-check.sh <organization alias>" >&2; exit 2; }
failed=0

echo "== connections of $org, asked by the Admin Console"
# The console's own modules, run by node inside the identity container (fed on stdin, nothing is copied into it).
out="$(docker compose exec -T -e CHECK_ORG="$org" identity node --input-type=module - < scripts/suite-check-connections.mjs 2>&1)" || failed=1
echo "$out" | sed 's/^/  /'

echo "== DI Release -> DI Decision receiver by its public address"
pdi="https://$(env_get .env PDI_DOMAIN)/"
# With the service's own node (and so its own CA trust), not busybox wget.
status="$(docker compose exec -T shipscope-web node -e 'fetch(process.argv[1], { signal: AbortSignal.timeout(15000) }).then((r) => console.log(r.status), () => console.log(""))' "$pdi" 2>/dev/null || true)"
if [ "$status" = 405 ]; then echo "  ok   405 $pdi"; else echo "  FAIL '${status:-no answer}' (want 405) $pdi"; failed=1; fi

[ "$failed" = 0 ] && echo "suite-check: all ok" || { echo "suite-check: failed" >&2; exit 1; }
