/**
 * The client↔importer path contract.
 *
 * A download client reports paths in its own namespace (`D:\\Downloads\\Show`,
 * `/srv/downloads/Show`). The importer only reads inside the download root
 * *it* can see. When the two run in different containers or on different
 * machines the strings do not agree, and today the importer answers "source
 * does not exist" for a file the client can see perfectly well.
 *
 * A mapping is one `"<client path>=<local path>"` entry. Resolution is pure:
 * it reads no filesystem, so a mapping is a statement about namespaces, not a
 * claim that the destination exists. What a mapped path must then satisfy
 * (inside the download root, a regular file of the stated size) is the
 * planner's existing checks, not this module's.
 *
 * Rules, and why each one exists:
 *
 * - **Segment-wise, not string-wise.** `/download` must not match
 *   `/downloads/x`; a prefix that is half a component maps to a path the
 *   client never named.
 * - **Longest prefix wins.** A specific `.../tv` mapping beats a general
 *   `...` one regardless of the order they were written in.
 * - **Both separators and drive prefixes.** A client on Windows reports
 *   `D:\\Downloads\\Show`; the local side may be `C:\\Downloads` or
 *   `/downloads`. Refusing one of those would make the mapping unusable on the
 *   platform it is most needed on.
 * - **A malformed entry is a refusal, never a skip.** A mapping that cannot
 *   mean anything (no `=`, an empty side, a relative local path) is a
 *   configuration mistake, and silently ignoring it turns a typo into
 *   "no-match" a layer later.
 * - **A `..` in the tail cannot leave the local root.** The tail is appended to
 *   the mapping's local side, so it is normalised first; a path that walks out
 *   of it is refused instead of resolving somewhere the mapping never named.
 */

export const PATH_MAPPING_REFUSALS = ["malformed", "no-match", "escapes-root"] as const;
export type PathMappingRefusal = (typeof PATH_MAPPING_REFUSALS)[number];

export interface PathMappingApplied {
  readonly ok: true;
  /** The local path the client's path maps to. */
  readonly path: string;
  /** The entry that matched, exactly as written. */
  readonly mapping: string;
}

export interface PathMappingRefused {
  readonly ok: false;
  readonly reason: PathMappingRefusal;
  /** A sentence a log line or a refusal message can show. */
  readonly detail: string;
}

export type PathMappingResult = PathMappingApplied | PathMappingRefused;

/** A mapping the wizard can offer: the entry itself, and what it resolves to. */
export interface PathMappingProposal {
  readonly ok: true;
  /** `<client path>=<local path>`, exactly as `settings.pathMappings` holds it. */
  readonly mapping: string;
  /** The client path as this host would see it once the mapping is applied. */
  readonly resolved: string;
}

interface ParsedPath {
  readonly windows: boolean;
  /** The root spelling segments ("/", ["D:"], ["\\\\server", "share"]). */
  readonly root: readonly string[];
  /** The segments after the root, with `.` dropped and `..` applied. */
  readonly segments: readonly string[];
  readonly absolute: boolean;
}

const DRIVE_PREFIX = /^[A-Za-z]:[\\/]/;
const DRIVE_ONLY = /^[A-Za-z]:/;

function isAbsoluteAnywhere(value: string): boolean {
  return (
    value.startsWith("/") ||
    DRIVE_PREFIX.test(value) ||
    /^\\\\[^\\/]+[\\/][^\\/]+/.test(value)
  );
}

/**
 * Split a path without touching the filesystem.
 *
 * A backslash, or a drive letter, makes the value Windows-style; that also
 * decides the separator used when a mapped path is written back, because the
 * caller is handing the result to the same platform the mapping was written
 * for.
 *
 * `resolveParents` is false for the path being mapped: a `..` there must stay
 * visible so the tail can be judged against the local root. Resolving it first
 * would turn `/downloads/../etc` into `/etc` and lose the escape.
 */
function parsePath(value: string, resolveParents = true): ParsedPath {
  const windows = DRIVE_PREFIX.test(value) || (!value.startsWith("/") && value.includes("\\"));
  const segments: string[] = [];
  let root: string[] = [];
  let rest: string;

  if (DRIVE_PREFIX.test(value)) {
    root = [value.slice(0, 2)];
    rest = value.slice(2);
  } else if (DRIVE_ONLY.test(value)) {
    // `D:foo` is drive-relative: an absolute path never starts here.
    return { windows: true, root: [], segments: [], absolute: false };
  } else if (/^\\\\/.test(value)) {
    const parts = value.slice(2).split(/[\\/]+/);
    if (parts.length < 2 || parts[0] === "" || parts[1] === "") {
      return { windows: true, root: [], segments: [], absolute: false };
    }
    root = ["\\\\" + (parts[0] ?? ""), parts[1] ?? ""];
    rest = "/" + parts.slice(2).join("/");
  } else if (value.startsWith("/")) {
    rest = value;
  } else {
    return { windows, root: [], segments: [], absolute: false };
  }

  const absolute = root.length > 0 || rest.startsWith("/");
  for (const segment of rest.split(/[\\/]+/)) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (!resolveParents) {
        segments.push(segment);
        continue;
      }
      if (segments.length === 0) {
        // Above this path's own root: not a name, so not resolvable.
        return { windows, root, segments: [], absolute: false };
      }
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  return { windows, root, segments, absolute };
}

function equalSegment(left: string, right: string, windows: boolean): boolean {
  return windows ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function join(root: readonly string[], segments: readonly string[], windows: boolean): string {
  const separator = windows ? "\\" : "/";
  const body = segments.join(separator);
  if (root.length === 0) return `${separator}${body}`;

  const [head, ...tail] = root;
  if (tail.length === 0) {
    // A drive root: `C:` plus `\` plus the body.
    return `${head}${separator}${body}`;
  }
  // A UNC root: `\\server`, `share`.
  return [head, ...tail, ...segments].join(separator);
}

interface ParsedMapping {
  readonly raw: string;
  readonly client: ParsedPath;
  readonly local: ParsedPath;
}

function parseMapping(raw: string): ParsedMapping | PathMappingRefused {
  if (typeof raw !== "string") {
    return { ok: false, reason: "malformed", detail: "a mapping must be a string" };
  }
  // Split at the first `=`: a Windows path may contain one, a drive prefix may not.
  const equals = raw.indexOf("=");
  if (equals <= 0 || equals === raw.length - 1) {
    return {
      ok: false,
      reason: "malformed",
      detail: `"${raw}" is not <client path>=<local path>`,
    };
  }
  const clientText = raw.slice(0, equals);
  const localText = raw.slice(equals + 1);
  const client = parsePath(clientText);
  const local = parsePath(localText);

  if (!client.absolute) {
    return {
      ok: false,
      reason: "malformed",
      detail: `"${raw}" has a client side that is not an absolute path`,
    };
  }
  if (!local.absolute) {
    return {
      ok: false,
      reason: "malformed",
      detail: `"${raw}" has a local side that is not an absolute path; a mapping must name where the bytes are on this host`,
    };
  }
  return { raw, client, local };
}

/**
 * Resolve one absolute client path through the ordered mappings.
 *
 * An empty mapping list is a refusal, not a pass-through: a caller that named a
 * client and configured nothing has a configuration gap, and a silent identity
 * mapping is how a container import looks like it works until the bytes are
 * missing.
 */
export function resolveClientPath(
  mappings: readonly string[],
  clientPath: string,
): PathMappingResult {
  if (typeof clientPath !== "string" || !isAbsoluteAnywhere(clientPath)) {
    return {
      ok: false,
      reason: "no-match",
      detail: `"${String(clientPath)}" is not an absolute client path`,
    };
  }
  if (mappings.length === 0) {
    return {
      ok: false,
      reason: "no-match",
      detail: "no path mapping is configured for this client",
    };
  }

  const parsed: ParsedMapping[] = [];
  for (const raw of mappings) {
    const mapping = parseMapping(raw);
    if ("ok" in mapping) return mapping;
    parsed.push(mapping);
  }

  const subject = parsePath(clientPath, false);
  let best: ParsedMapping | null = null;
  for (const mapping of parsed) {
    if (mapping.client.windows !== subject.windows) continue;
    if (mapping.client.segments.length > subject.segments.length) continue;
    const prefixMatches = mapping.client.segments.every((segment, index) =>
      equalSegment(segment, subject.segments[index] ?? "", mapping.client.windows),
    );
    if (!prefixMatches) continue;
    if (best === null || mapping.client.segments.length > best.client.segments.length) {
      best = mapping;
    }
  }

  if (best === null) {
    return {
      ok: false,
      reason: "no-match",
      detail: `no mapping matches "${clientPath}"`,
    };
  }

  const tail = subject.segments.slice(best.client.segments.length);
  const localSegments = [...best.local.segments];
  for (const segment of tail) {
    if (segment === "..") {
      // The mapping's local side is the root this tail is appended to; going
      // above it is a path the mapping never named.
      if (localSegments.length <= best.local.segments.length) {
        return {
          ok: false,
          reason: "escapes-root",
          detail: `"${clientPath}" walks above the local root of "${best.raw}"`,
        };
      }
      localSegments.pop();
      continue;
    }
    localSegments.push(segment);
  }

  return {
    ok: true,
    path: join(best.local.root, localSegments, best.local.windows),
    mapping: best.raw,
  };
}

/**
 * The mapping a client's save path needs to reach the download root, proven.
 *
 * A download client reports where *it* writes (`/downloads/complete`); the
 * importer only reads inside `import.download_root`, which is where the same
 * bytes must appear here. The entry is therefore derivable rather than guessed:
 * the client's reported path is the left side and the download root is the right.
 *
 * It is **proven** by running it back through `resolveClientPath`, so a client
 * path that is not resolvable (`/downloads/../../etc` normalises above its own
 * root, and a relative one has no root at all) is refused here rather than
 * becoming a mapping that fails on the first file. The tail is always empty
 * because both sides of a proposed entry are the same path, so the other two
 * refusals — `no-match` and `escapes-root` — cannot arise from this call and a
 * caller that sees one has a bug, not a client path.
 *
 * This function still reads no filesystem: whether the client's path is *visible*
 * to this process is a `describeFsPath` question the caller asks separately, and
 * the two answers mean different things — "no mapping needed" is not "cannot be
 * mapped".
 */
export function proposePathMapping(
  clientPath: string,
  downloadRoot: string,
): PathMappingProposal | PathMappingRefused {
  for (const [label, value] of [
    ["client path", clientPath],
    ["download root", downloadRoot],
  ] as const) {
    if (typeof value !== "string" || value.trim().length === 0) {
      return { ok: false, reason: "malformed", detail: `the ${label} is blank` };
    }
  }
  const mapping = `${clientPath.trim()}=${downloadRoot.trim()}`;
  const resolved = resolveClientPath([mapping], clientPath.trim());
  if (!resolved.ok) return resolved;
  return { ok: true, mapping, resolved: resolved.path };
}

/**
 * Trim separators a client appended, without destroying a drive root.
 *
 * `C:\` must stay `C:\`: `C:` alone is drive-relative on Windows and is not the
 * absolute path the client named. Every other trailing separator (`/downloads/`,
 * `D:\Downloads\\`, `\\server\share\`) is decoration.
 */
function trimReportedPath(value: string | null): string {
  if (value === null) return "";
  let out = value.trim();
  while (out.length > 1 && (out.endsWith("/") || out.endsWith("\\"))) {
    const cut = out.slice(0, -1);
    if (/^[A-Za-z]:$/.test(cut)) break;
    out = cut;
  }
  return out;
}

/**
 * True when every segment of `parent` starts `child`, on the same platform and
 * with the same root. Equality counts: two spellings of one path cover each
 * other, which lets the caller keep the first.
 *
 * This is the same rule `resolveClientPath` applies to a mapping's client side,
 * which is why a collapsed set can be proposed one entry per root without an
 * entry for every item.
 */
function covers(parent: ParsedPath, child: ParsedPath): boolean {
  if (!parent.absolute || !child.absolute) return false;
  if (parent.windows !== child.windows) return false;
  if (parent.root.length !== child.root.length) return false;
  if (!parent.root.every((segment, index) => equalSegment(segment, child.root[index] ?? "", parent.windows))) {
    return false;
  }
  if (parent.segments.length > child.segments.length) return false;
  return parent.segments.every((segment, index) =>
    equalSegment(segment, child.segments[index] ?? "", parent.windows),
  );
}

/**
 * The save paths one client listing names, reduced to the shortest set that
 * covers them.
 *
 * A client reports every job in its own namespace, and a hundred jobs commonly
 * share one download folder: `/downloads/complete/Album` and
 * `/downloads/complete/Film` are two items but one namespace decision. Proposing
 * a mapping per item would fill `settings.pathMappings` with near-duplicates and
 * make the one real decision invisible, so a path already under another reported
 * path is dropped. The comparison is segment-wise, so `/download` does not absorb
 * `/downloads/x`.
 *
 * Order is first seen: the entry an operator would recognise from the client's
 * own list comes first, and an equal spelling keeps the earlier one. A blank or
 * null `savePath` is absence, not a path. A relative or otherwise malformed
 * value is *kept* — judging it is `proposePathMapping`'s job, and silently
 * dropping it would turn a bad client row into "nothing to map".
 */
export function reportedClientPaths(
  items: readonly { readonly savePath: string | null }[],
): string[] {
  const candidates: { readonly raw: string; readonly parsed: ParsedPath }[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const raw = trimReportedPath(item.savePath);
    if (raw.length === 0 || seen.has(raw)) continue;
    seen.add(raw);
    candidates.push({ raw, parsed: parsePath(raw) });
  }

  const covering: string[] = [];
  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index];
    if (candidate === undefined) continue;
    const coveredByAnother = candidates.some((other, otherIndex) => {
      if (otherIndex === index) return false;
      if (!covers(other.parsed, candidate.parsed)) return false;
      // Two spellings of one path (`D:\X` and `d:\x`): the first seen wins.
      return !covers(candidate.parsed, other.parsed) || otherIndex < index;
    });
    if (!coveredByAnother) covering.push(candidate.raw);
  }
  return covering;
}
