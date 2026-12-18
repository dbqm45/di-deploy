#!/bin/sh
# Helpers shared by the scripts: env files are KEY=value lines; a value is set only where it is empty or missing, so a
# script never replaces a secret someone already put there (tests/scripts.test.js).

# env_get FILE KEY — the value of KEY in FILE (empty when missing).
env_get() {
  [ -f "$1" ] || return 0
  sed -n "s/^$2=//p" "$1" | tail -n 1
}

# env_fill FILE KEY VALUE — sets KEY=VALUE when KEY is missing or empty; prints the key when it did.
env_fill() {
  file="$1" key="$2" value="$3"
  [ -n "$(env_get "$file" "$key")" ] && return 0
  tmp="$file.tmp.$$"
  if grep -q "^$key=" "$file" 2>/dev/null; then
    awk -v k="$key" -v v="$value" 'BEGIN { FS = OFS = "=" } $1 == k && !done { print k "=" v; done = 1; next } { print }' "$file" > "$tmp"
  else
    { cat "$file" 2>/dev/null; printf '%s=%s\n' "$key" "$value"; } > "$tmp"
  fi
  chmod 600 "$tmp" && mv "$tmp" "$file"
  echo "  $key"
}

random_hex() { openssl rand -hex "${1:-24}"; }

# shared NAME FILE KEY FILE KEY — one random secret at two ends: whichever end has it already gives it to the other.
shared() {
  value="$(env_get "$2" "$3")"
  [ -n "$value" ] || value="$(env_get "$4" "$5")"
  [ -n "$value" ] || value="$(random_hex 32)"
  env_fill "$2" "$3" "$value"
  env_fill "$4" "$5" "$value"
}
