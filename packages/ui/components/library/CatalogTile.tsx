"use client";

/** A catalog row as a poster tile, with the small shared labels that build it. */

import type { ActionMenuItem } from "../ui";
import type { TileOverlay, TileOverlayAction, MediaTile } from "../media-collection/MediaCollection";
import type { CatalogStatus, CatalogTitleRow, CatalogTracking, MediaType } from "../../lib/types";
import { TRACKING_BY_MEDIA, trackingOption } from "./CatalogPolicy";

export const STATUS_TONE: Record<CatalogStatus, string> = {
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

export function wantedHref(row: Pick<CatalogTitleRow, "catalogKey" | "mediaType">): string {
  return `/discover?${new URLSearchParams({
    view: "wanted", media: row.mediaType, title: row.catalogKey,
  })}`;
}

export interface TitleOverlayHandlers {
  readonly busy: boolean;
  readonly onTrack: (row: CatalogTitleRow, tracking: CatalogTracking) => void;
  readonly onFavourite: (row: CatalogTitleRow) => void;
  readonly onFixMatch: (row: CatalogTitleRow) => void;
}

/**
 * The card's actions in one descriptor: the same verbs the drawer offers, as
 * a primary next step plus the favourite toggle and the tracking menu.
 *
 * Setting tracking is a policy write only; the library backfill turns a
 * missing title into a Wanted entry, so the tooltip says so instead of
 * calling the button Want.
 */
export function titleOverlay(row: CatalogTitleRow, handlers: TitleOverlayHandlers): TileOverlay {
  let primary: TileOverlayAction | undefined;
  if (row.wantedCount > 0) {
    primary = {
      id: "view-wanted",
      icon: "check",
      text: "View Wanted",
      label: `View ${row.name} in Wanted`,
      title: "Open this title in Discover → Wanted",
      href: wantedHref(row),
    };
  } else if (row.metadataState === "review") {
    primary = {
      id: "fix-match",
      icon: "pencil",
      text: "Fix match",
      label: `Fix match for ${row.name}`,
      title: "Review the metadata match for this title",
      disabled: handlers.busy,
      onClick: () => handlers.onFixMatch(row),
    };
  } else if (row.status === "missing") {
    const nextTracking: CatalogTracking = row.mediaType === "tv" ? "future" : "all";
    primary = {
      id: "track",
      icon: "plus",
      text: row.mediaType === "tv" ? "Follow" : "Track",
      label: `${row.mediaType === "tv" ? "Follow" : "Track"} ${row.name}`,
      title: `${trackingOption(row.mediaType, nextTracking)?.label ?? "Set tracking"}. The library backfill creates the wanted entry.`,
      disabled: handlers.busy,
      onClick: () => handlers.onTrack(row, nextTracking),
    };
  }

  // A pre-migration film or release can still say future; it is shown as All,
  // matching the drawer's rule.
  const tracking = row.mediaType !== "tv" && row.tracking === "future" ? "all" : row.tracking;
  const menuItems: ActionMenuItem[] = TRACKING_BY_MEDIA[row.mediaType].map((entry) => ({
    id: `tracking-${entry.value}`,
    label: tracking === entry.value ? `${entry.label} (current)` : entry.label,
    disabled: handlers.busy || tracking === entry.value,
    onSelect: () => handlers.onTrack(row, entry.value),
  }));
  if (row.metadataState === "review" && primary?.id !== "fix-match") {
    menuItems.push({
      id: "fix-match",
      label: "Fix match",
      disabled: handlers.busy,
      onSelect: () => handlers.onFixMatch(row),
    });
  }

  return {
    primary,
    quick: [{
      id: "favourite",
      icon: row.favourite ? "heart-filled" : "heart",
      label: `Favourite ${row.name}`,
      title: row.favourite ? "Remove from favourites" : "Add to favourites",
      pressed: row.favourite,
      disabled: handlers.busy,
      onClick: () => handlers.onFavourite(row),
    }],
    menu: {
      label: `More actions for ${row.name}`,
      items: menuItems,
    },
  };
}

export function fileLabel(count: number): string {
  return `${count} file${count === 1 ? "" : "s"}`;
}

export function baseName(filePath: string): string {
  const parts = filePath.split(/[\\/]+/).filter((part) => part.length > 0);
  return parts[parts.length - 1] ?? filePath;
}
