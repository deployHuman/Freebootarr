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

export function normaliseSearch(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

export function searchTokens(query: string): string[] {
  return normaliseSearch(query).split(" ").filter((token) => token.length > 0);
}

export function matchesTokens(haystack: string, tokens: readonly string[]): boolean {
  if (tokens.length === 0) return true;
  const text = normaliseSearch(haystack);
  return tokens.every((token) => text.includes(token));
}

/** A qBittorrent info hash and a grab's client item id are the same id shape. */
export function sameTorrentId(left: string | null | undefined, right: string | null | undefined): boolean {
  if (left == null || right == null) return false;
  const normalise = (value: string): string => value.trim().toLowerCase();
  return normalise(left) === normalise(right);
}
