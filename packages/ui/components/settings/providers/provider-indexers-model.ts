import type {
  IndexerCapabilitiesReport,
  ProviderImplementation,
  ProviderView,
} from "../../../lib/types";

export const SEARCH_MODE_OPTIONS = [
  { value: "text", label: "Any (text)" },
  { value: "movie", label: "Movie" },
  { value: "tv", label: "TV" },
  { value: "music", label: "Music" },
] as const;
export type SearchMode = (typeof SEARCH_MODE_OPTIONS)[number]["value"];

/** The candidate table starts with this many rows; the rest stay one click away. */
export const CANDIDATE_PREVIEW = 10;

export function declaredModes(modes: Record<string, boolean> | undefined): string[] {
  if (modes === undefined) return [];
  return Object.entries(modes)
    .filter(([, available]) => available)
    .map(([mode]) => mode);
}

/**
 * A broken file is reported by path; its base name is the id it meant to have,
 * and the remove route deletes by id without reading the document.
 */
export function idFromFile(file: string): string {
  const name = file.split("/").pop() ?? file;
  return name.endsWith(".json") ? name.slice(0, -".json".length) : name;
}

/**
 * The declared half of a provider's implementation descriptor.
 *
 * `GET /api/providers/implementations` answers with the whole registry
 * descriptor, protocol and privacy included. The shared `ProviderImplementation`
 * type predates the search-site fields and does not name them, so this page reads
 * them as optional rather than widening that type for every other screen.
 */
export interface IndexerDescriptor extends ProviderImplementation {
  protocol?: string | null;
  privacy?: string | null;
  catalogueId?: string | null;
  suggestedDomains?: readonly string[];
  requiresDefinition?: boolean;
}

/** One configured site joined to its descriptor. */
export interface IndexerEntry {
  provider: ProviderView;
  descriptor: IndexerDescriptor | undefined;
}

export function snapshotBadge(snapshot: IndexerCapabilitiesReport): { tone: string; label: string } {
  switch (snapshot.status) {
    case "fresh":
      return { tone: "ready", label: "fresh capabilities" };
    case "stale":
      return { tone: "deferred", label: "stale capabilities" };
    case "declared":
      return { tone: "neutral", label: "declared capabilities" };
    case "none":
      return { tone: "neutral", label: "no capabilities known" };
  }
}
