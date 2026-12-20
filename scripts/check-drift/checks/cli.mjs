import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import {
  ROOT, pass, warn, fail, run, git, tracked, untracked, allFiles,
  read, has, readTsTree, sourceFiles, features, featureChunks, settingsSource,
} from "../context.mjs";

export default function check() {
// ---------------------------------------------------------------------------
// G. CLI endpoints exist on the server; router modules have an e2e spec.
// ---------------------------------------------------------------------------

const cliCommandFiles = readdirSync(join(ROOT, "packages/cli/src/commands"))
  .filter((file) => file.endsWith(".ts"))
  .map((file) => `packages/cli/src/commands/${file}`);
const unresolvedEndpoints = [];
const endpoints = [];
for (const file of cliCommandFiles) {
  const text = read(file);
  const constants = new Map();
  for (const match of text.matchAll(/const\s+([A-Z][A-Z0-9_]*)\s*=\s*"([^"]+)"/g)) {
    constants.set(match[1], match[2]);
  }
  // Per command, not per file: a command that declares `available: false` names
  // an endpoint the server does not have *on purpose*, and the reason is written
  // beside it. Those are skipped here and documented in the command's own
  // summary, so the check does not demand a route the product deliberately lacks.
  for (const chunk of text.split(/\nexport const /)) {
    const unavailable = /available:\s*false/.test(chunk);
    for (const match of chunk.matchAll(/endpoint:\s*(?:"([^"]+)"|`([^`]+)`)/g)) {
      const raw = match[1] ?? match[2];
      if (!raw) continue;
      for (const part of raw.split("+")) {
        let value = part.trim();
        value = value.replace(/\$\{([A-Z][A-Z0-9_]*)\}/g, (_, name) => constants.get(name) ?? `\${${name}}`);
        value = value.replace(/^[A-Z]+\s+/, "").split("?")[0].trim();
        if (value.includes("${")) {
          // A dynamic action such as `/api/providers/:id/${action}` still has a
          // checkable prefix; only a placeholder before the prefix is unresolvable.
          if (/^\/api\/[A-Za-z0-9_.-]+/.test(value)) endpoints.push({ file, value, unavailable });
          else unresolvedEndpoints.push(`${file}: ${value}`);
          continue;
        }
        if (value.startsWith("/")) endpoints.push({ file, value, unavailable });
      }
    }
  }
}
// The mount point used to be where a route's path was written. It is not any
// more: a router module (`media.ts`, `held.ts`, `definitions.ts`) owns its own
// paths and `app.ts` mounts it with one line that names no path at all. So the
// server's copy of the surface is `app.ts` **plus every module beside it**, and a
// route only fails this check when no server file mentions its prefix.
const appMountSource = readTsTree("packages/server/src");
// Every **static segment**, not just the prefix. The old rule stopped at the
// first `/`, so `/api/setup/libraries` was checked only as `/api/setup` and a
// command aimed at a sub-route the server never declared passed while failing at
// run time. Stopping at the first `:placeholder` is not enough either: that still
// ignores everything after it, so `/api/plugins/:id/actviate` passed. A segment
// the server never spells anywhere is the bug this catches, and the segments a
// server builds dynamically (`${action}`) are already excluded as placeholders.
const missingPrefixes = [];
let checkedEndpoints = 0;
for (const { value, unavailable } of endpoints) {
  if (unavailable) continue;
  if (value === "/health" || value === "/api") continue;
  if (!/^\/api\//.test(value)) continue;
  checkedEndpoints += 1;
  const unmatched = value
    .split("/")
    .filter((segment) => segment !== "" && segment !== "api")
    .filter((segment) => !segment.startsWith(":") && !segment.includes("${"))
    .filter((segment) => !appMountSource.includes(segment));
  if (unmatched.length > 0) missingPrefixes.push(`${value} (${unmatched.join(", ")})`);
}
if (unresolvedEndpoints.length > 0) {
  warn("schema", `CLI endpoints a reviewer must resolve: ${unresolvedEndpoints.join(", ")}`);
}
if (missingPrefixes.length === 0) {
  pass("schema", `${checkedEndpoints} CLI endpoints name only segments the server spells, placeholders excluded`);
} else {
  fail("schema", `CLI endpoints naming a segment no server file spells: ${[...new Set(missingPrefixes)].join(", ")}`);
}

// ---------------------------------------------------------------------------
// G2. An argument declaration the parser and the body can both honour.
//
// Three bugs found by an audit of declaration→consumer pairs all had this shape:
// the CLI declared one thing and its own code read another. The parser keys an
// option by `ArgSpec.name` verbatim, so a missing `--` makes every lookup of
// `--flag` return undefined *and* makes the flag an unknown option; and a
// `type: "number"` option read with `args.string` yields the string the user
// typed, never the number the declaration promised.
// ---------------------------------------------------------------------------

const argProblems = [];
let argSpecsChecked = 0;
for (const file of cliCommandFiles) {
  const text = read(file);
  // An ArgSpec always declares `required` (or `positional`) and a `type`; a
  // command definition declares `summary`/`endpoint`/`args` instead. Matching on
  // `name:` alone also matched the command objects, whose nested specs made the
  // first version of this check report 23 false failures.
  for (const match of text.matchAll(/\{\s*name:\s*"([^"]+)",\s*(?:required|positional)[\s\S]{0,200}?\}/g)) {
    const name = match[1];
    const spec = match[0];
    if (/positional:\s*true/.test(spec)) continue;
    if (!/type:/.test(spec)) continue;
    argSpecsChecked += 1;
    if (!name.startsWith("--")) {
      argProblems.push(`${file}: "${name}" is not prefixed with --, so the parser keys it "${name}" and every "${name}" lookup misses`);
      continue;
    }
    if (/type:\s*"number"/.test(spec)) {
      const asString = new RegExp(`args\\.string\\(\\s*"${name}"`).test(text);
      const asNumber = new RegExp(`args\\.number\\(\\s*"${name}"`).test(text);
      if (asString && !asNumber) {
        argProblems.push(`${file}: ${name} is declared number and read with args.string`);
      }
    }
  }
}
if (argProblems.length === 0) {
  pass("schema", `${argSpecsChecked} CLI arguments are prefixed and read at the type they declare`);
} else {
  fail("schema", `CLI arguments its own code cannot read: ${[...new Set(argProblems)].join(" | ")}`);
}

// A provider field the registry declares, the adapter reads, the dashboard
// renders — and the CLI cannot set — is a dashboard action with no terminal
// equivalent. `downloadDir` sat in that gap because nothing compared the two.
// Secret fields are excluded: they are all written through the generic
// `--secret field=value`, so they have no flag of their own by design.
const implementationSource = read("packages/core/src/registry/implementations.ts");
const secretBlocks = [...implementationSource.matchAll(/ProviderSecretSpec\[\]\s*=\s*\[[\s\S]*?\n\];/g)].map(
  (match) => match[0],
);
const secretFields = new Set(
  secretBlocks.flatMap((block) => [...block.matchAll(/field:\s*"([^"]+)"/g)].map((match) => match[1])),
);
const providersCli = read("packages/cli/src/commands/providers.ts");
const declaredSettingFields = [...new Set(
  [...implementationSource.matchAll(/\{\s*field:\s*"([^"]+)"/g)].map((match) => match[1]),
)].filter((field) => !secretFields.has(field));
const settingsFromBody = /function settingsFrom\([\s\S]*?\n\}/.exec(providersCli)?.[0] ?? "";
const unsettableSettingFields = declaredSettingFields.filter(
  (field) => !new RegExp(`settings\\.${field}\\s*=`).test(settingsFromBody),
);
if (unsettableSettingFields.length === 0) {
  pass("solid", `all ${declaredSettingFields.length} non-secret provider settings fields are settable from the CLI (${secretFields.size} secret fields use --secret)`);
} else {
  fail("solid", `provider settings the dashboard can set and the CLI cannot: ${unsettableSettingFields.join(", ")}`);
}

const appSource = read("packages/server/src/app.ts");
const routerImports = [...appSource.matchAll(/import\s*\{[^}]*handle([A-Za-z]+)[^}]*\}\s*from\s*"\.\/([^"]+)\.js"/g)].map(
  (match) => ({ handler: match[1], module: match[2] }),
);
const e2eFiles = readdirSync(join(ROOT, "packages/server/tests"))
  .filter((file) => /^e2e-.*\.test\.ts$/.test(file))
  .map((file) => `packages/server/tests/${file}`);
const e2eText = e2eFiles.map((file) => read(file)).join("\n");
const uncoveredRouters = [];
for (const router of routerImports) {
  const modulePath = `packages/server/src/${router.module}.ts`;
  if (!has(modulePath)) continue;
  const moduleText = read(modulePath);
  const routes = [...new Set([...moduleText.matchAll(/["'`](\/api\/[A-Za-z0-9_:/.-]+)["'`]/g)].map((match) => match[1]))];
  const named = e2eFiles.some((file) => basename(file).includes(router.module.replace(/-/g, "")));
  const covered = named || routes.some((route) => e2eText.includes(route));
  if (!covered) uncoveredRouters.push(router.module);
}
if (uncoveredRouters.length === 0) {
  pass("schema", `every mounted router module has an e2e spec (${routerImports.length} modules)`);
} else {
  warn("schema", `router modules with no matching e2e spec: ${[...new Set(uncoveredRouters)].join(", ")}`);
}


}
