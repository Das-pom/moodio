#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
FRONTEND_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
START_SCRIPT="$FRONTEND_DIR/start.sh"
AGENT_BASE_URL="${MOODIO_AGENT_BASE_URL:-http://127.0.0.1:8791}"
MOODIO_START_SERVICES="${MOODIO_START_SERVICES:-1}"
MOODIO_OPEN_APP="${MOODIO_OPEN_APP:-0}"
MOODIO_APP_URL="${MOODIO_APP_URL:-http://127.0.0.1:5173}"
MOODIO_AGENT_WAIT_SECONDS="${MOODIO_AGENT_WAIT_SECONDS:-20}"

log() {
  printf '[MooDio Alarm] %s\n' "$1" >&2
}

agent_ready() {
  curl --silent --fail --output /dev/null "$AGENT_BASE_URL/health"
}

wait_for_agent() {
  local waited=0
  while [ "$waited" -lt "$MOODIO_AGENT_WAIT_SECONDS" ]; do
    if agent_ready; then
      return 0
    fi
    sleep 1
    waited=$((waited + 1))
  done

  return 1
}

if [ "$MOODIO_START_SERVICES" = "1" ]; then
  log "ensuring local services are running"
  "$START_SCRIPT" start >/dev/null
fi

if ! wait_for_agent; then
  log "agent is not reachable at $AGENT_BASE_URL"
  exit 1
fi

if [ "$MOODIO_OPEN_APP" = "1" ] && command -v open >/dev/null 2>&1; then
  log "opening MooDio frontend"
  open "$MOODIO_APP_URL" >/dev/null 2>&1 || true
fi

curl --fail --silent --show-error \
  -X POST "$AGENT_BASE_URL/alarms/fire" \
  -H 'Content-Type: application/json' \
  -d '{"source":"external-alarm","routine":"morning","alarmId":"morning"}'

printf '\n'
