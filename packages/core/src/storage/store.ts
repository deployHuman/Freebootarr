/**
 * The saved storage devices: the NAS the wizard found, its share snapshot, and
 * how the person set a share up.
 *
 * Decisions this module makes, and why:
 *
 * - **One row per device.** Shares are a snapshot of a property of the device,
 *   refreshed whole; they have no identity the person edits, so a second table
 *   would add a join for a list that is always read whole.
 * - **`server_guid` is identity, not trust.** A live GUID match wins over a
 *   supplied id: a device that was discovered again at a new address updates the
 *   row it already has instead of becoming a second one. The signature check is
 *   [MS-SMB2]'s warning, not ours.
 * - **Archive is a tombstone.** A forgotten device keeps its id and its row so
 *   anything that wrote the id down stays resolvable. This store never touches a
 *   settings key, so archiving a device cannot clear the root that came from it;
 *   the root is the operator's setting, the device is where it came from.
 * - **No credential is ever stored.** The columns hold names, addresses, share
 *   paths, evidence sentences and the *kind* of auth a mount was planned with.
 *   There is no secret column and no secret read path here.
 * - **`mount_json` is deployment state.** Re-saving a device from a scan omits
 *   it, so an omitted mount keeps the stored one; it would otherwise be erased
 *   by the next discovery pass.
 * - **The connection is injected.** The store never opens one, so it cannot
 *   become a second writer, and a caller's transaction stays the one in force.
 *   Every write is a single statement; the read-back is the same connection.
 *
 * A corrupt row refuses loudly instead of returning a half-shaped record: the
 * CHECK constraints make that a hand-edited file, not a format this build wrote.
 */

import { type DatabaseSync } from "../db.js";
import { isRecord, tryParseJson } from "../json.js";
import { asciiSlug } from "../text/names.js";
import type { StorageShare } from "./scan.js";
import { MOUNT_ENVIRONMENTS, MOUNT_STYLES } from "./mount-plan.js";
import type { StorageDeviceInput, StorageDeviceRecord, StorageMount } from "./types.js";

/** The longest id the schema accepts; an id is a URL path segment. */
const MAX_ID_LENGTH = 64;
/** Leaves room for a `-999` collision suffix inside the id bound. */
const MAX_SLUG_BASE = 60;

const PROTOCOLS: ReadonlySet<string> = new Set(["smb", "nfs", "webdav"]);
const ACCESS: ReadonlySet<string> = new Set(["anonymous", "restricted", "unknown"]);
const STRENGTHS: ReadonlySet<string> = new Set(["confirm", "hint"]);
const ENVIRONMENTS: ReadonlySet<string> = new Set(MOUNT_ENVIRONMENTS);
const STYLES: ReadonlySet<string> = new Set(MOUNT_STYLES);
const AUTH_KINDS: ReadonlySet<string> = new Set(["guest", "account", "nfs"]);

const COLUMNS = `id, name, vendor, product, model, server_guid, host, addresses_json,
  protocols_json, shares_json, evidence_json, mount_json, confidence, discovered_at,
  last_seen_at, archived_at`;

const INSERT_SQL = `INSERT INTO storage_devices
  (id, name, vendor, product, model, server_guid, host, addresses_json, protocols_json,
   shares_json, evidence_json, mount_json, confidence, discovered_at_ms, last_seen_at_ms)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, epoch_ms(?), epoch_ms(?))`;

const UPDATE_SQL = `UPDATE storage_devices
    SET name = ?, vendor = ?, product = ?, model = ?, server_guid = ?, host = ?,
        addresses_json = ?, protocols_json = ?, shares_json = ?, evidence_json = ?,
        mount_json = ?, confidence = ?, last_seen_at_ms = epoch_ms(?)
  WHERE id = ?`;

/** The same write as `UPDATE_SQL`, and the one thing a forgotten row needs. */
const REVIVE_SQL = `UPDATE storage_devices
    SET name = ?, vendor = ?, product = ?, model = ?, server_guid = ?, host = ?,
        addresses_json = ?, protocols_json = ?, shares_json = ?, evidence_json = ?,
        mount_json = ?, confidence = ?, last_seen_at_ms = epoch_ms(?), archived_at_ms = NULL
  WHERE id = ?`;

const TOUCH_SQL = `UPDATE storage_devices
    SET host = ?, protocols_json = ?, shares_json = ?, evidence_json = ?, confidence = ?,
        last_seen_at_ms = epoch_ms(?)
  WHERE id = ?`;

const ARCHIVE_SQL = "UPDATE storage_devices SET archived_at_ms = epoch_ms(?) WHERE id = ?";

export type StorageStoreErrorCode = "invalid" | "not-found" | "archived" | "corrupt";

/** The base refusal. `code` is the stable machine-readable part. */
export class StorageStoreError extends Error {
  readonly code: StorageStoreErrorCode;
  readonly deviceId: string | null;

  constructor(code: StorageStoreErrorCode, message: string, deviceId: string | null = null) {
    super(message);
    this.name = "StorageStoreError";
    this.code = code;
    this.deviceId = deviceId;
  }

  static is(error: unknown): error is StorageStoreError {
    return error instanceof StorageStoreError;
  }
}

/** The input cannot be written; `field` is a dotted path a form can highlight. */
export class StorageDeviceInvalidError extends StorageStoreError {
  readonly field: string;

  constructor(field: string, message: string) {
    super("invalid", `the storage device was refused: ${field} ${message}`);
    this.name = "StorageDeviceInvalidError";
    this.field = field;
  }
}

export class StorageDeviceNotFoundError extends StorageStoreError {
  constructor(deviceId: string) {
    super("not-found", `storage device ${deviceId} does not exist`, deviceId);
    this.name = "StorageDeviceNotFoundError";
  }
}

/** An archived row is the tombstone a forget writes; its id is not re-usable. */
export class StorageDeviceArchivedError extends StorageStoreError {
  constructor(deviceId: string) {
    super("archived", `storage device ${deviceId} is archived`, deviceId);
    this.name = "StorageDeviceArchivedError";
  }
}

/** A stored row that this build cannot read; a hand edit, not a written shape. */
export class StorageDeviceCorruptError extends StorageStoreError {
  readonly column: string;

  constructor(deviceId: string, column: string) {
    super("corrupt", `stored storage device ${deviceId} has unreadable ${column}`, deviceId);
    this.name = "StorageDeviceCorruptError";
    this.column = column;
  }
}

export interface StorageStoreOptions {
  /**
   * The process connection, passed by composition. Required: a store that
   * opened its own would be a second writer, and the drift check that keeps
   * `db()` inside the persistence layer is the same rule.
   */
  readonly database: DatabaseSync;
  /** Defaults to `Date.now` as an ISO string. Injected so a test's time is the only time. */
  readonly clock?: () => string;
}

interface StorageDeviceRow {
  id: string;
  name: string | null;
  vendor: string | null;
  product: string | null;
  model: string | null;
  server_guid: string | null;
  host: string;
  addresses_json: string;
  protocols_json: string;
  shares_json: string;
  evidence_json: string;
  mount_json: string | null;
  confidence: string;
  discovered_at: string;
  last_seen_at: string;
  archived_at: string | null;
}

export interface StorageDevicePatch {
  readonly host?: string;
  readonly shares?: readonly StorageShare[];
  readonly protocols?: readonly ("smb" | "nfs" | "webdav")[];
  readonly evidence?: readonly { readonly seen: string; readonly strength: "confirm" | "hint" }[];
  readonly confidence?: "confirmed" | "possible";
  readonly seenAt: string;
}

/** One refusal style, so a read and a write validate the same stored shape. */
type Refuse = (field: string, message: string) => never;

const invalid: Refuse = (field, message) => {
  throw new StorageDeviceInvalidError(field, message);
};

function corrupt(deviceId: string): Refuse {
  return (field) => {
    throw new StorageDeviceCorruptError(deviceId, field);
  };
}

function requiredText(value: unknown, field: string, refuse: Refuse): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    refuse(field, "must be a non-empty string");
  }
  return value.trim();
}

function optionalText(value: unknown, field: string, refuse: Refuse): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") refuse(field, "must be a string");
  return value.trim().length === 0 ? null : value.trim();
}

function stringArray(value: unknown, field: string, refuse: Refuse): string[] {
  if (!Array.isArray(value)) refuse(field, "must be an array");
  return value.map((entry, index) => requiredText(entry, `${field}[${index}]`, refuse));
}

function protocolArray(
  value: unknown,
  field: string,
  refuse: Refuse,
): ("smb" | "nfs" | "webdav")[] {
  if (!Array.isArray(value)) refuse(field, "must be an array");
  return value.map((entry, index) => {
    if (typeof entry !== "string" || !PROTOCOLS.has(entry)) {
      refuse(`${field}[${index}]`, "must be smb, nfs or webdav");
    }
    return entry as "smb" | "nfs" | "webdav";
  });
}

function shareFrom(value: unknown, field: string, refuse: Refuse): StorageShare {
  if (!isRecord(value)) refuse(field, "must be an object");
  const protocol = value.protocol;
  if (typeof protocol !== "string" || !PROTOCOLS.has(protocol)) {
    refuse(`${field}.protocol`, "must be smb, nfs or webdav");
  }
  const name = requiredText(value.name, `${field}.name`, refuse);
  const access = value.access;
  if (typeof access !== "string" || !ACCESS.has(access)) {
    refuse(`${field}.access`, "must be anonymous, restricted or unknown");
  }
  const path = optionalText(value.path, `${field}.path`, refuse);
  const comment = optionalText(value.comment, `${field}.comment`, refuse);
  const readOnly = value.readOnly;
  if (readOnly !== undefined && typeof readOnly !== "boolean") {
    refuse(`${field}.readOnly`, "must be a boolean");
  }
  return {
    protocol: protocol as StorageShare["protocol"],
    name,
    ...(path === null ? {} : { path }),
    ...(comment === null ? {} : { comment }),
    access: access as StorageShare["access"],
    ...(readOnly === undefined ? {} : { readOnly }),
  };
}

function sharesFrom(value: unknown, field: string, refuse: Refuse): StorageShare[] {
  if (!Array.isArray(value)) refuse(field, "must be an array");
  return value.map((entry, index) => shareFrom(entry, `${field}[${index}]`, refuse));
}

function evidenceFrom(
  value: unknown,
  field: string,
  refuse: Refuse,
): { seen: string; strength: "confirm" | "hint" }[] {
  if (!Array.isArray(value)) refuse(field, "must be an array");
  return value.map((entry, index) => {
    if (!isRecord(entry)) refuse(`${field}[${index}]`, "must be an object");
    const seen = requiredText(entry.seen, `${field}[${index}].seen`, refuse);
    const strength = entry.strength;
    if (typeof strength !== "string" || !STRENGTHS.has(strength)) {
      refuse(`${field}[${index}].strength`, "must be confirm or hint");
    }
    return { seen, strength: strength as "confirm" | "hint" };
  });
}

function confidenceFrom(
  value: unknown,
  field: string,
  refuse: Refuse,
): "confirmed" | "possible" {
  if (value !== "confirmed" && value !== "possible") {
    refuse(field, "must be confirmed or possible");
  }
  return value;
}

function mountFrom(value: unknown, field: string, refuse: Refuse): StorageMount {
  if (!isRecord(value)) refuse(field, "must be an object");
  const environment = value.environment;
  if (typeof environment !== "string" || !ENVIRONMENTS.has(environment)) {
    refuse(`${field}.environment`, "is not a known environment");
  }
  const style = value.style;
  if (typeof style !== "string" || !STYLES.has(style)) {
    refuse(`${field}.style`, "is not a known mount style");
  }
  const containerPath = requiredText(value.containerPath, `${field}.containerPath`, refuse);
  const auth = value.auth;
  if (typeof auth !== "string" || !AUTH_KINDS.has(auth)) {
    refuse(`${field}.auth`, "must be guest, account or nfs");
  }
  const plannedAt = requiredText(value.plannedAt, `${field}.plannedAt`, refuse);
  const hostPath = optionalText(value.hostPath, `${field}.hostPath`, refuse);
  const share = optionalText(value.share, `${field}.share`, refuse);
  return {
    environment: environment as StorageMount["environment"],
    style: style as StorageMount["style"],
    ...(hostPath === null ? {} : { hostPath }),
    ...(share === null ? {} : { share }),
    containerPath,
    auth: auth as StorageMount["auth"],
    plannedAt,
  };
}

function parseJson(text: string, column: string, deviceId: string): unknown {
  const parsed = tryParseJson(text);
  if (!parsed.ok) throw new StorageDeviceCorruptError(deviceId, column);
  return parsed.value;
}

function recordFrom(row: StorageDeviceRow): StorageDeviceRecord {
  const refuse = corrupt(row.id);
  const mountJson =
    row.mount_json === null ? null : parseJson(row.mount_json, "mount_json", row.id);
  return {
    id: row.id,
    ...(row.name === null ? {} : { name: row.name }),
    ...(row.vendor === null ? {} : { vendor: row.vendor }),
    ...(row.product === null ? {} : { product: row.product }),
    ...(row.model === null ? {} : { model: row.model }),
    ...(row.server_guid === null ? {} : { serverGuid: row.server_guid }),
    host: row.host,
    addresses: stringArray(
      parseJson(row.addresses_json, "addresses_json", row.id),
      "addresses_json",
      refuse,
    ),
    protocols: protocolArray(
      parseJson(row.protocols_json, "protocols_json", row.id),
      "protocols_json",
      refuse,
    ),
    shares: sharesFrom(parseJson(row.shares_json, "shares_json", row.id), "shares_json", refuse),
    evidence: evidenceFrom(
      parseJson(row.evidence_json, "evidence_json", row.id),
      "evidence_json",
      refuse,
    ),
    ...(mountJson === null ? {} : { mount: mountFrom(mountJson, "mount_json", refuse) }),
    confidence: confidenceFrom(row.confidence, "confidence", refuse),
    discoveredAt: row.discovered_at,
    lastSeenAt: row.last_seen_at,
    ...(row.archived_at === null ? {} : { archivedAt: row.archived_at }),
  };
}

function slugify(value: string): string {
  return asciiSlug(value);
}

/** `<vendor>-<name>`, or whichever half exists, or the address as the last resort. */
function slugBase(vendor: string | undefined, name: string | undefined, host: string): string {
  const parts = [vendor, name]
    .filter((part): part is string => typeof part === "string")
    .map((part) => slugify(part))
    .filter((part) => part.length > 0);
  const joined = parts.length > 0 ? parts.join("-") : slugify(host);
  const trimmed = joined.slice(0, MAX_SLUG_BASE).replace(/-+$/g, "");
  return trimmed.length > 0 ? trimmed : "device";
}

export class StorageStore {
  readonly #database: DatabaseSync;
  readonly #clock: () => string;

  constructor(options: StorageStoreOptions) {
    this.#database = options.database;
    this.#clock = options.clock ?? (() => new Date().toISOString());
  }

  // ------------------------------------------------------------------- reads

  /** Archived last, then by id; the default list is the live devices only. */
  list(options: { includeArchived?: boolean } = {}): StorageDeviceRecord[] {
    const where = options.includeArchived === true ? "" : "WHERE archived_at_ms IS NULL";
    const rows = this.#database
      .prepare(`SELECT ${COLUMNS} FROM storage_devices ${where} ORDER BY archived_at_ms IS NOT NULL, id`)
      .all() as unknown as StorageDeviceRow[];
    return rows.map((row) => recordFrom(row));
  }

  /** An archived row is still resolvable; it just is not in the default list. */
  get(id: string): StorageDeviceRecord | null {
    const row = this.#row(id);
    return row === null ? null : recordFrom(row);
  }

  // ------------------------------------------------------------------ writes

  /**
   * Insert or update one device, and return the stored row.
   *
   * A live `serverGuid` names the row: the input's id loses to it, because one
   * device is one row and the unique index exists to keep that true. An omitted
   * optional label keeps the stored one; an empty string clears it. An omitted
   * mount also keeps the stored one, since it is deployment state a scan knows
   * nothing about.
   */
  save(input: StorageDeviceInput): StorageDeviceRecord {
    return this.#write(input, false);
  }

  /**
   * Insert, update, or bring a forgotten device back.
   *
   * The setup scan is the caller: it records what it confirmed and promises the
   * operator that forgetting a row only hides it until the next scan lists it
   * again. Minting `<id>-2` for the same physical device would make that
   * promise a typo, so a GUID that matches an archived row revives it — and
   * only a scan takes that path. A hand-written `POST /api/storage` is
   * unchanged: an explicit id that names an archived row is refused, and an
   * id-free save treats the forgotten GUID as unknown and records a new row.
   */
  record(input: StorageDeviceInput): StorageDeviceRecord {
    return this.#write(input, true);
  }

  #write(input: StorageDeviceInput, revive: boolean): StorageDeviceRecord {
    if (!isRecord(input)) invalid("body", "must be an object");

    const host = requiredText(input.host, "host", invalid);
    const confidence = confidenceFrom(input.confidence, "confidence", invalid);
    const suppliedId =
      input.id === undefined ? null : requiredText(input.id, "id", invalid);
    if (suppliedId !== null && suppliedId.length > MAX_ID_LENGTH) {
      invalid("id", `must be at most ${MAX_ID_LENGTH} characters`);
    }
    const serverGuid =
      input.serverGuid === undefined ? undefined : optionalText(input.serverGuid, "serverGuid", invalid);
    const addresses = stringArray(input.addresses ?? [], "addresses", invalid);
    const protocols = protocolArray(input.protocols ?? [], "protocols", invalid);
    const shares = sharesFrom(input.shares ?? [], "shares", invalid);
    const evidence = evidenceFrom(input.evidence ?? [], "evidence", invalid);
    const mount = input.mount === undefined ? undefined : mountFrom(input.mount, "mount", invalid);

    const guidRow =
      serverGuid === undefined || serverGuid === null
        ? null
        : this.#rowByGuid(serverGuid, revive);
    const targetId =
      guidRow?.id ?? suppliedId ?? this.#uniqueSlug(slugBase(input.vendor, input.name, host));
    const existing = this.#row(targetId);
    if (existing !== null && existing.archived_at !== null && !revive) {
      throw new StorageDeviceArchivedError(targetId);
    }

    const at = this.#clock();
    const name = input.name === undefined ? existing?.name ?? null : optionalText(input.name, "name", invalid);
    const vendor =
      input.vendor === undefined ? existing?.vendor ?? null : optionalText(input.vendor, "vendor", invalid);
    const product =
      input.product === undefined ? existing?.product ?? null : optionalText(input.product, "product", invalid);
    const model =
      input.model === undefined ? existing?.model ?? null : optionalText(input.model, "model", invalid);
    const nextGuid = serverGuid === undefined ? existing?.server_guid ?? null : serverGuid;
    const mountJson = mount === undefined ? existing?.mount_json ?? null : JSON.stringify(mount);

    if (existing === null) {
      this.#database
        .prepare(INSERT_SQL)
        .run(
          targetId,
          name,
          vendor,
          product,
          model,
          nextGuid,
          host,
          JSON.stringify(addresses),
          JSON.stringify(protocols),
          JSON.stringify(shares),
          JSON.stringify(evidence),
          mountJson,
          confidence,
          at,
          at,
        );
    } else {
      const update = existing.archived_at === null ? UPDATE_SQL : REVIVE_SQL;
      this.#database
        .prepare(update)
        .run(
          name,
          vendor,
          product,
          model,
          nextGuid,
          host,
          JSON.stringify(addresses),
          JSON.stringify(protocols),
          JSON.stringify(shares),
          JSON.stringify(evidence),
          mountJson,
          confidence,
          at,
          targetId,
        );
    }

    const saved = this.#row(targetId);
    if (saved === null) throw new StorageDeviceNotFoundError(targetId);
    return recordFrom(saved);
  }

  /**
   * Refresh what a re-probe learned, leaving the labels, the mount and the
   * discovery time alone. A row that is missing or archived is not live, so a
   * refresh cannot resurrect it; the caller reports "nothing to refresh".
   */
  touch(id: string, patch: StorageDevicePatch): StorageDeviceRecord | null {
    const row = this.#row(id);
    if (row === null || row.archived_at !== null) return null;
    if (!isRecord(patch)) invalid("patch", "must be an object");

    const seenAt = requiredText(patch.seenAt, "seenAt", invalid);
    const host = patch.host === undefined ? row.host : requiredText(patch.host, "host", invalid);
    const protocolsJson =
      patch.protocols === undefined
        ? row.protocols_json
        : JSON.stringify(protocolArray(patch.protocols, "protocols", invalid));
    const sharesJson =
      patch.shares === undefined
        ? row.shares_json
        : JSON.stringify(sharesFrom(patch.shares, "shares", invalid));
    const evidenceJson =
      patch.evidence === undefined
        ? row.evidence_json
        : JSON.stringify(evidenceFrom(patch.evidence, "evidence", invalid));
    const confidence =
      patch.confidence === undefined
        ? row.confidence
        : confidenceFrom(patch.confidence, "confidence", invalid);

    this.#database
      .prepare(TOUCH_SQL)
      .run(host, protocolsJson, sharesJson, evidenceJson, confidence, seenAt, id);

    const touched = this.#row(id);
    return touched === null ? null : recordFrom(touched);
  }

  /**
   * The documented forget: a timestamp, not a row removal, so an id a root or a
   * suggestion wrote down stays resolvable. Idempotent, and it writes nothing
   * outside this table — a root is never cleared here.
   */
  archive(id: string): StorageDeviceRecord {
    const row = this.#row(id);
    if (row === null) throw new StorageDeviceNotFoundError(id);
    if (row.archived_at !== null) return recordFrom(row);

    this.#database.prepare(ARCHIVE_SQL).run(this.#clock(), id);
    const archived = this.#row(id);
    if (archived === null) throw new StorageDeviceNotFoundError(id);
    return recordFrom(archived);
  }

  // ---------------------------------------------------------------- internals

  #row(id: string): StorageDeviceRow | null {
    if (typeof id !== "string" || id.length === 0) return null;
    const row = this.#database
      .prepare(`SELECT ${COLUMNS} FROM storage_devices WHERE id = ?`)
      .get(id) as StorageDeviceRow | undefined;
    return row ?? null;
  }

  /**
   * The row for one GUID. A save sees only live rows, so forgetting one is
   * final for a manual write; a scan may see the archived row and revive it.
   *
   * A live row always wins. The unique index covers live rows only, so a
   * forgotten device that an older save recorded again under a new id can leave
   * one GUID on two rows: reviving the archived one would then break the index,
   * and the live row is the device the list is showing anyway.
   */
  #rowByGuid(serverGuid: string, includeArchived = false): StorageDeviceRow | null {
    const archived = includeArchived ? "" : " AND archived_at_ms IS NULL";
    const row = this.#database
      .prepare(
        `SELECT ${COLUMNS} FROM storage_devices
          WHERE server_guid = ?${archived}
          ORDER BY (archived_at_ms IS NULL) DESC
          LIMIT 1`,
      )
      .get(serverGuid) as StorageDeviceRow | undefined;
    return row ?? null;
  }

  /** The base slug, then `-2`, `-3`, … against every id the table already holds. */
  #uniqueSlug(base: string): string {
    if (this.#row(base) === null) return base;
    for (let suffix = 2; ; suffix += 1) {
      const candidate = `${base}-${suffix}`;
      if (this.#row(candidate) === null) return candidate;
    }
  }
}
