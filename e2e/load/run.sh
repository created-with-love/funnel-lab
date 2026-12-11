#!/usr/bin/env bash
# Starts the built API (test mode, test database and Redis, port 4100, embedded worker), seeds the demo funnel,
# runs k6 in Docker (Docker Desktop: host.docker.internal), stops the API.
# Usage: pnpm load   ·   SCALE=4 DURATION=30s pnpm load   ·   DATABASE_POOL_SIZE=30 SCALE=8 pnpm load
set -euo pipefail
cd "$(dirname "$0")/../.."
PORT=4100
if lsof -nP -iTCP:$PORT -sTCP:LISTEN >/dev/null 2>&1; then echo "Port $PORT is busy (an e2e run?). Stop it first." >&2; exit 1; fi

# Only the two values we need, read as data (the file is never executed as shell code).
env_value() { grep -E "^$1=" apps/api/.env | tail -1 | cut -d= -f2- | sed -E 's/^"(.*)"$/\1/'; }
TEST_DATABASE_URL="${TEST_DATABASE_URL:-$(env_value TEST_DATABASE_URL)}"
TEST_REDIS_URL="${TEST_REDIS_URL:-$(env_value TEST_REDIS_URL)}"
: "${TEST_DATABASE_URL:?TEST_DATABASE_URL is not set}" "${TEST_REDIS_URL:?TEST_REDIS_URL is not set (never load-test the dev Redis)}"

export NODE_ENV=test PORT DATABASE_URL="$TEST_DATABASE_URL" REDIS_URL="$TEST_REDIS_URL" APP_URL=http://localhost:3100 \
  EMBEDDED_WORKER=true OUTBOX_POLL_MS=200
pnpm --filter @funnel-lab/api exec prisma migrate deploy >/dev/null
pnpm --filter @funnel-lab/api db:seed >/dev/null
node apps/api/dist/main.js > e2e/load/api.log 2>&1 &
API_PID=$!
trap 'kill $API_PID 2>/dev/null || true' EXIT
for _ in $(seq 1 60); do
  kill -0 $API_PID 2>/dev/null || { echo "The API exited, see e2e/load/api.log" >&2; exit 1; }
  curl -sf "http://localhost:$PORT/healthz" >/dev/null && break
  sleep 1
done
curl -sf "http://localhost:$PORT/healthz" >/dev/null || { echo "The API did not become healthy, see e2e/load/api.log" >&2; exit 1; }

# CPU of the API process (it also runs the worker), sampled every 2 s, for the report.
( while kill -0 $API_PID 2>/dev/null; do ps -o %cpu= -p $API_PID; sleep 2; done ) > e2e/load/cpu.log 2>/dev/null &

docker run --rm -i -v "$PWD/e2e/load:/load" \
  -e API_URL="http://host.docker.internal:$PORT" -e ORIGIN=http://localhost:3100 \
  -e FAKE_PROVIDER_SECRET="${FAKE_PROVIDER_SECRET:-dev-only-fake-provider-secret-not-for-production}" \
  -e DURATION="${DURATION:-60s}" -e SCALE="${SCALE:-1}" \
  grafana/k6:1.4.2 run --summary-export=/load/results.json /load/k6.js || status=$?

sort -n e2e/load/cpu.log | awk '{a[NR]=$1} END {if (NR) printf "API process CPU: median %.0f%%, max %.0f%% (100%% = one core)\n", a[int((NR+1)/2)], a[NR]}'
exit "${status:-0}"  # k6 fails the run when a threshold is crossed
