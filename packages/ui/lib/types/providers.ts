/**
 * Provider registry views. Mirrors `packages/core/src/registry/types.ts` as the
 * server serialises it — one shape for `/sites` and `/clients`, because both
 * render the same manager.
 */
export type ProviderKind = "site" | "download-client";

export type ProviderFieldKind = "url" | "text" | "integer" | "enum" | "text-list";

export interface ProviderFieldSpec {
  field: string;
  /** Human label for a generated form; `field` when absent. */
  label?: string;
  kind: ProviderFieldKind;
  required: boolean;
  values?: readonly string[];
  min?: number;
  max?: number;
  help: string;
}

export interface ProviderSecretSpec {
  field: string;
  /** Human label for a generated form; `field` when absent. */
  label?: string;
  required: boolean;
  requiredWith?: string;
  help: string;
}

/**
 * Media-server implementations. Mirrors
 * `packages/core/src/integrations/types.ts` as the server serialises it.
 * Capability is data, so a page never asks `kind === "jellyfin"`.
 */
export type IntegrationSecretLabel = "api-key" | "plex-token" | "password";

export interface MediaServerCapabilities {
  search: boolean;
  item: boolean;
  recentlyAdded: boolean;
  refresh: boolean;
  libraries: boolean;
  users: boolean;
  favourites: boolean;
  playlists: boolean;
}

export interface MediaServerImplementation {
  id: string;
  label: string;
  available: boolean;
  unavailableReason: string | null;
  secretLabel: IntegrationSecretLabel;
  settings: readonly ProviderFieldSpec[];
  secrets: readonly ProviderSecretSpec[];
  defaults: Readonly<Record<string, string>>;
  capabilities: MediaServerCapabilities;
}

export interface MediaServerImplementationsResponse {
  implementations: MediaServerImplementation[];
}

export interface IntegrationInstanceView {
  id: string;
  providerId?: string;
  kind: string;
  name: string;
  baseUrl: string;
  username?: string;
  category?: string;
  playlistUserId?: string;
  enabled: boolean;
  createdAt: string;
  createdBy: string;
  hasApiKey: boolean;
  source: "stored" | "env";
  secretLabel: IntegrationSecretLabel;
  available: boolean;
  unavailableReason: string | null;
}

export interface IntegrationsResponse {
  instances: IntegrationInstanceView[];
  envFallback: boolean;
}

export interface ProviderImplementation {
  id: string;
  kind: ProviderKind;
  label: string;
  available: boolean;
  unavailableReason: string | null;
  settings: readonly ProviderFieldSpec[];
  secrets: readonly ProviderSecretSpec[];
  /** Values applied when the settings omit a field. */
  defaults?: Readonly<Record<string, unknown>>;
}

export interface ProviderView {
  id: string;
  kind: ProviderKind;
  implementation: string;
  name: string;
  enabled: boolean;
  archived: boolean;
  /** Non-secret settings. A secret never appears here. */
  settings: Record<string, unknown>;
  available: boolean;
  unavailableReason: string | null;
  /** Masked only (`••••f9bc`); the real value is never sent to a client. */
  secrets: Record<string, string>;
  hasSecrets: boolean;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
}

export interface ProviderImplementationsResponse {
  implementations: ProviderImplementation[];
}

export interface ProvidersResponse {
  providers: ProviderView[];
  count: number;
}

export interface ProviderTestResult {
  ok: boolean;
  message?: string;
  code?: string;
  detail?: unknown;
}

/** One media-server account whose favourites a sync may read. */
export interface MediaServerUser {
  id: string;
  name: string;
  isAdministrator?: boolean;
}

export interface IntegrationUsersResponse {
  users: MediaServerUser[];
}
