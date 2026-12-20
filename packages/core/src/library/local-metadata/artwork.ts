/**
 * Artwork sidecar rules: the file names each media kind may claim and how they
 * are resolved inside the root.
 */

import path from "node:path";

import { IMAGE_EXTENSIONS } from "../image-formats.js";
import { namesMatching, resolveCandidate } from "./paths.js";
import type { DirectoryEntry, LocalArtworkKind, LocalArtworkRef, ReadContext } from "./types.js";

const SEASON_POSTER = /^season(?:\d{1,3}|-specials)-poster\.(?:jpe?g|png|webp)$/;

const SEASON_BANNER = /^season\d{1,3}-banner\.(?:jpe?g|png|webp)$/;

interface ArtworkRule {
  readonly name: string;
  readonly kind: LocalArtworkKind;
}

function movieArtwork(stem: string): ArtworkRule[] {
  const rules: ArtworkRule[] = [
    { name: "poster", kind: "poster" },
    { name: "folder", kind: "poster" },
    { name: "fanart", kind: "backdrop" },
    { name: "backdrop", kind: "backdrop" },
    { name: "banner", kind: "banner" },
    { name: "clearlogo", kind: "logo" },
    { name: "logo", kind: "logo" },
    { name: "clearart", kind: "clearart" },
    { name: "discart", kind: "discart" },
    { name: "landscape", kind: "landscape" },
    { name: `${stem}-poster`, kind: "poster" },
    { name: `${stem}-fanart`, kind: "backdrop" },
    { name: `${stem}-clearlogo`, kind: "logo" },
    { name: `${stem}-logo`, kind: "logo" },
    { name: `${stem}-banner`, kind: "banner" },
    { name: `${stem}-clearart`, kind: "clearart" },
    { name: `${stem}-discart`, kind: "discart" },
    { name: `${stem}-landscape`, kind: "landscape" },
    { name: `${stem}-thumb`, kind: "thumb" },
  ];
  for (let index = 1; index <= 9; index += 1) {
    rules.push(
      { name: `${stem}-fanart${index}`, kind: "backdrop" },
      { name: `fanart${index}`, kind: "backdrop" },
      { name: `backdrop${index}`, kind: "backdrop" },
    );
  }
  return rules;
}

function seriesArtwork(): ArtworkRule[] {
  return [
    { name: "poster", kind: "poster" },
    { name: "folder", kind: "poster" },
    { name: "fanart", kind: "backdrop" },
    { name: "backdrop", kind: "backdrop" },
    { name: "banner", kind: "banner" },
    { name: "clearlogo", kind: "logo" },
    { name: "logo", kind: "logo" },
    { name: "clearart", kind: "clearart" },
    { name: "discart", kind: "discart" },
    { name: "landscape", kind: "landscape" },
    { name: "thumb", kind: "thumb" },
    ...Array.from({ length: 9 }, (_, index) => {
      const number = index + 1;
      return [
        { name: `fanart${number}`, kind: "backdrop" as const },
        { name: `backdrop${number}`, kind: "backdrop" as const },
      ];
    }).flat(),
  ];
}

function episodeArtwork(stem: string): ArtworkRule[] {
  return [{ name: `${stem}-thumb`, kind: "thumb" }];
}

function musicArtwork(): ArtworkRule[] {
  return [
    { name: "cover", kind: "poster" },
    { name: "folder", kind: "poster" },
    { name: "albumart", kind: "poster" },
    { name: "front", kind: "poster" },
  ];
}

async function collectArtwork(
  directory: string,
  entries: readonly DirectoryEntry[],
  rules: readonly ArtworkRule[],
  context: ReadContext,
  includeSeasonArt = false,
): Promise<LocalArtworkRef[]> {
  const artwork: LocalArtworkRef[] = [];
  const seen = new Set<string>();

  const add = async (name: string, kind: LocalArtworkKind): Promise<void> => {
    for (const extension of IMAGE_EXTENSIONS) {
      for (const actual of namesMatching(entries, `${name}.${extension}`)) {
        const candidate = path.join(directory, actual);
        const resolved = await resolveCandidate(candidate, context);
        if (!resolved.ok) {
          if (resolved.warning !== null) context.warnings.push(resolved.warning);
          continue;
        }
        if (seen.has(resolved.path)) continue;
        seen.add(resolved.path);
        artwork.push({ kind, path: resolved.path, source: "sidecar" });
      }
    }
  };

  for (const rule of rules) await add(rule.name, rule.kind);

  if (!includeSeasonArt) return artwork;
  for (const entry of entries) {
    if (SEASON_POSTER.test(entry.name)) {
      await add(entry.name.slice(0, entry.name.length - path.extname(entry.name).length), "season-poster");
    } else if (SEASON_BANNER.test(entry.name)) {
      await add(entry.name.slice(0, entry.name.length - path.extname(entry.name).length), "banner");
    }
  }

  return artwork;
}

export { collectArtwork, episodeArtwork, movieArtwork, musicArtwork, seriesArtwork };
