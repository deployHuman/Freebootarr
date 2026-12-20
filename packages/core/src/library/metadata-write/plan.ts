/**
 * Planning for one catalog subject.
 *
 * Planning is pure apart from reads: it resolves the representative media
 * file, then builds the NFO, JSON, per-episode, cast and artwork ops in that
 * order. Every op carries the target state observed now so apply can prove the
 * file did not change between preview and write.
 */

import path from "node:path";

import { isWithinRoot } from "../../import/guard.js";
import type { MediaMetadataMode } from "../../media/index.js";
import {
  mediaArtworkWrite,
  mediaCastImagesPath,
  mediaMetadataJson,
  mediaMetadataLayout,
  mediaMetadataMode,
  mediaMetadataNfo,
  musicArtworkSettings,
} from "../../media/index.js";
import type { ScreenCastMember, ScreenEpisode } from "../../metadata/screen.js";
import { effectiveSettings, type MediaMetadataLayout, type Settings } from "../../settings.js";
import type { SubjectMetadataRecord } from "../catalog.js";
import { episodeCoordinatesFromFile, seasonNumbersFromFiles } from "../episode-files.js";
import {
  artworkExtension,
  artworkSlotsFor,
  existingArtworkSidecar,
  localArtworkKinds,
} from "./artwork.js";
import { actorThumbFor, planCastOps, prepareCast } from "./cast.js";
import {
  ACTOR_IMAGE_DIRECTORY,
  buildEpisodeNfo,
  buildMetadataJson,
  buildMetadataNfo,
} from "../metadata-nfo.js";
import {
  existingSidecar,
  planWrite,
  refusal,
  resolveRepresentativeFile,
  resolveRoot,
  seriesDirectoryOf,
  skip,
} from "./target.js";
import type {
  ArtworkSlot,
  MetadataWriteKind,
  PlannedOp,
  PlannedOpBase,
  ResolvedRoot,
  SubjectPlanInput,
} from "./types.js";

interface ScreenContext {
  readonly input: SubjectPlanInput;
  readonly metadata: SubjectMetadataRecord;
  readonly root: ResolvedRoot;
  readonly file: string;
  readonly name: string;
  readonly emptyBase: PlannedOpBase;
  readonly metadataMode: MediaMetadataMode;
  readonly metadataNfo: boolean;
  readonly metadataJson: boolean;
  readonly layout: MediaMetadataLayout;
  readonly nfoDir: string;
  readonly actorThumb: (member: ScreenCastMember) => string | null;
}

interface ArtworkContext {
  readonly input: SubjectPlanInput;
  readonly metadata: SubjectMetadataRecord;
  readonly root: ResolvedRoot;
  readonly file: string;
  readonly name: string;
  readonly layout: MediaMetadataLayout;
  readonly metadataMode: MediaMetadataMode;
  readonly mediaSettings: Settings;
  readonly ops: PlannedOp[];
}

async function planScreenNfo(ctx: ScreenContext, ops: PlannedOp[]): Promise<void> {
  if (!ctx.metadataNfo) return;
  const { input, metadata, root, file, nfoDir, emptyBase } = ctx;
  let targetPath: string;
  if (input.group.mediaType === "movie") {
    if (metadata.localNfoPath !== null && isWithinRoot(root.real, metadata.localNfoPath)) {
      targetPath = metadata.localNfoPath;
    } else {
      const stem = path.basename(file, path.extname(file));
      targetPath =
        (await existingSidecar(nfoDir, [`${stem}.nfo`, "movie.nfo"])) ??
        path.join(nfoDir, `${stem}.nfo`);
    }
  } else {
    targetPath =
      (await existingSidecar(nfoDir, ["tvshow.nfo"])) ??
      path.join(nfoDir, "tvshow.nfo");
  }
  const text = buildMetadataNfo(metadata, input.aliases, { actorThumb: ctx.actorThumb });
  ops.push(
    await planWrite(
      { ...emptyBase, kind: "nfo", targetPath, root: root.real },
      root,
      Buffer.from(text, "utf8"),
      targetPath,
      ctx.metadataMode,
    ),
  );
}

async function planScreenJson(ctx: ScreenContext, ops: PlannedOp[]): Promise<void> {
  if (!ctx.metadataJson) return;
  const { input, metadata, root, file, nfoDir, emptyBase } = ctx;
  const stem = path.basename(file, path.extname(file));
  const preferred =
    input.group.mediaType === "movie"
      ? [`${stem}.json`, "movie.json"]
      : ["tvshow.json"];
  const targetPath =
    (await existingSidecar(nfoDir, preferred)) ??
    path.join(nfoDir, preferred[0] as string);
  ops.push(
    await planWrite(
      { ...emptyBase, kind: "json", targetPath, root: root.real },
      root,
      Buffer.from(buildMetadataJson(metadata, input.aliases), "utf8"),
      targetPath,
      ctx.metadataMode,
    ),
  );
}

async function planPlexEpisodeOps(ctx: ScreenContext, ops: PlannedOp[]): Promise<void> {
  const { input, metadata, root, emptyBase } = ctx;
  const episodes = new Map<string, ScreenEpisode>();
  for (const season of metadata.details?.seasons ?? []) {
    for (const episode of season.episodes ?? []) {
      episodes.set(`${season.seasonNumber}:${episode.episodeNumber}`, episode);
    }
  }
  for (const episodeFile of input.files) {
    const coordinates = episodeCoordinatesFromFile(episodeFile);
    if (coordinates === null) continue;
    const episodeDir = path.dirname(episodeFile);
    const stem = path.basename(episodeFile, path.extname(episodeFile));
    const targetPath =
      (await existingSidecar(episodeDir, [`${stem}.nfo`])) ??
      path.join(episodeDir, `${stem}.nfo`);
    const episodeBase = { ...emptyBase, kind: "nfo" as const, targetPath, root: root.real };
    const episode = episodes.get(
      `${coordinates.seasonNumber}:${coordinates.episodeNumber}`,
    );
    if (episode === undefined) {
      ops.push(
        skip(
          episodeBase,
          "missing-episode-metadata",
          `S${String(coordinates.seasonNumber).padStart(2, "0")}E${String(
            coordinates.episodeNumber,
          ).padStart(2, "0")} is not in the cached season metadata; run a metadata refresh to fetch it`,
        ),
      );
      continue;
    }
    const text = buildEpisodeNfo(metadata, {
      ...episode,
      seasonNumber: coordinates.seasonNumber,
      episodeNumber: coordinates.episodeNumber,
    });
    ops.push(
      await planWrite(
        episodeBase,
        root,
        Buffer.from(text, "utf8"),
        targetPath,
        ctx.metadataMode,
      ),
    );
  }
}

async function planArtworkOps(ctx: ArtworkContext): Promise<void> {
  const { input, metadata, root, file, name, layout, mediaSettings, ops } = ctx;
  const { group, includeArtwork, dryRun } = input;
  const musicArtwork = group.mediaType === "music" ? musicArtworkSettings(mediaSettings) : undefined;
  const writeArtwork =
    includeArtwork &&
    (group.mediaType === "music"
      ? (musicArtwork?.write ?? true)
      : mediaArtworkWrite(group.mediaType, mediaSettings));
  if (!writeArtwork) return;
  const directory =
    group.mediaType === "tv"
      ? seriesDirectoryOf(
          file,
          metadata.localNfoPath !== null && isWithinRoot(root.real, metadata.localNfoPath)
            ? metadata.localNfoPath
            : null,
        )
      : path.dirname(file);
  const slots: readonly ArtworkSlot[] =
    group.mediaType === "music"
      ? [
          {
            kind: "cover",
            bases: [musicArtwork?.filename ?? "cover"],
            ref: metadata.poster,
          },
        ]
      : artworkSlotsFor(group, metadata, file, input.files, layout);
  const localKinds =
    group.mediaType === "music" ? new Set<string>() : localArtworkKinds(metadata, layout);
  const seasons = group.mediaType === "tv" ? seasonNumbersFromFiles(input.files) : null;
  for (const slot of slots) {
    const ref = slot.ref;
    if (ref === null || ref.kind !== "provider") continue;
    const localKind =
      slot.kind === "season-poster" ? "season-poster" : slot.kind;
    if (localKinds.has(localKind)) continue;
    if (
      slot.kind === "season-poster" &&
      slot.season !== undefined &&
      seasons !== null &&
      seasons.size > 0 &&
      !seasons.has(slot.season)
    ) {
      continue;
    }
    const slotBase = {
      catalogKey: input.catalogKey,
      mediaType: group.mediaType,
      name,
      kind: slot.kind,
      targetPath: "",
      root: root.real,
    };
    const artwork = await input.readArtwork(ref);
    if (artwork === null) {
      ops.push(
        skip(
          slotBase,
          "artwork-not-cached",
          dryRun
            ? "the provider image is not in the artwork cache yet; an apply fetches it"
            : "the provider image could not be read or fetched into the artwork cache",
        ),
      );
      continue;
    }
    const extension = artworkExtension(artwork.mime);
    if (extension === null) {
      ops.push(refusal(slotBase, "unsupported-artwork", `unsupported image type "${artwork.mime}"`));
      continue;
    }
    const targetDirectory = slot.directory ?? directory;
    const targetPath =
      (await existingArtworkSidecar(targetDirectory, slot.bases, extension)) ??
      path.join(targetDirectory, `${slot.bases[0] as string}.${extension}`);
    ops.push(
      await planWrite(
        { ...slotBase, targetPath },
        root,
        artwork.bytes,
        targetPath,
        ctx.metadataMode,
      ),
    );
  }
}

export async function planSubject(input: SubjectPlanInput): Promise<PlannedOp[]> {
  const { group, catalogKey, metadata, dryRun } = input;
  const mediaSettings = effectiveSettings();
  const metadataMode = mediaMetadataMode(group.mediaType, mediaSettings);
  const metadataNfo = mediaMetadataNfo(group.mediaType, mediaSettings);
  const metadataJson = mediaMetadataJson(group.mediaType, mediaSettings);
  const layout: MediaMetadataLayout =
    group.mediaType === "music" ? "kodi-jellyfin" : mediaMetadataLayout(group.mediaType, mediaSettings);
  const name = metadata?.name ?? group.subjectName;
  const baseKind: MetadataWriteKind = group.mediaType === "music" ? "cover" : "nfo";
  const emptyBase: PlannedOpBase = {
    catalogKey,
    mediaType: group.mediaType,
    name,
    kind: baseKind,
    targetPath: "",
    root: "",
  };
  if (metadata === null) {
    return [refusal(emptyBase, "missing-metadata", "run a metadata refresh before writing this title")];
  }
  if (group.mediaType !== "music" && metadata.details === null) {
    return [
      refusal(
        emptyBase,
        "missing-details",
        "run a metadata refresh with a screen provider before writing this title",
      ),
    ];
  }
  const root = await resolveRoot(input.configuredRoot);
  if (root === null) {
    return [refusal(emptyBase, "no-root", "no library root is configured for this media type")];
  }
  const file = await resolveRepresentativeFile(group, input.files, root.real);
  if (file === null) {
    return [refusal(emptyBase, "no-file", "no regular file inside the library root represents this title")];
  }

  const ops: PlannedOp[] = [];
  if (group.mediaType !== "music") {
    const nfoDir =
      group.mediaType === "movie"
        ? path.dirname(file)
        : seriesDirectoryOf(
            file,
            metadata.localNfoPath !== null && isWithinRoot(root.real, metadata.localNfoPath)
              ? metadata.localNfoPath
              : null,
          );
    const actorDirectory = path.join(root.real, ACTOR_IMAGE_DIRECTORY);
    const cast = await prepareCast(input, metadata, mediaSettings, actorDirectory);
    const castImagesPath = mediaCastImagesPath(group.mediaType, mediaSettings);
    const ctx: ScreenContext = {
      input,
      metadata,
      root,
      file,
      name,
      emptyBase,
      metadataMode,
      metadataNfo,
      metadataJson,
      layout,
      nfoDir,
      actorThumb: actorThumbFor(cast, root.real, castImagesPath),
    };
    await planScreenNfo(ctx, ops);
    await planScreenJson(ctx, ops);
    if (group.mediaType === "tv" && layout === "plex" && metadataNfo) {
      await planPlexEpisodeOps(ctx, ops);
    }
    if (cast.mode === "local" && cast.plan.length > 0) {
      await planCastOps(
        {
          catalogKey,
          mediaType: group.mediaType,
          name,
          root,
          dryRun,
          metadataMode,
        },
        cast,
        ops,
      );
    }
  }
  await planArtworkOps({
    input,
    metadata,
    root,
    file,
    name,
    layout,
    metadataMode,
    mediaSettings,
    ops,
  });
  return ops;
}
