import type {
  LibraryScanItemView,
  LibraryScanView,
} from "../../lib/types";

export const POLL_MS = 1_000;
/** Files one preview section loads, and one "load more" asks for. */
export const SECTION_PAGE = 100;
/** Title cards one section renders before "show more titles". */
export const TITLES_PAGE = 24;
/** Runs one history page holds; the rest wait behind "Show more". */
export const HISTORY_PAGE = 20;
/** The server's documented list ceiling; a poll never asks beyond it. */
export const MAX_PAGE = 1_000;

export function terminal(state: string): boolean {
  return state === "done" || state === "failed" || state === "cancelled";
}

export const SCAN_STATE_TONE: Record<string, string> = {
  done: "approved",
  running: "deferred",
  cancelled: "neutral",
  failed: "rejected",
};

export function scanStateTone(state: string): string {
  return SCAN_STATE_TONE[state] ?? "neutral";
}

export function scanSummary(scan: LibraryScanView): string {
  return (
    `${scan.counts.byConfidence.confirmed} confirmed · ` +
    `${scan.counts.byConfidence.possible} possible · ` +
    `${scan.counts.byConfidence.unmatched} unmatched`
  );
}

export type SectionKey = "confirmed" | "possible" | "unmatched";

export interface SectionData {
  items: LibraryScanItemView[];
  page: { limit: number; offset: number; returned: number } | null;
  loading: boolean;
}

export const EMPTY_SECTION: SectionData = { items: [], page: null, loading: false };

export function emptySections(): Record<SectionKey, SectionData> {
  return { confirmed: EMPTY_SECTION, possible: EMPTY_SECTION, unmatched: EMPTY_SECTION };
}

/**
 * Which section opens first.
 *
 * A completed scan auto-imports every matched file, so what still needs a
 * person is the unmatched rows. When there are none, the section with the most
 * to show wins, and an empty scan still opens Confirmed so the empty state
 * explains itself.
 */
export function firstSection(scan: LibraryScanView | null): SectionKey {
  const counts = scan?.counts.byConfidence;
  if ((counts?.unmatched ?? 0) > 0) return "unmatched";
  if ((counts?.confirmed ?? 0) > 0) return "confirmed";
  if ((counts?.possible ?? 0) > 0) return "possible";
  return "confirmed";
}

export const MEDIA_LABEL: Record<string, string> = {
  music: "Music",
  movie: "Movie",
  tv: "TV",
};

/** Deterministic tones for the generated placeholder; no artwork is fetched. */
const PLACEHOLDER_TONES = [
  "var(--amber)",
  "var(--green)",
  "var(--blue)",
  "var(--violet)",
  "var(--brand-brass)",
] as const;

export function mediaLabel(mediaType: string): string {
  return MEDIA_LABEL[mediaType] ?? mediaType;
}

export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter((word) => word.length > 0);
  const first = words[0];
  if (first === undefined) return "?";
  if (words.length === 1) return first.slice(0, 2).toUpperCase();
  const last = words[words.length - 1] ?? first;
  return `${first.slice(0, 1)}${last.slice(0, 1)}`.toUpperCase();
}

export function toneForKey(key: string): string {
  let hash = 0;
  for (let index = 0; index < key.length; index += 1) {
    hash = (hash * 31 + key.charCodeAt(index)) >>> 0;
  }
  return PLACEHOLDER_TONES[hash % PLACEHOLDER_TONES.length] ?? PLACEHOLDER_TONES[0];
}

export interface ScanGroup {
  key: string;
  mediaType: string;
  confidence: string;
  name: string;
  items: LibraryScanItemView[];
}

/** One card per subject. An item with no subject is evidence, not a title. */
export function groupScanItems(items: readonly LibraryScanItemView[]): {
  groups: ScanGroup[];
  orphans: LibraryScanItemView[];
} {
  const groups = new Map<string, ScanGroup>();
  const orphans: LibraryScanItemView[] = [];
  for (const item of items) {
    if (item.subject === null) {
      orphans.push(item);
      continue;
    }
    const key = `${item.mediaType}:${item.subject.kind}:${item.subject.id}`;
    const existing = groups.get(key);
    if (existing === undefined) {
      groups.set(key, {
        key,
        mediaType: item.mediaType,
        confidence: item.confidence,
        name: item.subject.name,
        items: [item],
      });
    } else {
      existing.items.push(item);
    }
  }
  return { groups: [...groups.values()], orphans };
}

export function groupBytes(group: ScanGroup): number {
  return group.items.reduce((total, item) => total + item.sizeBytes, 0);
}

export function groupQualities(group: ScanGroup): string[] {
  const labels = new Set<string>();
  for (const item of group.items) {
    const label = item.facts.quality?.label;
    if (label !== null && label !== undefined && label.trim() !== "") labels.add(label);
  }
  return [...labels];
}

export function groupRungs(group: ScanGroup): string {
  const rungs = group.items
    .map((item) => item.rung)
    .filter((rung): rung is number => rung !== null);
  const first = rungs[0];
  if (first === undefined) return "no rung";
  const min = Math.min(...rungs);
  const max = Math.max(...rungs);
  return min === max ? `rung ${min}` : `rungs ${min}–${max}`;
}

export function groupLabel(group: ScanGroup): string {
  const count = group.items.length;
  return `Select ${group.name} (${count} file${count === 1 ? "" : "s"})`;
}
