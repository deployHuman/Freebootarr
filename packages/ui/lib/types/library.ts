import type { DecisionQuality, MediaType } from "./decisions-events";

/** One library row, as `GET /api/library` returns it. */
export interface LibraryRow {
  id: number;
  recordedAt: string;
  decidedAt: string | null;
  decisionId: number | null;
  origin: "import" | "adopted" | "organised";
  mediaType: MediaType;
  subjectKind: string;
  subjectId: string;
  subjectName: string;
  path: string;
  sizeBytes: number;
  placedHow: "link" | "copy" | "move" | "adopted";
  quality: DecisionQuality | null;
  components: Record<string, number> | null;
  revision: { version: number; proper: boolean } | null;
  updatedAt: string | null;
}

export interface LibraryPageInfo {
  /** The effective limit and offset, not the requested ones. */
  limit: number;
  offset: number;
  returned: number;
}

export interface LibraryListResponse {
  entries: LibraryRow[];
  page: LibraryPageInfo;
}

export interface LibraryStats {
  total: number;
  byMediaType: Record<MediaType, number>;
  byQuality: { label: string; count: number }[];
}

export interface LibraryStatsResponse {
  stats: LibraryStats;
}

export interface LibraryEntryResponse {
  entry: LibraryRow;
}

/** One episode from `GET /api/library/episodes`. */
export interface LibraryEpisodeView {
  subjectId: string;
  seriesKey: string;
  seriesName: string;
  seasonNumber: number | null;
  episodeNumber: number | null;
  absolute: number | null;
  absoluteRange: [number, number] | null;
  special: boolean;
  seasonPack: boolean;
  entryIds: number[];
  path: string;
  sizeBytes: number;
  qualityLabels: string[];
  recordedAt: string;
  monitored: boolean;
}

export interface LibraryEpisodesResponse {
  items: LibraryEpisodeView[];
  page: { limit: number; offset: number; returned: number; total: number };
}
