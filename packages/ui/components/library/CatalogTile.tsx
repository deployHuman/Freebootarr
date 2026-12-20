"use client";

/** A catalog row as a poster tile, with the small shared labels that build it. */

import type { MediaTile } from "../media-collection/MediaCollection";
import type { CatalogStatus, CatalogTitleRow, MediaType } from "../../lib/types";

const STATUS_TONE: Record<CatalogStatus, string> = {
  owned: "approved",
  partial: "deferred",
  wanted: "neutral",
  missing: "rejected",
  never: "planned",
};

const MEDIA_LABEL: Record<MediaType, string> = {
  movie: "Movie",
  tv: "TV",
  music: "Music",
};

export function titleTile(row: CatalogTitleRow): MediaTile {
  const labels = [
    MEDIA_LABEL[row.mediaType], row.year, fileLabel(row.fileCount),
    row.wantedCount > 0 ? `${row.wantedCount} wanted` : null,
    row.favourite ? "Favourite" : null,
  ];
  return {
    id: row.catalogKey,
    title: row.name,
    media: row.mediaType,
    image: row.poster === null || row.poster.kind === "none"
      ? null : `/api/artwork/${encodeURIComponent(row.catalogKey)}/poster`,
    description: labels.filter((value) => value !== null).join(" · "),
    badge: { label: row.status[0]?.toUpperCase() + row.status.slice(1), tone: STATUS_TONE[row.status] },
  };
}

export function fileLabel(count: number): string {
  return `${count} file${count === 1 ? "" : "s"}`;
}

export function baseName(filePath: string): string {
  const parts = filePath.split(/[\\/]+/).filter((part) => part.length > 0);
  return parts[parts.length - 1] ?? filePath;
}
