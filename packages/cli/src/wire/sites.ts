/** Indexer rows, their capability snapshots and the definitions they load. */

import type { MediaType } from "./common.js";

/** One site row as `GET /api/sites` reports it. */
export interface SiteRow {
  id: string;
  name: string;
  implementation: string;
  implementationLabel: string | null;
  enabled: boolean;
  archived: boolean;
  available: boolean;
  unavailableReason: string | null;
  protocol: string | null;
  privacy: string | null;
  catalogueId: string | null;
  requiresDefinition: boolean;
  suggestedDomains: string[];
  settings: Record<string, unknown>;
  hasSecrets: boolean;
  updatedAt: string;
  /** Present only for `?capabilities=true`; the list does not probe by default. */
  capabilitiesStatus?: IndexerCapabilitiesReport;
}

/** The capability snapshot the process holds, a stateless adapter's declaration, or `none`. */
export interface IndexerCapabilitiesReport {
  status: "fresh" | "stale" | "declared" | "none";
  capabilities: IndexerCapabilitiesView | null;
  /** Epoch ms of the last successful fetch; null for `declared` and `none`. */
  fetchedAt: number | null;
  lastError: string | null;
}

/** The capabilities a caps document declares, projected onto our vocabulary. */
export interface IndexerCapabilitiesView {
  modes: Record<string, boolean>;
  parameters: string[];
  limits: { max: number; default: number };
  categories: number[];
  /** Whether the tracker can page: `offset` means a later page is reachable. */
  pagination?: "offset" | "none";
}

/** One canonical indexer category, derived from the core tree. */
export interface CategoryOptionView {
  id: number;
  name: string;
  label: string;
  parent: number | null;
  mediaType: MediaType | null;
}

export interface SitesResponse {
  sites: SiteRow[];
  count: number;
  /** The canonical category catalogue the Settings picker reads. */
  categories: CategoryOptionView[];
  /** The existing per-row probe; the list never fans out to a tracker. */
  probe: { method: string; path: string; note: string };
  search: { method: string; path: string };
}

/** Why a definition was refused; `field` is dotted and may be empty. */
export interface DefinitionRefusalView {
  field: string;
  code: string;
  message: string;
}

/**
 * One definition as `GET /api/definitions` publishes it: the declared modes and
 * categories, not the whole document, plus the file it was read from.
 */
export interface DefinitionSummaryView {
  id: string;
  name: string;
  protocol: string;
  privacy: string;
  modes: string[];
  /** Canonical category ids the definition answers. */
  categories: number[];
  file: string;
}

/** A stored file that no longer validates, with its refusals. */
export interface BrokenDefinitionView {
  file: string;
  errors: DefinitionRefusalView[];
}

/** `GET /api/definitions`; `broken` is reported, never silently skipped. */
export interface DefinitionsResponse {
  definitions: DefinitionSummaryView[];
  count: number;
  broken: BrokenDefinitionView[];
}

/** One field extraction within a result row. */
export interface DefinitionFieldDocument {
  path: string;
  transform?: string;
  pattern?: string;
  format?: string;
  fallback?: string;
}

/** The columns a definition maps from one row of the site's answer. */
export interface DefinitionFieldsDocument {
  title: DefinitionFieldDocument;
  downloadUrl?: DefinitionFieldDocument;
  infoUrl?: DefinitionFieldDocument;
  guid?: DefinitionFieldDocument;
  size?: DefinitionFieldDocument;
  publishedAt?: DefinitionFieldDocument;
  category?: DefinitionFieldDocument;
  seeders?: DefinitionFieldDocument;
  peers?: DefinitionFieldDocument;
}

/** A canonical category id and the site's own id for it. */
export interface DefinitionCategoryDocument {
  canonical: number;
  site: string;
}

/**
 * A definition document as `GET /api/definitions/:id` returns it, after the
 * server validated it: a property the schema does not name does not survive.
 */
export interface DefinitionDocument {
  version: number;
  id: string;
  name: string;
  protocol: string;
  privacy: string;
  baseUrl: string;
  requestDelayMs?: number;
  capabilities: {
    modes: Record<string, boolean>;
    defaultLimit: number;
    maxLimit: number;
    categories: number[];
  };
  request: {
    path: string;
    headers?: Record<string, string>;
    categorySeparator?: string;
  };
  rows: {
    at: string;
    fields: DefinitionFieldsDocument;
  };
  categories: DefinitionCategoryDocument[];
}

export interface DefinitionResponse {
  definition: DefinitionDocument;
}

/** `POST /api/definitions` answers 201 with the summary of what was stored. */
export interface DefinitionSavedResponse {
  definition: DefinitionSummaryView;
}

/** `DELETE /api/definitions/:id`. */
export interface DefinitionRemovedResponse {
  removed: string;
}

/**
 * `POST /api/definitions/:id/test`. A refusal from the site is a 200 with
 * `ok: false` and the interpreter's kind and reason; only an unreadable
 * definition is a 4xx.
 */
export interface DefinitionTestResponse {
  id: string;
  ok: boolean;
  kind?: string;
  reason?: string;
}
