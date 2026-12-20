import path from "node:path";
import {
  editionOutranksBitrate,
  effectiveSettings,
  getDecision,
  getLibraryEntryByPath,
  isWithinRoot,
  libraryEntryAsExistingFile,
  libraryRootFor,
  mediaQualityCutoffRank,
  mediaQualityUpgradesAllowed,
  parseTvSubjectId,
  realPathOfNearest,
  tvSeriesTitleFromSubjectName,
  type CandidateAssessment,
  type Decision,
  type ImportCandidate,
  type ImportRequest,
  type ImportSubjectExpectation,
  type UpgradeIntent,
} from "@freebootarr/core";

/**
 * The candidate the approving decision judged, rebuilt for `decideUpgrade`.
 *
 * Only the dimensions the comparison reads are rebuilt: rank, revision and
 * components. The decision does not store a protocol, and the comparison does
 * not read one, so the release carries the torrent default rather than a fact
 * the row cannot prove. A decision with no release cannot name what would
 * replace the file; that case builds nothing and the target stays a refusal.
 */
function candidateFromDecision(decision: Decision): CandidateAssessment | null {
  const release = decision.release;
  if (release === null) return null;
  const quality = decision.quality;
  return {
    candidateId: release.identity ?? `decision-${decision.id}`,
    release: {
      indexerId: release.indexerId,
      protocol: "torrent",
      sizeBytes: release.sizeBytes,
      revision: null,
    },
    rating:
      quality === null
        ? { raterId: "unrated", raterVersion: 0, rank: -1, label: "unrated", components: {} }
        : {
            raterId: quality.raterId,
            raterVersion: quality.raterVersion,
            rank: quality.rank,
            label: quality.label,
            components: decision.components ?? {},
          },
    validation: { outcome: "approved", gate: null, reasons: [] },
  };
}

/**
 * The subject one decision approved, in the terms a file name is compared
 * against — or null when the decision is about more than one file.
 *
 * A movie decision names the film. A TV decision names an episode, not the
 * file, so it produces nothing; the one exception is a movie-shaped TV
 * decision (`subjectKind: "movie"`), which is still one file. Music never
 * produces an expectation here: an album's name is not a track's name, and a
 * comparison between them would refuse every real album.
 */
export function subjectExpectationOf(decision: Decision): ImportSubjectExpectation | null {
  const singleFile =
    decision.mediaType === "movie" ||
    (decision.mediaType === "tv" && decision.subjectKind === "movie") ||
    (decision.mediaType === "tv" && decision.subjectKind === "episode");
  if (!singleFile) return null;

  const stated = decision.subjectName.trim();
  if (stated.length === 0) return null;
  const withYear = /^(.*?)\s*\((\d{4})\)\s*$/.exec(stated);
  const title = (withYear === null ? stated : withYear[1] ?? "").trim();
  if (title.length === 0) return null;
  const year = withYear === null ? undefined : Number(withYear[2]);

  const tv = decision.mediaType === "tv" ? parseTvSubjectId(decision.subjectId) : null;
  // A series title is what an episode comparison needs; `tvIdentify` appends
  // the coordinates to the name ("Show S01E02"), so the shared helper strips
  // that suffix while keeping the full string as the fallback.
  const episodeTitle = tv === null ? title : tvSeriesTitleFromSubjectName(title) || title;

  const sizeBytes = decision.release?.sizeBytes ?? undefined;
  return {
    title: episodeTitle,
    ...(year === undefined ? {} : { year }),
    ...(tv?.seasonNumber !== null && tv?.seasonNumber !== undefined
      ? { season: tv.seasonNumber }
      : {}),
    ...(tv !== null && tv.seasonNumber !== null
      ? { episodes: [...tv.episodes] }
      : {}),
    ...(tv?.seasonPack === true ? { seasonPack: true } : {}),
    ...(tv?.absolute !== null && tv?.absolute !== undefined
      ? { absolute: tv.absolute }
      : {}),
    ...(sizeBytes === undefined || sizeBytes === null || sizeBytes <= 0 ? {} : { sizeBytes }),
  };
}

/**
 * The root this placement belongs in: the media type's own when it has one, the
 * shared `import.library_root` otherwise.
 *
 * This is the seam "whose library?" needed. A person with music, films and TV in
 * three trees cannot express that with one leaf, and the decision is the only place
 * that knows which type this placement is for. Read once here, so the planner stays
 * a function of its request and never reads a setting.
 *
 * A request that already names a *different* root keeps it: the caller said so, and
 * a per-media default is a default, not an override.
 */
export function importLibraryRoot(decisionId: number | undefined, settings = effectiveSettings()): string {
  const decision = decisionId === undefined ? null : getDecision(decisionId);
  return decision === null ? settings.import.library_root.trim() : libraryRootFor(decision.mediaType, settings);
}

/**
 * Attach the deciding subject, before `withUpgradeIntent` can return early.
 *
 * A caller that names a decision is telling the importer what it approved; the
 * expectation is evidence for the planner, and its absence is silence.
 */
export function withSubjectExpectation(
  request: ImportRequest,
  decisionId: number | undefined,
): ImportRequest {
  if (decisionId === undefined) return request;
  if (request.subject !== undefined) return request;
  const decision = getDecision(decisionId);
  if (decision === null) return request;
  const subject = subjectExpectationOf(decision);
  return subject === null ? request : { ...request, subject };
}

export interface UpgradeIntentOptions {
  /** The decision that must authorise every replacement; absent builds none. */
  readonly decisionId?: number | null | undefined;
  /** The operator switch; defaults to `effectiveSettings().import.allow_upgrades`. */
  readonly allowUpgrades?: boolean;
  /** Effective scoring weights; defaults to `effectiveSettings().weights`. */
  readonly weights?: Readonly<Record<string, number>>;
}

/**
 * The one builder for a replacement intent.
 *
 * Both entry points — the manual `POST /api/import` and the scheduled
 * `import-poll` — reach this through `runImport`, so a grab and a hand-placed
 * file cannot disagree about what "a better release" means. Nothing in the
 * request body names `replaces` or `upgrade`: the route parses a fixed set of
 * fields, and the intent is derived here from the stored decision and the
 * library row at the resolved target.
 *
 * With `import.allow_upgrades` or the media type's `quality.upgrade_allowed`
 * off, or no approved decision, or no library row at the target, the request is
 * returned untouched and the planner keeps refusing `target-exists` exactly as
 * before. The weights are the effective settings, never a second copy of the
 * numbers.
 */
export async function withUpgradeIntent(
  request: ImportRequest,
  options: UpgradeIntentOptions = {},
): Promise<ImportRequest> {
  if (options.decisionId === undefined || options.decisionId === null) return request;

  const settings = effectiveSettings();
  if (!(options.allowUpgrades ?? settings.import.allow_upgrades)) return request;

  const decision = getDecision(options.decisionId);
  if (decision === null || decision.outcome !== "approved") return request;
  if (!mediaQualityUpgradesAllowed(decision.mediaType, settings)) return request;
  const candidate = candidateFromDecision(decision);
  if (candidate === null) return request;

  const libraryRoot = path.resolve(request.libraryRoot);
  const files: ImportCandidate[] = [];
  let replacements = 0;
  for (const file of request.files) {
    const targetName = request.targetPath(file.relativeName);
    const logical = path.resolve(libraryRoot, targetName);
    if (!isWithinRoot(libraryRoot, logical)) {
      files.push(file);
      continue;
    }
    const target = path.join(
      await realPathOfNearest(path.dirname(logical)),
      path.basename(logical),
    );
    const entry = getLibraryEntryByPath(target);
    if (entry === null) {
      files.push(file);
      continue;
    }
    const intent: UpgradeIntent = { candidate, existing: libraryEntryAsExistingFile(entry) };
    files.push({ ...file, replaces: intent });
    replacements += 1;
  }

  if (replacements === 0) return request;
  return {
    ...request,
    files,
    upgrade: {
      upgradesAllowed: true,
      weights: options.weights ?? settings.weights,
      // The operator's per-media answers to "which upgrades count". Read here,
      // at the one place the intent is built, so the planner never reads
      // settings and the comparator never guesses.
      editionOutranksBitrate: editionOutranksBitrate(decision.mediaType),
      qualityCutoffRank: mediaQualityCutoffRank(decision.mediaType, settings),
    },
  };
}
