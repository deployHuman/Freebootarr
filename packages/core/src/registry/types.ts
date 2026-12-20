/**
 * The provider registry's vocabulary.
 *
 * A provider is one configured instance: a download client a grab can be sent
 * to, or an indexer a search can be run against. The implementation id names
 * the adapter (`qbittorrent`, `torznab`) or, for an indexer, a catalogue entry
 * whose site speaks the standard API. The registry does not contain adapters;
 * it contains the rows an adapter is built from.
 *
 * Two rules are enforced by the shapes here rather than by a caller's memory:
 *
 * - **A read path cannot carry a secret.** `ProviderView.secrets` is masks
 *   only, produced at write time and stored beside the ciphertext. Neither
 *   `list` nor `get` decrypts anything, so a missing key file makes instantiation
 *   fail loudly instead of making every listing fail.
 * - **A refusal names the field.** `ProviderFieldError.field` is a dotted path
 *   (`settings.baseUrl`, `secrets.password`), so a form can highlight the input
 *   instead of showing a sentence.
 *
 * Availability is data, not a boolean buried in an adapter switch. The indexer
 * catalogue says which sites need a definition corpus we do not ship; those
 * implementations are registered as unavailable and instantiation throws a
 * typed `ProviderUnavailableError` naming the reason. A row whose implementation
 * was removed in a later build behaves the same way.
 */

import { CLIENT_STATES, type ClientState } from "../clients/types.js";
import { FIELD_KINDS, type FieldKind, type FieldSpec, type SecretSpec } from "../fields.js";
import { type DownloadProtocol } from "../domain.js";
import type { IndexerPrivacy } from "../indexers/types.js";

export const PROVIDER_KINDS = ["download-client", "site"] as const;

/** The longest provider id the store accepts; an id is a URL path segment. */
export const PROVIDER_ID_MAX_LENGTH = 64;
export type ProviderKind = (typeof PROVIDER_KINDS)[number];

export function isProviderKind(value: unknown): value is ProviderKind {
  return typeof value === "string" && (PROVIDER_KINDS as readonly string[]).includes(value);
}

/**
 * Why an implementation cannot be built. `definition-required` is the
 * catalogue's own word: the site needs a site-specific definition, and a name
 * and a domain are not one. `unknown-implementation` is a row from a build
 * that knew an adapter this one does not.
 */
export const PROVIDER_UNAVAILABLE_REASONS = [
  "definition-required",
  "not-implemented",
  "unknown-implementation",
] as const;
export type ProviderUnavailableReason = (typeof PROVIDER_UNAVAILABLE_REASONS)[number];

export type ProviderErrorCode =
  | "validation"
  | "duplicate"
  | "not-found"
  | "archived"
  | "secret-unreadable"
  | "unavailable-implementation"
  | "invalid-config"
  | "storage";

export interface ProviderFieldError {
  /** Dotted path, e.g. `settings.baseUrl` or `secrets.password`. */
  readonly field: string;
  readonly message: string;
}

/** The base refusal. `code` is the stable machine-readable part. */
export class ProviderRegistryError extends Error {
  readonly code: ProviderErrorCode;
  readonly details: Readonly<Record<string, unknown>>;

  constructor(code: ProviderErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = "ProviderRegistryError";
    this.code = code;
    this.details = Object.freeze({ ...details });
  }

  static is(error: unknown): error is ProviderRegistryError {
    return error instanceof ProviderRegistryError;
  }
}

export class ProviderValidationError extends ProviderRegistryError {
  readonly errors: readonly ProviderFieldError[];

  constructor(message: string, errors: readonly ProviderFieldError[]) {
    super("validation", message, { errors: errors.map((error) => ({ ...error })) });
    this.name = "ProviderValidationError";
    this.errors = errors.map((error) => ({ ...error }));
  }
}

/** A duplicate id is a refusal, never an overwrite: an id is a stable slug. */
export class ProviderDuplicateError extends ProviderRegistryError {
  readonly providerId: string;

  constructor(providerId: string) {
    super("duplicate", `provider ${providerId} already exists`, { field: "id", providerId });
    this.name = "ProviderDuplicateError";
    this.providerId = providerId;
  }
}

export class ProviderNotFoundError extends ProviderRegistryError {
  readonly providerId: string;

  constructor(providerId: string) {
    super("not-found", `provider ${providerId} does not exist`, { providerId });
    this.name = "ProviderNotFoundError";
    this.providerId = providerId;
  }
}

/** An archived row is the tombstone a delete writes; it cannot come back. */
export class ProviderArchivedError extends ProviderRegistryError {
  readonly providerId: string;

  constructor(providerId: string) {
    super("archived", `provider ${providerId} is archived`, { providerId });
    this.name = "ProviderArchivedError";
    this.providerId = providerId;
  }
}

/**
 * The secret could not be decrypted: the key is missing, changed, or the
 * ciphertext was moved to another row. Never silently returns an empty secret —
 * an empty API key authenticates nothing and hides the real problem.
 */
export class ProviderSecretError extends ProviderRegistryError {
  readonly providerId: string;

  constructor(providerId: string, message: string) {
    super("secret-unreadable", message, { providerId });
    this.name = "ProviderSecretError";
    this.providerId = providerId;
  }
}

/** The implementation is known but cannot be built in this build. */
export class ProviderUnavailableError extends ProviderRegistryError {
  readonly implementationId: string;
  readonly reason: ProviderUnavailableReason;

  constructor(implementationId: string, reason: ProviderUnavailableReason) {
    const detail =
      reason === "definition-required"
        ? "needs a site definition that Freebootarr does not ship"
        : reason === "unknown-implementation"
          ? "is not known to this build"
          : "has no adapter in this build";
    super(
      "unavailable-implementation",
      `indexer implementation ${implementationId} ${detail}`,
      { implementationId, reason },
    );
    this.name = "ProviderUnavailableError";
    this.implementationId = implementationId;
    this.reason = reason;
  }
}

// ------------------------------------------------------------------ settings

/**
 * A non-secret setting. Declared once per implementation, used by validation
 * and by the implementations route a form builds itself from.
 *
 * The shapes live in `fields.ts` because the media-server registry publishes
 * the same declaration. The `Provider*` names stay as aliases so no caller has
 * to change while two registries share one vocabulary.
 */
export const PROVIDER_FIELD_KINDS = FIELD_KINDS;
export type ProviderFieldKind = FieldKind;
export type ProviderFieldSpec = FieldSpec;
export type ProviderSecretSpec = SecretSpec;

/**
 * The core adapter an implementation id names. It is a closed list, not a
 * string: a new adapter reaches the registry by adding itself here, declaring
 * a built-in with the same id, and gaining a case in `instantiate.ts`.
 */
export type ProviderAdapterId =
  | "qbittorrent"
  | "sabnzbd"
  | "transmission"
  | "deluge"
  | "rtorrent"
  | "aria2"
  | "torznab"
  | "definition"
  | "knaben";

/**
 * One implementation known to this build.
 *
 * `adapter` is the translation layer that actually builds a live object, and
 * it is null exactly when the implementation is unavailable. That keeps
 * "available" and "can be instantiated" from drifting apart.
 */
export interface ProviderImplementation {
  readonly id: string;
  readonly kind: ProviderKind;
  readonly label: string;
  readonly available: boolean;
  readonly unavailableReason: ProviderUnavailableReason | null;
  readonly adapter: ProviderAdapterId | null;
  readonly settings: readonly ProviderFieldSpec[];
  readonly secrets: readonly ProviderSecretSpec[];
  /** Values applied when the settings omit a field. */
  readonly defaults: Readonly<Record<string, unknown>>;
  /** The protocol the adapter speaks, when the implementation fixes it. */
  readonly protocol: DownloadProtocol | null;
  /** Catalogue privacy, when this implementation came from a catalogue entry. */
  readonly privacy: IndexerPrivacy | null;
  /** The catalogue entry this implementation was derived from, if any. */
  readonly catalogueId: string | null;
  readonly suggestedDomains: readonly string[];
  /** True when the implementation needs a definition corpus we do not ship. */
  readonly requiresDefinition: boolean;
}

// --------------------------------------------------------------------- rows

export interface ProviderInput {
  readonly id: string;
  readonly kind: ProviderKind;
  readonly implementation: string;
  readonly name: string;
  readonly enabled?: boolean;
  readonly settings?: Record<string, unknown>;
  readonly secrets?: Record<string, unknown>;
}

/**
 * `settings` replaces the whole object on update: a merge is how a form that
 * omitted a field silently drops it. `secrets` merges by field instead, so a
 * rename does not wipe a password; `null` clears one.
 */
export interface ProviderUpdateInput {
  readonly name?: string;
  readonly enabled?: boolean;
  readonly settings?: Record<string, unknown>;
  readonly secrets?: Record<string, string | null | undefined>;
}

export interface ProviderFilter {
  readonly kind?: ProviderKind | undefined;
  readonly includeArchived?: boolean | undefined;
}

/** What any API may serialise. Never a plaintext secret. */
export interface ProviderView {
  readonly id: string;
  readonly kind: ProviderKind;
  readonly implementation: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly archived: boolean;
  readonly settings: Readonly<Record<string, unknown>>;
  readonly available: boolean;
  readonly unavailableReason: ProviderUnavailableReason | null;
  /** Masked values by secret field; a field with no stored secret is absent. */
  readonly secrets: Readonly<Record<string, string>>;
  readonly hasSecrets: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
}

/**
 * The row plus its decrypted secrets. Only `instantiateProvider` and
 * `testProviderConnection` are allowed to ask for this shape; it is not a
 * serialisable view and has no JSON form.
 */
export interface ProviderWithSecrets {
  readonly record: ProviderView;
  readonly secrets: Readonly<Record<string, string>>;
}

// -------------------------------------------------------------------- masks

export const SECRET_MASK = "••••";

/**
 * Four of sixteen characters still leaves twelve unknown, so the suffix is
 * only shown for a secret long enough to make it useless. A short secret gets
 * the bullets alone, which is also what a test asserts: no length, no alphabet
 * and no last character leak.
 */
export const MASK_REVEAL_MIN_LENGTH = 16;

export function maskSecret(value: string): string {
  if (typeof value !== "string" || value.length === 0) return SECRET_MASK;
  return value.length >= MASK_REVEAL_MIN_LENGTH
    ? `${SECRET_MASK}${value.slice(-4)}`
    : SECRET_MASK;
}

/**
 * Message scrubbing for a connection failure. The shared HTTP client already
 * keeps query strings out of its errors, but a constructor `TypeError` echoes
 * the URL it refused and a third-party adapter may not be as careful.
 */
export function redactProviderError(text: string, secrets: readonly string[]): string {
  let out = String(text);
  // Longest first, so a secret that contains another secret is removed whole.
  // A one-character secret is left to the query-string rule: replacing every
  // occurrence of a single letter would destroy the message without hiding
  // anything that is not already a configuration mistake.
  for (const secret of [...secrets].sort((left, right) => right.length - left.length)) {
    if (secret.length >= 2) out = out.split(secret).join("[redacted]");
  }
  out = out.replace(
    /([?&](?:apikey|api_key|key|passkey|token|password|pass)=)[^&\s#]*/gi,
    "$1[redacted]",
  );
  out = out.replace(/\b(https?:\/\/[^\s?#]+)\?[^\s#]*/gi, "$1?[redacted]");
  return out;
}

// ---------------------------------------------------------- test connection

export const PROVIDER_TEST_CODES = [
  "not-found",
  "unavailable-implementation",
  "invalid-config",
  "secret-unreadable",
  "auth",
  "unreachable",
  "rate-limited",
  "invalid-response",
  "unsupported",
  "rejected",
  "internal",
] as const;
export type ProviderTestCode = (typeof PROVIDER_TEST_CODES)[number];

export interface IndexerTestSuccess {
  readonly ok: true;
  readonly providerId: string;
  readonly kind: "indexer";
  readonly protocol: DownloadProtocol;
  readonly privacy: IndexerPrivacy;
  /** What the caps document declares, projected onto the canonical vocabulary. */
  readonly capabilities: {
    readonly modes: Readonly<Record<string, boolean>>;
    readonly parameters: readonly string[];
    readonly limits: { readonly max: number; readonly default: number };
    readonly categories: readonly number[];
  };
  readonly elapsedMs: number;
}

export interface DownloadClientTestSuccess {
  readonly ok: true;
  readonly providerId: string;
  readonly kind: "download-client";
  readonly protocol: DownloadProtocol;
  /**
   * The adapter's answer for a hash it does not hold. `absent` is the port's
   * documented result; a client that invents an item here would make every
   * vanish check meaningless.
   */
  readonly probe: {
    readonly hash: string;
    readonly lookup: "absent";
  };
  /** The five canonical states every adapter promises to report. */
  readonly states: readonly ClientState[];
  readonly elapsedMs: number;
}

export interface ProviderTestFailure {
  readonly ok: false;
  readonly providerId: string;
  /** Null only when the provider itself could not be found. */
  readonly kind: ProviderKind | null;
  readonly code: ProviderTestCode;
  /** Already scrubbed of every secret and of every URL query string. */
  readonly message: string;
  readonly retryAfterMs: number | null;
  readonly elapsedMs: number;
}

export type ProviderTestResult =
  | IndexerTestSuccess
  | DownloadClientTestSuccess
  | ProviderTestFailure;

export const CONNECTION_PROBE_HASH = "0".repeat(40);
export const CANONICAL_CLIENT_STATES: readonly ClientState[] = CLIENT_STATES;
