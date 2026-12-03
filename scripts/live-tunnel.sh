#!/usr/bin/env bash
# Start a temporary, signed Twilio Voice Undo endpoint on your own computer.
set -euo pipefail
cd "$(dirname "$0")/.."
command -v cloudflared >/dev/null || { echo 'Install cloudflared first: brew install cloudflared' >&2; exit 1; }
command -v node >/dev/null || { echo 'Node.js 24+ is required.' >&2; exit 1; }
node -e 'if(Number(process.versions.node.split(".")[0])<24)process.exit(1)' || { echo 'Node.js 24+ is required.' >&2; exit 1; }
test -d node_modules/ws && test -d node_modules/twilio || { echo 'Run npm ci first.' >&2; exit 1; }
if [[ -z "${TWILIO_ACCOUNT_SID:-}" ]]; then
  read -r -p 'Twilio Account SID (AC…): ' TWILIO_ACCOUNT_SID </dev/tty
fi
[[ "$TWILIO_ACCOUNT_SID" =~ ^AC[0-9a-fA-F]{32}$ ]] || { echo 'That is not a valid Account SID.' >&2; exit 1; }
if [[ -z "${TWILIO_AUTH_TOKEN:-}" ]]; then
  read -rs -p 'Twilio Auth Token (hidden): ' TWILIO_AUTH_TOKEN </dev/tty
  printf '\n'
fi
test -n "$TWILIO_AUTH_TOKEN" || { echo 'An Auth Token is required for webhook verification.' >&2; exit 1; }
export TWILIO_ACCOUNT_SID TWILIO_AUTH_TOKEN
export HOST=127.0.0.1 PORT="${PORT:-3000}" ENABLE_REHEARSAL=0
export DAILY_PHONE_CAP="${DAILY_PHONE_CAP:-12}"
export DEMO_VIEWER_KEY="${DEMO_VIEWER_KEY:-$(node -e 'process.stdout.write(require("node:crypto").randomBytes(24).toString("hex"))')}"
scratch="$(mktemp -d)"
tunnel_pid=""; app_pid=""
cleanup() {
  if [[ -n "$app_pid" ]]; then kill "$app_pid" 2>/dev/null || true; wait "$app_pid" 2>/dev/null || true; fi
  if [[ -n "$tunnel_pid" ]]; then kill "$tunnel_pid" 2>/dev/null || true; wait "$tunnel_pid" 2>/dev/null || true; fi
  rm -rf "$scratch"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
# The temporary tunnel only needs the local address, not account credentials.
env -u TWILIO_ACCOUNT_SID -u TWILIO_AUTH_TOKEN -u DEMO_VIEWER_KEY -u OPENAI_API_KEY cloudflared tunnel --url "http://127.0.0.1:$PORT" --protocol http2 >"$scratch/tunnel.log" 2>&1 &
tunnel_pid=$!
origin=''
for ((i=0;i<40;i++)); do
  origin="$(grep -m1 -Eo 'https://[a-zA-Z0-9-]+\.trycloudflare\.com' "$scratch/tunnel.log" || true)"
  if [[ -n "$origin" ]]; then break; fi
  kill -0 "$tunnel_pid" 2>/dev/null || break
  sleep 1
done
if [[ -z "$origin" ]]; then
  echo 'No HTTPS tunnel was created. Leave your Twilio webhook unchanged.' >&2
  tail -n 12 "$scratch/tunnel.log" >&2
  exit 1
fi
export PUBLIC_BASE_URL="$origin"
node --env-file-if-exists=.env src/server.ts &
app_pid=$!
ready=0
for ((i=0;i<20;i++)); do
  if ! kill -0 "$app_pid" 2>/dev/null; then break; fi
  if curl -fsS --max-time 3 "$origin/health" 2>/dev/null | grep -q '"telephonyConfigured":true'; then ready=1; break; fi
  sleep 1
done
[[ "$ready" = 1 ]] || { echo 'Public health check did not pass. Do not change the Twilio webhook.' >&2; exit 1; }
printf '\nTwilio Custom inbound webhook (POST): %s/voice\n' "$origin"
printf 'Dashboard: http://127.0.0.1:%s/demo\nViewer key (use locally): %s\n' "$PORT" "$DEMO_VIEWER_KEY"
printf 'Keep this terminal open for the test. Afterward restore the Twilio test scenario, then stop this script.\n\n'
wait "$app_pid"
