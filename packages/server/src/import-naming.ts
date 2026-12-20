/**
 * Target names for an automatic import, from the same per-media templates the
 * organiser uses.
 *
 * A release can be named badly by the site that carried it; the library should
 * use the naming policy the operator configured, not the client's reported
 * name. The decision is the canonical subject for a film or a series, the file
 * name still supplies the coordinates, year and technical facts a template can
 * use, and music reads embedded tags before falling back.
 *
 * Rendering is best-effort per file: a template that needs a value the file
 * does not carry keeps the original relative name and reports why, because a
 * missing year must never turn an approved import into a refusal.
 */

import path from "node:path";

import {
  EVENT_TYPE,
  MEDIA_EXTENSIONS,
  SIDECARS,
  defaultAdoptionRater,
  importNamingPlan,
  type Decision,
  type ImportCandidate,
  type Settings,
} from "@freebootarr/core";

export interface ImportNamingOptions {
  readonly decision: Decision;
  readonly settings: Settings;
  /** The download root the candidates were reported under. */
  readonly root: string;
  readonly files: readonly ImportCandidate[];
}

export interface ImportNamingResult {
  readonly targetFor: (relativeName: string) => string;
  readonly warnings: readonly string[];
}

const MEDIA = new Set<string>(MEDIA_EXTENSIONS);

function extensionOf(file: string): string {
  return path.extname(file).toLowerCase();
}

export const IMPORT_NAMING_FALLBACK_EVENT = EVENT_TYPE.importNamingFallback;

/**
 * Resolve every candidate's target before planning. Music reads tags from the
 * local source file, so this is asynchronous even though `ImportRequest`'s
 * callback is not; the request receives a lookup over the finished map.
 */
export async function resolveImportTargets(
  options: ImportNamingOptions,
): Promise<ImportNamingResult> {
  const { decision, settings, root, files } = options;
  const warnings: string[] = [];
  const targets = new Map<string, string>();
  const byName = new Map(files.map((file) => [file.relativeName, file] as const));
  const naming = importNamingPlan({
    decision,
    settings,
    root,
    rater: defaultAdoptionRater(),
  });

  const mediaFiles = files.filter((file) => MEDIA.has(extensionOf(file.relativeName)));

  for (const file of mediaFiles) {
    const named = await naming.targetFor(file);
    if (named.warning !== null && !warnings.includes(named.warning)) {
      warnings.push(named.warning);
    }
    targets.set(file.relativeName, named.target);
  }

  const mediaTargetsByDirectory = new Map<string, Set<string>>();
  for (const candidate of mediaFiles) {
    const target = targets.get(candidate.relativeName);
    if (target === undefined) continue;
    const directory = path.dirname(candidate.relativeName);
    const directories = mediaTargetsByDirectory.get(directory) ?? new Set<string>();
    directories.add(path.dirname(target));
    mediaTargetsByDirectory.set(directory, directories);
  }

  const enclosingMedia = (directory: string): { root: string; target: string } | null => {
    let current = directory;
    while (true) {
      const targetsHere = mediaTargetsByDirectory.get(current);
      if (targetsHere !== undefined && targetsHere.size > 0) {
        return targetsHere.size === 1 ? { root: current, target: [...targetsHere][0] ?? "" } : null;
      }
      if (current === "." || current === "" || current === path.dirname(current)) return null;
      current = path.dirname(current);
    }
  };

  // A side file follows the media file it belongs to; naming the `.nfo` as if
  // it were the film would put it in a second folder nothing else occupies.
  for (const file of files) {
    if (targets.has(file.relativeName)) continue;
    const reportedName = file.reportedRelativeName ?? file.relativeName;
    const extension = path.extname(file.relativeName);
    if (!SIDECARS.has(extension.toLowerCase())) {
      targets.set(file.relativeName, reportedName);
      continue;
    }
    const directory = path.dirname(file.relativeName);
    const stem = path.basename(file.relativeName, extension);
    const siblings = mediaFiles
      .filter((candidate) => path.dirname(candidate.relativeName) === directory)
      .map((candidate) => ({
        candidate,
        stem: path.basename(candidate.relativeName, path.extname(candidate.relativeName)),
      }))
      .filter(
        (entry) =>
          stem === entry.stem ||
          stem.startsWith(`${entry.stem}.`) ||
          stem.startsWith(`${entry.stem}-`),
      )
      .sort((left, right) => right.stem.length - left.stem.length);
    const sibling = siblings[0];
    if (sibling === undefined) {
      // Album-level sidecars (cover.jpg) have no media stem to follow; they
      // belong in the folder the directory's media was named into.
      const mediaDirectories = new Set(
        mediaFiles
          .filter((candidate) => path.dirname(candidate.relativeName) === directory)
          .map((candidate) =>
            path.dirname(targets.get(candidate.relativeName) ?? candidate.relativeName),
          ),
      );
      const mediaDirectory = mediaDirectories.size === 1 ? [...mediaDirectories][0] : undefined;
      if (mediaDirectory !== undefined) {
        targets.set(file.relativeName, path.join(mediaDirectory, path.basename(reportedName)));
        continue;
      }
      // A nested attachment such as a release's `Screens/` images belongs to
      // the media folder that encloses it, not a second folder at the root.
      const enclosing = enclosingMedia(directory);
      if (enclosing !== null) {
        const inner = path.relative(enclosing.root, file.relativeName);
        targets.set(
          file.relativeName,
          path.join(enclosing.target, inner.length === 0 ? path.basename(reportedName) : inner),
        );
        continue;
      }
      targets.set(file.relativeName, reportedName);
      continue;
    }
    const mediaTarget = targets.get(sibling.candidate.relativeName) ?? sibling.candidate.relativeName;
    const mediaExtension = path.extname(mediaTarget);
    const mediaStem = mediaTarget.slice(0, mediaTarget.length - mediaExtension.length);
    const suffix = stem.length > sibling.stem.length ? stem.slice(sibling.stem.length) : "";
    targets.set(file.relativeName, `${mediaStem}${suffix}${extension.toLowerCase()}`);
  }

  return {
    targetFor: (relativeName) =>
      targets.get(relativeName) ??
      byName.get(relativeName)?.reportedRelativeName ??
      relativeName,
    warnings,
  };
}
