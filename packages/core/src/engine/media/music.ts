/**
 * Music: quality is codec and bitrate, not a resolution.
 *
 * There is no resolution ladder to borrow, so the music ladder is bitrate
 * bands plus lossless provenance. Everything that makes music hard — edition,
 * master, media, label — stays an attribute or a scorer, never an invented
 * rung. A candidate that names neither lossless provenance nor a bitrate is
 * unknown, and unknown is rejected rather than ranked.
 *
 * `lossless` absent with a bitrate present is treated as lossy: a lossless rip
 * normally declares itself, and guessing lossless would let an unidentified
 * file outrank a known one.
 */

import { GATE } from "../../domain.js";
import { MediaPolicy } from "../registry.js";
import { createQualityRater, qualityKnownValidator } from "../quality.js";
import type { LadderStep, ReasonInput, Validator } from "../types.js";

export interface MusicCandidate {
  readonly title: string;
  readonly year?: number;
  readonly edition?: string;
  readonly releaseGroup?: string;
  readonly lossless?: boolean;
  readonly bitrateKbps?: number;
  /** 16 for CD, 24 for hi-res; only meaningful when `lossless` is true. */
  readonly bitDepth?: number;
  readonly sizeBytes?: number;
  readonly seeders?: number;
}

/** Worst first. A profile may reorder these; this is the default. */
export const MUSIC_QUALITY_LADDER = [
  { id: "lossy-128", label: "Lossy ≤ 128 kbps" },
  { id: "lossy-192", label: "Lossy ≤ 192 kbps" },
  { id: "lossy-256", label: "Lossy ≤ 256 kbps" },
  { id: "lossy-320", label: "Lossy ≤ 320 kbps" },
  { id: "lossless-16", label: "Lossless 16-bit" },
  { id: "lossless-24", label: "Lossless 24-bit" },
] as const satisfies readonly LadderStep[];

export function placeMusic(candidate: MusicCandidate): string | null {
  if (candidate.lossless === true) {
    const depth = candidate.bitDepth;
    const hiRes =
      typeof depth === "number" && Number.isFinite(depth) && depth >= 24;
    return hiRes ? "lossless-24" : "lossless-16";
  }

  const bitrate = candidate.bitrateKbps;
  if (typeof bitrate !== "number" || !Number.isFinite(bitrate) || bitrate <= 0) return null;
  if (bitrate <= 128) return "lossy-128";
  if (bitrate <= 192) return "lossy-192";
  if (bitrate <= 256) return "lossy-256";
  return "lossy-320";
}

export interface BitrateValidityOptions {
  id?: string;
  version?: number;
  priority?: number;
}

/** A claimed bitrate or bit depth that cannot exist is a metadata error. */
export function bitrateValidityValidator(
  options: BitrateValidityOptions = {},
): Validator<MusicCandidate> {
  return {
    id: options.id ?? "music.bitrate-validity",
    version: options.version ?? 1,
    priority: options.priority,
    validate(candidate: MusicCandidate): readonly ReasonInput[] {
      const bitrate = candidate.bitrateKbps;
      if (
        bitrate !== undefined &&
        (typeof bitrate !== "number" || !Number.isFinite(bitrate) || bitrate <= 0 || bitrate > 10_000)
      ) {
        return [
          {
            code: GATE.qualityUnknown,
            severity: "reject",
            message: `bitrate ${String(bitrate)} is not a plausible kbps value`,
          },
        ];
      }

      const depth = candidate.bitDepth;
      if (
        depth !== undefined &&
        (typeof depth !== "number" || !Number.isInteger(depth) || depth < 8 || depth > 64)
      ) {
        return [
          {
            code: GATE.qualityUnknown,
            severity: "reject",
            message: `bit depth ${String(depth)} is not a plausible value`,
          },
        ];
      }

      return [];
    },
  };
}

export function createMusicPolicy(): MediaPolicy<MusicCandidate> {
  return new MediaPolicy<MusicCandidate>("music")
    .registerRater(
      createQualityRater({
        id: "music.quality",
        ladder: MUSIC_QUALITY_LADDER,
        place: placeMusic,
      }),
    )
    .registerValidator(
      qualityKnownValidator({ id: "music.quality-known", place: placeMusic }),
    )
    .registerValidator(bitrateValidityValidator());
}
