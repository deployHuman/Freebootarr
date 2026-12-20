/**
 * Public types, constants and report shapes of the subtitle service.
 */

import type { OperationOutcome, UndoOutcome } from "../../domain.js";
import { EVENT_TYPE } from "../../events/types.js";
import type { Settings } from "../../settings/specs.js";
import type {
  SubtitleCandidate,
  SubtitleProvider,
  SubtitleProviderAvailability,
} from "../types.js";

export const SUBTITLE_WRITTEN_EVENT = EVENT_TYPE.subtitleWritten;
export const SUBTITLE_REFUSED_EVENT = EVENT_TYPE.subtitleRefused;
export const SUBTITLE_SIDECAR_HOLD_DIRECTORY = "subtitles";

export interface SubtitleServiceOptions {
  readonly providers: ReadonlyMap<string, SubtitleProvider>;
  readonly unavailable?: readonly SubtitleProviderAvailability[];
  readonly providerOrder?: readonly string[];
  readonly readSettings?: () => Settings;
  readonly now?: () => string;
}

export interface SubtitleTarget {
  readonly catalogKey: string;
  readonly mediaType: "movie" | "tv";
  readonly title: string;
  readonly year: number | null;
  readonly imdbId: string | null;
  readonly tmdbId: string | null;
  readonly tvdbId: string | null;
  readonly season: number | null;
  readonly episode: number | null;
  readonly mediaPath: string;
  readonly libraryRoot: string;
}

export interface SubtitleFetchOptions {
  readonly actor: string;
  /** Manual and job callers default to a preview; apply requires false. */
  readonly dryRun?: boolean;
  readonly catalogKeys?: readonly string[];
  readonly mediaPaths?: readonly string[];
  readonly mediaType?: "movie" | "tv";
  readonly languages?: readonly string[];
  readonly limit?: number;
  readonly offset?: number;
  readonly maxDownloads?: number;
}

/** The subtitle fetch outcomes are the shared plan/apply outcomes minus `skipped`. */
export type SubtitleFetchOutcome = Exclude<OperationOutcome, "skipped">;

export interface SubtitleFetchItem {
  readonly catalogKey: string;
  readonly mediaType: "movie" | "tv";
  readonly mediaPath: string;
  readonly language: string;
  readonly targetPath: string;
  readonly outcome: SubtitleFetchOutcome;
  readonly code: string | null;
  readonly reason: string | null;
  readonly provider: string | null;
  readonly providerFileId: string | null;
  readonly score: number | null;
  readonly reasons: readonly string[];
  readonly releaseName: string | null;
  readonly backupPath: string | null;
  readonly bytes: number | null;
  readonly remaining: number | null;
}

export interface SubtitleFetchReport {
  readonly runId: string | null;
  readonly dryRun: boolean;
  readonly enabled: boolean;
  readonly writeEnabled: boolean;
  readonly scanned: number;
  readonly planned: number;
  readonly written: number;
  readonly skipped: number;
  readonly refused: number;
  readonly failed: number;
  readonly items: readonly SubtitleFetchItem[];
  readonly providers: readonly string[];
  readonly unavailable: readonly SubtitleProviderAvailability[];
  readonly languages: readonly string[];
  readonly reason: string | null;
}

export interface SubtitleLookupReport {
  readonly candidates: readonly SubtitleCandidate[];
  readonly providers: readonly string[];
  readonly unavailable: readonly SubtitleProviderAvailability[];
  readonly language: string;
  readonly mediaPath: string;
  readonly catalogKey: string;
}

export interface SubtitleWriteRecordQuery {
  readonly runId?: string;
  readonly limit?: number;
}

export interface SubtitleUndoItem {
  readonly id: number;
  readonly mediaPath: string;
  readonly language: string;
  readonly targetPath: string;
  readonly backupPath: string | null;
  readonly outcome: UndoOutcome;
  readonly reason: string | null;
}

export interface SubtitleUndoReport {
  readonly runId: string;
  readonly dryRun: boolean;
  readonly items: readonly SubtitleUndoItem[];
  readonly undone: number;
  readonly refused: number;
  readonly failed: number;
}
