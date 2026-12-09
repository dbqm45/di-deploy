#!/bin/sh
# Brings this machine to a commit of main and the app versions it pins, then checks it (HETZNER.md, "Wdrożenie z
# GitHub"). Run by the Deploy workflow over SSH as the forced command of its key, so the only input is the commit:
# SSH_ORIGINAL_COMMAND (or $1 by hand) must be a full 40-character sha that is on origin/main.
#   1. git fetch and a fast-forward to that commit (never a reset: local commits stop the deploy);
#   2. every *_TAG in .env set to its value in env.example/root.env, the suite release this commit pins. This is the
#      one place a script replaces a value already set: a version, never a secret;
#   3. docker compose pull and up -d, then scripts/smoke.sh until it passes (DEPLOY_SMOKE_TRIES, 18, every
#      DEPLOY_SMOKE_WAIT, 10 s), since Keycloak and Caddy need a moment after a restart.
# One deploy at a time (flock on .deploy.lock). A release that adds an app still needs init.sh by hand first (README).
set -eu
cd "$(dirname "$0")/.."
. scripts/lib.sh

sha="${SSH_ORIGINAL_COMMAND:-${1:-}}"
case "$sha" in
  *[!0-9a-f]*|'') echo "deploy: expected a 40-character commit sha, got '$sha'" >&2; exit 2 ;;
esac
[ "${#sha}" -eq 40 ] || { echo "deploy: expected a 40-character commit sha, got '$sha'" >&2; exit 2; }

exec 9> .deploy.lock
flock -n 9 || { echo "deploy: another deploy is running" >&2; exit 3; }

git fetch --quiet origin main
git merge-base --is-ancestor "$sha" origin/main || { echo "deploy: $sha is not on origin/main" >&2; exit 2; }
git merge --ff-only --quiet "$sha" || { echo "deploy: this machine has commits that are not on main" >&2; exit 4; }
echo "deploy: repo at $(git rev-parse HEAD)"

# Versions: the *_TAG lines of the template, the ones this commit was tested with.
for key in $(sed -n 's/^\([A-Z0-9_]*_TAG\)=.*/\1/p' env.example/root.env); do
  want="$(env_get env.example/root.env "$key")"
  have="$(env_get .env "$key")"
  [ "$want" = "$have" ] && continue
  tmp=".env.tmp.$$"
  if grep -q "^$key=" .env; then
    awk -v k="$key" -v v="$want" 'BEGIN { FS = OFS = "=" } $1 == k { print k "=" v; next } { print }' .env > "$tmp"
  else
    { cat .env; printf '%s=%s\n' "$key" "$want"; } > "$tmp"
  fi
  chmod 600 "$tmp" && mv "$tmp" .env
  echo "deploy: $key ${have:-(none)} -> $want"
done

docker compose pull --quiet
docker compose up -d

tries="${DEPLOY_SMOKE_TRIES:-18}"
wait="${DEPLOY_SMOKE_WAIT:-10}"
i=1
while :; do
  if out="$(scripts/smoke.sh 2>&1)"; then
    printf '%s\n' "$out"
    echo "deploy: $sha ok"
    exit 0
  fi
  [ "$i" -ge "$tries" ] && break
  i=$((i + 1))
  sleep "$wait"
done
printf '%s\n' "$out"
echo "deploy: smoke still failing after $tries tries" >&2
exit 1
