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
  MEDIA_EXTENSIONS,
  SIDECARS,
  catalogKeyOf,
  defaultAdoptionRater,
  selectSubjectMetadataByKey,
  displaySafe,
  movieNameFacts,
  movieTemplateValues,
  musicFolderFacts,
  musicTemplateValues,
  rateMovie,
  rateMusic,
  rateTv,
  readEmbeddedTags,
  renderTemplate,
  templateFor,
  tvNameFacts,
  tvSeriesTitleFromSubjectName,
  tvTemplateValues,
  type AdoptionRating,
  type Decision,
  type ImportCandidate,
  type Settings,
  type ScanTemplateValues,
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

/**
 * A wanted item's subject name carries its year and coordinates for display
 * (`The Man with the Bag (2026)`); the naming templates take those from their
 * own tokens, so the title token must be the bare title or `{title} ({year})`
 * renders the year twice.
 */
function movieFactsFor(subjectTitle: string, parsed: ReturnType<typeof movieNameFacts>): ReturnType<typeof movieNameFacts> {
  if (subjectTitle.length === 0) return parsed;
  const match = /^(.*\S)\s+\((\d{4})\)$/.exec(subjectTitle);
  if (match === null) return { ...parsed, title: subjectTitle };
  return {
    ...parsed,
    title: match[1] ?? subjectTitle,
    year: parsed.year ?? Number(match[2]),
  };
}

function extensionOf(file: string): string {
  return path.extname(file).toLowerCase();
}

export const IMPORT_NAMING_FALLBACK_EVENT = "import.naming_fallback";

function qualityRating(derived: AdoptionRating, decision: Decision): AdoptionRating {
  if (derived.quality !== null) return derived;
  return { quality: decision.quality, components: decision.components };
}

function renderNamed(
  settings: Settings,
  decision: Decision,
  values: ScanTemplateValues,
  fallback: string,
  warnings: string[],
): string {
  const template = templateFor(settings, decision.mediaType, values);
  const rendered = renderTemplate(template, values);
  if (rendered.ok) return rendered.relativePath;
  // A missing value is a routine fallback (a release without a year, music
  // without tags). A template the renderer rejects is a configuration problem
  // the operator should hear about.
  if (rendered.error.code !== "missing-value") {
    const message = `naming fell back to "${fallback}": ${rendered.error.message}`;
    if (!warnings.includes(message)) warnings.push(message);
  }
  return fallback;
}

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
  const rater = defaultAdoptionRater();
  const subjectTitle = displaySafe(decision.subjectName);
  // A TV release name rarely states its year in a token the parser consumes,
  // while Discover already cached it; the folder template's `[ ({year})]` gets
  // the cached year, and an absent cache leaves the folder year-less.
  const subjectYear =
    decision.mediaType === "tv"
      ? (selectSubjectMetadataByKey(
          catalogKeyOf(decision.mediaType, decision.subjectKind, decision.subjectId),
        )?.year ?? null)
      : null;

  const mediaFiles = files.filter((file) => MEDIA.has(extensionOf(file.relativeName)));

  for (const file of mediaFiles) {
    const displayName = file.reportedRelativeName ?? file.relativeName;
    const fallback = displayName;
    let named: string;

    if (decision.mediaType === "movie") {
      const facts = movieFactsFor(subjectTitle, movieNameFacts(displayName));
      if (facts.title.length === 0) {
        targets.set(file.relativeName, fallback);
        continue;
      }
      const rating = qualityRating(
        rateMovie(facts, Math.max(file.sizeBytes, 0), rater),
        decision,
      );
      const values = movieTemplateValues(facts, rating, displayName);
      named = renderNamed(settings, decision, values, fallback, warnings);
    } else if (decision.mediaType === "tv") {
      // `tvIdentify` names a wanted item `Show S01` / `Show S01E02`; the folder
      // template wants the series title alone.
      const seriesTitle = tvSeriesTitleFromSubjectName(subjectTitle);
      const parsed = tvNameFacts(
        displayName,
        seriesTitle.length > 0
          ? seriesTitle
          : displaySafe(path.basename(path.dirname(displayName))),
      );
      const facts = {
        ...parsed,
        seriesTitle: seriesTitle.length > 0 ? seriesTitle : parsed.seriesTitle,
      };
      if (facts.seriesTitle.length === 0 || (facts.season === null && facts.absolute === null)) {
        targets.set(file.relativeName, fallback);
        continue;
      }
      const rating = qualityRating(
        rateTv(facts, Math.max(file.sizeBytes, 0), rater),
        decision,
      );
      const values = tvTemplateValues(facts, rating, displayName, subjectYear);
      named = renderNamed(settings, decision, values, fallback, warnings);
    } else {
      const size = Math.max(file.sizeBytes, 0);
      const embedded = await readEmbeddedTags(file.sourcePath, size).catch(() => null);
      const tags = embedded?.fields ?? {};
      const folder = musicFolderFacts(file.sourcePath, root, tags);
      const rating = qualityRating(
        rateMusic(embedded?.audio ?? null, folder.title, size, rater),
        decision,
      );
      const values = musicTemplateValues(tags, folder, rating, displayName);
      named = renderNamed(settings, decision, values, fallback, warnings);
    }

    targets.set(file.relativeName, named);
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
