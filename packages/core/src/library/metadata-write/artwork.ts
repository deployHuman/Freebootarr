/**
 * Local artwork detection, Plex compatibility and artwork slot naming.
 *
 * A slot is one artwork kind beside one subject: the ordered file-name bases
 * the layout accepts, the provider image that would fill it and, for Plex
 * season posters, the season directory the file belongs in. Local art already
 * found next to the media suppresses the matching slot instead of being
 * overwritten.
 */

import path from "node:path";

import type { MediaMetadataLayout } from "../../settings.js";
import { episodeCoordinatesFromFile } from "../episode-files.js";
import type {
  ArtworkRef,
  CatalogGroup,
  MetadataArtworkKind,
  SubjectMetadataRecord,
} from "../catalog.js";
import { IMAGE_EXTENSIONS, imageExtensionForMime } from "../image-formats.js";
import { existingSidecar } from "./target.js";
import type { ArtworkSlot } from "./types.js";

const MAX_SCREEN_BACKDROPS = 3;

export function artworkExtension(mime: string): string | null {
  return imageExtensionForMime(mime);
}

function localArtworkKindOf(filePath: string): MetadataArtworkKind | "season-poster" | null {
  const stem = path.basename(filePath, path.extname(filePath)).toLowerCase();
  if (
    /^season\d{1,3}(?:-poster)?$/.test(stem) ||
    /^season-specials-poster$/.test(stem)
  ) {
    return "season-poster";
  }
  if (/(?:^|-)poster$|^poster$|^folder$|^cover$|^movie$|^default$|^show$/.test(stem)) {
    return "poster";
  }
  if (/(?:^|-)fanart\d*$|(?:^|-)backdrop\d*$|^fanart$|^backdrop$|^background$|^art$/.test(stem)) {
    return "backdrop";
  }
  if (/(?:^|-)clearlogo$|(?:^|-)logo$|^clearlogo$|^logo$/.test(stem)) return "logo";
  if (/(?:^|-)banner$|^banner$/.test(stem)) return "banner";
  if (
    /(?:^|-)landscape$|(?:^|-)thumb$|^landscape$|^thumb$|^square$|^squareart$|^backgroundsquare$/.test(
      stem,
    )
  ) {
    return "landscape";
  }
  if (/(?:^|-)clearart$|^clearart$/.test(stem)) return "clearart";
  if (/(?:^|-)discart$|^discart$|^disc$|^cdart$/.test(stem)) return "discart";
  return null;
}

function isPlexCompatibleLocalArtwork(kind: string, stem: string): boolean {
  switch (kind) {
    case "season-poster":
      return /^season\d{1,3}[a-z]?$/.test(stem) || /^season-specials-poster$/.test(stem);
    case "poster":
      return /^(?:poster|folder|cover|movie|default|show)(?:-\d+)?$/.test(stem);
    case "backdrop":
      return /^(?:fanart|backdrop|background|art)(?:-\d+)?$/.test(stem);
    case "logo":
      return /^(?:clearlogo|logo)(?:-\d+)?$/.test(stem);
    case "banner":
      return /^banner(?:-\d+)?$/.test(stem);
    case "landscape":
      return /^(?:landscape|thumb|square|squareart|backgroundsquare)(?:-\d+)?$/.test(stem);
    case "clearart":
      return /^clearart(?:-\d+)?$/.test(stem);
    case "discart":
      return /^discart(?:-\d+)?$/.test(stem);
    default:
      return false;
  }
}

export function localArtworkKinds(
  metadata: SubjectMetadataRecord,
  layout: MediaMetadataLayout,
): Set<string> {
  const kinds = new Set<string>();
  for (const ref of metadata.localArt) {
    if (ref.path === undefined) continue;
    const kind = localArtworkKindOf(ref.path);
    if (kind === null) continue;
    if (layout === "plex") {
      const stem = path.basename(ref.path, path.extname(ref.path)).toLowerCase();
      if (!isPlexCompatibleLocalArtwork(kind, stem)) continue;
    }
    kinds.add(kind);
  }
  if (layout === "kodi-jellyfin") {
    // The catalog's own poster/backdrop references also name local sidecars.
    if (metadata.poster?.kind === "local") kinds.add("poster");
    if (metadata.backdrop?.kind === "local") kinds.add("backdrop");
  }
  return kinds;
}

function seasonDirectoryFor(files: readonly string[], seasonNumber: number): string | null {
  for (const file of files) {
    const coordinates = episodeCoordinatesFromFile(file);
    if (coordinates !== null && coordinates.seasonNumber === seasonNumber) {
      return path.dirname(file);
    }
  }
  return null;
}

export function artworkSlotsFor(
  group: CatalogGroup,
  metadata: SubjectMetadataRecord,
  file: string,
  files: readonly string[],
  layout: MediaMetadataLayout,
): readonly ArtworkSlot[] {
  const slots: ArtworkSlot[] = [];
  const entries = metadata.artwork.length > 0
    ? metadata.artwork
    : [
        ...(metadata.poster?.kind === "provider"
          ? [{ kind: "poster" as const, ref: metadata.poster }]
          : []),
        ...(metadata.backdrop?.kind === "provider"
          ? [{ kind: "backdrop" as const, ref: metadata.backdrop }]
          : []),
      ];
  const plex = layout === "plex";
  if (group.mediaType === "movie") {
    const stem = path.basename(file, path.extname(file));
    const first = (kind: MetadataArtworkKind): ArtworkRef | null =>
      entries.find((entry) => entry.kind === kind)?.ref ?? null;
    const backdrops = entries
      .filter((entry) => entry.kind === "backdrop")
      .slice(0, MAX_SCREEN_BACKDROPS);
    if (plex) {
      slots.push({
        kind: "poster",
        bases: ["poster", "folder", "cover", "movie", "default", stem],
        ref: first("poster"),
      });
      backdrops.forEach((entry, index) => {
        slots.push({
          kind: "backdrop",
          bases:
            index === 0
              ? ["fanart", "background", "backdrop", "art", `${stem}-fanart`]
              : [
                  `fanart-${index + 1}`,
                  `background-${index + 1}`,
                  `backdrop-${index + 1}`,
                  `${stem}-fanart-${index + 1}`,
                ],
          ref: entry.ref,
        });
      });
      slots.push({
        kind: "logo",
        bases: ["clearlogo", "logo", `${stem}-clearlogo`, `${stem}-logo`],
        ref: first("logo"),
      });
      slots.push({
        kind: "banner",
        bases: ["banner", `${stem}-banner`],
        ref: first("banner"),
      });
      slots.push({
        kind: "landscape",
        bases: ["square", "squareArt", "backgroundSquare", "landscape", `${stem}-landscape`],
        ref: first("landscape"),
      });
      slots.push({
        kind: "clearart",
        bases: ["clearart", `${stem}-clearart`],
        ref: first("clearart"),
      });
      slots.push({
        kind: "discart",
        bases: ["discart", "disc", "cdart", `${stem}-discart`],
        ref: first("discart"),
      });
    } else {
      slots.push({
        kind: "poster",
        bases: [`${stem}-poster`, "poster", "folder", "cover"],
        ref: first("poster"),
      });
      backdrops.forEach((entry, index) => {
        slots.push({
          kind: "backdrop",
          bases:
            index === 0
              ? [`${stem}-fanart`, "fanart", "backdrop", "background", "art"]
              : [`${stem}-fanart${index}`, `fanart${index}`, `backdrop${index}`, `backdrop-${index}`],
          ref: entry.ref,
        });
      });
      slots.push({
        kind: "logo",
        bases: [`${stem}-clearlogo`, "clearlogo", "logo", `${stem}-logo`],
        ref: first("logo"),
      });
      slots.push({
        kind: "banner",
        bases: [`${stem}-banner`, "banner"],
        ref: first("banner"),
      });
      slots.push({
        kind: "landscape",
        bases: [`${stem}-landscape`, "landscape", `${stem}-thumb`, "thumb"],
        ref: first("landscape"),
      });
      slots.push({
        kind: "clearart",
        bases: [`${stem}-clearart`, "clearart"],
        ref: first("clearart"),
      });
      slots.push({
        kind: "discart",
        bases: [`${stem}-discart`, "discart", "disc", "cdart"],
        ref: first("discart"),
      });
    }
  } else {
    const first = (kind: MetadataArtworkKind): ArtworkRef | null =>
      entries.find((entry) => entry.kind === kind)?.ref ?? null;
    const backdrops = entries
      .filter((entry) => entry.kind === "backdrop")
      .slice(0, MAX_SCREEN_BACKDROPS);
    slots.push({
      kind: "poster",
      bases: plex ? ["poster", "folder", "show", "cover"] : ["poster", "folder", "cover", "show"],
      ref: first("poster"),
    });
    backdrops.forEach((entry, index) => {
      slots.push({
        kind: "backdrop",
        bases:
          index === 0
            ? plex
              ? ["fanart", "background", "backdrop", "art"]
              : ["fanart", "backdrop", "background", "art"]
            : plex
              ? [`fanart-${index + 1}`, `background-${index + 1}`, `backdrop-${index + 1}`]
              : [`fanart${index}`, `backdrop${index}`, `backdrop-${index}`],
        ref: entry.ref,
      });
    });
    slots.push({ kind: "logo", bases: ["clearlogo", "logo"], ref: first("logo") });
    slots.push({ kind: "banner", bases: ["banner"], ref: first("banner") });
    slots.push({
      kind: "landscape",
      bases: plex
        ? ["square", "squareArt", "backgroundSquare", "landscape", "thumb"]
        : ["landscape", "thumb"],
      ref: first("landscape"),
    });
    slots.push({ kind: "clearart", bases: ["clearart"], ref: first("clearart") });
    slots.push({ kind: "discart", bases: ["discart"], ref: first("discart") });
    for (const season of metadata.details?.seasons ?? []) {
      if (season.poster === null) continue;
      const posterRef: ArtworkRef = {
        kind: "provider",
        provider: "tmdb",
        path: season.poster.path,
        size: "original",
        source: "tmdb",
      };
      if (plex) {
        const directory = seasonDirectoryFor(files, season.seasonNumber);
        if (directory === null) continue;
        const base =
          season.seasonNumber === 0
            ? "season-specials-poster"
            : `Season${String(season.seasonNumber).padStart(2, "0")}`;
        slots.push({
          kind: "season-poster",
          bases: [base],
          ref: posterRef,
          season: season.seasonNumber,
          directory,
        });
      } else {
        const base =
          season.seasonNumber === 0
            ? "season-specials-poster"
            : `season${String(season.seasonNumber).padStart(2, "0")}-poster`;
        slots.push({
          kind: "season-poster",
          bases: [base],
          ref: posterRef,
          season: season.seasonNumber,
        });
      }
    }
  }
  return slots;
}

export async function existingArtworkSidecar(
  directory: string,
  bases: readonly string[],
  extension: string,
): Promise<string | null> {
  const names = bases.flatMap((base) =>
    IMAGE_EXTENSIONS.includes(extension as (typeof IMAGE_EXTENSIONS)[number])
      ? [`${base}.${extension}`, ...IMAGE_EXTENSIONS.filter((candidate) => candidate !== extension).map((candidate) => `${base}.${candidate}`)]
      : [`${base}.${extension}`],
  );
  const found = await existingSidecar(directory, names);
  if (found === null) return null;
  // Use the existing spelling when its extension still matches the bytes;
  // a different extension is left untouched and the new file gets its own.
  return found.toLowerCase().endsWith(`.${extension}`) ? found : null;
}
