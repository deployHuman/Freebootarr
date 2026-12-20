/**
 * The first-run report's model and its pure checks.
 *
 * Kept apart from the HTTP handler so the report can be derived in a test
 * without a server or a database, and so the handler owns only the routes.
 */

import { isAbsolute } from "node:path";
import {
  describeFsPath,
  identitySentence,
  type FsPathDescription,
  type MediaLibrary,
  type MediaType,
  type ProviderKind,
  type StorageDeviceRecord,
  type StorageMount,
} from "@freebootarr/core";

export const SETUP_CHECK_IDS = ["roots", "provider", "site", "library", "lookups"] as const;

export type SetupCheckId = (typeof SETUP_CHECK_IDS)[number];

/** The only checks that can stop an install from being ready. */
export type SetupBlockingCheckId = Exclude<SetupCheckId, "library" | "lookups">;

export interface SetupCheck {
  readonly id: SetupCheckId;
  readonly ok: boolean;
  readonly detail: string;
}

/**
 * The site rows behind the one search service, counted as facts.
 *
 * `direct` is a row whose implementation this build searches itself — a shipped
 * definition carries its own implementation id, so it lands here. `generic` is a
 * row that stands for an external endpoint: the generic Torznab/Newznab adapters
 * (which may be a Prowlarr or Jackett feed) or a stored definition. Nothing here
 * probes an endpoint.
 */
export interface SetupSearchSummary {
  /** Enabled site rows; the number the `site` check agrees with. */
  readonly enabled: number;
  /** Enabled rows this build searches itself. */
  readonly direct: number;
  /** Enabled rows that stand for an external or stored endpoint. */
  readonly generic: number;
  /** Rows whose implementation this build cannot build, enabled or not. */
  readonly unavailable: number;
}

export interface SetupReport {
  /** No roots, no provider rows of either kind and no library row. */
  readonly firstRun: boolean;
  readonly checks: readonly SetupCheck[];
  /** Every blocking check is ok. `library` and `lookups` never block. */
  readonly ready: boolean;
  /** The first failing blocking check, in the order a wizard would ask. */
  readonly next: SetupBlockingCheckId | null;
  /** What the enabled site rows already provide; read-only, never a probe. */
  readonly search: SetupSearchSummary;
}

/**
 * What the checks read. `ProviderService` satisfies the provider half of it; a
 * test passes an object literal and never opens a database.
 */
export interface SetupRoots {
  readonly downloadRoot: string;
  readonly libraryRoot: string;
  readonly mediaRoots?: Readonly<Partial<Record<MediaType, string>>>;
}

/** The row facts the report reads: never a secret, never a probe. */
export interface SetupProviderRow {
  readonly enabled: boolean;
  readonly implementation: string;
  readonly available: boolean;
}

export interface SetupState {
  roots(): SetupRoots;
  /** Every unarchived row of one kind; the check counts the enabled ones. */
  providers(kind: ProviderKind): readonly SetupProviderRow[];
  /** Total library rows. Zero is a legitimate fresh install. */
  libraryEntries(): number;
  /** Which optional online services have what they need; never a value. */
  lookups(): SetupLookupFacts;
}

/** Which optional online services are configured, as presence rather than a value. */
export interface SetupLookupFacts {
  /** True whenever a contact is available; the resolver always supplies the project's. */
  readonly musicbrainz: boolean;
  readonly tmdb: boolean;
  readonly acoustid: boolean;
}

/** A candidate plus what the filesystem said about it. */
type CheckedRoot = FsPathDescription & {
  readonly key: string;
  readonly path: string;
};

/**
 * Why this server cannot read a folder, in the terms a person can act on.
 *
 * "Not writable by this server's user" named nobody. The two facts that solve
 * the problem are the identity the process runs as and the identity the folder
 * carries; with both, "you are other" is obvious, and so is the fix. The
 * sentence never assumes a group number, a mount style or a platform.
 */
export function unreadableSentence(check: CheckedRoot): string {
  const identity = identitySentence(check);
  return identity === null
    ? "cannot be read by the server's user, so nothing could be scanned or adopted from it"
    : `cannot be read by the server's user: ${identity}. Give that user read access — add uid=/gid= to the mount, add it to a group the folder grants, or relax the folder's mode`;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * The one thing a person has to do next, or null when the suggestions speak for
 * themselves.
 *
 * "No libraries", "nothing typed as music, movies or tvshows with a path" and
 * "the path is on another host" are three different dead ends with three
 * different fixes, and only the last one is about this container.
 */
export function librariesHint(
  libraries: readonly MediaLibrary[],
  suggestions: readonly { readonly path: string }[],
  unseen: readonly string[],
): string | null {
  if (libraries.length === 0) {
    return (
      "Jellyfin answered but has no libraries configured yet. Add a library in " +
      "Jellyfin, or type the folder this server can reach by hand."
    );
  }
  if (suggestions.length === 0) {
    return (
      `Jellyfin has ${plural(libraries.length, "library", "libraries")} but none is a ` +
      "music, movies or tvshows library with a path, so there is no root to suggest; " +
      "pick the folder by hand."
    );
  }
  if (unseen.length > 0) {
    return (
      `Jellyfin reports ${unseen.join(", ")}, which this server cannot see — a path on ` +
      "another host means nothing inside this container. Mount the same volume here, or " +
      "pick a folder this server can reach."
    );
  }
  return null;
}

function rootsCheck(roots: SetupRoots): SetupCheck {
  const candidates = [
    { key: "import.download_root", path: roots.downloadRoot.trim() },
    ...setupLibraryRoots(roots),
  ];
  const problems: string[] = [];
  for (const { key, path } of candidates) {
    if (path.length === 0) problems.push(`${key} is blank`);
    else if (!isAbsolute(path)) problems.push(`${key} is not absolute (${path})`);
  }

  return {
    id: "roots",
    ok: problems.length === 0,
    detail:
      problems.length === 0
        ? "The download root and effective library roots are set and absolute."
        : `${problems.join("; ")}.`,
  };
}

/** The name a person sees for a saved device: its label, never the bare address. */
function deviceLabel(device: StorageDeviceRecord): string {
  return device.name ?? device.product ?? device.vendor ?? device.host;
}

/**
 * Why a root that is set and absolute stopped working: it is a saved share whose
 * mount is gone.
 *
 * A path under a vanished CIFS or NFS mount is still an absolute string, so the
 * check alone cannot tell the person anything. Naming the device and the share
 * they set up is what turns "the folders step is unhappy" into "remount Filmer".
 * The share is absent on a plan saved before the field existed, and the sentence
 * stays useful without it.
 */
function goneMountSentence(device: StorageDeviceRecord, mount: StorageMount): string {
  const label = deviceLabel(device);
  const share = mount.share?.trim() ?? "";
  const named = share.length === 0 ? label : `${label} "${share}"`;
  return (
    `This root came from ${named}; the mount is gone. ` +
    "Re-check it on the storage page or mount it again."
  );
}

/**
 * The saved rows, or none when they cannot be read.
 *
 * The sentence is a convenience on top of a check that has already answered. A
 * corrupt device row or a store that is no longer open is the storage page's to
 * report; turning this page into a 500 over a diagnostic would hide the page a
 * person opens to find out what is wrong.
 */
export function savedDevices(read: () => readonly StorageDeviceRecord[]): readonly StorageDeviceRecord[] {
  try {
    return read();
  } catch {
    return [];
  }
}

/** The roots the check reads, deduplicated in the order it lists them. */
function configuredRoots(roots: SetupRoots): string[] {
  const paths = [roots.downloadRoot, ...setupLibraryRoots(roots).map(({ path }) => path)];
  return [...new Set(paths.map((path) => path.trim()).filter((path) => path.length > 0))];
}

/**
 * Adds the mount diagnosis to the roots check, and only there.
 *
 * A sentence is appended per matching root whose path `describeFsPath` no longer
 * finds usable; `ok` is left exactly as the pure check computed it. This is a
 * diagnosis of a check that passed where it could not see the share, not a
 * failure of its own — refusing here would block an install whose fix is one
 * remount. The test is the storage page's `missing`: absent, not a directory,
 * not writable, or living only in the container's writable layer.
 */
export async function withMountDiagnostics(
  check: SetupCheck,
  roots: SetupRoots,
  devices: readonly StorageDeviceRecord[],
): Promise<SetupCheck> {
  if (check.id !== "roots") return check;
  const sentences: string[] = [];
  for (const path of configuredRoots(roots)) {
    if (!isAbsolute(path)) continue;
    const device = devices.find(
      (candidate) =>
        candidate.archivedAt === undefined &&
        candidate.mount !== undefined &&
        (candidate.mount.containerPath === path || candidate.mount.hostPath === path),
    );
    if (device?.mount === undefined) continue;
    const described = await describeFsPath(path);
    // Readable is the bar here: a read-only library root is not a lost mount.
    if (described.exists && described.directory && described.readable && !described.ephemeral) {
      continue;
    }
    sentences.push(goneMountSentence(device, device.mount));
  }
  if (sentences.length === 0) return check;
  return { ...check, detail: `${check.detail} ${sentences.join(" ")}` };
}

function setupLibraryRoots(roots: SetupRoots): { key: string; path: string }[] {
  const shared = roots.libraryRoot.trim();
  const scoped = Object.entries(roots.mediaRoots ?? {});
  if (scoped.length === 0 || scoped.every(([, value]) => value === shared)) {
    return [{ key: "import.library_root", path: shared }];
  }
  return scoped.map(([type, value]) => ({ key: `media.${type}.library_root`, path: value }));
}

/**
 * Implementations that stand for an endpoint rather than an adapter this build
 * owns: the generic Torznab/Newznab clients and the stored-definition adapter.
 */
const GENERIC_SITE_IMPLEMENTATIONS: ReadonlySet<string> = new Set([
  "torznab",
  "newznab",
  "definition",
]);

function searchSummary(sites: readonly SetupProviderRow[]): SetupSearchSummary {
  const enabled = sites.filter((row) => row.enabled);
  return {
    enabled: enabled.length,
    direct: enabled.filter((row) => !GENERIC_SITE_IMPLEMENTATIONS.has(row.implementation)).length,
    generic: enabled.filter((row) => GENERIC_SITE_IMPLEMENTATIONS.has(row.implementation)).length,
    unavailable: sites.filter((row) => !row.available).length,
  };
}

function providerCheck(kind: ProviderKind, rows: readonly { readonly enabled: boolean }[]): SetupCheck {
  const enabled = rows.filter((row) => row.enabled).length;
  const noun = kind === "download-client" ? "download client" : "site";
  return {
    id: kind === "download-client" ? "provider" : "site",
    ok: enabled > 0,
    detail:
      enabled > 0
        ? `${plural(enabled, `enabled ${noun}`, `enabled ${noun}s`)}.`
        : `No enabled ${noun} row; a disabled row does not count.`,
  };
}

/**
 * The optional lookups, as one informational check.
 *
 * `ok` means both services that need a key have one; MusicBrainz is reported as
 * ready rather than counted as input. A missing key is not a defect — the app
 * works without it — so this check never blocks `ready`. The detail names what
 * is unset by key name only; a present key is never read or echoed.
 */
function lookupsCheck(facts: SetupLookupFacts): SetupCheck {
  const missing = [
    ...(facts.tmdb ? [] : ["TMDb"]),
    ...(facts.acoustid ? [] : ["AcoustID"]),
  ];
  if (missing.length === 0) {
    return {
      id: "lookups",
      ok: true,
      detail:
        "MusicBrainz ready by default; TMDb and AcoustID configured — the check reads presence, never a key value.",
    };
  }
  return {
    id: "lookups",
    ok: false,
    detail:
      `MusicBrainz ready by default; ${missing.join(" and ")} not set — ` +
      `the app works without ${missing.length === 1 ? "it" : "them"}.`,
  };
}

/**
 * Derives the answer from the injected state. Pure, so the spec can cover every
 * combination without a server or a database.
 */
export function setupReport(state: SetupState): SetupReport {
  return setupReportFor(state.roots(), state);
}

/** The report over roots already read, so the route can diagnose the same values. */
export function setupReportFor(roots: SetupRoots, state: SetupState): SetupReport {
  const clients = state.providers("download-client");
  const sites = state.providers("site");
  const libraryTotal = state.libraryEntries();

  const checks: SetupCheck[] = [
    rootsCheck(roots),
    providerCheck("download-client", clients),
    providerCheck("site", sites),
    {
      id: "library",
      ok: libraryTotal > 0,
      detail:
        libraryTotal > 0
          ? `${plural(libraryTotal, "library row", "library rows")}; informational, it never blocks ready.`
          : "No library rows yet; informational only — a fresh install legitimately has none.",
    },
    lookupsCheck(state.lookups()),
  ];

  const blocking = checks.filter(
    (check): check is SetupCheck & { id: SetupBlockingCheckId } =>
      check.id !== "library" && check.id !== "lookups",
  );
  const failed = blocking.find((check) => !check.ok);

  const rootsSet = roots.downloadRoot.trim().length > 0 &&
    setupLibraryRoots(roots).some(({ path }) => path.length > 0);

  return {
    firstRun:
      !rootsSet && clients.length === 0 && sites.length === 0 && libraryTotal === 0,
    checks,
    ready: failed === undefined,
    next: failed?.id ?? null,
    search: searchSummary(sites),
  };
}
