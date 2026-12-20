#!/usr/bin/env bash
#
# Container acceptance check.
#
# The image is the product: a route that answers in-process and 404s in the
# container is not done. Run this after `docker compose up -d --build --wait`;
# it fails loudly when the running container disagrees with the tree.
#
# It checks, in order:
#   - /health answers ok
#   - /api/features lists the feature matrix
#   - /api/settings answers
#   - the static UI is served (unless --no-ui)
#   - the CLI binary, run from the host against the container, can read
#     `features --json` and `commands --json`
#   - every extra route passed with --route answers 2xx
#
# Usage:
#   scripts/smoke.sh
#   scripts/smoke.sh --base http://127.0.0.1:8484 --route /api/acquisition/clients
#   scripts/smoke.sh --no-ui --route /api/taste
#
# Exit codes: 0 all checks passed; 1 one or more checks failed; 2 bad usage.

set -uo pipefail

BASE="${SMOKE_BASE_URL:-http://127.0.0.1:8484}"
CLI_BIN="${SMOKE_CLI:-packages/cli/dist/main.js}"
CHECK_UI=1
ROUTES=()

while [ $# -gt 0 ]; do
  case "$1" in
    --base) BASE="$2"; shift 2 ;;
    --cli) CLI_BIN="$2"; shift 2 ;;
    --no-ui) CHECK_UI=0; shift ;;
    --route) ROUTES+=("$2"); shift 2 ;;
    -h|--help) sed -n '3,29p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "smoke: unknown argument: $1" >&2; exit 2 ;;
  esac
done

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
FAILED=0
CHECKS=0

pass() { CHECKS=$((CHECKS + 1)); printf '  ok   %s\n' "$1"; }
fail() { CHECKS=$((CHECKS + 1)); FAILED=$((FAILED + 1)); printf '  FAIL %s\n' "$1"; }

# check_get <path> <label>
check_get() {
  local path="$1" label="${2:-$1}" body="$TMP/body.$CHECKS" code
  code=$(curl -sS -o "$body" -w '%{http_code}' --max-time 15 "$BASE$path" 2>"$TMP/err.$CHECKS")
  local curl_rc=$?
  if [ "$curl_rc" -ne 0 ]; then
    fail "$label (curl failed: $(tr '\n' ' ' <"$TMP/err.$CHECKS"))"
    return 1
  fi
  case "$code" in
    2??) pass "$label ($code)"; return 0 ;;
    *) fail "$label (HTTP $code)"; sed -n '1,5p' "$body" >&2; return 1 ;;
  esac
}

# json_assert <file> <expression over `body`> <label>
json_assert() {
  local file="$1" expr="$2" label="$3"
  if node -e "
    const fs = require('node:fs');
    const body = JSON.parse(fs.readFileSync(process.argv[1], 'utf8'));
    if (!($expr)) process.exit(1);
  " "$file" 2>"$TMP/json.$CHECKS"; then
    pass "$label"
  else
    fail "$label"
    sed -n '1,5p' "$TMP/json.$CHECKS" >&2
  fi
}

echo "smoke: $BASE"

# --- health ---------------------------------------------------------------
if check_get /health "GET /health"; then
  json_assert "$TMP/body.$((CHECKS - 1))" "body.ok === true" "/health reports ok"
fi

# --- feature matrix -------------------------------------------------------
if check_get /api/features "GET /api/features"; then
  json_assert "$TMP/body.$((CHECKS - 1))" "Array.isArray(body.features) && body.features.length > 0" "/api/features is a matrix"
fi

# --- settings -------------------------------------------------------------
if check_get /api/settings "GET /api/settings"; then
  json_assert "$TMP/body.$((CHECKS - 1))" "Array.isArray(body.settings) && body.settings.length > 0" "/api/settings lists defaults"
fi

# --- the image's own tools ------------------------------------------------
# The runtime installs the unpacker and Chromaprint; diagnostics is where a
# missing binary is a fact a person can act on, so the image gate asserts both
# rather than trusting the Dockerfile line.
if check_get /api/diagnostics "GET /api/diagnostics"; then
  # One body, two assertions: `json_assert` counts as a check, so the index is
  # captured before the first one moves it.
  diagnostics_body="$TMP/body.$((CHECKS - 1))"
  json_assert "$diagnostics_body" "body.unpack && body.unpack.tool !== null" "/api/diagnostics names the unpacker"
  json_assert "$diagnostics_body" "body.fingerprint && typeof body.fingerprint.version === 'string' && body.fingerprint.version.length > 0 && body.fingerprint.path !== null" "/api/diagnostics proves fpcalc"
fi

# --- encryption at rest ---------------------------------------------------
# A fresh container has no key until something is sealed; the surface must
# answer with a fingerprint-shaped status and a key section, never key material.
if check_get /api/security/encryption "GET /api/security/encryption"; then
  security_body="$TMP/body.$((CHECKS - 1))"
  json_assert "$security_body" "body.key && (body.key.fingerprint === '' || /^[0-9a-f]{16}$/.test(body.key.fingerprint)) && body.coverage && typeof body.coverage.sealed === 'number'" "/api/security/encryption reports a key fingerprint and coverage"
fi
if check_get /api/diagnostics "GET /api/diagnostics (secrets)"; then
  secrets_body="$TMP/body.$((CHECKS - 1))"
  json_assert "$secrets_body" "body.secrets && body.secrets.key !== undefined && typeof body.secrets.coverage.sealed === 'number'" "/api/diagnostics reports the secret store"
fi

# --- static UI ------------------------------------------------------------
if [ "$CHECK_UI" -eq 1 ]; then
  code=$(curl -sS -o "$TMP/ui.html" -w '%{http_code}' --max-time 15 "$BASE/" 2>"$TMP/ui.err")
  if [ "$code" = "200" ] && grep -qi '<html' "$TMP/ui.html"; then
    pass "GET / serves the static UI"
  else
    fail "GET / does not serve the static UI (HTTP ${code:-none})"
    sed -n '1,5p' "$TMP/ui.html" >&2
  fi
fi

# --- compression ----------------------------------------------------------
# A public page open is mostly transfer. The server must compress text bodies
# for a client that asks, and the image is where that is proved.
encoding_of() {
  local path="$1"
  curl -sS -D - -o /dev/null --max-time 15 -H 'Accept-Encoding: br, gzip' "$BASE$path" 2>/dev/null \
    | tr -d '\r' | awk 'tolower($1) == "content-encoding:" { print $2 }' | head -1
}
if [ "$CHECK_UI" -eq 1 ]; then
  ui_encoding=$(encoding_of "/")
  if [ -n "$ui_encoding" ]; then
    pass "the static UI is compressed ($ui_encoding)"
  else
    fail "the static UI is served without content-encoding"
  fi
fi
api_encoding=$(encoding_of "/api/features")
if [ -n "$api_encoding" ]; then
  pass "a large JSON read is compressed ($api_encoding)"
else
  fail "/api/features is served without content-encoding"
fi

# --- extra routes ---------------------------------------------------------
for route in "${ROUTES[@]:-}"; do
  [ -n "$route" ] || continue
  check_get "$route" "GET $route"
done

# --- CLI against the container -------------------------------------------
if [ ! -f "$CLI_BIN" ]; then
  fail "CLI is not built at $CLI_BIN (run: npm run build --workspace @freebootarr/cli)"
else
  if node "$CLI_BIN" --api-url "$BASE" features --json >"$TMP/cli-features.json" 2>"$TMP/cli.err"; then
    pass "CLI features --json"
    json_assert "$TMP/cli-features.json" "Array.isArray(body.data?.features) || Array.isArray(body.features)" "CLI features returns the matrix"
  else
    fail "CLI features --json (exit $?)"
    sed -n '1,10p' "$TMP/cli.err" >&2
  fi

  if node "$CLI_BIN" --api-url "$BASE" commands --json >"$TMP/cli-commands.json" 2>"$TMP/cli-cmd.err"; then
    pass "CLI commands --json"
    json_assert "$TMP/cli-commands.json" "Array.isArray(body.data?.commands) || Array.isArray(body.commands)" "CLI commands returns the surface"
  else
    fail "CLI commands --json (exit $?)"
    sed -n '1,10p' "$TMP/cli-cmd.err" >&2
  fi
fi

echo
if [ "$FAILED" -ne 0 ]; then
  echo "smoke: $FAILED of $CHECKS checks failed" >&2
  exit 1
fi
echo "smoke: all $CHECKS checks passed"
