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
 *
 * Kind metadata lives in `instance-kinds.ts`, field parsing in
 * `instance-fields.ts`, row/view mapping in `instance-views.ts`, the legacy
 * import in `instance-legacy.ts` and the backup merge in `instance-backup.ts`.
 */

import { randomUUID } from "node:crypto";
import path from "node:path";
import { stateDir } from "../db.js";
import {
  inIntegrationTransaction,
  selectIntegration,
  selectIntegrations,
} from "../persist/integrations.js";
import { SecretStore, type SecretKeyringOptions } from "../secrets/index.js";
import { IntegrationError } from "./errors.js";
import { importStoredInstances as importStoredInstancesIntoStore } from "./instance-backup.js";
import {
  ENV_API_KEY,
  ENV_INSTANCE_ID,
  ENV_URL,
  addedOptional,
  requireText,
  updatedOptional,
} from "./instance-fields.js";
import { importLegacyFile } from "./instance-legacy.js";
import { decryptSecret, instanceOfRow, viewOfInstance, viewOfRow } from "./instance-views.js";
import { mediaServerImplementation } from "./implementations.js";
import { normaliseBaseUrl } from "./url.js";
import type { BackupChangeSet, BackupFieldError } from "../backup/types.js";
import type { IntegrationSecretLabel, MediaServerUnavailableReason } from "./types.js";
import { INTEGRATION_KINDS, isIntegrationKind, type IntegrationKind } from "./instance-kinds.js";

export {
  INTEGRATION_KINDS,
  isIntegrationKind,
  secretLabelFor,
  storableIntegrationKinds,
} from "./instance-kinds.js";
export type { IntegrationKind } from "./instance-kinds.js";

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

export class IntegrationConfigStore {
  private readonly clock: () => string;
  private readonly env: Readonly<Record<string, string | undefined>>;
  private readonly box: SecretStore;
  private envCreatedAt: string | null = null;

  constructor(options: IntegrationConfigStoreOptions = {}) {
    this.clock = options.clock ?? (() => new Date().toISOString());
    this.env = options.env ?? process.env;
    this.box = options.secretStore ?? new SecretStore(options);
    const state = options.stateDir ?? stateDir();
    const legacyFile =
      options.legacyFile === undefined
        ? path.join(state, "integrations", "integrations.json")
        : options.legacyFile;
    importLegacyFile({ legacyFile, box: this.box });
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
    const views = selectIntegrations().map((row) => viewOfRow(row));
    const fallback = this.environment();
    if (fallback !== null) views.push(viewOfInstance(fallback, "env"));
    return views;
  }

  get(id: string): IntegrationInstanceView | null {
    requireText(id, "id");
    const row = selectIntegration(id);
    if (row !== undefined) return viewOfRow(row);
    const fallback = this.environment();
    if (fallback !== null && fallback.id === id) return viewOfInstance(fallback, "env");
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
    return viewOfRow(saved);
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
        currentKey = decryptSecret(this.box, currentRow);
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
      return viewOfRow(currentRow);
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
    return viewOfRow(saved);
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
    return row === undefined ? null : decryptSecret(this.box, row);
  }

  // ----------------------------------------------------------------- backups

  /** Stored instances including their secret, for the encrypted configuration backup. */
  exportStoredInstances(): IntegrationInstance[] {
    return selectIntegrations().map((row) => instanceOfRow(this.box, row));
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
    return importStoredInstancesIntoStore({ box: this.box, clock: this.clock }, value, options);
  }
}
