#!/usr/bin/env bash
#
# Deterministic drift checks for this tree.
#
# No network, no compile, no test run. Reads tracked files and `git` metadata,
# then prints one PASS/WARN/FAIL line per check and a summary. Exit is 0 when
# there is no FAIL, 1 on FAIL, 2 on bad usage. A WARN is not a pass: it is a
# finding a reviewer must read.
#
# Usage:
#   scripts/check-drift.sh
#
# The checks live in scripts/check-drift/ (context + one module per section);
# this wrapper only validates usage and starts the node program.
#
# Allowlists live beside the check they narrow, with a reason and a date. Do not
# add a broad path to silence a family; fix the drift or record the exception.

set -uo pipefail

cd "$(dirname "$0")/.." || exit 2

while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help)
      sed -n '3,17p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "check-drift: unknown argument: $1" >&2
      exit 2
      ;;
  esac
done

exec node scripts/check-drift/main.mjs
