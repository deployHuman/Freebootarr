/**
 * `/proc/mounts`, parsed in one place so every caller agrees on what a mount is.
 *
 * The format predates quoting: a source or target with a space arrives as
 * `\040`, and comparing that escaped form to a path a person typed can never
 * match. Decoding lives here rather than in each reader, so the network-share
 * join and the root listing cannot disagree about the same line.
 *
 * The parser keeps the source and the type, and leaves the options as the
 * kernel gave them: nothing here reads a policy out of them.
 */
import { promises as fs } from "node:fs";
import { type MountEntry, type ShareSource } from "./types.js";

/** Filesystem types a share can arrive as; the list the network join keys on. */
export const NETWORK_FSTYPES = ["cifs", "smb3", "nfs", "nfs3", "nfs4"] as const;

const NETWORK_FSTYPE_SET: ReadonlySet<string> = new Set(NETWORK_FSTYPES);

export type VisibleMountMode = "ro" | "rw" | "unknown";

export function visibleMountMode(entry: MountEntry): VisibleMountMode {
  return entry.options.includes("ro") ? "ro" : entry.options.includes("rw") ? "rw" : "unknown";
}

/**
 * One path field of a mount line.
 *
 * `/proc/mounts` escapes space, tab and backslash (and anything else it cannot
 * put on one line) as three octal digits. Decoding only that shape leaves a
 * literal `\` followed by anything else alone, which is what a Windows UNC
 * source needs: it reaches this module through the kernel as `\\host\share`.
 */
export function decodeMountField(value: string): string {
  return value.replace(/\\([0-7]{3})/g, (_whole, octal: string) =>
    String.fromCharCode(Number.parseInt(octal, 8)),
  );
}

/**
 * One line of `/proc/mounts`, or `null` when it is not a mount this process can
 * use.
 *
 * A line is `source target fstype options dump pass`, whitespace-separated. Fewer
 * than four fields is truncated or foreign, and a target that is not absolute
 * cannot be a path here; both are refused rather than guessed at. The parser
 * never throws: a table with one odd line should lose that line, not the read.
 */
export function parseMountLine(line: string): MountEntry | null {
  const [source, target, fstype, options] = line.trim().split(/\s+/);
  if (source === undefined || target === undefined || fstype === undefined || options === undefined) {
    return null;
  }
  const decodedTarget = decodeMountField(target);
  if (!decodedTarget.startsWith("/")) return null;
  return {
    source: decodeMountField(source),
    target: decodedTarget,
    fstype: decodeMountField(fstype),
    options: options.split(",").filter((option) => option.length > 0),
  };
}

/** Reads the current process's mount namespace without walking the mounted filesystems. */
export async function readMountTable(): Promise<MountEntry[]> {
  const text = await fs.readFile("/proc/mounts", "utf8");
  return text.split("\n").map(parseMountLine).filter((entry) => entry !== null);
}

/**
 * Which share a mount source names, when it names one.
 *
 * An SMB source is a UNC path in one of two spellings — `//host/share` from the
 * Linux helpers, `\\host\share` copied from Windows — and the share is the first
 * path segment after the host. An NFS source is `host:/export`; the export's own
 * trailing slashes are noise, but the root export really is `/`, so it keeps that
 * name. Any other filesystem is not a network share this module can join on, and
 * a cifs source that is not a UNC path is a malformed entry rather than a share.
 */
export function parseShareSource(source: string, fstype: string): ShareSource | null {
  if (!NETWORK_FSTYPE_SET.has(fstype)) return null;

  if (fstype === "cifs" || fstype === "smb3") {
    const normalised = source.replace(/\\/g, "/");
    if (!normalised.startsWith("//")) return null;
    const [host, ...rest] = normalised.slice(2).split("/");
    if (host === undefined || host.length === 0) return null;
    // `//host/share/subdir` mounts a directory inside the share; the share a
    // device list knows is still the first segment.
    const name = rest.find((part) => part.length > 0);
    if (name === undefined) return null;
    return { protocol: "smb", host, name };
  }

  const colon = source.indexOf(":");
  if (colon <= 0) return null;
  const host = source.slice(0, colon);
  const exported = source.slice(colon + 1);
  if (exported.length === 0) return null;
  const trimmed = exported.replace(/\/+$/, "");
  return { protocol: "nfs", host, name: trimmed.length === 0 ? "/" : trimmed };
}
