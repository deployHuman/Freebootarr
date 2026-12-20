/**
 * Definitions on disk: one JSON file per definition under the state directory.
 *
 * A stored definition is a *document*, like a wanted item or a tag, not a row: it
 * is a shape that is still moving, and a migration per field would be churn. The
 * same compromise and the same discipline as the other file stores — a temp file
 * and a rename, so a crash leaves the old document or the new one and never half
 * of each.
 *
 * A definition that fails validation is **never written**. The store validates on
 * the way in *and* on the way out, because the file can be edited by hand while the
 * server runs, and an interpreter fed an unchecked document is exactly the surface
 * this module exists to keep shut. A file that no longer validates is reported with
 * its refusals and skipped; it does not stop the others from loading.
 *
 * Size is bounded before parsing: a 64 MiB "definition" is not a definition, and
 * the refusal names the bound rather than the parser failing with a stack.
 */

import fs from "node:fs";
import path from "node:path";

import { stateDir } from "../../paths.js";
import { shippedDefinitions } from "../definitions/shipped.js";
import { isRecord } from "../../json.js";
import { validateDefinition } from "./validate.js";
import {
  DEFINITION_MAX_BYTES,
  type DefinitionRefusal,
  type IndexerDefinition,
} from "./types.js";

const DIRECTORY = "definitions";
const SUFFIX = ".json";
/** A definition id is a slug, so it is also a safe file name; this is the belt. */
const SAFE_ID = /^[a-z0-9][a-z0-9._-]{1,63}$/;

export interface StoredDefinition {
  readonly definition: IndexerDefinition;
  /** Absolute path it was read from; a caller may show it, never trust it. */
  readonly file: string;
}

export interface BrokenDefinition {
  readonly file: string;
  readonly errors: readonly DefinitionRefusal[];
}

export interface DefinitionListing {
  readonly definitions: readonly StoredDefinition[];
  /** Files that exist and did not validate, with why. Never silently dropped. */
  readonly broken: readonly BrokenDefinition[];
}

export interface DefinitionStoreOptions {
  /** Overridden by a test; defaults to `<stateDir>/definitions`. */
  readonly directory?: string;
}

function directoryOf(options: DefinitionStoreOptions): string {
  return options.directory ?? path.join(stateDir(), DIRECTORY);
}

function assertSafeId(id: string): void {
  if (!SAFE_ID.test(id)) {
    throw new TypeError(`a definition id must be a slug (a-z, 0-9, dot, dash, underscore): ${JSON.stringify(id)}`);
  }
}

/**
 * Every stored definition, in id order, plus every file that would not load.
 *
 * A missing directory is an empty listing rather than an error: an install that
 * never added a definition is the normal state, not a broken one.
 */
export function listDefinitions(options: DefinitionStoreOptions = {}): DefinitionListing {
  const directory = directoryOf(options);
  let names: string[];
  try {
    names = fs.readdirSync(directory).filter((name) => name.endsWith(SUFFIX)).sort();
  } catch {
    return { definitions: [], broken: [] };
  }

  const definitions: StoredDefinition[] = [];
  const broken: BrokenDefinition[] = [];

  for (const name of names) {
    const file = path.join(directory, name);
    const read = readDefinitionFile(file);
    if (read.ok) definitions.push({ definition: read.definition, file });
    else broken.push({ file, errors: read.errors });
  }

  return { definitions, broken };
}

export type DefinitionRead =
  | { readonly ok: true; readonly definition: IndexerDefinition }
  | { readonly ok: false; readonly errors: readonly DefinitionRefusal[] };

/** Read one file: size, parse, validate. Each failure has its own refusal code. */
export function readDefinitionFile(file: string): DefinitionRead {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
  } catch {
    return {
      ok: false,
      errors: [{ field: "", code: "not-an-object", message: `${file} does not exist` }],
    };
  }
  if (!stat.isFile()) {
    return {
      ok: false,
      errors: [{ field: "", code: "not-an-object", message: `${file} is not a regular file` }],
    };
  }
  if (stat.size > DEFINITION_MAX_BYTES) {
    return {
      ok: false,
      errors: [
        {
          field: "",
          code: "bad-field",
          message: `${file} is ${stat.size} bytes; a definition may not exceed ${DEFINITION_MAX_BYTES}`,
        },
      ],
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
  } catch (error) {
    return {
      ok: false,
      errors: [{ field: "", code: "not-an-object", message: `${file} is not valid JSON: ${(error as Error).message}` }],
    };
  }

  const validated = validateDefinition(parsed);
  return validated.ok
    ? { ok: true, definition: validated.definition }
    : { ok: false, errors: validated.errors };
}

export function getDefinition(id: string, options: DefinitionStoreOptions = {}): DefinitionRead {
  if (!SAFE_ID.test(id)) {
    return {
      ok: false,
      errors: [{ field: "id", code: "bad-id", message: `not a definition id: ${JSON.stringify(id)}` }],
    };
  }
  const stored = readDefinitionFile(path.join(directoryOf(options), `${id}${SUFFIX}`));
  if (stored.ok) return stored;
  // A definition this build ships is a document too; a row created from the type
  // picker names it without anything being copied into the state directory. The
  // stored file wins where both exist, so an operator can override a shipped one.
  const shipped = shippedDefinitions().find((definition) => definition.id === id);
  if (shipped !== undefined) return { ok: true, definition: shipped };
  return stored;
}

/** Whether an id names a stored definition, without handing the document back. */
export type DefinitionStatus =
  | { readonly state: "ok" }
  | { readonly state: "missing" }
  | { readonly state: "invalid"; readonly errors: readonly DefinitionRefusal[] };

/**
 * The presence check a provider row needs: naming a definition that is not on
 * disk must be a refusal at write time, not a search that silently finds
 * nothing. It is a separate query from `getDefinition` because the caller has
 * no use for the document — only for whether the id resolves.
 */
export function definitionStatus(
  id: string,
  options: DefinitionStoreOptions = {},
): DefinitionStatus {
  if (typeof id !== "string" || !SAFE_ID.test(id)) return { state: "missing" };
  const file = path.join(directoryOf(options), `${id}${SUFFIX}`);
  let present = false;
  try {
    present = fs.statSync(file).isFile();
  } catch {
    present = false;
  }
  if (!present) {
    return shippedDefinitions().some((definition) => definition.id === id)
      ? { state: "ok" }
      : { state: "missing" };
  }
  const read = readDefinitionFile(file);
  return read.ok ? { state: "ok" } : { state: "invalid", errors: read.errors };
}

/**
 * Validate, then write.
 *
 * The write is refused unless the *validated* object serialises — not the caller's
 * document — so a definition with extra properties cannot be persisted through a
 * store that would then hand them back to a future interpreter.
 */
export function saveDefinition(
  value: unknown,
  options: DefinitionStoreOptions = {},
): { ok: true; definition: IndexerDefinition; file: string } | { ok: false; errors: readonly DefinitionRefusal[] } {
  const validated = validateDefinition(value);
  if (!validated.ok) return { ok: false, errors: validated.errors };

  const definition = validated.definition;
  assertSafeId(definition.id);

  const directory = directoryOf(options);
  fs.mkdirSync(directory, { recursive: true });
  const file = path.join(directory, `${definition.id}${SUFFIX}`);
  const serialised = `${JSON.stringify(definition, null, 2)}\n`;
  if (Buffer.byteLength(serialised) > DEFINITION_MAX_BYTES) {
    return {
      ok: false,
      errors: [
        {
          field: "",
          code: "bad-field",
          message: `the definition serialises to ${Buffer.byteLength(serialised)} bytes; the bound is ${DEFINITION_MAX_BYTES}`,
        },
      ],
    };
  }

  // Temp file in the same directory, then rename: the same discipline as a
  // wanted write, so a crash cannot leave a half-written definition.
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, serialised, "utf8");
  fs.renameSync(temporary, file);
  return { ok: true, definition, file };
}

/** Remove one definition. Returns false when there was nothing to remove. */
export function removeDefinition(id: string, options: DefinitionStoreOptions = {}): boolean {
  if (!SAFE_ID.test(id)) return false;
  try {
    fs.unlinkSync(path.join(directoryOf(options), `${id}${SUFFIX}`));
    return true;
  } catch {
    return false;
  }
}

/** A stored definition as a plain object, for a route that answers with it. */
export function definitionDocument(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}
