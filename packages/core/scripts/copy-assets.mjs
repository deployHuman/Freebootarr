/**
 * Put the data files beside the compiled JavaScript.
 *
 * `tsc` emits `.js` only: the indexer catalogue and the shipped site definitions
 * are JSON documents read at runtime relative to the module that uses them, so a
 * build without this copy produces a `dist/` whose catalogue is empty and whose
 * definition list is empty — with no error, because "no files" is a legitimate
 * state for both readers.
 */
import { cpSync, mkdirSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

mkdirSync(path.join(root, "dist/indexers/catalogue"), { recursive: true });
cpSync(
  path.join(root, "src/indexers/catalogue/entries.json"),
  path.join(root, "dist/indexers/catalogue/entries.json"),
);

// Only the documents: the folder also holds `shipped.ts`, which the compiler has
// already turned into `shipped.js`, and a README that is not runtime material.
const definitions = path.join(root, "src/indexers/definitions");
const target = path.join(root, "dist/indexers/definitions");
mkdirSync(target, { recursive: true });
for (const name of readdirSync(definitions)) {
  if (name.endsWith(".json")) cpSync(path.join(definitions, name), path.join(target, name));
}
