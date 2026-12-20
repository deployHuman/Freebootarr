#!/usr/bin/env bash
#
# Compile and prove the image.
#
# Build the host CLI, then run docker compose up in a disposable project with
# its own image tag, loopback port and data. Smoke the product image and remove
# only that project's resources. The server and UI compile inside the image.
#
# Usage:
#   scripts/docker-gate.sh
#   scripts/docker-gate.sh --route /api/acquisition/clients --route /api/taste
#   scripts/docker-gate.sh --keep          # print the smoke URL and teardown command
#   scripts/docker-gate.sh --no-ui         # skip the static-UI check
#
# Exit codes: 0 passed; 1 the build, smoke or cleanup failed; 2 bad usage;
# 3 too little memory available to build safely.

set -uo pipefail

SMOKE_ARGS=()
KEEP=0
MIN_AVAILABLE_MB="${DOCKER_GATE_MIN_AVAILABLE_MB:-4096}"

while [ $# -gt 0 ]; do
  case "$1" in
    --route)
      if [[ $# -lt 2 || "$2" != /* ]]; then
        echo "docker-gate: --route needs an HTTP path starting with /" >&2
        exit 2
      fi
      SMOKE_ARGS+=(--route "$2"); shift 2 ;;
    --no-ui) SMOKE_ARGS+=(--no-ui); shift ;;
    --keep) KEEP=1; shift ;;
    -h|--help) sed -n '3,22p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "docker-gate: unknown argument: $1" >&2; exit 2 ;;
  esac
done

ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd) || exit 1
cd -- "$ROOT" || exit 1

available_mb() {
  free -m | awk '/^Mem:/{print $7}'
}

AVAILABLE=$(available_mb)
if [ "$AVAILABLE" -lt "$MIN_AVAILABLE_MB" ]; then
  echo "docker-gate: only ${AVAILABLE} MiB available; need ${MIN_AVAILABLE_MB} MiB." >&2
  echo "docker-gate: stop another compile or wait; do not start this one." >&2
  exit 3
fi

echo "docker-gate: checking storage deployment contracts"
if ! scripts/test-safe.sh scripts/storage-contract.test.ts; then
  exit 1
fi

echo "docker-gate: building the CLI"
if ! npm run build --workspace @freebootarr/cli; then
  echo "docker-gate: CLI build failed" >&2
  exit 1
fi

project="freebootarr-smoke-$$-$RANDOM"
gate_root="$(mktemp -d "${TMPDIR:-/tmp}/freebootarr-gate.XXXXXX")" || exit 1
mkdir -p "$gate_root/state" "$gate_root/artwork" "$gate_root/music" \
  "$gate_root/movies" "$gate_root/tv" "$gate_root/downloads"
# An explicit file and env file exclude local Compose overrides and .env.
# The project gets its own image tag, container name, loopback port and bind
# roots so the gate never touches a real state or media directory.
compose=(
  env "FREEBOOTARR_COMPOSE_IMAGE=$project-api:local"
  "FREEBOOTARR_COMPOSE_CONTAINER=$project-api"
  "FREEBOOTARR_BIND_ADDRESS=127.0.0.1" "FREEBOOTARR_PUBLISHED_PORT=0"
  "FREEBOOTARR_STATE_DIR=$gate_root/state" "FREEBOOTARR_ARTWORK_DIR=$gate_root/artwork"
  "FREEBOOTARR_MUSIC_DIR=$gate_root/music" "FREEBOOTARR_MOVIES_DIR=$gate_root/movies"
  "FREEBOOTARR_TV_DIR=$gate_root/tv" "FREEBOOTARR_DOWNLOADS_DIR=$gate_root/downloads"
  docker compose --env-file /dev/null --file "$ROOT/compose.yaml" --project-name "$project"
)
cleanup_command=("${compose[@]}" down --volumes --rmi all)

print_cleanup() {
  printf '  %q' "${cleanup_command[@]}"
  printf ' && rm -rf %q\n' "$gate_root"
}

cleanup() {
  local result=$?
  trap - EXIT
  if ! "${cleanup_command[@]}" >/dev/null; then
    echo "docker-gate: cleanup failed; remove the smoke project with:" >&2
    print_cleanup >&2
    result=1
  fi
  rm -rf "$gate_root"
  exit "$result"
}

trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

echo "docker-gate: building and starting $project"
if ! "${compose[@]}" up -d --build --wait; then
  echo "docker-gate: the image did not build or did not become healthy" >&2
  "${compose[@]}" logs --tail=80 api >&2
  exit 1
fi

if ! binding=$("${compose[@]}" port api 8484) || [[ ! "$binding" =~ ^127\.0\.0\.1:[1-9][0-9]*$ ]]; then
  echo "docker-gate: no loopback HTTP port for $project" >&2
  exit 1
fi
base="http://$binding"

echo "docker-gate: running smoke checks at $base"
scripts/smoke.sh --base "$base" "${SMOKE_ARGS[@]}"
RESULT=$?

if [ "$RESULT" -ne 0 ]; then
  echo "docker-gate: smoke failed; last container lines follow" >&2
  "${compose[@]}" logs --tail=80 api >&2
fi

if [ "$KEEP" -eq 1 ]; then
  trap - EXIT
  echo "docker-gate: leaving $project at $base; remove it with:"
  print_cleanup
fi

exit "$RESULT"
