/**
 * Integration instances, stored in the SQLite `integrations` table.
 *
 * The legacy `<state>/integrations/integrations.json` document is imported once
 * on first use and removed, so an upgrade keeps every stored instance while a
 * fresh install never creates the plaintext file. Secrets are sealed through
 * the shared `SecretStore` (`integration` scope) and never leave through
 * `list` or `get`: those return views with `hasApiKey`, and `apiKeyFor` is the
 * single door for the code that must build a client.
 *
 * Ids are UUIDs, never positions. A stored reference — a grab attempt, a
 * wanted row — must not silently re-bind because an earlier instance was
 * deleted. The one exception is the environment fallback, whose fixed id
 * names where it came from.
 *
 * The slot is named `apiKey` for every kind, but what it means is not the same:
 * Jellyfin and Emby want an API key, Plex a token, qBittorrent the password
 * that goes with a username. The view therefore carries `secretLabel`, so a
 * form can label the field honestly instead of asking for an API key a Plex
 * token is not. Username and category are ordinary metadata and are safe to
 * return.
 */

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { stateDir } from "../db.js";
import { readJsonStoreFile } from "../fs/json-file.js";
import {
  inIntegrationTransaction,
  selectIntegration,
  selectIntegrations,
  type IntegrationRow,
} from "../persist/integrations.js";
import { SecretStore, type SecretKeyringOptions } from "../secrets/index.js";
import { IntegrationError } from "./errors.js";
import {
  availableMediaServerIds,
  listMediaServerImplementations,
  mediaServerImplementation,
} from "./implementations.js";
import type {
  IntegrationSecretLabel,
  MediaServerImplementationId,
  MediaServerUnavailableReason,
} from "./types.js";
import { normaliseBaseUrl } from "./url.js";
import { isRecord } from "../json.js";
import type { BackupChangeSet, BackupFieldError } from "../backup/types.js";
import { messageOf } from "../errors.js";

export type IntegrationKind = MediaServerImplementationId | "qbittorrent";

/**
 * Every kind this build can read from the file, including an implementation
 * that is known but unavailable. A write still refuses the unavailable ones;
 * parsing them is what lets an older row be listed with its reason instead of
 * making the whole config unreadable.
 */
export const INTEGRATION_KINDS: readonly IntegrationKind[] = Object.freeze([
  ...listMediaServerImplementations().map((implementation) => implementation.id),
  "qbittorrent",
]);

export function isIntegrationKind(value: unknown): value is IntegrationKind {
  return typeof value === "string" && (INTEGRATION_KINDS as readonly string[]).includes(value);
}

/** What the single secret slot holds for this kind. */
export function secretLabelFor(kind: IntegrationKind): IntegrationSecretLabel {
  if (kind === "qbittorrent") return "password";
  return mediaServerImplementation(kind)?.secretLabel ?? "api-key";
}

/** Every kind a write may store: available adapters and the legacy qBittorrent row. */
export function storableIntegrationKinds(): readonly IntegrationKind[] {
  return [...availableMediaServerIds(), "qbittorrent"];
}

export type IntegrationSource = "stored" | "env";

export interface IntegrationInstance {
  readonly id: string;
  readonly kind: IntegrationKind;
  readonly name: string;
  readonly baseUrl: string;
  /** Non-secret sign-in name; qBittorrent needs one, Jellyfin does not. */
  readonly username?: string;
  /** Non-secret default category a qBittorrent client would add into. */
  readonly category?: string;
  /**
   * Non-secret media-server account that owns Freebootarr-managed playlists,
   * by id or name. Absent means the server's administrator.
   */
  readonly playlistUserId?: string;
  readonly apiKey: string;
  readonly enabled: boolean;
  readonly createdAt: string;
  readonly createdBy: string;
}

/** What an API may serialise: never the key, only whether one exists. */
export type IntegrationInstanceView = Omit<IntegrationInstance, "apiKey"> & {
  readonly hasApiKey: boolean;
  readonly source: IntegrationSource;
  readonly secretLabel: IntegrationSecretLabel;
  /** False for a known implementation this build cannot build. */
  readonly available: boolean;
  readonly unavailableReason: MediaServerUnavailableReason | null;
};

export interface IntegrationAddInput {
  readonly kind: IntegrationKind;
  readonly name: string;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly username?: string;
  readonly category?: string;
  readonly playlistUserId?: string;
  readonly enabled?: boolean;
  readonly createdAt?: string;
  readonly createdBy?: string;
}

export interface IntegrationUpdate {
  readonly name?: string;
  readonly baseUrl?: string;
  /** Omitted keeps the stored key; a new value replaces it. */
  readonly apiKey?: string;
  /** Omitted keeps the stored value; an empty string clears it. */
  readonly username?: string;
  /** Omitted keeps the stored value; an empty string clears it. */
  readonly category?: string;
  /** Omitted keeps the stored value; an empty string clears it. */
  readonly playlistUserId?: string;
  readonly enabled?: boolean;
}

export interface IntegrationConfigStoreOptions extends SecretKeyringOptions {
  clock?: () => string;
  /** Injectable so a test does not depend on the ambient environment. */
  env?: Readonly<Record<string, string | undefined>>;
  /** Injected box; overrides `env`, `keyFile` and `key`. */
  secretStore?: SecretStore;
  /**
   * The legacy JSON document to import once. Defaults to
   * `<stateDir>/integrations/integrations.json`; `null` skips the import.
   */
  legacyFile?: string | null;
}

const FILE_VERSION = 1;
const ENV_INSTANCE_ID = "jellyfin:env";
const ENV_URL = "JELLYFIN_URL";
const ENV_API_KEY = "JELLYFIN_API_KEY";

function requireText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new IntegrationError("invalid", `${field} must be a non-empty string`);
  }
  return value.trim();
}

/** A stored or parsed optional field; blank and absent both mean "not set". */
function parsedOptional(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`${field} must be a non-empty string when present`);
  }
  return value.trim();
}

/** An input's optional field; blank and absent both mean "not set". */
function addedOptional(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    throw new IntegrationError("invalid", `${field} must be a string`);
  }
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

/**
 * An update's optional field. `null` keeps the stored value, an empty string
 * clears it, and any other string replaces it.
 */
function updatedOptional(value: unknown, field: string): string | null {
  if (value === undefined) return null;
  if (typeof value !== "string") {
    throw new IntegrationError("invalid", `${field} must be a string`);
  }
  return value.trim();
}

function parseInstance(value: unknown, index: number): IntegrationInstance {
  if (!isRecord(value)) throw new TypeError(`instances[${index}] must be an object`);
  const kind = value.kind;
  if (!isIntegrationKind(kind)) {
    throw new TypeError(`instances[${index}].kind is not a supported integration kind`);
  }
  if (typeof value.enabled !== "boolean") {
    throw new TypeError(`instances[${index}].enabled must be a boolean`);
  }
  const username = parsedOptional(value.username, `instances[${index}].username`);
  const category = parsedOptional(value.category, `instances[${index}].category`);
  const playlistUserId = parsedOptional(
    value.playlistUserId,
    `instances[${index}].playlistUserId`,
  );
  return {
    id: requireText(value.id, `instances[${index}].id`),
    kind,
    name: requireText(value.name, `instances[${index}].name`),
    baseUrl: normaliseBaseUrl(requireText(value.baseUrl, `instances[${index}].baseUrl`)),
    apiKey: requireText(value.apiKey, `instances[${index}].apiKey`),
    ...(username === undefined ? {} : { username }),
    ...(category === undefined ? {} : { category }),
    ...(playlistUserId === undefined ? {} : { playlistUserId }),
    enabled: value.enabled,
    createdAt: requireText(value.createdAt, `instances[${index}].createdAt`),
    createdBy: requireText(value.createdBy, `instances[${index}].createdBy`),
  };
}

export class IntegrationConfigStore {
  private readonly clock: () => string;
  private readonly env: Readonly<Record<string, string | undefined>>;
  private readonly box: SecretStore;
  private readonly legacyFile: string | null;
  private envCreatedAt: string | null = null;

  constructor(options: IntegrationConfigStoreOptions = {}) {
    this.clock = options.clock ?? (() => new Date().toISOString());
    this.env = options.env ?? process.env;
    this.box = options.secretStore ?? new SecretStore(options);
    const state = options.stateDir ?? stateDir();
    this.legacyFile =
      options.legacyFile === undefined
        ? path.join(state, "integrations", "integrations.json")
        : options.legacyFile;
    this.importLegacyFile();
  }

  /** Import a pre-SQLite JSON document once, then remove the plaintext copy. */
  private importLegacyFile(): void {
    const file = this.legacyFile;
    if (file === null) return;
    let text: string;
    try {
      text = readJsonStoreFile(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw new Error(
        `integration config ${file} could not be read (${(error as Error).message}); ` +
          "refusing to start rather than silently forgetting configured instances",
      );
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(text) as unknown;
    } catch (error) {
      throw new Error(
        `integration config ${file} is corrupt: ${(error as Error).message}; ` +
          "refusing to start rather than silently forgetting configured instances",
      );
    }

    let instances: IntegrationInstance[];
    try {
      if (!isRecord(parsed)) throw new TypeError("the file must contain an object");
      if (parsed.version !== FILE_VERSION) {
        throw new TypeError(`unsupported version ${String(parsed.version)}`);
      }
      if (!Array.isArray(parsed.instances)) throw new TypeError("instances must be an array");
      instances = parsed.instances.map((entry, index) => parseInstance(entry, index));
      const ids = new Set<string>();
      for (const instance of instances) {
        if (ids.has(instance.id)) throw new TypeError(`instances repeat id ${instance.id}`);
        ids.add(instance.id);
      }
    } catch (error) {
      throw new Error(
        `integration config ${file} is corrupt: ${(error as Error).message}; ` +
          "refusing to start rather than silently forgetting configured instances",
      );
    }

    const existing = new Set(selectIntegrations().map((row) => row.id));
    const missing = instances.filter((instance) => !existing.has(instance.id));
    if (missing.length > 0) {
      inIntegrationTransaction((writes) => {
        for (const instance of missing) {
          writes.insert({
            id: instance.id,
            kind: instance.kind,
            name: instance.name,
            baseUrl: instance.baseUrl,
            username: instance.username ?? null,
            category: instance.category ?? null,
            playlistUserId: instance.playlistUserId ?? null,
            enabled: instance.enabled ? 1 : 0,
            secretEnvelope: this.box.seal("integration", instance.id, instance.apiKey),
            createdBy: instance.createdBy,
            createdAt: instance.createdAt,
            updatedAt: instance.createdAt,
          });
        }
      });
    }

    fs.unlinkSync(file);
    try {
      fs.rmdirSync(path.dirname(file));
    } catch {
      // The directory is shared or already absent; removing the file is what matters.
    }
  }

  private availability(kind: IntegrationKind): {
    available: boolean;
    unavailableReason: MediaServerUnavailableReason | null;
  } {
    if (kind === "qbittorrent") return { available: true, unavailableReason: null };
    const implementation = mediaServerImplementation(kind);
    if (implementation === null) {
      return { available: false, unavailableReason: "unknown-implementation" };
    }
    return implementation.available
      ? { available: true, unavailableReason: null }
      : { available: false, unavailableReason: implementation.unavailableReason };
  }

  private view(instance: IntegrationInstance, source: IntegrationSource): IntegrationInstanceView {
    const { apiKey, ...rest } = instance;
    const { available, unavailableReason } = this.availability(instance.kind);
    return {
      ...rest,
      hasApiKey: apiKey.trim().length > 0,
      source,
      secretLabel: secretLabelFor(instance.kind),
      available,
      unavailableReason,
    };
  }

  private viewOfRow(row: IntegrationRow): IntegrationInstanceView {
    const kind = row.kind as IntegrationKind;
    const { available, unavailableReason } = this.availability(kind);
    return {
      id: row.id,
      kind,
      name: row.name,
      baseUrl: row.base_url,
      ...(row.username === null ? {} : { username: row.username }),
      ...(row.category === null ? {} : { category: row.category }),
      ...(row.playlist_user_id === null ? {} : { playlistUserId: row.playlist_user_id }),
      enabled: row.enabled === 1,
      createdAt: row.created_at,
      createdBy: row.created_by,
      hasApiKey: row.secret_envelope.length > 0,
      source: "stored",
      secretLabel: secretLabelFor(kind),
      available,
      unavailableReason,
    };
  }

  private decryptSecret(row: IntegrationRow): string {
    try {
      return this.box.open("integration", row.id, row.secret_envelope);
    } catch {
      throw new IntegrationError(
        "invalid",
        `the stored credential for integration instance ${row.name} could not be decrypted; re-enter it`,
      );
    }
  }

  private instanceOfRow(row: IntegrationRow): IntegrationInstance {
    return {
      id: row.id,
      kind: row.kind as IntegrationKind,
      name: row.name,
      baseUrl: row.base_url,
      ...(row.username === null ? {} : { username: row.username }),
      ...(row.category === null ? {} : { category: row.category }),
      ...(row.playlist_user_id === null ? {} : { playlistUserId: row.playlist_user_id }),
      apiKey: this.decryptSecret(row),
      enabled: row.enabled === 1,
      createdAt: row.created_at,
      createdBy: row.created_by,
    };
  }

  /**
   * The environment fallback exists only while no Jellyfin instance is stored.
   * Its values are read on every call and never written into the table, so a
   * changed environment needs no cache invalidation.
   */
  private environment(): IntegrationInstance | null {
    if (selectIntegrations().some((row) => row.kind === "jellyfin")) return null;

    const baseUrl = this.env[ENV_URL];
    const apiKey = this.env[ENV_API_KEY];
    if (baseUrl === undefined || baseUrl.trim().length === 0) return null;
    if (apiKey === undefined || apiKey.trim().length === 0) return null;

    let normalised: string;
    try {
      normalised = normaliseBaseUrl(baseUrl);
    } catch {
      // A misconfigured environment variable must not make the whole API
      // unreadable; the missing fallback is reported honestly by `list`.
      return null;
    }

    // The synthesis time is not stored, so it is pinned once per process only
    // to keep repeated list calls stable.
    this.envCreatedAt ??= this.clock();
    return {
      id: ENV_INSTANCE_ID,
      kind: "jellyfin",
      name: "Jellyfin (environment)",
      baseUrl: normalised,
      apiKey: apiKey.trim(),
      enabled: true,
      createdAt: this.envCreatedAt,
      createdBy: "env",
    };
  }

  list(): IntegrationInstanceView[] {
    const views = selectIntegrations().map((row) => this.viewOfRow(row));
    const fallback = this.environment();
    if (fallback !== null) views.push(this.view(fallback, "env"));
    return views;
  }

  get(id: string): IntegrationInstanceView | null {
    requireText(id, "id");
    const row = selectIntegration(id);
    if (row !== undefined) return this.viewOfRow(row);
    const fallback = this.environment();
    if (fallback !== null && fallback.id === id) return this.view(fallback, "env");
    return null;
  }

  add(input: IntegrationAddInput, actor: string): IntegrationInstanceView {
    if (!isIntegrationKind(input.kind)) {
      throw new IntegrationError(
        "invalid",
        `kind must be one of ${INTEGRATION_KINDS.join(", ")} (got ${String(input.kind)})`,
      );
    }
    if (input.kind !== "qbittorrent") {
      const implementation = mediaServerImplementation(input.kind);
      if (implementation === null) {
        throw new IntegrationError("invalid", `${input.kind} has no adapter in this build`);
      }
      if (!implementation.available) {
        throw new IntegrationError(
          "invalid",
          `${implementation.label} is recognised, but this build has no adapter for it (${implementation.unavailableReason})`,
        );
      }
    }
    const createdBy = requireText(input.createdBy ?? actor, "actor");
    if (input.enabled !== undefined && typeof input.enabled !== "boolean") {
      throw new IntegrationError("invalid", "enabled must be a boolean");
    }
    const username = addedOptional(input.username, "username");
    const category = addedOptional(input.category, "category");
    const playlistUserId = addedOptional(input.playlistUserId, "playlistUserId");
    const id = randomUUID();
    const name = requireText(input.name, "name");
    const baseUrl = normaliseBaseUrl(input.baseUrl);
    const apiKey = requireText(input.apiKey, "apiKey");
    const createdAt = input.createdAt ?? this.clock();
    const row = {
      id,
      kind: input.kind,
      name,
      baseUrl,
      username: username ?? null,
      category: category ?? null,
      playlistUserId: playlistUserId ?? null,
      enabled: (input.enabled ?? true) ? 1 : 0,
      secretEnvelope: this.box.seal("integration", id, apiKey),
      createdBy,
      createdAt,
      updatedAt: createdAt,
    };
    inIntegrationTransaction((writes) => {
      writes.insert(row);
    });
    const saved = selectIntegration(id);
    if (saved === undefined) throw new IntegrationError("invalid", "the integration was not saved");
    return this.viewOfRow(saved);
  }

  update(id: string, patch: IntegrationUpdate, actor: string): IntegrationInstanceView {
    requireText(id, "id");
    requireText(actor, "actor");
    const currentRow = selectIntegration(id);
    if (currentRow === undefined) {
      const fallback = this.environment();
      if (fallback !== null && fallback.id === id) {
        throw new IntegrationError(
          "invalid",
          "an environment-provided instance is configured by JELLYFIN_URL and JELLYFIN_API_KEY",
        );
      }
      throw new IntegrationError("not-found", `integration instance ${id} does not exist`);
    }

    if (patch.enabled !== undefined && typeof patch.enabled !== "boolean") {
      throw new IntegrationError("invalid", "enabled must be a boolean");
    }
    const patchUsername = updatedOptional(patch.username, "username");
    const patchCategory = updatedOptional(patch.category, "category");
    const patchPlaylistUserId = updatedOptional(patch.playlistUserId, "playlistUserId");
    const currentUsername = currentRow.username;
    const currentCategory = currentRow.category;
    const currentPlaylistUserId = currentRow.playlist_user_id;
    const username =
      patchUsername === null
        ? currentUsername
        : patchUsername.length === 0
          ? null
          : patchUsername;
    const category =
      patchCategory === null
        ? currentCategory
        : patchCategory.length === 0
          ? null
          : patchCategory;
    const playlistUserId =
      patchPlaylistUserId === null
        ? currentPlaylistUserId
        : patchPlaylistUserId.length === 0
          ? null
          : patchPlaylistUserId;

    let secretEnvelope = currentRow.secret_envelope;
    let keyChanged = false;
    if (patch.apiKey !== undefined) {
      const nextKey = requireText(patch.apiKey, "apiKey");
      let currentKey: string | null = null;
      try {
        currentKey = this.decryptSecret(currentRow);
      } catch {
        currentKey = null;
      }
      if (nextKey !== currentKey) {
        secretEnvelope = this.box.seal("integration", currentRow.id, nextKey);
        keyChanged = true;
      }
    }

    const name = patch.name === undefined ? currentRow.name : requireText(patch.name, "name");
    const baseUrl =
      patch.baseUrl === undefined ? currentRow.base_url : normaliseBaseUrl(patch.baseUrl);
    const enabled = patch.enabled === undefined ? currentRow.enabled : patch.enabled ? 1 : 0;
    if (
      name === currentRow.name &&
      baseUrl === currentRow.base_url &&
      username === currentUsername &&
      category === currentCategory &&
      playlistUserId === currentPlaylistUserId &&
      enabled === currentRow.enabled &&
      !keyChanged
    ) {
      return this.viewOfRow(currentRow);
    }

    inIntegrationTransaction((writes) => {
      writes.update(currentRow.id, {
        name,
        baseUrl,
        username,
        category,
        playlistUserId,
        enabled,
        secretEnvelope,
        updatedAt: this.clock(),
      });
    });
    const saved = selectIntegration(currentRow.id);
    if (saved === undefined) throw new IntegrationError("invalid", "the integration was not saved");
    return this.viewOfRow(saved);
  }

  remove(id: string): boolean {
    requireText(id, "id");
    const row = selectIntegration(id);
    if (row === undefined) {
      const fallback = this.environment();
      if (fallback !== null && fallback.id === id) {
        throw new IntegrationError(
          "invalid",
          "an environment-provided instance cannot be removed; unset JELLYFIN_URL and JELLYFIN_API_KEY",
        );
      }
      return false;
    }

    inIntegrationTransaction((writes) => {
      writes.remove(row.id);
    });
    return true;
  }

  hasApiKey(id: string): boolean {
    const fallback = this.environment();
    if (fallback !== null && fallback.id === id) return fallback.apiKey.trim().length > 0;
    const row = selectIntegration(id);
    return row !== undefined && row.secret_envelope.length > 0;
  }

  /**
   * The only way to read a secret. Callers build a client with it and must
   * never put the result in a response, an event payload or a log field.
   */
  apiKeyFor(id: string): string | null {
    requireText(id, "id");
    const fallback = this.environment();
    if (fallback !== null && fallback.id === id) return fallback.apiKey;
    const row = selectIntegration(id);
    return row === undefined ? null : this.decryptSecret(row);
  }

  // ----------------------------------------------------------------- backups

  /** Stored instances including their secret, for the encrypted configuration backup. */
  exportStoredInstances(): IntegrationInstance[] {
    return selectIntegrations().map((row) => this.instanceOfRow(row));
  }

  /**
   * Merge stored instances by id. Missing ids are left alone, ids in the
   * backup update the matching row or are added, and the environment fallback
   * is never exported or overwritten.
   */
  importStoredInstances(
    value: unknown,
    options: { readonly dryRun?: boolean } = {},
  ):
    | { readonly ok: true; readonly changes: BackupChangeSet }
    | { readonly ok: false; readonly errors: BackupFieldError[] } {
    if (!Array.isArray(value)) {
      return { ok: false, errors: [{ path: "integrations", message: "must be an array" }] };
    }
    const errors: BackupFieldError[] = [];
    const parsed: IntegrationInstance[] = [];
    const seen = new Set<string>();
    for (const [index, entry] of value.entries()) {
      try {
        const instance = parseInstance(entry, index);
        if (instance.id === ENV_INSTANCE_ID) {
          errors.push({
            path: `integrations[${index}].id`,
            message: "is reserved for the environment-provided Jellyfin fallback",
          });
          continue;
        }
        if (seen.has(instance.id)) {
          errors.push({
            path: `integrations[${index}].id`,
            message: `repeats integration id ${instance.id}`,
          });
          continue;
        }
        seen.add(instance.id);
        parsed.push(instance);
      } catch (error) {
        errors.push({
          path: `integrations[${index}]`,
          message: messageOf(error),
        });
      }
    }
    if (errors.length > 0) return { ok: false, errors };

    const added: string[] = [];
    const changed: string[] = [];
    const unchanged: string[] = [];
    const replacements = new Map<string, IntegrationInstance>();
    for (const incoming of parsed) {
      const currentRow = selectIntegration(incoming.id);
      if (currentRow === undefined) {
        added.push(incoming.id);
        replacements.set(incoming.id, incoming);
        continue;
      }
      if (currentRow.kind !== incoming.kind) {
        return {
          ok: false,
          errors: [
            {
              path: `integrations[${incoming.id}].kind`,
              message: `conflicts with existing integration ${incoming.id} (${currentRow.kind}); use another id`,
            },
          ],
        };
      }
      let currentApiKey: string | null = null;
      try {
        currentApiKey = this.decryptSecret(currentRow);
      } catch {
        currentApiKey = null;
      }
      const next: IntegrationInstance = {
        ...incoming,
        createdAt: currentRow.created_at,
        createdBy: currentRow.created_by,
      };
      const same =
        currentRow.name === next.name &&
        currentRow.base_url === next.baseUrl &&
        currentApiKey === next.apiKey &&
        (currentRow.username ?? undefined) === next.username &&
        (currentRow.category ?? undefined) === next.category &&
        (currentRow.playlist_user_id ?? undefined) === next.playlistUserId &&
        (currentRow.enabled === 1) === next.enabled;
      if (same) {
        unchanged.push(incoming.id);
      } else {
        changed.push(incoming.id);
        replacements.set(incoming.id, next);
      }
    }

    if (options.dryRun === true) {
      return { ok: true, changes: { added, changed, unchanged, applied: [] } };
    }
    if (replacements.size === 0) {
      return { ok: true, changes: { added, changed, unchanged, applied: [] } };
    }

    inIntegrationTransaction((writes) => {
      for (const incoming of parsed) {
        const replacement = replacements.get(incoming.id);
        if (replacement === undefined) continue;
        const currentRow = selectIntegration(incoming.id);
        const secretEnvelope = this.box.seal("integration", incoming.id, replacement.apiKey);
        if (currentRow === undefined) {
          writes.insert({
            id: replacement.id,
            kind: replacement.kind,
            name: replacement.name,
            baseUrl: replacement.baseUrl,
            username: replacement.username ?? null,
            category: replacement.category ?? null,
            playlistUserId: replacement.playlistUserId ?? null,
            enabled: replacement.enabled ? 1 : 0,
            secretEnvelope,
            createdBy: replacement.createdBy,
            createdAt: replacement.createdAt,
            updatedAt: replacement.createdAt,
          });
        } else {
          writes.update(replacement.id, {
            name: replacement.name,
            baseUrl: replacement.baseUrl,
            username: replacement.username ?? null,
            category: replacement.category ?? null,
            playlistUserId: replacement.playlistUserId ?? null,
            enabled: replacement.enabled ? 1 : 0,
            secretEnvelope,
            updatedAt: this.clock(),
          });
        }
      }
    });
    return { ok: true, changes: { added, changed, unchanged, applied: [...added, ...changed] } };
  }
}
