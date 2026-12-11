#!/bin/sh
# Make OpenAI available as a choice in the website's AI switch, or remove it.
#
#   sh scripts/use-openai.sh        ask for an OpenAI API key, check it, save it
#   sh scripts/use-openai.sh off    remove the key; everyone is back on the local AI
#
# Each user then picks "Local AI" or "OpenAI" in the website header; the choice
# applies only to their own questions.
#
# The key is typed hidden, checked against OpenAI, and saved only in .env
# (gitignored, readable only by you). It is never printed or passed on a
# command line, where other processes could see it.
set -eu
cd "$(dirname "$0")/.."

CHAT_MODEL=gpt-4o-mini
API=https://api.openai.com/v1

# Remove one KEY=... line from .env, keeping everything else.
unset_env() {
  touch .env
  chmod 600 .env
  grep -v "^$1=" .env > .env.tmp || true
  mv .env.tmp .env
  chmod 600 .env
}

# Replace (or add) one KEY=value line in .env.
set_env() {
  unset_env "$1"
  printf '%s=%s\n' "$1" "$2" >> .env
}

restart_backend() {
  if docker compose ps --status running --services 2>/dev/null | grep -qx backend; then
    echo "Restarting the backend to apply it..."
    docker compose up -d backend >/dev/null
    echo "Done. Reload the website."
  else
    echo "Start the app with: docker compose up --build"
  fi
}

if [ "${1:-}" = "off" ]; then
  unset_env OPENAI_API_KEY
  echo "Removed the OpenAI key. Everyone's answers now come from the local AI."
  restart_backend
  exit 0
fi

printf 'OpenAI API key (typing is hidden): '
# Hide typing when run in a terminal (the key can also be piped in).
if [ -t 0 ]; then stty -echo; trap 'stty echo' EXIT INT TERM; fi
read -r KEY || true
if [ -t 0 ]; then stty echo; fi
echo
KEY=$(printf '%s' "$KEY" | tr -d '[:space:]')
if [ -z "$KEY" ]; then
  echo "No key entered; nothing changed."
  exit 1
fi

# The key goes to curl in a private temp file, not on the command line.
HDR=$(mktemp)
OUT=$(mktemp)
trap 'if [ -t 0 ]; then stty echo; fi; rm -f "$HDR" "$OUT"' EXIT INT TERM
chmod 600 "$HDR"
printf 'Authorization: Bearer %s\nContent-Type: application/json\n' "$KEY" > "$HDR"

# POST $1 with JSON body $2; prints the HTTP status, response body in $OUT.
call() {
  curl -sS -o "$OUT" -w '%{http_code}' -H @"$HDR" -d "$2" "$API/$1" 2>/dev/null || true
}

explain() {
  case "$1" in
    000) echo "Could not reach OpenAI. Check your internet connection and try again." ;;
    401) echo "OpenAI rejected this key. Copy it again from https://platform.openai.com/api-keys and rerun this script." ;;
    429) if grep -q insufficient_quota "$OUT"; then
           echo "The key works, but the account has no credit. Add billing at https://platform.openai.com/settings/organization/billing and rerun."
         else
           echo "OpenAI is rate-limiting this key right now. Wait a minute and rerun."
         fi ;;
    403|404) echo "This key can't use $2. Check the project's model permissions at https://platform.openai.com and rerun." ;;
    *) echo "OpenAI answered with HTTP $1 for $2:"; head -c 300 "$OUT"; echo ;;
  esac
  echo "Nothing changed."
  exit 1
}

echo "Checking the key with OpenAI..."
STATUS=$(call chat/completions "{\"model\":\"$CHAT_MODEL\",\"max_tokens\":1,\"messages\":[{\"role\":\"user\",\"content\":\"ok\"}]}")
[ "$STATUS" = 200 ] || explain "$STATUS" "$CHAT_MODEL"
echo "Key works ($CHAT_MODEL)."

set_env OPENAI_API_KEY "$KEY"
echo "Saved to .env. OpenAI is now a choice in the AI switch at the top of the website."
echo "Users who pick it send their questions, and the passages that match them, to OpenAI."
echo "Remove it any time with: sh scripts/use-openai.sh off"
restart_backend
