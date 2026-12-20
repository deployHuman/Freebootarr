import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import {
  ROOT, pass, warn, fail, run, git, tracked, untracked, allFiles,
  read, has, readTsTree, sourceFiles, features, featureChunks, settingsSource,
} from "../context.mjs";

export default function check() {
// ---------------------------------------------------------------------------
// O. Module and class size ratchet.
// ---------------------------------------------------------------------------
//
// A god object is a design smell, not a line count, but the line count is the
// cheap tripwire that makes the smell visible before it becomes a rewrite. The
// ceilings are deliberately mechanical and leave a safe margin below the old
// 800/600/25 boundary: a 700-line module and a 500-line / 20-method class are
// the review boundary; split by responsibility instead of raising the number.
// Legacy ceilings may only fall, and an entry whose module has dropped below
// the limit is stale and must be deleted.

const MODULE_LINE_LIMIT = 700;
const CLASS_LINE_LIMIT = 500;
const CLASS_METHOD_LIMIT = 20;
const LEGACY_MODULE_LIMITS = new Map([]);
const LEGACY_CLASS_LIMITS = new Map([]);
const shapeFiles = sourceFiles.filter(
  (file) =>
    (/^packages\/(?:core|server|cli)\/src\//.test(file) || /^packages\/ui\/(?:app|components|lib)\//.test(file)) &&
    !file.includes("/tests/") &&
    !file.endsWith(".d.ts"),
);
const lineCountOf = (text) => {
  if (text.length === 0) return 0;
  return text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
};
const classHeaderShape = /^(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/;
const classMethodShape =
  /^\s{2}(?:(?:public|private|protected|static|readonly|override|abstract|async|declare)\s+)*(?:get\s+|set\s+)?(#?[A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(/;
const shapeProblems = [];
let classCount = 0;
for (const file of shapeFiles) {
  const text = read(file);
  const lineCount = lineCountOf(text);
  if (lineCount > MODULE_LINE_LIMIT) {
    const ceiling = LEGACY_MODULE_LIMITS.get(file);
    if (ceiling === undefined) {
      shapeProblems.push(`${file} is ${lineCount} lines (limit ${MODULE_LINE_LIMIT})`);
    } else if (lineCount > ceiling) {
      shapeProblems.push(`${file} grew to ${lineCount} lines (legacy ceiling ${ceiling})`);
    }
  }
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  for (let index = 0; index < lines.length; index += 1) {
    const header = classHeaderShape.exec(lines[index] ?? "");
    if (header === null) continue;
    classCount += 1;
    let end = index;
    while (end + 1 < lines.length && !lines[end + 1].startsWith("}")) end += 1;
    let methods = 0;
    for (let cursor = index + 1; cursor <= end; cursor += 1) {
      const method = classMethodShape.exec(lines[cursor] ?? "");
      if (method !== null && method[1] !== "constructor") methods += 1;
    }
    const classLines = end - index + 1;
    if (classLines <= CLASS_LINE_LIMIT && methods <= CLASS_METHOD_LIMIT) continue;
    const key = `${file}#${header[1]}`;
    const ceiling = LEGACY_CLASS_LIMITS.get(key);
    if (ceiling === undefined) {
      shapeProblems.push(`${key} is ${classLines} lines / ${methods} methods (limit ${CLASS_LINE_LIMIT}/${CLASS_METHOD_LIMIT})`);
    } else if (classLines > ceiling.lines || methods > ceiling.methods) {
      shapeProblems.push(`${key} grew to ${classLines} lines / ${methods} methods (legacy ceiling ${ceiling.lines}/${ceiling.methods})`);
    }
  }
}
for (const [file] of LEGACY_MODULE_LIMITS) {
  if (!has(file) || lineCountOf(read(file)) <= MODULE_LINE_LIMIT) {
    shapeProblems.push(`${file} no longer needs a legacy module ceiling — delete the entry`);
  }
}
for (const [key, ceiling] of LEGACY_CLASS_LIMITS) {
  const [file] = key.split("#");
  if (!has(file)) {
    shapeProblems.push(`${key} no longer exists — delete the legacy class ceiling`);
    continue;
  }
  const lines = read(file).split("\n");
  if (lines.at(-1) === "") lines.pop();
  let found = false;
  for (let index = 0; index < lines.length; index += 1) {
    const header = classHeaderShape.exec(lines[index] ?? "");
    if (header === null || `${file}#${header[1]}` !== key) continue;
    found = true;
    let end = index;
    while (end + 1 < lines.length && !lines[end + 1].startsWith("}")) end += 1;
    let methods = 0;
    for (let cursor = index + 1; cursor <= end; cursor += 1) {
      const method = classMethodShape.exec(lines[cursor] ?? "");
      if (method !== null && method[1] !== "constructor") methods += 1;
    }
    if (end - index + 1 <= CLASS_LINE_LIMIT && methods <= CLASS_METHOD_LIMIT) {
      shapeProblems.push(`${key} no longer needs a legacy ceiling — delete the entry`);
    } else if (end - index + 1 < ceiling.lines || methods < ceiling.methods) {
      shapeProblems.push(`${key} is below its legacy ceiling ${ceiling.lines}/${ceiling.methods} — lower the ceiling`);
    }
  }
  if (!found) shapeProblems.push(`${key} could not be found — delete the legacy class ceiling`);
}
if (shapeProblems.length === 0) {
  pass(
    "solid",
    `${shapeFiles.length} source modules stay <= ${MODULE_LINE_LIMIT} lines; ${classCount} classes stay <= ${CLASS_LINE_LIMIT} lines / ${CLASS_METHOD_LIMIT} methods (${LEGACY_MODULE_LIMITS.size + LEGACY_CLASS_LIMITS.size} legacy ceilings)`,
  );
} else {
  fail(
    "solid",
    `god-object ratchet: ${shapeProblems.join(" | ")} — split by responsibility; do not raise the ceiling`,
  );
}


}
