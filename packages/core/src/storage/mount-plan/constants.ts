/**
 * The plan's constants, in one place: the measured values from plan 4.1/4.2.
 * `0770` matches the homelab mount and the container's group; the credentials
 * path is the file the Docker daemon reads on the host, never an image path.
 */
export const PLAN = Object.freeze({
  credentialsDir: "/etc/freebootarr",
  credentialsFile: "smb-credentials.example",
  fileMode: "0770",
  dirMode: "0770",
  lxcIdmapOffset: 100_000,
  forbiddenTargets: ["/data"] as readonly string[],
  baseFile: "compose.yaml",
  overrideFile: "compose.override.yaml",
  legacyOverrideFile: "docker-compose.override.yml",
});
