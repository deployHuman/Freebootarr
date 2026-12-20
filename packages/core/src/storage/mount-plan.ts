/**
 * The mount plan: one pure answer to "what do I write, and where?".
 *
 * The environment decides what can be generated at all (plan 4.0): a share
 * mounted on a Proxmox host is invisible to a VM, an unprivileged CT cannot
 * mount it itself, a NAS has already mounted it, and Docker Desktop has no
 * `/etc/fstab`. The pair (environment, style) is therefore checked first and
 * refused rather than adjusted, and each offered style has one function that
 * names the files, the steps and the warnings for it.
 *
 * Nothing here reads `/proc`, the database, the Docker socket or the clock. The
 * output is byte-stable — the same request produces the same files, with no date
 * and no random — because the route serves the bytes the CLI prints and a test
 * asserts them.
 *
 * The guide takes an SMB username, never a password. Account mounts use
 * mount.cifs on the host: Docker's local driver calls mount(2) directly and
 * cannot read a mount.cifs credentials file.
 */

export {
  MOUNT_ACCESS_MODES,
  MOUNT_ENVIRONMENTS,
  MOUNT_STYLES,
  type MountAccessMode,
  type MountEnvironment,
  type MountPlan,
  type MountPlanAuth,
  type MountPlanCompose,
  type MountPlanFile,
  type MountPlanIds,
  type MountPlanInput,
  type MountPlanLxc,
  type MountPlanPlatform,
  type MountPlanRefusal,
  type MountStyle,
} from "./mount-plan/types.js";
export { mountPlanOffered } from "./mount-plan/environments.js";
export { mountPlan } from "./mount-plan/planner.js";
export { mountAccessDiagnostics } from "./mount-plan/diagnostics.js";
