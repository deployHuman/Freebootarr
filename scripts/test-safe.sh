#!/usr/bin/env bash
#
# Run tests without risking the workstation.
#
# Why this exists: `NODE_OPTIONS="--max-old-space-size=3072"` caps only V8's old
# space. The UI tests load jsdom, React, the testing library and the Next runtime
# before a single assertion runs, and `tsx` also spawns an esbuild service. Total
# resident memory for one of those files has repeatedly exceeded a gigabyte, and
# a handful in parallel has taken this host — memory *and* swap — down more than
# once. A heap flag cannot prevent that, because the memory is not in the heap.
#
# So the cap is applied to the process, not to V8:
#
#   systemd-run --user --scope -p MemoryMax=2G -p MemorySwapMax=0
#
# That caps the whole scope, and the OOM killer fires inside it instead of
# across the host. Where systemd scopes are unavailable, `ulimit -v` is a
# weaker, per-process address-space limit. The header reports the actual cap.
#
# Usage:
#   scripts/test-safe.sh packages/ui/tests/settings.test.tsx
#   scripts/test-safe.sh packages/server/tests/*.test.ts
#   scripts/test-safe.sh --pkg ui tests/settings.test.tsx
#   scripts/test-safe.sh --keep-going packages/core/tests/*.test.ts
#
# Debugging a file that hangs or is killed:
#   scripts/test-safe.sh --verbose packages/ui/tests/setup.test.tsx
#   scripts/test-safe.sh --filter "disabling the active type" <file>
#   scripts/test-safe.sh --timeout 600 --verbose <file>
#   scripts/test-safe.sh --keep-log <file>
#
#   --verbose      stream the file's own output live while it runs
#   --filter RE    pass `--test-name-pattern=RE` to the runner
#   --timeout N    per-file wall clock in seconds (default $TEST_FILE_TIMEOUT or 180)
#   --no-force-exit  keep the runner's normal exit instead of `--test-force-exit`
#   --keep-log     keep every run's log, not only a failed one
#
# A file's log is always written to a scratch file. When a file does not pass,
# the log is copied to ${TEST_LOG_DIR:-$TMPDIR/test-safe}, its path is printed,
# and the tail is shown, so the next debugging run does not start from "killed"
# with no evidence.
#
# Workspace-relative paths also work from the workspace, as used by npm test.
# Missing files are usage errors. One file runs per process, and a file killed
# by the cap is reported as killed, never as passing.

set -uo pipefail

MEM_CAP="${TEST_MEM_MAX:-2G}"
SWAP_CAP="${TEST_SWAP_MAX:-0}"
FALLBACK_VMEM_KB=4194304
FILE_TIMEOUT="${TEST_FILE_TIMEOUT:-180}"
LOG_DIR="${TEST_LOG_DIR:-${TMPDIR:-/tmp}/test-safe}"
# The default is the cap, not a comfortable margin above it. The scope cap below
# is what contains a runaway file — it dies inside its own scope and is reported
# as killed — so the floor only has to stop a run that starts with the host
# already at its limit.
MIN_AVAILABLE_MB="${TEST_MIN_AVAILABLE_MB:-2048}"
# The floor may be raised freely: a machine under load should refuse sooner. It
# may not be lowered past this without a second, deliberate opt-in, because a
# sliding floor is exactly how a slow host becomes a dead one. The default
# above sits at this floor, so lowering it further still needs the opt-in, and
# raising it per run still works.
HARD_FLOOR_MB="${TEST_HARD_FLOOR_MB:-2048}"

KEEP_GOING=0
VERBOSE=0
KEEP_LOG=0
FORCE_EXIT=1
PKG_DIR=""
FILTER=""
FILES=()
TEST_ARGS=()

while [ $# -gt 0 ]; do
  case "$1" in
    --keep-going) KEEP_GOING=1; shift ;;
    --verbose) VERBOSE=1; shift ;;
    --keep-log) KEEP_LOG=1; shift ;;
    --no-force-exit) FORCE_EXIT=0; shift ;;
    --timeout)
      if [[ $# -lt 2 || ! "$2" =~ ^[0-9]+$ || "$2" -le 0 ]]; then
        echo "test-safe: --timeout needs a positive number of seconds" >&2
        exit 2
      fi
      FILE_TIMEOUT="$2"; shift 2 ;;
    --filter)
      if [[ $# -lt 2 || -z "$2" || "$2" == -* ]]; then
        echo "test-safe: --filter needs a regular expression" >&2
        exit 2
      fi
      FILTER="$2"; shift 2 ;;
    --pkg)
      if [[ $# -lt 2 || -z "$2" || "$2" == -* ]]; then
        echo "test-safe: --pkg needs a workspace name" >&2
        exit 2
      fi
      PKG_DIR="$2"; shift 2 ;;
    -h|--help) sed -n '3,/^$/p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    --) shift; FILES+=("$@"); break ;;
    -*) echo "test-safe: unknown argument: $1" >&2; exit 2 ;;
    *) FILES+=("$1"); shift ;;
  esac
done

if [ ${#FILES[@]} -eq 0 ]; then
  echo "test-safe: no test files given" >&2
  echo "usage: scripts/test-safe.sh [--keep-going] [--verbose] [--keep-log] [--timeout N] [--filter RE] [--pkg <name>] <files...>" >&2
  exit 2
fi

if [ -n "$FILTER" ]; then TEST_ARGS+=("--test-name-pattern=$FILTER"); fi

ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd) || exit 2
WORK_DIRS=()
TEST_FILES=()
for raw in "${FILES[@]}"; do
  work_dir="$PWD"
  file="$raw"
  if [[ -n "$PKG_DIR" ]]; then
    work_dir="$ROOT/packages/$PKG_DIR"
  else
    root_relative="${raw#"$ROOT"/}"
    root_relative="${root_relative#./}"
    if [[ "$root_relative" == packages/*/* ]]; then
      in_workspace="${root_relative#packages/}"
      work_dir="$ROOT/packages/${in_workspace%%/*}"
      file="${in_workspace#*/}"
    fi
  fi
  if [[ "$file" != /* ]]; then file="$work_dir/$file"; fi
  if [[ ! -d "$work_dir" || ! -f "$file" ]]; then
    echo "test-safe: no such test file: $raw" >&2
    exit 2
  fi
  WORK_DIRS+=("$work_dir")
  TEST_FILES+=("$file")
done

available_mb() {
  free -m | awk '/^Mem:/{print $7}'
}

if [ "$MIN_AVAILABLE_MB" -lt "$HARD_FLOOR_MB" ] && [ "${TEST_ALLOW_LOW_MEMORY:-0}" != "1" ]; then
  cat >&2 <<EOF
test-safe: refusing a floor below the hard minimum.
  requested : ${MIN_AVAILABLE_MB} MiB  (TEST_MIN_AVAILABLE_MB)
  hard floor: ${HARD_FLOOR_MB} MiB  (TEST_HARD_FLOOR_MB)

Lowering the floor is not a way to get the run done; it is how the host goes
down. Wait for memory, or record why this machine genuinely cannot meet the
floor and re-run with TEST_ALLOW_LOW_MEMORY=1.
EOF
  exit 3
fi

AVAILABLE=$(available_mb)
if [ "$AVAILABLE" -lt "$MIN_AVAILABLE_MB" ]; then
  cat >&2 <<EOF
test-safe: refusing to start.
  available : ${AVAILABLE} MiB
  required  : ${MIN_AVAILABLE_MB} MiB  (TEST_MIN_AVAILABLE_MB overrides)

Something else is using the machine - the editor, a browser, or another agent
mid-compile. Close what you can, or wait. Starting now is how the host goes down.
EOF
  exit 3
fi

TSX="$ROOT/node_modules/.bin/tsx"
if [[ ! -x "$TSX" ]]; then
  echo "test-safe: workspace dependencies are missing; run npm install first" >&2
  exit 4
fi

if systemd-run --user --scope -p MemoryMax=1G --quiet true >/dev/null 2>&1; then
  CAP_MODE="systemd-scope"
elif (ulimit -v "$FALLBACK_VMEM_KB") 2>/dev/null; then
  CAP_MODE="ulimit"
else
  echo "test-safe: no memory cap available; refusing to run uncapped" >&2
  exit 4
fi

echo "test-safe"
if [[ "$CAP_MODE" == systemd-scope ]]; then
  echo "  cap       : ${MEM_CAP} (swap ${SWAP_CAP}) via ${CAP_MODE}"
else
  echo "  cap       : $((FALLBACK_VMEM_KB / 1024)) MiB virtual memory per process via ulimit (no scope-wide cap)"
fi
echo "  available : ${AVAILABLE} MiB"
echo "  files     : ${#FILES[@]}, one at a time, ${FILE_TIMEOUT}s each"
if [ -n "$FILTER" ]; then echo "  filter    : $FILTER"; fi
echo

run_one() {
  local file="$1"
  local peakfile="$2"
  local -a command=("$TSX" --test --test-timeout=60000)
  if [ "$FORCE_EXIT" -eq 1 ]; then command+=("--test-force-exit"); fi
  command+=("${TEST_ARGS[@]}" "$file")

  # The peak is read *inside* the scope, after the test has exited and before
  # the shell that holds the scope goes away. A transient scope's `MemoryPeak`
  # property is reset once the unit is unloaded, so `systemctl show` afterwards
  # answers "[not set]"; the cgroup's own `memory.peak` is the only place the
  # number still exists, and only from inside the cgroup. Pass the test command
  # as arguments so test paths are never interpreted as shell code.
  local wrapper='
    peak="$1"
    shift
    "$@"
    status=$?
    cg=$(sed -n "s/^0:://p" /proc/self/cgroup)
    if [[ -n "$cg" ]]; then cat "/sys/fs/cgroup$cg/memory.peak" > "$peak" 2>/dev/null; fi
    exit "$status"
  '

  export NODE_OPTIONS="--max-old-space-size=1024"
  if [ "$CAP_MODE" = "systemd-scope" ]; then
    timeout --kill-after=10 "$FILE_TIMEOUT" \
      systemd-run --user --scope --quiet \
        -p "MemoryMax=${MEM_CAP}" \
        -p "MemorySwapMax=${SWAP_CAP}" \
        -p "KillMode=control-group" \
        bash -c "$wrapper" _ "$peakfile" "${command[@]}"
  else
    ulimit -v "$FALLBACK_VMEM_KB" || return 4
    timeout --kill-after=10 "$FILE_TIMEOUT" "${command[@]}"
  fi
}

# The scope's own peak, in MiB, or empty when it cannot be known.
#
# The previous implementation subtracted host "available" memory sampled before
# and after the run, which measured every other process on the machine and
# regularly printed a negative number (`ok (-3 MiB)`) — a measurement that is
# really jitter is worse than none, because it looks like evidence. A cgroup's
# `memory.peak` is the scope's own high-water mark and is exactly what the cap
# applies to, so it is the only number worth printing.
#
# A run that could not record one is an ordinary answer, not an error: the file
# is absent on a kernel without cgroup v2, and inside the `ulimit` fallback there
# is no cgroup at all. The run still reports ok or KILLED, just without a number.
peak_mb() {
  local peakfile="$1"
  [ -s "$peakfile" ] || { printf ''; return; }
  local bytes
  bytes=$(tr -dc '0-9' <"$peakfile")
  case "$bytes" in
    ''|0) printf '' ;;
    *) printf '%s' "$(( bytes / 1048576 ))" ;;
  esac
}

failed=0
passed=0
killed=0
scratch=$(mktemp -d) || exit 4
trap 'rm -rf -- "$scratch"' EXIT
log="$scratch/test.log"
peakfile="$scratch/peak"

for index in "${!FILES[@]}"; do
  # tsx needs the workspace cwd to pick up its tsconfig (including JSX).
  : >"$peakfile"
  printf '  run    %-52s ' "${FILES[$index]}"
  started=$(date +%s)
  if [ "$VERBOSE" -eq 1 ]; then
    # Stream live, still keep the log: a file that hangs is exactly the one whose
    # last printed line names the test that hung.
    ( cd -- "${WORK_DIRS[$index]}" && run_one "${TEST_FILES[$index]}" "$peakfile" ) 2>&1 \
      | tee "$log"
    status=${PIPESTATUS[0]}
  else
    ( cd -- "${WORK_DIRS[$index]}" && run_one "${TEST_FILES[$index]}" "$peakfile" ) >"$log" 2>&1
    status=$?
  fi
  elapsed=$(( $(date +%s) - started ))

  peak=$(peak_mb "$peakfile")
  peak_note=""
  if [ -n "$peak" ]; then peak_note=", peak ${peak} MiB"; fi
  time_note="${elapsed}s"

  # A scope OOM does not always surface as 137: the killed child makes `tsx`
  # report a pending promise and exit non-zero on its own. Treat the memory
  # evidence in the log as a kill, so it is never counted as a plain failure -
  # a test that ran out of memory did not prove anything. "Interrupted while
  # running" alone is ambiguous: a cancelled (never-settling) test prints it
  # too, and calling that a memory kill hides a real hang, so it is reported
  # separately below.
  oom_evidence=0
  if grep -qiE "out of memory|heap out of memory|ENOMEM|Allocation failed" "$log"; then
    oom_evidence=1
  fi
  pending_evidence=0
  if grep -qiE "pending but the event loop|cancelled [1-9]" "$log"; then
    pending_evidence=1
  fi

  keep_this_log=0
  log_note=""

  # 124 timeout, 137 SIGKILL, 143 SIGTERM. All three mean this script's own cap
  # ended the run, not that the tests failed. A cgroup OOM usually reaches us as
  # 143 with "Interrupted while running" in the log, not as a V8 message: the
  # process is killed, so it never gets to print one.
  if [ "$status" -eq 0 ]; then
    passed=$((passed + 1))
    echo "ok    (exit 0${peak_note}, ${time_note})"
    if [ "$KEEP_LOG" -eq 1 ]; then keep_this_log=1; fi
  elif [ "$oom_evidence" -eq 1 ]; then
    killed=$((killed + 1))
    keep_this_log=1
    echo "KILLED by the memory cap (exit ${status}${peak_note}, ${time_note})"
  elif [ "$pending_evidence" -eq 1 ] && [ "$status" -ne 124 ] && [ "$status" -ne 137 ]; then
    # The file exited on its own while a test's promise was still pending. That
    # is a hang or an unhandled rejection, not a memory kill; the exit code is
    # the runner's own, so it is not reported as a cap kill.
    failed=$((failed + 1))
    keep_this_log=1
    echo "STALLED (exit ${status}, ${time_note}): a test never settled"
  else
    failed=$((failed + 1))
    keep_this_log=1
    echo "FAIL  (exit ${status}, ${time_note})"
  fi

  if [ "$keep_this_log" -eq 1 ]; then
    mkdir -p "$LOG_DIR" || true
    preserved="$LOG_DIR/$(printf '%02d' "$((index + 1))")-$(basename "${TEST_FILES[$index]}" | tr -c 'A-Za-z0-9._-' '_').log"
    cp -- "$log" "$preserved" 2>/dev/null || true
    if [ -f "$preserved" ]; then log_note="  log    : $preserved"; fi
  fi

  if [ "$status" -ne 0 ]; then
    if [ -n "$log_note" ]; then echo "$log_note"; fi
    if [ "$VERBOSE" -eq 0 ]; then tail -n 20 "$log"; fi
    if [ "$pending_evidence" -eq 1 ]; then
      cat <<EOF
  hint: a pending promise means a test awaited something that never settled.
        Re-run with --filter "<the last passing test's neighbour>" to isolate it,
        and --verbose to see the last line the file printed before it stalled.
EOF
    fi
  fi

  if [ "$status" -ne 0 ] && [ "$KEEP_GOING" -eq 0 ]; then
    echo
    echo "test-safe: stopping at the first failure (use --keep-going to continue)"
    exit 1
  fi
done

echo
echo "test-safe: ${passed} passed, ${failed} failed or stalled, ${killed} killed by a cap"
if [ "$failed" -ne 0 ] || [ "$killed" -ne 0 ]; then
  echo "  logs      : $LOG_DIR (kept for every file that did not pass)"
fi

if [ "$failed" -ne 0 ] || [ "$killed" -ne 0 ]; then
  if [ "$killed" -ne 0 ]; then
    cat <<EOF

A file killed by the cap did not finish, so its assertions are unknown, not
passing. Either it genuinely needs more than ${MEM_CAP} (raise TEST_MEM_MAX and
say why in the commit message), or it leaks - a component re-rendering on its own fetch
result, a retry loop with no ceiling, or a timer that is never cleared. Read the
code; do not raise the cap until you know which.
EOF
  fi
  exit 1
fi
