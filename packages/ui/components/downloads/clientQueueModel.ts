export const CLIENT_STATE = {
  queued: "queued",
  downloading: "downloading",
  paused: "paused",
  finished: "finished",
  failed: "failed",
} as const;

export type ClientState = (typeof CLIENT_STATE)[keyof typeof CLIENT_STATE];

export const CLIENT_STATES: readonly ClientState[] = [
  CLIENT_STATE.queued,
  CLIENT_STATE.downloading,
  CLIENT_STATE.paused,
  CLIENT_STATE.finished,
  CLIENT_STATE.failed,
];

export const CLIENT_STATE_TONES: Readonly<Record<ClientState, string>> = {
  [CLIENT_STATE.queued]: "planned",
  [CLIENT_STATE.downloading]: "valid",
  [CLIENT_STATE.paused]: "deferred",
  [CLIENT_STATE.finished]: "ready",
  [CLIENT_STATE.failed]: "rejected",
};

const CLIENT_STATE_LABELS: Readonly<Record<ClientState, string>> = {
  [CLIENT_STATE.queued]: "Queued",
  [CLIENT_STATE.downloading]: "Downloading",
  [CLIENT_STATE.paused]: "Paused",
  [CLIENT_STATE.finished]: "Finished / seeding",
  [CLIENT_STATE.failed]: "Failed",
};

export function clientStateLabel(state: ClientState): string {
  return CLIENT_STATE_LABELS[state];
}

export interface ClientQueueItem {
  id: string;
  name: string;
  state: ClientState;
  progress: number;
  sizeBytes: number | null;
  seeds: number | null;
  peers: number | null;
  category?: string | null;
  tags?: string[];
}

export interface ClientQueuePayload {
  total: number;
  matched?: number;
  byState: Record<string, number>;
  items: ClientQueueItem[];
}

export interface ClientItemWithSource extends ClientQueueItem {
  clientTargetId: string;
  clientName: string;
}

export function percent(progress: number): number {
  return Math.round(Math.min(1, Math.max(0, progress)) * 100);
}

export interface ClientFacet {
  name: string;
  count: number;
}

function facetCounts(groups: readonly (readonly string[])[]): ClientFacet[] {
  const counts = new Map<string, number>();
  for (const values of groups) {
    for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((left, right) => left.name.localeCompare(right.name));
}

/** Category and tag filter options with counts, like the client's own sidebar. */
export function clientFacets(items: readonly ClientQueueItem[]): {
  categories: ClientFacet[];
  tags: ClientFacet[];
} {
  const categories = items.map((item) => {
    const category = item.category ?? "";
    return category === "" ? [] : [category];
  });
  const tags = items.map((item) => [...new Set((item.tags ?? []).filter((tag) => tag !== ""))]);
  return { categories: facetCounts(categories), tags: facetCounts(tags) };
}

/** Category and tag filters narrow the client response the route already returned. */
export function filterClientItems(
  items: readonly ClientQueueItem[],
  category: string | null,
  tag: string | null,
): ClientQueueItem[] {
  if (category === null && tag === null) return [...items];
  return items.filter((item) =>
    (category === null || (item.category ?? "") === category) &&
    (tag === null || (item.tags ?? []).includes(tag)));
}

export { normaliseSearch, searchTokens, matchesTokens } from "../../lib/text";

/** A qBittorrent info hash and a grab's client item id are the same id shape. */
export function sameTorrentId(left: string | null | undefined, right: string | null | undefined): boolean {
  if (left == null || right == null) return false;
  const normalise = (value: string): string => value.trim().toLowerCase();
  return normalise(left) === normalise(right);
}
