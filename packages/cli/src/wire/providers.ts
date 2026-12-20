/** The provider registry: rows, implementations and the answer a test gives. */

/** Provider registry. Mirrors `packages/server/src/providers.ts` and the core registry view. */
export type ProviderKind = "download-client" | "indexer";

export type ProviderFieldKind = "url" | "text" | "integer" | "enum" | "text-list";

export interface ProviderFieldSpec {
  field: string;
  /** Human label for a generated form; `field` when absent. */
  label?: string;
  kind: ProviderFieldKind;
  required: boolean;
  values?: string[];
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

/** A row as any API may serialise: `secrets` holds masks, never plaintext. */
export interface ProviderView {
  id: string;
  kind: ProviderKind;
  implementation: string;
  name: string;
  enabled: boolean;
  archived: boolean;
  settings: Record<string, unknown>;
  available: boolean;
  unavailableReason: string | null;
  secrets: Record<string, string>;
  hasSecrets: boolean;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
}

export interface ProvidersResponse {
  providers: ProviderView[];
  count: number;
}

export interface ProviderResponse {
  provider: ProviderView;
}

export interface ProviderArchiveResponse {
  archived: boolean;
  provider: ProviderView;
}

export interface ProviderImplementationView {
  id: string;
  kind: ProviderKind;
  label: string;
  available: boolean;
  unavailableReason: string | null;
  adapter: string | null;
  settings: ProviderFieldSpec[];
  secrets: ProviderSecretSpec[];
  defaults: Record<string, unknown>;
  protocol: string | null;
  privacy: string | null;
  catalogueId: string | null;
  suggestedDomains: string[];
  requiresDefinition: boolean;
}

export interface ProviderImplementationsResponse {
  implementations: ProviderImplementationView[];
}

/**
 * The test answer is a union on the server: a success names the protocol and
 * either the indexer's caps or the client's probe, a failure names a code.
 * The CLI reads the common fields and renders the optional ones as absent.
 */
export interface ProviderTestResultView {
  ok: boolean;
  providerId: string;
  kind: ProviderKind | null;
  code?: string;
  message?: string;
  retryAfterMs?: number | null;
  protocol?: string;
  privacy?: string;
  capabilities?: unknown;
  probe?: { hash: string; lookup: string };
  states?: string[];
  elapsedMs: number;
}

export interface ProviderTestResponse {
  result: ProviderTestResultView;
}
