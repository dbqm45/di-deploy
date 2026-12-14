#!/bin/sh
# Every 5 minutes from cron (README.md, "Monitorowanie"): is the suite up? Checks the containers that should run, each
# app's health from outside (through Caddy and TLS, like smoke.sh, plus ShipScope's /health/worker), certificates
# close to expiry, disk use and the age of the newest backup. Prints the problems (exit 1 when there are any).
#
# Alerts go to ALERT_WEBHOOK_URL (a Slack-compatible incoming webhook: {"text": …}) only when the list of problems
# changes, again every MONITOR_REPEAT_HOURS while it lasts, and once more when all is well again. MONITOR_PING_URL (a
# dead man's switch such as healthchecks.io) is called after every run without problems, so an outside service
# alerts when the machine, Docker or cron itself is down — which this script cannot report.
#
# Settings come from the environment, else from .env: ALERT_WEBHOOK_URL, MONITOR_PING_URL, MONITOR_REPEAT_HOURS (6),
# MONITOR_CERT_DAYS (14; 0 = no check), MONITOR_DISK_PERCENT (85), MONITOR_BACKUP_HOURS (26; 0 = no check),
# MONITOR_CACERT (another CA for curl, as SMOKE_CACERT), MONITOR_STATE_DIR (monitor). Both URLs are secrets: they are
# handed to curl on stdin, never on its command line, and never printed.
set -eu
cd "$(dirname "$0")/.."
. scripts/lib.sh

# setting NAME DEFAULT — from the environment, else .env, else DEFAULT.
setting() {
  eval "v=\${$1:-}"
  [ -n "$v" ] || v="$(env_get .env "$1")"
  printf '%s' "${v:-$2}"
}

webhook="$(setting ALERT_WEBHOOK_URL '')"
ping_url="$(setting MONITOR_PING_URL '')"
repeat_hours="$(setting MONITOR_REPEAT_HOURS 6)"
cert_days="$(setting MONITOR_CERT_DAYS 14)"
disk_percent="$(setting MONITOR_DISK_PERCENT 85)"
backup_hours="$(setting MONITOR_BACKUP_HOURS 26)"
cacert="$(setting MONITOR_CACERT '')"
state="$(setting MONITOR_STATE_DIR monitor)"
backups="$(setting BACKUP_DIR backups)"

umask 077
mkdir -p "$state"
now="$state/now.$$"
trap 'rm -f "$now" "$now.json"' EXIT
: > "$now"
problem() { echo "$*" >> "$now"; }

# --- containers: every long-running service runs and is not unhealthy (migrations and admin commands are one-shot) ---
SERVICES="caddy db keycloak identity shipscope-web shipscope-worker pdi-receiver pdi-mcp pdi-console channels definition release-control-api release-control-web sprintdeck quality"
ps_out="$(docker compose ps -a --format '{{.Service}} {{.State}} {{.Health}}' 2>&1)" || { problem "docker compose ps failed: $ps_out"; ps_out=''; }
for svc in $SERVICES; do
  line="$(printf '%s\n' "$ps_out" | awk -v s="$svc" '$1 == s { print; exit }')"
  st="$(printf '%s\n' "$line" | awk '{ print $2 }')"
  if [ -z "$line" ]; then problem "$svc: no container"
  elif [ "$st" != running ]; then problem "$svc: ${st:-unknown}"
  elif [ "$(printf '%s\n' "$line" | awk '{ print $3 }')" = unhealthy ]; then problem "$svc: unhealthy"
  fi
done

# --- each app from outside ---
http() { # http EXPECTED_STATUS URL WHAT
  got="$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 ${cacert:+--cacert "$cacert"} "$2" || true)"
  [ "$got" = "$1" ] || problem "$3: HTTP $got (want $1) $2"
}
id="$(env_get .env ID_DOMAIN)"
shipscope="$(env_get .env SHIPSCOPE_DOMAIN)"
pdi="$(env_get .env PDI_DOMAIN)"
mcp="$(env_get .env MCP_DOMAIN)"
decide="$(env_get .env DECIDE_DOMAIN)"
channels="$(env_get .env CHANNELS_DOMAIN)"
definition="$(env_get .env DEFINITION_DOMAIN)"
control="$(env_get .env RELEASE_CONTROL_DOMAIN)"
sprintdeck="$(env_get .env SPRINTDECK_DOMAIN)"
quality="$(env_get .env QUALITY_DOMAIN)"
http 200 "https://$id/realms/suite/.well-known/openid-configuration" "suite realm"
http 200 "https://$id/health" "DI Identity"
http 200 "https://$shipscope/health" "DI Release"
http 200 "https://$shipscope/health/worker" "DI Release worker"
http 405 "https://$pdi/" "DI Decision receiver"
http 200 "https://$mcp/.well-known/oauth-protected-resource/mcp" "DI Decision MCP"
http 302 "https://$decide/" "DI Decision console"
http 200 "https://$channels/health" "DI Channels"
http 200 "https://$definition/api/health" "DI Definition"
http 200 "https://$control/api/health" "DI Release Control"
http 200 "https://$sprintdeck/api/health" "Sprintdeck"
http 200 "https://$quality/health" "DI Quality"

# --- certificates: Caddy renews them about 30 days ahead, so one this close means renewal is failing ---
if [ "$cert_days" -gt 0 ]; then
  for host in "$id" "$shipscope" "$pdi" "$mcp" "$decide" "$channels" "$definition" "$control" "$sprintdeck" "$quality"; do
    cert="$(openssl s_client -connect "$host:443" -servername "$host" < /dev/null 2> /dev/null || true)"
    if [ -z "$cert" ]; then problem "certificate of $host: not read"
    elif ! printf '%s\n' "$cert" | openssl x509 -noout -checkend $((cert_days * 86400)) > /dev/null 2>&1; then
      problem "certificate of $host: expires within $cert_days days"
    fi
  done
fi

# --- disk: this folder (backups) and Docker's data ---
for dir in . /var/lib/docker; do
  [ -d "$dir" ] || continue
  used="$(df -P "$dir" 2> /dev/null | awk 'NR == 2 { sub(/%/, "", $5); print $5 }')"
  if [ -n "$used" ] && [ "$used" -ge "$disk_percent" ]; then problem "disk of $dir: $used% used (alert at $disk_percent%)"; fi
done

# --- backups: scripts/backup.sh runs daily from cron ---
if [ "$backup_hours" -gt 0 ]; then
  if [ -z "$(find "$backups" -mindepth 1 -maxdepth 1 -type d -mmin -$((backup_hours * 60)) 2> /dev/null | head -n 1)" ]; then
    problem "backup: none in $backups/ newer than $backup_hours hours"
  fi
fi

# --- report ---
sort -o "$now" "$now"
count="$(wc -l < "$now" | tr -d ' ')"
host="$(uname -n)"
if [ "$count" = 0 ]; then echo "monitor: all ok"; else echo "monitor: $count problem(s)"; sed 's/^/  /' "$now"; fi

# send TEXT_FILE — posts the file as {"text": …} to the webhook; the URL goes to curl on stdin.
send() {
  tr '\t' ' ' < "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' \
    | awk 'BEGIN { ORS = ""; print "{\"text\":\"" } { if (NR > 1) print "\\n"; print } END { print "\"}" }' > "$now.json"
  printf 'url = "%s"\n' "$webhook" | curl -s -f -o /dev/null --max-time 15 -K - -X POST -H 'content-type: application/json' --data-binary @"$now.json"
}

last="$state/last"
[ -f "$last" ] || : > "$last"
due=''
if ! cmp -s "$now" "$last"; then due=changed
elif [ "$count" != 0 ] && [ -n "$(find "$state/alerted" -mmin +$((repeat_hours * 60)) 2> /dev/null)" ]; then due=repeat
fi
if [ -n "$due" ]; then
  msg="$state/message.$$"
  if [ "$count" = 0 ]; then
    echo "di-suite on $host: all ok again" > "$msg"
  else
    { if [ "$due" = repeat ]; then echo "di-suite on $host: still $count problem(s)"; else echo "di-suite on $host: $count problem(s)"; fi
      sed 's/^/- /' "$now"; } > "$msg"
  fi
  if [ -z "$webhook" ]; then
    cp "$now" "$last"
  elif send "$msg"; then
    cp "$now" "$last"; touch "$state/alerted"; echo "monitor: alert sent ($due)"
  else
    echo "monitor: the alert webhook failed; trying again on the next run" >&2
  fi
  rm -f "$msg"
fi

if [ "$count" = 0 ] && [ -n "$ping_url" ]; then
  printf 'url = "%s"\n' "$ping_url" | curl -s -f -o /dev/null --max-time 10 -K - || echo "monitor: the heartbeat ping failed" >&2
fi
[ "$count" = 0 ]
