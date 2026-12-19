#!/usr/bin/env bash
# Shared helper: pick the container CLI used to build/push images.
#
#   . "${SCRIPT_DIR}/lib/container-cli.sh" && resolve_container_cli || exit 1
#   "${CONTAINER_CLI}" build --platform linux/amd64 ...
#
# CONTAINER_CLI may be preset (e.g. CONTAINER_CLI=podman); otherwise docker is
# preferred, then podman. Uses only bash builtins so it works with a minimal PATH.

resolve_container_cli() {
  if [ -n "${CONTAINER_CLI:-}" ]; then
    if command -v "${CONTAINER_CLI}" >/dev/null 2>&1; then
      export CONTAINER_CLI
      return 0
    fi
    echo "error: CONTAINER_CLI=${CONTAINER_CLI} not found on PATH" >&2
    return 1
  fi
  local candidate
  for candidate in docker podman; do
    if command -v "${candidate}" >/dev/null 2>&1; then
      CONTAINER_CLI="${candidate}"
      export CONTAINER_CLI
      return 0
    fi
  done
  echo "error: neither docker nor podman found on PATH (set CONTAINER_CLI to override)" >&2
  return 1
}
