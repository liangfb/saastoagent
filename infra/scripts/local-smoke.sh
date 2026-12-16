#!/usr/bin/env bash
# Local smoke test: build the backend / frontend / mcp-runtime images, start
# Postgres + Redis, initialise the schema, run the three containers and probe
# their health endpoints. Prints "SMOKE OK" on success.
#
#   ./infra/scripts/local-smoke.sh          # uses docker, else podman
#   CONTAINER_CLI=podman ./infra/scripts/local-smoke.sh
#
# Needs: a running container engine (podman: `podman machine start`), Node 24
# with backend/node_modules installed (for `prisma db push`), curl.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
. "${SCRIPT_DIR}/lib/container-cli.sh"
resolve_container_cli || exit 1
CLI="${CONTAINER_CLI}"

PREFIX="am-smoke-"
PG_PORT=55432
REDIS_PORT=56379
BACKEND_PORT=18000
FRONTEND_PORT=18001
MCP_PORT=18080
WAIT_SECONDS=90

if [ "${CLI}" = "podman" ]; then HOST_ALIAS="host.containers.internal"; else HOST_ALIAS="host.docker.internal"; fi
# Throwaway Postgres for this run only: a fresh random password each time, so
# no credential literal lives in the repo.
PG_PASSWORD="$(od -An -tx1 -N16 /dev/urandom | tr -d ' \n')"
DB_URL_HOST="postgresql://postgres:${PG_PASSWORD}@localhost:${PG_PORT}/agentic_mesh"
DB_URL_CONTAINER="postgresql://postgres:${PG_PASSWORD}@${HOST_ALIAS}:${PG_PORT}/agentic_mesh"

log() { printf '[smoke] %s\n' "$*"; }

cleanup() {
  local ids
  ids="$("${CLI}" ps -aq --filter "name=^${PREFIX}" 2>/dev/null || true)"
  if [ -n "${ids}" ]; then
    # shellcheck disable=SC2086
    # -v: also drop the anonymous volumes postgres/redis images declare
    "${CLI}" rm -f -v ${ids} >/dev/null 2>&1 || true
  fi
}

fail() {
  local container=$1 msg=$2
  log "FAIL: ${msg}"
  if [ -n "${container}" ]; then
    log "last 50 log lines of ${PREFIX}${container}:"
    "${CLI}" logs --tail 50 "${PREFIX}${container}" 2>&1 || true
  fi
  exit 1
}

# wait_for <container> <description> <command...>: poll until the command succeeds.
wait_for() {
  local container=$1 desc=$2
  shift 2
  local deadline=$((SECONDS + WAIT_SECONDS))
  until "$@" >/dev/null 2>&1; do
    if [ "${SECONDS}" -ge "${deadline}" ]; then fail "${container}" "${desc} not ready after ${WAIT_SECONDS}s"; fi
    sleep 2
  done
  log "${desc}: ok"
}

json_field_is() { # json_field_is <url> <python-expr on parsed json d> 
  curl -fsS "$1" | python3 -I -c "import json,sys; d=json.load(sys.stdin); sys.exit(0 if ($2) else 1)"
}

cleanup            # leftovers from a previous failed run
trap cleanup EXIT

for svc in backend frontend mcp-runtime; do
  log "building ${svc} (${CLI}, linux/amd64)..."
  build_log="$(mktemp -t am-smoke-build.XXXXXX)"
  if ! "${CLI}" build --platform linux/amd64 -t "localhost/${PREFIX}${svc}:latest" "${PROJECT_ROOT}/${svc}" >"${build_log}" 2>&1; then
    log "last 50 lines of the ${svc} build:"
    tail -n 50 "${build_log}"
    rm -f "${build_log}"
    fail "" "image build failed for ${svc}"
  fi
  rm -f "${build_log}"
done

log "starting postgres + redis..."
"${CLI}" run -d --name "${PREFIX}postgres" -p "${PG_PORT}:5432" \
  -e POSTGRES_PASSWORD="${PG_PASSWORD}" -e POSTGRES_DB=agentic_mesh postgres:16-alpine >/dev/null
"${CLI}" run -d --name "${PREFIX}redis" -p "${REDIS_PORT}:6379" redis:7-alpine >/dev/null
# -h 127.0.0.1: probe TCP — the first-boot init server only listens on the Unix socket
wait_for postgres "postgres" "${CLI}" exec "${PREFIX}postgres" pg_isready -h 127.0.0.1 -U postgres -d agentic_mesh

log "initialising schema (prisma db push)..."
(cd "${PROJECT_ROOT}/backend" && DATABASE_URL="${DB_URL_HOST}" npx prisma db push --skip-generate >/dev/null) \
  || fail "" "prisma db push failed"

log "starting app containers..."
"${CLI}" run -d --name "${PREFIX}backend" --platform linux/amd64 -p "${BACKEND_PORT}:8000" \
  -e NODE_ENV=production \
  -e DATABASE_URL="${DB_URL_CONTAINER}" \
  -e REDIS_URL="redis://${HOST_ALIAS}:${REDIS_PORT}/0" \
  -e REDIS_HOST="${HOST_ALIAS}" -e REDIS_PORT="${REDIS_PORT}" \
  -e JWT_SECRET_KEY=smoke-secret-key \
  "localhost/${PREFIX}backend:latest" >/dev/null
"${CLI}" run -d --name "${PREFIX}frontend" --platform linux/amd64 -p "${FRONTEND_PORT}:3000" \
  "localhost/${PREFIX}frontend:latest" >/dev/null
"${CLI}" run -d --name "${PREFIX}mcp-runtime" --platform linux/amd64 -p "${MCP_PORT}:8080" \
  -v "${SCRIPT_DIR}/smoke/mcp-runtime-config.json:/etc/mcp/config.json:ro" \
  "localhost/${PREFIX}mcp-runtime:latest" >/dev/null

wait_for backend "backend /health" json_field_is "http://localhost:${BACKEND_PORT}/health" "d['data']['status'] == 'ok'"
wait_for frontend "frontend /health" bash -c "[ \"\$(curl -fsS http://localhost:${FRONTEND_PORT}/health)\" = ok ]"
wait_for mcp-runtime "mcp-runtime /healthz" json_field_is "http://localhost:${MCP_PORT}/healthz" "d['status'] == 'ok'"

echo "SMOKE OK"
