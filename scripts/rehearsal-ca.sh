#!/bin/sh
# Rehearsal only: copies the root of Caddy's local CA (CADDY_GLOBAL_OPTIONS=local_certs) to rehearsal/ca/root.crt and
# writes rehearsal/ca/bundle.crt (pdi's own CA bundle plus that root), the files rehearsal/compose.yaml mounts.
# Caddy must have started once (it makes the CA then). Run again after the caddy volume is recreated.
set -eu
cd "$(dirname "$0")/.."

mkdir -p rehearsal/ca
docker compose exec -T caddy cat /data/caddy/pki/authorities/local/root.crt > rehearsal/ca/root.crt.tmp
grep -q 'BEGIN CERTIFICATE' rehearsal/ca/root.crt.tmp || { rm -f rehearsal/ca/root.crt.tmp; echo "no local CA in caddy (local_certs, started once?)" >&2; exit 1; }
mv rehearsal/ca/root.crt.tmp rehearsal/ca/root.crt
docker compose run --rm --no-deps -T --entrypoint cat pdi-receiver /etc/ssl/certs/ca-certificates.crt > rehearsal/ca/bundle.crt
cat rehearsal/ca/root.crt >> rehearsal/ca/bundle.crt
chmod 644 rehearsal/ca/root.crt rehearsal/ca/bundle.crt
echo "rehearsal/ca: root.crt and bundle.crt written; start with -f compose.yaml -f rehearsal/compose.yaml"
