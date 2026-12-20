/** Metadata provider candidates and the entities they resolve to. */

import type { ProviderUnavailable } from "./common.js";

/** Metadata providers. Mirrors `packages/server/src/metadata.ts`. */
export interface MetadataProvidersResponse {
  providers: string[];
  /** Configured providers that could not be built; absent when all are usable. */
  unavailable?: ProviderUnavailable[];
}

export interface MetadataCandidateView {
  provider: string;
  providerId: string;
  kind: string;
  name: string;
  sortName: string | null;
  disambiguation: string | null;
  score: number | null;
  confidence: number | null;
  artist: string | null;
  date: { value: string; precision: string } | null;
  primaryType: string | null;
  secondaryTypes: readonly string[];
  /** The alias the hit matched through, when it did not match on its own name. */
  matchedAlias: string | null;
}

export interface MetadataSearchResponse {
  provider: string;
  kind: string;
  title?: string;
  artist?: string;
  candidates: MetadataCandidateView[];
}

export interface MetadataEntityView {
  provider: string;
  id: string;
  kind: string;
  name: string;
  sortName: string | null;
  disambiguation: string | null;
  providerIds: Record<string, string>;
  fetchedAt: string;
  score: number | null;
  confidence: number | null;
  raw?: unknown;
  [key: string]: unknown;
}

export interface MetadataAliasView {
  name: string;
  sortName: string | null;
  locale: string | null;
  type: string | null;
  primary: boolean;
  begin: string | null;
  end: string | null;
}

export interface MetadataAliasesResponse {
  provider: string;
  kind: string;
  id: string;
  aliases: MetadataAliasView[];
}
