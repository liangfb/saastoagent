#!/usr/bin/env bash
# Tests for container-cli.sh. Run: bash infra/scripts/lib/container-cli.test.sh
set -u

LIB="$(cd "$(dirname "$0")" && pwd)/container-cli.sh"
BASH_BIN="$(command -v bash)"
PASSED=0
FAILED=0
STUB_ROOT="$(mktemp -d)"
trap 'rm -rf "${STUB_ROOT}"' EXIT

# make_stub <names...> → prints a temp dir containing executable stubs
make_stub() {
  local dir
  dir="$(mktemp -d "${STUB_ROOT}/stub.XXXXXX")"
  for name in "$@"; do
    printf '#!/bin/sh\nexit 0\n' > "${dir}/${name}"
    chmod +x "${dir}/${name}"
  done
  echo "${dir}"
}

# run_case <name> <stub-dir> <preset CONTAINER_CLI or empty> <expect-rc> <expect-cli> <expect-stderr-substring>
run_case() {
  local name=$1 stub=$2 preset=$3 want_rc=$4 want_cli=$5 want_err=$6
  local out err rc
  err="$(mktemp)"
  out="$(env -i PATH="${stub}" ${preset:+CONTAINER_CLI="${preset}"} "${BASH_BIN}" -c \
    ". '${LIB}'; resolve_container_cli; rc=\$?; printf '%s|%s' \"\$rc\" \"\${CONTAINER_CLI:-}\"" 2>"${err}")"
  rc="${out%%|*}"
  local cli="${out#*|}"
  if [ "${rc}" = "${want_rc}" ] && [ "${cli}" = "${want_cli}" ] && { [ -z "${want_err}" ] || grep -q -- "${want_err}" "${err}"; }; then
    PASSED=$((PASSED + 1))
  else
    FAILED=$((FAILED + 1))
    echo "FAIL ${name}: rc=${rc} cli='${cli}' stderr='$(cat "${err}")' (want rc=${want_rc} cli='${want_cli}' err~'${want_err}')"
  fi
  rm -f "${err}"
}

run_case "(a) only podman"            "$(make_stub podman)"        ""        0 podman  ""
run_case "(b) docker and podman"      "$(make_stub docker podman)" ""        0 docker  ""
run_case "(c) explicit podman"        "$(make_stub docker podman)" podman    0 podman  ""
run_case "(d) neither"                "$(make_stub)"               ""        1 ""      "neither docker nor podman found"
run_case "(e) explicit missing CLI"   "$(make_stub docker podman)" nerdctl   1 nerdctl "CONTAINER_CLI=nerdctl not found"

if [ "${FAILED}" -ne 0 ]; then
  echo "container-cli: ${PASSED} passed, ${FAILED} failed"
  exit 1
fi
echo "container-cli: ${PASSED} passed"
