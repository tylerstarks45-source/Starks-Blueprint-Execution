#!/usr/bin/env bash
set -euo pipefail

export PORT="${PORT:-8080}"

node scripts/pnpm-shim.cjs --filter @workspace/api-server run start &
api_pid=$!
node scripts/pnpm-shim.cjs --filter @workspace/api-server run start:worker &
worker_pid=$!

shutdown() {
  trap - TERM INT
  kill -TERM "$api_pid" "$worker_pid" 2>/dev/null || true
  wait "$api_pid" "$worker_pid" 2>/dev/null || true
  exit 0
}
trap shutdown TERM INT

wait -n "$api_pid" "$worker_pid"
status=$?
kill -TERM "$api_pid" "$worker_pid" 2>/dev/null || true
wait "$api_pid" "$worker_pid" 2>/dev/null || true
exit "$status"
