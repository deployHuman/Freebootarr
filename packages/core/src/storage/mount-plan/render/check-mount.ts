import { generatedHeader, type PlanContext } from "../context.js";
import { shellValue } from "../helpers.js";
import type { MountPlanFile, MountPlanInput } from "../types.js";
import { planFile } from "./file.js";

/**
 * The check the README can only describe, made runnable.
 *
 * A host mount and a Compose file can both be correct while the Docker daemon
 * still cannot see the folder (a Desktop VM, a remote daemon, a missing
 * File-sharing entry). The script checks the host path, the Linux mount table
 * and fstab when they apply, and then performs the one decisive test: a
 * throwaway `docker compose run` with the host path bound read-only. It prints a
 * sentence per check and exits non-zero, so the wizard's own bundle can say
 * "not yet" instead of leaving the person with a container that fails on start.
 */
export function checkMountScript(
  input: MountPlanInput,
  context: PlanContext,
  hostPath: string,
  checkFstab: boolean,
): MountPlanFile {
  const lines = [
    "#!/bin/sh",
    generatedHeader(context),
    "# Run this where the Docker CLI reaches the daemon (inside the CT for lxc-bind).",
    "# Run from the directory containing the Compose file.",
    `host_path=${shellValue(hostPath)}`,
    `container_path=${shellValue(input.containerPath)}`,
    `base_file=\${1:-${shellValue(context.baseFile)}}`,
    `service=${shellValue(context.service)}`,
    "fail=0",
    "say() { printf '%s\\n' \"$*\"; }",
    "bad() { say \"FAIL $*\"; fail=1; }",
    "",
    'if [ -d "$host_path" ]; then',
    '  say "PASS host path exists: $host_path"',
    "else",
    '  bad "the host path $host_path is missing; create it and apply the mount first"',
    "fi",
    // The two identities a permission refusal has to name. The host user is the
    // one running this script; the folder's owner and mode are what the
    // container user has to be allowed by.
    'say "host user: $(id -u 2>/dev/null):$(id -g 2>/dev/null)"',
    'say "folder identity: $(stat -c %u:%g\ mode\ %a "$host_path" 2>/dev/null || echo unknown)"',
  ];
  if (checkFstab) {
    lines.push(
      "",
      "if command -v findmnt >/dev/null 2>&1; then",
      '  if findmnt -M "$host_path" >/dev/null 2>&1; then',
      '    say "PASS host mount: $(findmnt -M "$host_path" -n -o SOURCE,FSTYPE | head -n 1)"',
      "  else",
      '    bad "$host_path is not a mount; mount that path on the host first"',
      "  fi",
      "else",
      '  say "SKIP findmnt is unavailable; cannot check the host mount"',
      "fi",
      'if findmnt --fstab -M "$host_path" >/dev/null 2>&1; then',
      '  say "PASS fstab names $host_path"',
      "else",
      '  bad "/etc/fstab does not name $host_path; append fstab.example\'s line"',
      "fi",
    );
  }
  lines.push(
    "",
    'if [ "$fail" -eq 0 ] && command -v docker >/dev/null 2>&1; then',
    '  if output=$(docker compose -f "$base_file" run --rm --no-deps -v "$host_path:/probe:ro" "$service" sh -c \'test -d /probe && test -r /probe && test -x /probe\' 2>&1); then',
    '    say "PASS the Docker daemon can bind $host_path for $container_path"',
    "  else",
    '    bad "the Docker daemon cannot see $host_path"',
    '    say "$output"',
    input.environment === "docker-desktop"
      ? '    say "      Add the parent folder in Docker Desktop -> Settings -> Resources -> File sharing, then run this again."'
      : '    say "      The sentence above is the daemon or Compose saying no; fix that, then run this again."',
    '    case "$output" in',
    '      *"ermission denied"*)',
    `        say "      The daemon can see the path but the container user cannot. Compare the folder identity above with the image user and any group_add in $base_file."`,
    "        ;;",
    "    esac",
    "  fi",
    'elif [ "$fail" -eq 0 ]; then',
    '  bad "docker is not on PATH; run this where the Docker CLI reaches the daemon"',
    "fi",
    "",
    'if [ "$fail" -ne 0 ]; then',
    '  say "check-mount: one or more checks failed"',
    "  exit 1",
    "fi",
    'say "check-mount: all checks passed"',
  );
  return planFile("check-mount.sh", "sh", "text/x-shellscript", lines);
}
