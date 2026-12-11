#!/usr/bin/env bash
# Runs the live-mode suites: the app's live code and the server functions against
# PostgREST (the API layer Supabase uses) on a fresh copy of the migrations.
# Needs Node 20+ and the PostgREST v12 binary (set POSTGREST=/path/to/postgrest
# if it is not on PATH). Each suite gets its own fresh database.
set -euo pipefail
cd "$(dirname "$0")"
POSTGREST=${POSTGREST:-postgrest}
for port in 5433 3001 54321 54322; do
  if (echo > /dev/tcp/127.0.0.1/$port) 2>/dev/null; then echo "Port $port is already in use. Stop whatever is using it (an earlier run?) and try again."; exit 1; fi
done
APP=$(cd ../../../app && pwd)
[ -d node_modules ] || npm install --no-audit --no-fund
[ -d "$APP/node_modules" ] || (cd "$APP" && npm ci --no-audit --no-fund)
banner="import { createRequire } from 'module'; const require = createRequire(import.meta.url);"
for t in live functions; do
  NODE_PATH="$APP/node_modules" "$APP/node_modules/.bin/esbuild" "$t.test.ts" --bundle --platform=node --format=esm \
    --outfile="$t.test.mjs" --banner:js="$banner" --log-level=warning
done

pids=()
wait_for() { for _ in $(seq 1 90); do if eval "$1" >/dev/null 2>&1; then return 0; fi; sleep 1; done; echo "timed out waiting for: $2"; return 1; }
start() {
  node server.mjs > server.log 2>&1 & pids+=($!)
  wait_for "grep -q 'db ready' server.log" "database"
  "$POSTGREST" pgrst.conf > pgrst.log 2>&1 & pids+=($!)
  node proxy.mjs > proxy.log 2>&1 & pids+=($!)
  wait_for "curl -sf http://127.0.0.1:54321/rest/v1/ -o /dev/null" "PostgREST"
}
stop() { for p in "${pids[@]:-}"; do kill "$p" 2>/dev/null || true; done; wait 2>/dev/null || true; pids=(); }
trap stop EXIT

status=0
echo "== App live mode (live.test.ts)";         start; node live.test.mjs      || status=1; stop
echo; echo "== Server functions (functions.test.ts)"; start; node functions.test.mjs || status=1; stop
exit $status
