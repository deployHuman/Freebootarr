import { MEDIA_LABELS } from "../../lib/media-quality";
import type { WantedAcquireStatus } from "../../lib/types";
import type { WantedStatusPhase } from "../../lib/types";
import { formatRelative } from "../ui";
import { coverImage, type MediaTile } from "../media-collection/MediaCollection";
import {
  WANTED_QUALITY_BEST,
  WANTED_REASON,
  isWantedReason,
  type WantedBulkRefusal,
  type WantedDomain,
  type WantedItem,
  type WantedReason,
  type WantedState,
} from "./wanted-types";

export const STATUS_TONE: Record<WantedStatusPhase, string> = {
  "not-searched": "neutral",
  "not-released": "planned",
  "no-results": "deferred",
  "no-qualifying": "deferred",
  "search-error": "rejected",
  "grab-sent": "partial",
  queued: "partial",
  downloading: "partial",
  stalled: "deferred",
  "download-paused": "deferred",
  "download-failed": "rejected",
  "outside-match": "deferred",
  "import-pending": "partial",
  "import-blocked": "rejected",
  imported: "published",
  paused: "planned",
};

export const STATUS_LABEL: Record<WantedStatusPhase, string> = {
  "not-searched": "Not searched yet",
  "not-released": "Not released yet",
  "no-results": "No results",
  "no-qualifying": "No qualifying release",
  "search-error": "Search failed",
  "grab-sent": "Grab sent",
  queued: "Queued",
  downloading: "Downloading",
  stalled: "Stalled",
  "download-paused": "Download paused",
  "download-failed": "Download failed",
  "outside-match": "Outside match",
  "import-pending": "Waiting to import",
  "import-blocked": "Import blocked",
  imported: "Imported",
  paused: "Paused",
};

/** The combined status sentence for a tile with one or more wanted entries. */
export function tileStatusSummary(items: readonly WantedItem[]): string | null {
  const statuses = items.map((item) => item.status).filter((status) => status != null && status !== undefined);
  if (statuses.length === 0) return null;
  if (statuses.length === 1) return statuses[0]?.summary ?? null;
  const counts = new Map<WantedStatusPhase, number>();
  for (const status of statuses) counts.set(status.phase, (counts.get(status.phase) ?? 0) + 1);
  return `${items.length} wanted entries: ${[...counts.entries()]
    .map(([phase, count]) => `${count} ${STATUS_LABEL[phase].toLowerCase()}`)
    .join(", ")}`;
}

export const STATE_TONE: Record<WantedState, string> = {
  wanted: "neutral",
  found: "ready",
  grabbed: "partial",
  imported: "published",
  ignored: "planned",
};

export const WANTED_STATE_LABEL: Record<WantedState, string> = {
  wanted: "Wanted",
  found: "Found",
  grabbed: "Grabbed",
  imported: "Imported",
  ignored: "Paused",
};

/** Phases where the item really is still waiting for a matching release. */
const SEARCHING_STATUS_PHASES: ReadonlySet<WantedStatusPhase> = new Set([
  "not-searched",
  "no-results",
  "no-qualifying",
  "search-error",
  "paused",
]);

/**
 * The header line for one wanted entry. While the item is only being searched
 * the state's plain meaning is true; once a download or import is in play the
 * status block says what happened, so repeating "waiting for a matching
 * release" there would contradict it.
 */
export function wantedEntrySummary(
  state: WantedState,
  status: WantedAcquireStatus | null | undefined,
  reason: string | null,
): string {
  const statusActive =
    status !== null && status !== undefined && !SEARCHING_STATUS_PHASES.has(status.phase);
  return [statusActive ? null : WANTED_STATE_HELP[state], reason]
    .filter((part): part is string => part !== null && part !== undefined && part !== "")
    .join(" ");
}

export const WANTED_STATE_HELP: Record<WantedState, string> = {
  wanted: "Waiting for a matching release.",
  found: "A matching release is chosen; send it when ready.",
  grabbed: "Sent to the download client.",
  imported: "A placed file is in your library.",
  ignored: "Paused — not being searched or downloaded.",
};

const WANTED_REASON_TEXT = {
  [WANTED_REASON.discover]: "Added from Discover.",
  [WANTED_REASON.backfill]: "Added by the library backfill.",
  [WANTED_REASON["forward-tracking"]]:
    "Added automatically by series tracking: a season after the latest season in your library.",
  [WANTED_REASON["missing-season"]]:
    "Added automatically by series tracking: a season missing from your library.",
  [WANTED_REASON["missing-episode"]]:
    "Added automatically by series tracking: an aired episode missing from a season you already have.",
  [WANTED_REASON["imported-by-grab"]]: "Imported from a completed download.",
  [WANTED_REASON["grabbed-by"]]: "Grabbed by the acquisition job.",
  [WANTED_REASON["grab-failed"]]: "The last download did not finish; back in the queue.",
  [WANTED_REASON["grab-vanished"]]: "The last download did not finish; back in the queue.",
  [WANTED_REASON.manual]: "Added manually.",
} as const satisfies Readonly<Record<WantedReason, string>>;

/** Turn a stored reason code into a sentence a person can act on. */
export function wantedReasonText(
  item: Pick<WantedItem, "reason" | "reasonCode">,
): string | null {
  const code = item.reasonCode;
  if (isWantedReason(code)) return WANTED_REASON_TEXT[code];
  const reason = item.reason?.trim() ?? "";
  if (reason === "") return null;
  return reason;
}

export interface WantedTile extends MediaTile {
  items: WantedItem[];
}

export function wantedTiles(rows: readonly WantedItem[], showContext: boolean, sort: string): WantedTile[] {
  const grouped = new Map<string, WantedTile>();
  for (const item of rows) {
    const id = item.mediaType === "tv" ? (item.catalogKey ?? item.id) : item.id;
    const existing = grouped.get(id);
    if (existing !== undefined) {
      existing.items.push(item);
      continue;
    }
    const image = item.hasPoster === true && item.catalogKey !== undefined
      ? `/api/artwork/${encodeURIComponent(item.catalogKey)}/poster`
      : item.mediaType === "music" ? coverImage(item.subjectId) : null;
    grouped.set(id, {
      id,
      image,
      media: item.mediaType,
      title: item.title ?? item.subjectName,
      items: [item],
    });
  }
  const tiles = [...grouped.values()].map((tile) => {
    const first = tile.items[0];
    if (first === undefined) return tile;
    const state = tile.items.every((item) => item.state === first.state) ? first.state : null;
    const statusSummary = tileStatusSummary(tile.items);
    return {
      ...tile,
      description: [
        showContext ? MEDIA_LABELS[first.mediaType] : null,
        statusSummary,
        tile.items.some((item) => item.quality === WANTED_QUALITY_BEST) ? "best quality" : null,
        tile.items.length > 1
          ? `${tile.items.length} wanted entries`
          : statusSummary === null ? formatRelative(first.updatedAt) : null,
      ].filter(Boolean).join(" · "),
      badge: state === null
        ? { label: "Mixed status", tone: "neutral" }
        : { label: state === "ignored" ? "Paused" : state, tone: STATE_TONE[state] },
    };
  });
  const updated = (tile: WantedTile) => tile.items.reduce(
    (latest, item) => item.updatedAt > latest ? item.updatedAt : latest, "",
  );
  return tiles.sort((a, b) => sort === "title"
    ? a.title.localeCompare(b.title)
    : updated(b).localeCompare(updated(a)));
}

export function capSummary(limits: NonNullable<WantedDomain["limits"]>): string {
  const side = (label: string, entry: { limit: number; used: number }) =>
    entry.limit > 0 ? `${label} ${entry.used}/${entry.limit}` : `${label} unlimited`;
  return `${side("today", limits.daily)} · ${side("active", limits.total)}`;
}

export function emptyExplanation(domain: WantedDomain): string {
  if (!domain.hasSources) {
    if (domain.mediaType === "music") {
      return "Nothing feeds this list yet. A source is what looks for releases; without one, a run has nothing to check.";
    }
    if (domain.mediaType === "movie") {
      return "No discovery source is connected for films yet. Add films from Discover; nothing checks for releases automatically.";
    }
    return "No discovery source is connected for shows yet. Add new seasons from Discover; nothing checks for releases automatically.";
  }
  return "Nothing here yet. Run discovery below, or add an item manually.";
}

export function bulkRefusalSummary(refusals: readonly WantedBulkRefusal[]): string {
  const shown = refusals.slice(0, 3).map((entry) => entry.message);
  const extra = refusals.length - shown.length;
  return `${shown.join("; ")}${extra > 0 ? `; and ${extra} more` : ""}`;
}
