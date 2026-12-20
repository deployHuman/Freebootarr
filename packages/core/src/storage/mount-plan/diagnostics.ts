import { shellValue } from "./helpers.js";
import { planFile } from "./render/file.js";
import type { MountPlanFile } from "./types.js";

/** Diagnostics for a running container, unlike check-mount.sh's preflight bind. */
export function mountAccessDiagnostics(
  path: string,
  timeoutMs: number,
  containerHint?: string,
): { command: string; script: MountPlanFile; deployEnv?: MountPlanFile } {
  const container = containerHint ?? "CONTAINER_NAME";
  const probe = shellValue([
    'import { runStorageAccessDiagnostic } from "/app/packages/core/dist/index.js";',
    "const { output, passed } = await runStorageAccessDiagnostic(process.argv.slice(1));",
    "process.stdout.write(output);",
    "if (!passed) process.exitCode = 1;",
  ].join(" "));
  const appPath = shellValue(path);
  const checkArgs = `node --input-type=module -e ${probe} --`;
  const mountFormat = shellValue(
    `{{.Id}}{{printf "\\t"}}{{.State.Pid}}{{range .Mounts}}{{if eq .Destination ${JSON.stringify(path)}}}{{printf "\\t%s\\t%t\\t%s" .Type .RW .Source}}{{end}}{{end}}`,
  );
  const script = planFile("check-storage-access.sh", "sh", "text/x-shellscript", [
    "#!/bin/sh",
    "# Run on the machine that runs Docker. No Compose file is needed.",
    "# Checks permissions only. It does not create files, change mounts, or start a container.",
    "set -eu",
    `path=${appPath}`,
    `container=\${1:-${containerHint === undefined ? "" : shellValue(containerHint)}}`,
    'if [ -z "$container" ] || [ "$container" = CONTAINER_NAME ]; then',
    '  echo "Use the Freebootarr container name or ID instead of CONTAINER_NAME. Run docker ps to find it." >&2',
    "  exit 1",
    "fi",
    `binding=$(docker inspect --type container --format ${mountFormat} -- "$container")`,
    `container_id=$(printf '%s\\n' "$binding" | cut -f 1)`,
    `pid=$(printf '%s\\n' "$binding" | cut -f 2)`,
    `kind=$(printf '%s\\n' "$binding" | cut -f 3)`,
    `writable=$(printf '%s\\n' "$binding" | cut -f 4)`,
    "docker_mode=unknown",
    'case "$writable" in true) docker_mode=rw ;; false) docker_mode=ro ;; esac',
    "source=",
    "boot_id=",
    "device=",
    "flags=",
    "local_container=0",
    'if [ "$kind" = bind ]; then',
    `  source=$(printf '%s\\n' "$binding" | cut -f 5-)`,
    '  if [ -r /proc/sys/kernel/random/boot_id ]; then',
    '    IFS= read -r boot_id < /proc/sys/kernel/random/boot_id || boot_id=',
    "  fi",
    '  case "$pid" in',
    '    ""|0|*[!0-9]*) ;;',
    "    *)",
    `      if [ -r "/proc/$pid/cgroup" ] && awk -F/ -v id="$container_id" '`,
    `        length(id) == 64 && id !~ /[^0-9a-f]/ {`,
    `          for (i = 2; i <= NF; i++) if ($i == id || $i == "docker-" id ".scope") found = 1`,
    `        }`,
    `        END { exit !found }' "/proc/$pid/cgroup" 2>/dev/null; then`,
    "        local_container=1",
    "      fi ;;",
    "  esac",
    '  if command -v findmnt >/dev/null 2>&1 && backing=$(findmnt -rn -o MAJ:MIN,VFS-OPTIONS,FS-OPTIONS -T "$source" 2>/dev/null); then',
    `    device=$(printf '%s\\n' "$backing" | awk 'NR == 1 {print $1}')`,
    `    flags=$(printf '%s\\n' "$backing" | awk 'NR == 1 {print $2 "," $3}')`,
    "  fi",
    "fi",
    `docker exec -- "$container_id" ${checkArgs} "$path" ${shellValue(String(timeoutMs))} "$kind" "$docker_mode" "$source" "$boot_id" "$device" "$flags" "$local_container"`,
  ]);
  let end = "FREEBOOTARR_STORAGE_CHECK";
  while (script.content.includes(`\n${end}\n`)) end += "_";
  const command = `sh -s -- ${shellValue(container)} <<'${end}'\n${script.content}${end}\n`;
  const library = path === "/movies" ? "MOVIES" : path === "/music" ? "MUSIC" : path === "/tv" ? "TV" : undefined;
  return library === undefined ? { command, script } : {
    command, script, deployEnv: planFile("storage.env", "conf", "text/plain", [`FREEBOOTARR_${library}_MODE=rw`]),
  };
}
