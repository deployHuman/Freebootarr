/**
 * Shared types, format bounds and the field vocabulary of the tag reader.
 *
 * Every bound here is a format fact, not an operator preference: a metadata
 * block larger than the cap is refused rather than held in memory, and a
 * malformed length ends the walk instead of seeking past the file.
 */

import type { ScanAudioFacts } from "../scan-types.js";

/** Metadata larger than this is a damaged or hostile file, not an album. */
export const MAX_METADATA_BYTES = 16 * 1024 * 1024;

/** A cover larger than this is not a poster; it is an allocation. */
export const MAX_ARTWORK_BYTES = 8 * 1024 * 1024;

/** Enough of a frame table to find Xing/Info and the first audio frame. */
export const AUDIO_HEAD_BYTES = 64 * 1024;

export const ID3_HEADER_BYTES = 10;

/**
 * Why a tag was not read: a format bound, never an absence or a syntax problem.
 *
 * A file with no tags, an unsupported container or a malformed length is a
 * `null` and nothing else. Only the caps are reported, because only a cap is a
 * decision this reader made rather than a fact about the file.
 */
export interface TagRefusal {
  readonly path: string;
  readonly reason: "id3-tag-too-large" | "flac-block-too-large" | "artwork-too-large";
  /** The size the file declared, when the refusal is about a declared length. */
  readonly bytes?: number;
  /** The bound that was exceeded. */
  readonly cap?: number;
}

export type TagRefusalCallback = (refusal: TagRefusal) => void;

/** The artwork caps carry no path of their own; the reader binds its file. */
export type ArtworkCapReporter = (bytes: number, cap: number) => void;

export const ID3_FRAME_HEADER_BYTES = 10;

export const FLAC_STREAMINFO_TYPE = 0;
export const FLAC_VORBIS_COMMENT_TYPE = 4;
export const FLAC_HEADER_BYTES = 4;
export const FLAC_STREAMINFO_BYTES = 34;
export const FLAC_BLOCK_LAST = 0x80;
export const FLAC_BLOCK_TYPE = 0x7f;

export interface EmbeddedTags {
  /** Uppercase tag name to its first value; absent means the file did not say. */
  readonly fields: Readonly<Record<string, string>>;
  readonly audio: ScanAudioFacts | null;
}

/** One image a file carries, with the media type needed to serve it. */
export interface EmbeddedArtwork {
  readonly mime: string;
  readonly data: Buffer;
}

export interface AudioTags {
  readonly tags: Readonly<Record<string, string>>;
  readonly audio: ScanAudioFacts;
}

export interface VorbisComment {
  readonly vendor: string;
  readonly entries: readonly { readonly key: string; readonly value: string }[];
}

export function parsePositiveInteger(value: string | undefined, total: boolean): number | null {
  if (value === undefined) return null;
  const text = total ? value.split("/")[1] : value.split("/")[0];
  if (text === undefined) return null;
  const number = Number(text.trim());
  return Number.isInteger(number) && number >= 0 ? number : null;
}

export function inside(buffer: Buffer, offset: number, length: number): boolean {
  return offset >= 0 && length >= 0 && offset + length <= buffer.length;
}

/** The metadata a scan cares about, normalised from whichever container wrote it. */
export function normaliseFields(raw: Readonly<Record<string, string>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    const trimmed = value.trim();
    if (trimmed.length > 0) out[key.toUpperCase()] = trimmed;
  }
  return out;
}

export function audioFacts(
  fields: Readonly<Record<string, string>>,
  facts: {
    readonly lossless: boolean;
    readonly bitrateKbps: number | null;
    readonly bitDepth: number | null;
    readonly sampleRate: number | null;
    readonly durationMs: number | null;
    readonly trackCount?: number | null;
  },
): ScanAudioFacts {
  return {
    lossless: facts.lossless,
    bitrateKbps: facts.bitrateKbps,
    bitDepth: facts.bitDepth,
    sampleRate: facts.sampleRate,
    durationMs: facts.durationMs,
    trackNumber: parsePositiveInteger(fields.TRACKNUMBER, false),
    discNumber: parsePositiveInteger(fields.DISCNUMBER, false),
    discCount: parsePositiveInteger(fields.DISCTOTAL ?? fields.DISCNUMBER, true),
    trackCount: facts.trackCount ?? null,
  };
}
