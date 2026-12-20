/**
 * What this process is running inside.
 *
 * The app cannot see the host it is deployed on, only its own mount table. That
 * is enough to tell a plain container from Docker Desktop: Desktop's Linux VM
 * mounts host folders through `/run/host_mark` with the `fakeowner` pseudo
 * filesystem, and its overlay lowerdirs live under
 * `/var/lib/desktop-containerd`. macOS/Windows Desktop uses a gRPC FUSE or
 * osxfs mount. A plain Linux daemon has none of those.
 *
 * The answer is diagnostic, never a gate: a Desktop install is useful for a
 * trial, but it is not a long-running library server, and its File-sharing list
 * exposes host folders to every container that can mount them.
 */

import { promises as fs } from "node:fs";

export interface RuntimeEnvironment {
  /** This process is inside a container (not necessarily Docker Desktop). */
  readonly container: boolean;
  /** The container belongs to a Docker Desktop VM. */
  readonly dockerDesktop: boolean;
  /** Short, non-secret facts that produced the answer. */
  readonly evidence: readonly string[];
}

export interface RuntimeProbe {
  /** The contents of `/proc/mounts`, or an empty string when unreadable. */
  readonly mounts: string;
  /** Whether `/.dockerenv` exists. */
  readonly dockerEnv: boolean;
}

/** The pure classifier, so a test supplies a mount table instead of this host. */
export function classifyRuntime(probe: RuntimeProbe): RuntimeEnvironment {
  const evidence: string[] = [];
  const fakeowner = /(?:^|[ \t])fakeowner(?:[ \t]|$)/m.test(probe.mounts);
  const hostMark = /\/run\/host_mark\//.test(probe.mounts);
  const desktopContainerd = /\/var\/lib\/desktop-containerd\//.test(probe.mounts);
  const desktopFuse = /(?:fuse\.grpcfuse|osxfs)/.test(probe.mounts);
  if (fakeowner) evidence.push("fakeowner mount");
  if (hostMark) evidence.push("/run/host_mark mount");
  if (desktopContainerd) evidence.push("desktop-containerd overlay");
  if (desktopFuse) evidence.push("Docker Desktop FUSE mount");

  const container = probe.dockerEnv || fakeowner || hostMark || /(?:^|\n)overlay \/ overlay /m.test(probe.mounts);
  const dockerDesktop =
    fakeowner ||
    hostMark ||
    desktopContainerd ||
    (probe.dockerEnv && desktopFuse);

  return { container, dockerDesktop, evidence };
}

/** Read this process's own mount table and container marker. */
export async function detectRuntimeEnvironment(): Promise<RuntimeEnvironment> {
  const [mounts, dockerEnv] = await Promise.all([
    fs.readFile("/proc/mounts", "utf8").catch(() => ""),
    fs
      .access("/.dockerenv")
      .then(() => true)
      .catch(() => false),
  ]);
  return classifyRuntime({ mounts, dockerEnv });
}
