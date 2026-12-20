/**
 * The site definitions this build ships, as implementations a form can offer.
 *
 * A definition on disk is data; a person adding an indexer needs a *choice* — a
 * name, the credential its login or API wants, and no `definitionId` to type.
 * This module is the seam between the two: it reads every validated file under
 * `definitions/` once and describes it the way every other adapter is described,
 * `adapter: "definition"` with the file's own protocol and privacy.
 *
 * The file is the source of truth. A definition that does not validate is
 * reported to the operator through the existing definitions listing; here it is
 * skipped, because a descriptor built from a document that does not validate is
 * a form that cannot produce a working row.
 */

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { validateDefinition } from "../definition/validate.js";
import type { IndexerDefinition } from "../definition/types.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** Read once: 86 documents, each validated, on the first ask. */
let cache: readonly IndexerDefinition[] | null = null;

/** Every shipped definition that validates, in id order. */
export function shippedDefinitions(): readonly IndexerDefinition[] {
  if (cache !== null) return cache;
  const definitions: IndexerDefinition[] = [];
  let names: string[];
  try {
    names = readdirSync(HERE).filter((name) => name.endsWith(".json")).sort();
  } catch {
    // Built without the folder: an empty set is honest, and the generic
    // "Stored site definition" implementation still works.
    names = [];
  }
  for (const name of names) {
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(path.join(HERE, name), "utf8"));
    } catch {
      continue;
    }
    const result = validateDefinition(raw);
    if (result.ok) definitions.push(result.definition);
  }
  cache = Object.freeze(definitions);
  return cache;
}
