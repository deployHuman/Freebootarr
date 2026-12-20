#!/usr/bin/env bash
#
# Deterministic drift checks for this tree.
#
# No network, no compile, no test run. Reads tracked files and `git` metadata,
# then prints one PASS/WARN/FAIL line per check and a summary. Exit is 0 when
# there is no FAIL, 1 on FAIL, 2 on bad usage. A WARN is not a pass: it is a
# finding a reviewer must read.
#
# Usage:
#   scripts/check-drift.sh
#
# The node program below is embedded on purpose: this is one file with no
# dependency beyond node, git and the files in this repository.
#
# Allowlists live beside the check they narrow, with a reason and a date. Do not
# add a broad path to silence a family; fix the drift or record the exception.

set -uo pipefail

cd "$(dirname "$0")/.." || exit 2

while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help)
      sed -n '3,17p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "check-drift: unknown argument: $1" >&2
      exit 2
      ;;
  esac
done

exec node --input-type=module - <<'NODE'
// Draft helper for scripts/check-drift.sh. Removed after the final script is embedded.
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { basename, dirname, join, relative, resolve } from "node:path";

const ROOT = process.cwd();
const results = [];
const add = (level, family, message) => results.push({ level, family, message });
const pass = (family, message) => add("PASS", family, message);
const warn = (family, message) => add("WARN", family, message);
const fail = (family, message) => add("FAIL", family, message);

function run(command, args) {
  try {
    return execFileSync(command, args, {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 32 * 1024 * 1024,
    });
  } catch (error) {
    return typeof error.stdout === "string" ? error.stdout : "";
  }
}
const git = (...args) => run("git", args).trimEnd();
const tracked = git("ls-files", "-z").split("\0").filter(Boolean);
const untracked = git("ls-files", "--others", "--exclude-standard", "-z").split("\0").filter(Boolean);
const allFiles = [...tracked, ...untracked];
const read = (path) => readFileSync(join(ROOT, path), "utf8");
const has = (path) => existsSync(join(ROOT, path));
function readTsTree(dir) {
  if (!has(dir)) return "";
  return readdirSync(join(ROOT, dir), { withFileTypes: true })
    .sort((left, right) => left.name.localeCompare(right.name))
    .flatMap((entry) => {
      const child = `${dir}/${entry.name}`;
      if (entry.isDirectory()) return [readTsTree(child)];
      return entry.name.endsWith(".ts") ? [read(child)] : [];
    })
    .join("\n");
}

// ---------------------------------------------------------------------------
// A. Repository hygiene: what must never be tracked, and secrets.
// ---------------------------------------------------------------------------

const FORBIDDEN = [
  ["research/", "reference clones and notes are untracked by design"],
  [".state/", "runtime state is machine-local"],
];
const forbiddenTracked = tracked.filter((file) =>
  FORBIDDEN.some(([prefix]) => file === prefix.replace(/\/$/, "") || file.startsWith(prefix)),
);
if (forbiddenTracked.length === 0) {
  pass("security", "no forbidden path is tracked (research/, .state/)");
} else {
  fail("security", `forbidden paths are tracked: ${forbiddenTracked.join(", ")}`);
}

const ignore = has(".gitignore") ? read(".gitignore") : "";
const requiredIgnores = [
  ["research/", "research clones"],
  [".state/", "runtime state"],
];
const missingIgnores = requiredIgnores.filter(([entry]) => !ignore.includes(entry));
if (missingIgnores.length === 0) {
  pass("security", ".gitignore still holds every non-negotiable exclusion");
} else {
  fail("security", `.gitignore lost: ${missingIgnores.map(([entry]) => entry).join(", ")}`);
}

const envTracked = tracked.filter((file) => /(^|\/)\.env(\.|$)/.test(file) && !/\.env\.example$/.test(file));
if (envTracked.length === 0) {
  pass("security", "no .env file is tracked");
} else {
  fail("security", `tracked environment files: ${envTracked.join(", ")}`);
}

const highConfidenceSecret =
  /(AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{22,}|xox[baprs]-[A-Za-z0-9-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/;
const genericSecret =
  /(api[_-]?key|apikey|secret|password|passwd|token)[ \t]*[:=][ \t]*["'][A-Za-z0-9_./+=-]{20,}["']/;
// Allowlist: obvious test fixtures only ("not-a-real-password-...",
// "fixture-password-...", "correct-horse-battery-staple", example.com hosts,
// redacted/placeholder/dummy words, and interpolated values). Reason: the
// repository's tests use deliberately non-secret strings; the high-confidence
// patterns above still run everywhere, including tests. Source: the five
// fixture hits present on 2026-12-05; a real-looking value stays a FAIL.
// Recorded 2026-12-05.
const fixtureWords =
  /(not-a-real|fixture-|correct-horse|example\.com|redacted|placeholder|dummy|changeme|test-only|test-secret|test-password|<[^>]+>|\$\{)/i;
const highHits = [];
const genericHits = [];
for (const file of tracked) {
  if (file === "package-lock.json" || file.endsWith(".lock")) continue;
  let text;
  try {
    text = readFileSync(join(ROOT, file), "utf8");
  } catch {
    continue;
  }
  if (text.includes("\0")) continue;
  text.split("\n").forEach((line, index) => {
    if (highConfidenceSecret.test(line)) highHits.push(`${file}:${index + 1}: ${line.trim()}`);
    else if (genericSecret.test(line) && !fixtureWords.test(line)) {
      genericHits.push(`${file}:${index + 1}: ${line.trim()}`);
    }
  });
}
if (highHits.length === 0) {
  pass("security", "no high-confidence credential pattern in tracked files");
} else {
  fail("security", `credential-shaped strings in tracked files: ${highHits.slice(0, 5).join(" | ")}`);
}
if (genericHits.length === 0) {
  pass("security", "no generic key/password/token assignment outside the fixture allowlist");
} else {
  fail("security", `key/password/token assignment needs review: ${genericHits.slice(0, 5).join(" | ")}`);
}

// Allowlist: "/home/user/", "/Users/example/" and "C:\Users\user\" are
// documentation examples, not real host paths. Reason: a README has to show
// the shape; a real username, home directory or mounted volume is still a
// FAIL. Recorded 2026-12-05.
const hostPath = /(\/home\/[a-z0-9._-]+\/|\/Users\/[A-Za-z0-9._-]+\/|[A-Za-z]:\\Users\\|\/volume[0-9]+\/)/;
const hostExamples = /(\/home\/(user|example|you)\/|\/Users\/(user|example|you)\/|[A-Za-z]:\\Users\\(user|example)\\)/i;
const hostHits = [];
for (const file of tracked) {
  if (file === "package-lock.json") continue;
  let text;
  try {
    text = readFileSync(join(ROOT, file), "utf8");
  } catch {
    continue;
  }
  if (text.includes("\0")) continue;
  text.split("\n").forEach((line, index) => {
    if (hostPath.test(line) && !hostExamples.test(line)) hostHits.push(`${file}:${index + 1}`);
  });
}
if (hostHits.length === 0) {
  pass("security", "no host-specific absolute path in tracked files");
} else {
  fail("security", `host-specific paths in tracked files: ${hostHits.join(", ")}`);
}

const urlCredential = /https?:\/\/[^/\s:@]+:[^/\s@]+@/;
const urlHits = [];
for (const file of tracked) {
  if (file === "package-lock.json") continue;
  let text;
  try {
    text = readFileSync(join(ROOT, file), "utf8");
  } catch {
    continue;
  }
  if (text.includes("\0")) continue;
  text.split("\n").forEach((line, index) => {
    // Allowlist: example/localhost hosts and the "user:pass@host" documentation
  // shape. Reason: they are not credentials; a token or password in a real URL
  // remains a WARN for review. Recorded 2026-12-05.
  if (urlCredential.test(line) && !/(example|localhost|@host\b|redacted|user:pass)/i.test(line)) {
      urlHits.push(`${file}:${index + 1}`);
    }
  });
}
if (urlHits.length === 0) {
  pass("security", "no credential-bearing URL outside test fixtures");
} else {
  warn("security", `credential-shaped URL (review): ${urlHits.join(", ")}`);
}

const toolDirs = readdirSync(ROOT).filter((entry) =>
  /^(\.kilo|\.cursor|\.claude|\.continue|\.windsurf|\.codeium|\.aider)/.test(entry),
);
if (toolDirs.length === 0) {
  pass("security", "no stray tool-specific agent directory in the working tree");
} else {
  warn("security", `stray tool directory present (untracked): ${toolDirs.join(", ")}`);
}

// ---------------------------------------------------------------------------
// B. Dependency direction and the one-writer rule.
// ---------------------------------------------------------------------------

const sourceFiles = allFiles.filter((file) => /\.(ts|tsx|mjs|js)$/.test(file) && !file.includes("/dist/"));
const coreToServer = sourceFiles.filter(
  (file) => file.startsWith("packages/core/") && /(from|require\()\s*["']@freebootarr\/(server|ui|cli)["']/.test(read(file)),
);
if (coreToServer.length === 0) {
  pass("solid", "core imports no server, ui or cli module");
} else {
  fail("solid", `core imports a downstream package: ${coreToServer.join(", ")}`);
}

const uiToCore = sourceFiles.filter(
  (file) =>
    (file.startsWith("packages/ui/") || file.startsWith("packages/cli/")) &&
    /(from|require\()\s*["']@freebootarr\/core["']/.test(read(file)),
);
if (uiToCore.length === 0) {
  pass("solid", "ui and cli stay behind HTTP; neither imports core");
} else {
  fail("solid", `a client imports core: ${uiToCore.join(", ")}`);
}

// One database writer. Migrations from another app are read over HTTP, never
// by opening that app's SQLite file, so there is no foreign-database exception.
const sqliteOutsideDb = sourceFiles.filter(
  (file) =>
    !file.startsWith("packages/core/tests/") &&
    file !== "packages/core/src/db.ts" &&
    /\bfrom\s*["']node:sqlite["']|\brequire\s*\(\s*["']node:sqlite["']\s*\)/.test(read(file)),
);
if (sqliteOutsideDb.length === 0) {
  pass("solid", "node:sqlite is opened only by packages/core/src/db.ts");
} else {
  fail("solid", `a second module imports node:sqlite: ${sqliteOutsideDb.join(", ")}`);
}

const uiFetch = sourceFiles.filter(
  (file) =>
    file.startsWith("packages/ui/") &&
    !file.includes("/tests/") &&
    file !== "packages/ui/lib/api.ts" &&
    /\bfetch\s*\(|new\s+XMLHttpRequest/.test(read(file)),
);
if (uiFetch.length === 0) {
  pass("solid", "the dashboard calls the HTTP API through one client (lib/api.ts)");
} else {
  fail("solid", `direct transport outside lib/api.ts: ${uiFetch.join(", ")}`);
}

const serverDbCalls = sourceFiles.filter(
  (file) =>
    file.startsWith("packages/server/src/") &&
    !file.includes("/tests/") &&
    /\bdb\(\)|node:sqlite|\.prepare\(/.test(read(file)),
);
if (serverDbCalls.length === 0) {
  pass("solid", "the route layer holds no SQL; it calls core services");
} else {
  warn("solid", `server module opens or queries the database directly (route vs service): ${serverDbCalls.join(", ")}`);
}

// ---------------------------------------------------------------------------
// The persistence gateway, as a ratchet rather than a wish.
//
// `db.ts` owns the single SQLite connection, and `persist/**` is the home the
// store convention names. Everything else that imports the *connection* is a
// second door: not a second writer (nothing opens a second connection), but a
// place where the rule is enforced by whoever edits the file rather than by the
// tree.
//
// The list below is the burn-down. It may only shrink: a new entry fails the
// check, and an entry that no longer imports the connection also fails, so the
// list cannot quietly describe a tree that no longer exists. Growing it on
// purpose is a decision that has to be written here, next to the reason.
//
// Importing only `stateDir`/`dbPath` is not a door and never was — those live in
// `paths.ts`, so a module that needs a location says so without importing the
// writer.
const CONNECTION_BINDINGS = new Set(["db", "tx", "txWith", "userVersion"]);
const persistenceDoors = [];
for (const file of sourceFiles) {
  if (!file.startsWith("packages/core/src/")) continue;
  if (file === "packages/core/src/db.ts" || file === "packages/core/src/migrations.ts") continue;
  if (file.startsWith("packages/core/src/persist/")) continue;
  // Every import of `db.js`, not just the first: a module that already borrowed
  // `stateDir` would otherwise hide a second statement that reaches the
  // connection, which is exactly how this rule would stop working without
  // anyone noticing.
  const imports = [...read(file).matchAll(/import\s*\{([^}]*)\}\s*from\s*"[^"]*\/db\.js"/g)];
  const reachesConnection = imports.some((match) =>
    match[1]
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0 && !entry.startsWith("type "))
      // `db as connection` is the same door with a different label.
      .map((binding) => binding.split(/\s+as\s+/)[0])
      .some((binding) => CONNECTION_BINDINGS.has(binding)),
  );
  if (reachesConnection) {
    persistenceDoors.push(file.replace("packages/core/src/", ""));
  }
}
persistenceDoors.sort();
// The burn-down. Each line is a module that still imports the connection; group
// by group they move into `persist/` and the line goes with them.
const ALLOWED_PERSISTENCE_DOORS = [
  // Permanent, and the only entry that will ever be justified: this module *is*
  // the database log sink. Moving it into persist/ would make persist/ depend on
  // the logger it is supposed to serve.
  "logs/sink-db.ts",
];
const newDoors = persistenceDoors.filter((door) => !ALLOWED_PERSISTENCE_DOORS.includes(door));
const closedDoors = ALLOWED_PERSISTENCE_DOORS.filter((door) => !persistenceDoors.includes(door));
if (newDoors.length === 0 && closedDoors.length === 0) {
  pass("solid", `the persistence burn-down holds at ${persistenceDoors.length} modules importing db.js outside persist/ (allowlist is current; ${persistenceDoors.length === 0 ? "the gateway is the only door" : "each line leaves with its module"})`);
} else if (newDoors.length > 0) {
  fail("solid", `a new module imports the db connection outside persist/: ${newDoors.join(", ")} — move it into persist/ or add it to ALLOWED_PERSISTENCE_DOORS with a reason`);
} else {
  fail("solid", `the persistence allowlist names modules that no longer import db.js: ${closedDoors.join(", ")} — delete the entry, the burn-down is real`);
}

const researchImports = sourceFiles.filter((file) => /(from|require\()\s*["'][^"']*research\//.test(read(file)));
if (researchImports.length === 0) {
  pass("security", "no source file imports from research/");
} else {
  fail("security", `source imports research/: ${researchImports.join(", ")}`);
}

// ---------------------------------------------------------------------------
// C. Migrations.
// ---------------------------------------------------------------------------

const migrations = readdirSync(join(ROOT, "packages/core/migrations"))
  .filter((file) => file.endsWith(".sql"))
  .sort();
const migrationProblems = [];
migrations.forEach((file, index) => {
  const expected = String(index + 1).padStart(4, "0");
  if (!new RegExp(`^${expected}-.+\\.sql$`).test(file)) {
    migrationProblems.push(`${file} (expected ${expected}-*.sql)`);
  }
});
if (migrationProblems.length === 0) {
  pass("schema", `${migrations.length} migrations are contiguous from 0001`);
} else {
  fail("schema", `migration numbering: ${migrationProblems.join(", ")}`);
}

// A committed migration is frozen. The runner applies by `user_version`, so an
// install already past a file never runs it again: an edit reaches fresh
// databases only, and two installs of one version then hold different schemas.
// The first committed blob of each file is the reference, compared with HEAD's
// blob and with the file on disk. `--no-renames` makes a rename an add, so a
// renamed file is compared with its new name's first commit and the numbering
// check above owns the rename itself. A file never committed is still a draft.
//
// The pre-release chain was squashed into 0001-initial-schema.sql; until the
// publication history rewrite makes that file the first commit, it is compared
// with the recorded blob below. New migrations (0002+) still freeze against
// their own first commit. Re-squashing the baseline updates this blob with it.
const MIGRATIONS_DIR = "packages/core/migrations";
const BASELINE_MIGRATION = "0001-initial-schema.sql";
const BASELINE_BLOB = "23ff5c960cf512b8495e0db8a0ffcba534df84af";
const firstAdds = new Map();
let addCommit = null;
for (const line of git("log", "--no-renames", "--diff-filter=A", "--format=@%H", "--name-only", "--", MIGRATIONS_DIR).split("\n")) {
  if (line.startsWith("@")) addCommit = line.slice(1);
  else if (line.endsWith(".sql") && addCommit !== null) firstAdds.set(line, addCommit);
}
const committedMigrations = migrations
  .map((file) => `${MIGRATIONS_DIR}/${file}`)
  .filter((path) => firstAdds.has(path));
const headBlobs = new Map(
  git("ls-tree", "HEAD", `${MIGRATIONS_DIR}/`)
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [meta, path] = line.split("\t");
      return [path, meta.split(" ")[2]];
    }),
);
const originalBlobs = committedMigrations.length === 0
  ? []
  : git("rev-parse", ...committedMigrations.map((path) => `${firstAdds.get(path)}:${path}`)).split("\n");
const diskBlobs = committedMigrations.length === 0
  ? []
  : git("hash-object", "--", ...committedMigrations).split("\n");
const baselinePath = `${MIGRATIONS_DIR}/${BASELINE_MIGRATION}`;
let baselineMatches = false;
const rewrittenMigrations = committedMigrations.flatMap((path, index) => {
  const original = originalBlobs[index];
  const head = headBlobs.get(path);
  const disk = diskBlobs[index];
  if (path === baselinePath && disk === BASELINE_BLOB && (head === BASELINE_BLOB || head === original)) {
    baselineMatches = true;
    return [];
  }
  const where = [];
  if (head !== original) where.push("HEAD");
  if (disk !== original) where.push("working tree");
  return where.length === 0 ? [] : [`${path.slice(MIGRATIONS_DIR.length + 1)} (${where.join(" and ")} ${where.length === 1 ? "differs" : "differ"} from ${firstAdds.get(path).slice(0, 7)})`];
});
if (committedMigrations.length === 0) {
  warn("schema", "no committed migration was found in git history; immutability is unchecked");
} else if (rewrittenMigrations.length === 0) {
  if (baselineMatches && committedMigrations.length === 1) {
    pass("schema", `${BASELINE_MIGRATION} matches the recorded baseline blob`);
  } else if (baselineMatches) {
    pass(
      "schema",
      `${committedMigrations.length - 1} committed migrations are byte-identical to their first commit; ${BASELINE_MIGRATION} matches the recorded baseline blob`,
    );
  } else {
    pass("schema", `${committedMigrations.length} committed migrations are byte-identical to their first commit`);
  }
} else {
  fail(
    "schema",
    `a committed migration was rewritten: ${rewrittenMigrations.join(", ")} — revert it and put the change in a new numbered migration`,
  );
}

// ---------------------------------------------------------------------------
// D. Markdown links, the reference index and the skills map.
// ---------------------------------------------------------------------------

const markdown = allFiles.filter((file) => file.endsWith(".md"));
const brokenLinks = [];
let linkCount = 0;
for (const file of markdown) {
  let text;
  try {
    text = read(file);
  } catch {
    continue;
  }
  const linkPattern = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  let match;
  while ((match = linkPattern.exec(text)) !== null) {
    let target = match[1];
    if (/^(https?:|mailto:|tel:|#)/i.test(target)) continue;
    if (target.startsWith("<") && target.endsWith(">")) target = target.slice(1, -1);
    target = target.split("#")[0];
    if (!target) continue;
    try {
      target = decodeURIComponent(target);
    } catch {
      // Keep the literal target; the failure below is the useful signal.
    }
    linkCount += 1;
    const targetPath = target.startsWith("/")
      ? join(ROOT, target.slice(1))
      : resolve(ROOT, dirname(file), target);
    if (!existsSync(targetPath)) brokenLinks.push(`${file} -> ${match[1]}`);
  }
}
if (brokenLinks.length === 0) {
  pass("docs", `${linkCount} relative markdown links resolve`);
} else {
  fail("docs", `broken relative markdown links: ${brokenLinks.slice(0, 10).join(" | ")}`);
}

const referenceDir = join(ROOT, "docs/reference");
const referenceFiles = readdirSync(referenceDir)
  .filter((file) => file.endsWith(".md") && file !== "README.md")
  .sort();
const referenceIndex = read("docs/reference/README.md");
const missingIndex = referenceFiles.filter((file) => !referenceIndex.includes(`](${file})`));
if (missingIndex.length === 0) {
  pass("docs", "every docs/reference conclusion has an index row");
} else {
  warn("docs", `docs/reference/README.md has no row for: ${missingIndex.join(", ")} (add the index row)`);
}

// ---------------------------------------------------------------------------
// E. The feature matrix, its routes and its documents.
// ---------------------------------------------------------------------------

const featuresSource = read("packages/server/src/features.ts");
const featureChunks = featuresSource.slice(featuresSource.indexOf("export const FEATURES")).split(/\n  \},\n/);
const features = [];
for (const chunk of featureChunks) {
  const id = /id:\s*"([^"]+)"/.exec(chunk)?.[1];
  if (!id) continue;
  features.push({
    id,
    status: /status:\s*"(ready|partial|planned)"/.exec(chunk)?.[1],
    route: /route:\s*"([^"]+)"/.exec(chunk)?.[1],
    doc: /doc:\s*"([^"]+)"/.exec(chunk)?.[1],
  });
}
// `blockedBy` is documented as "the thing that must exist before this can be
// built", so a `ready` row carrying one contradicts the field's own contract, and
// a `partial` row with no reason is a status tick nobody can act on. Two rows were
// both at once — `ready` with a stale blocker — which is how a matrix stops being
// worth reading.
const statusContractProblems = [];
for (const chunk of featureChunks) {
  const id = /id:\s*"([^"]+)"/.exec(chunk)?.[1];
  if (!id) continue;
  const status = /status:\s*"(ready|partial|planned)"/.exec(chunk)?.[1];
  const blocked = /blockedBy:/.test(chunk);
  if (status === "ready" && blocked) {
    statusContractProblems.push(`${id}: ready but carries blockedBy`);
  }
  if (status === "partial" && !blocked) {
    statusContractProblems.push(`${id}: partial but names no blocker`);
  }
}
if (statusContractProblems.length === 0) {
  pass("schema", `every feature status agrees with its own blockedBy (${features.length} rows)`);
} else {
  fail(
    "schema",
    `feature rows whose status contradicts blockedBy: ${statusContractProblems.join(" | ")} — a ready row has no blocker, and a partial row names one`,
  );
}

const malformedFeatures = features.filter((entry) => !entry.status);
if (malformedFeatures.length === 0) {
  pass("schema", `${features.length} feature rows carry an id and a status`);
} else {
  fail("schema", `feature rows with no status: ${malformedFeatures.map((entry) => entry.id).join(", ")}`);
}
const badRoutes = [];
const badDocs = [];
for (const feature of features.filter((entry) => entry.status === "ready")) {
  if (feature.route) {
    const page =
      feature.route === "/"
        ? "packages/ui/app/page.tsx"
        : `packages/ui/app${feature.route.replace(/\/$/, "")}/page.tsx`;
    if (!has(page)) {
      const mounted = read("packages/server/src/app.ts").includes(`"${feature.route}"`);
      if (!mounted) badRoutes.push(`${feature.id} -> ${feature.route}`);
    }
  }
  if (feature.doc && !has(feature.doc)) badDocs.push(`${feature.id} -> ${feature.doc}`);
}
if (badRoutes.length === 0) {
  pass("ia", `${features.filter((entry) => entry.status === "ready" && entry.route).length} ready feature routes resolve to a page or mounted route`);
} else {
  fail("ia", `ready feature routes with no page and no mount: ${badRoutes.join(", ")}`);
}
if (badDocs.length === 0) {
  pass("docs", "every declared feature document exists");
} else {
  fail("docs", `feature documents missing: ${badDocs.join(", ")}`);
}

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

// ---------------------------------------------------------------------------
// H. Settings metadata: every leaf is described, and the spec says how.
// ---------------------------------------------------------------------------

const configFiles = readTsTree("packages/core/src/config");
const configKeys = new Set(
  [...configFiles.matchAll(/(?:num|bool|en|textOf)\(\s*"([a-z]+(?:\.[a-z_]+)+)"/g)].map((match) => match[1]),
);
// The settings surface lives in `settings.ts` plus `settings/specs.ts` and
// `settings/resolve.ts`. Reading it as one text keeps this check about the
// *content* of the surface rather than about which file a block currently sits
// in — the surface has been reorganised once and will be again. Every marker
// below is asserted present, so a future move fails this check loudly instead of
// slicing an empty string and passing.
const settingsSource = [
  read("packages/core/src/settings.ts"),
  readTsTree("packages/core/src/settings"),
].join("\n");
for (const marker of [
  "export const SETTING_SPECS",
  "export interface SettingDescription",
  "export interface SettingUpdate",
  "export const DEFAULTS",
]) {
  if (!settingsSource.includes(marker)) {
    fail("schema", `the settings surface no longer declares \`${marker}\`; this check needs updating with it`);
  }
}
const specChunkDir = join(ROOT, "packages/core/src/settings/specs");
const specEntriesSource = (
  existsSync(specChunkDir)
    ? readdirSync(specChunkDir)
        .filter((file) => file.endsWith("-specs.ts"))
        .sort()
        .map((file) => read(`packages/core/src/settings/specs/${file}`))
    : []
).join("\n");
const specEntries = [];
for (const match of specEntriesSource.matchAll(/^\s{2}(?:"([^"]+)"|([a-z_][\w.]*)):\s*\{/gm)) {
  const key = match[1] ?? match[2];
  const bodyStart = match.index + match[0].length;
  const bodyEnd = specEntriesSource.indexOf("\n  },", bodyStart);
  const body = specEntriesSource.slice(bodyStart, bodyEnd === -1 ? undefined : bodyEnd);
  specEntries.push({ key, hasKind: /kind:\s*"/.test(body), hasGroup: /group:\s*"/.test(body) });
}
const malformedSpecs = specEntries.filter((entry) => !entry.hasKind || !entry.hasGroup);
if (malformedSpecs.length === 0) {
  pass("schema", `${specEntries.length} SETTING_SPECS entries declare kind and group`);
} else {
  fail("schema", `SETTING_SPECS entries missing kind/group: ${malformedSpecs.map((entry) => entry.key).join(", ")}`);
}
const descriptionBlock = settingsSource.slice(
  settingsSource.indexOf("export interface SettingDescription"),
  settingsSource.indexOf("export interface SettingUpdate"),
);
if (/kind:\s*SettingKind/.test(descriptionBlock) && /group:\s*string/.test(descriptionBlock)) {
  pass("schema", "SettingDescription publishes kind and group for every control");
} else {
  fail("schema", "SettingDescription lost kind or group; a client would have to guess the control");
}

const domainSource = read("packages/core/src/domain.ts");
const weightBlock = domainSource.slice(domainSource.indexOf("DEFAULT_WEIGHTS"), domainSource.indexOf("} as const", domainSource.indexOf("DEFAULT_WEIGHTS")));
const weightKeys = [...weightBlock.matchAll(/^\s{2}([a-z_]+):/gm)].map((match) => `weights.${match[1]}`);
const defaultsSource = read("packages/core/src/settings/specs/defaults.ts");
const defaultsAt = defaultsSource.indexOf("export const DEFAULTS");
const defaultsEnd = defaultsSource.indexOf("\n};", defaultsAt);
const defaultsBlock = defaultsSource.slice(
  defaultsAt,
  defaultsEnd === -1 ? undefined : defaultsEnd,
);
// Enumerate every path in the literal DEFAULTS block, at any depth, and ask of
// each whether it is *described* — declared in `config/` or in `SETTING_SPECS`
// — or is a **prefix of something described**.
//
// This check has now failed three times for one reason: it kept describing one
// tree shape. First it sliced from `radio: {` to the end of the block; then it
// walked two levels; then `media.music.enabled` arrived as three, written as
// `music: { enabled: true }` on one line. And there is no syntactic difference
// between a map leaf and a group — `preferred_genres: { melodic: 6.0 }` and
// `media: { ... }` are the same shape — so a walker that tries to classify them
// will always guess. What it can do is enumerate paths and check the
// description: `media` and `media.music` are described because a described key
// lives beneath them, while `foo.bar` with nothing under it and no entry is a
// leaf somebody forgot.
const splitTopLevel = (body) => {
  const parts = [];
  let depth = 0;
  let current = "";
  for (const character of body) {
    if (character === "{" || character === "[") depth += 1;
    if (character === "}" || character === "]") depth -= 1;
    if (character === "," && depth === 0) {
      parts.push(current);
      current = "";
      continue;
    }
    current += character;
  }
  if (current.trim().length > 0) parts.push(current);
  return parts;
};
const inlinePairs = (body) =>
  splitTopLevel(body)
    .map((part) => /^\s*(?:([a-z_][a-z0-9_]*)|"([^"]+)")\s*:\s*(.+?)\s*$/.exec(part))
    .filter((match) => match !== null)
    .map((match) => ({ name: match[1] ?? match[2], value: match[3] }));

// What is described, computed first: a described key's interior is a *value*
// (a map's entries, an opaque object), so the walk below does not descend into
// it. That is what the metadata is for, and it removes the guess entirely.
const described = new Set([...configKeys, ...specEntries.map((entry) => entry.key)]);
const describedPrefixes = new Set();
for (const key of described) {
  const parts = key.split(".");
  for (let end = 1; end < parts.length; end += 1) describedPrefixes.add(parts.slice(0, end).join("."));
}

const defaultsPaths = [];
const walkDefaults = (lines, from, to, prefix) => {
  let index = from;
  while (index < to) {
    const line = lines[index] ?? "";
    const declaration = /^(\s*)([a-z_][a-z0-9_]*):\s*(.*)$/.exec(line);
    if (declaration === null) {
      index += 1;
      continue;
    }
    const indent = declaration[1].length;
    const path = `${prefix}${declaration[2]}`;
    defaultsPaths.push(path);
    const rest = declaration[3].trim();

    const inline = /^\{([\s\S]*)\}\s*,?\s*$/.exec(rest);
    if (inline !== null) {
      if (described.has(path)) {
        // A described key holding several entries is one opaque value.
        index += 1;
        continue;
      }
      for (const pair of inlinePairs(inline[1])) {
        const nested = /^\{([\s\S]*)\}\s*$/.exec(pair.value);
        if (nested === null) defaultsPaths.push(`${path}.${pair.name}`);
        else for (const leaf of inlinePairs(nested[1])) defaultsPaths.push(`${path}.${pair.name}.${leaf.name}`);
      }
      index += 1;
      continue;
    }

    let childEnd = index + 1;
    while (childEnd < to) {
      const next = lines[childEnd] ?? "";
      const nextIndent = /^(\s*)\S/.exec(next);
      if (nextIndent !== null && nextIndent[1].length <= indent) break;
      childEnd += 1;
    }
    if (childEnd > index + 1) walkDefaults(lines, index + 1, childEnd, `${path}.`);
    index = childEnd;
  }
};
const defaultsLines = defaultsBlock.split("\n");
walkDefaults(defaultsLines, 0, defaultsLines.length, "");
// `weights` is a spread of `DEFAULT_WEIGHTS`, so its keys are not in this text;
// they are read from their own home above and belong in the same set.
defaultsPaths.push(...weightKeys);
const undescribed = defaultsPaths.filter(
  (path) => !described.has(path) && !describedPrefixes.has(path),
);
if (undescribed.length === 0) {
  pass("schema", `all ${defaultsPaths.length} default paths are described or contain a described key (${configKeys.size} config-owned, ${specEntries.length} in SETTING_SPECS)`);
} else {
  fail("schema", `setting leaves without metadata: ${undescribed.join(", ")}`);
}
const staleSpecs = [...described].filter((key) => {
  if (configKeys.has(key)) return false;
  return !defaultsPaths.includes(key);
});
if (staleSpecs.length === 0) {
  pass("schema", "no SETTING_SPECS entry names a key the defaults do not carry");
} else {
  warn("schema", `SETTING_SPECS entries not present in DEFAULTS: ${staleSpecs.join(", ")}`);
}

// A validator switch over a kind union must end in a `never` default. Without
// one a new member compiles and falls through: `validateSetting` returns void,
// so a kind added to `SettingKind` would be accepted unvalidated. Each switch is
// pinned to the function that owns it, so a move or rename fails here instead
// of quietly leaving the check.
const KIND_SWITCHES = [
  ["SettingKind", "packages/core/src/settings/resolve.ts", "validateSetting", "metadata.kind"],
  ["ConfigKind", "packages/core/src/config/index.ts", "checkConfigValue", "candidate.kind"],
  ["ProviderFieldKind", "packages/core/src/registry/store/validation.ts", "checkFields", "spec.kind"],
];
function switchBlockIn(source, fnName, subject) {
  const fnAt = source.search(new RegExp(`\\bfunction ${fnName}\\(`));
  if (fnAt === -1) return null;
  const nextFn = source.slice(fnAt + 1).search(/\n(?:export )?(?:async )?function /);
  const fnEnd = nextFn === -1 ? source.length : fnAt + 1 + nextFn;
  const head = source.indexOf(`switch (${subject}) {`, fnAt);
  if (head === -1 || head > fnEnd) return null;
  let depth = 0;
  for (let cursor = source.indexOf("{", head); cursor < source.length; cursor += 1) {
    if (source[cursor] === "{") depth += 1;
    if (source[cursor] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(head, cursor + 1);
    }
  }
  return null;
}
const unguardedSwitches = KIND_SWITCHES.flatMap(([union, file, fnName, subject]) => {
  const block = switchBlockIn(read(file), fnName, subject);
  if (block === null) return [`${union}: ${file} has no \`switch (${subject})\` in ${fnName}() — update KIND_SWITCHES`];
  return /\bdefault:/.test(block) && block.includes(`: never = ${subject}`)
    ? []
    : [`${union} in ${file} ${fnName}()`];
});
if (unguardedSwitches.length === 0) {
  pass("schema", `the ${KIND_SWITCHES.length} kind validators (${KIND_SWITCHES.map(([union]) => union).join(", ")}) end in a never default`);
} else {
  fail("schema", `a kind switch can fall through on a new member: ${unguardedSwitches.join("; ")} — add \`default: { const exhaustive: never = …; throw … }\``);
}

// A `media.<type>.` leaf is read through `scopedSetting`, which falls back to
// the shared leaf while the scoped one is unset. A direct read of the settings
// tree skips the fallback and sees the default instead of the operator's value.
// Building the key as a string for a write or a proposal is not a read and is
// not matched; the declaring surface and the reader itself are exempt.
const MEDIA_READ_EXEMPT = [
  "packages/core/src/media/index.ts",
  "packages/core/src/settings.ts",
  "packages/core/src/settings/",
];
const DIRECT_MEDIA_READ = /\.media\s*\??\.\s*(?:music|movie|tv)\b|\.media\s*(?:\?\.)?\[|getPath\([^)]*["'`]media\./;
const directMediaReads = [];
for (const file of sourceFiles) {
  if (!/^packages\/(?:core|server)\/src\//.test(file) || !has(file)) continue;
  if (MEDIA_READ_EXEMPT.some((exempt) => (exempt.endsWith("/") ? file.startsWith(exempt) : file === exempt))) continue;
  read(file)
    .split("\n")
    .forEach((line, index) => {
      if (/^\s*(?:\*|\/\/)/.test(line)) return;
      if (DIRECT_MEDIA_READ.test(line)) directMediaReads.push(`${file}:${index + 1}`);
    });
}
if (directMediaReads.length === 0) {
  pass("schema", "every media.<type> leaf in core and server is read through scopedSetting");
} else {
  fail("schema", `a media.<type> leaf is read around scopedSetting: ${directMediaReads.join(", ")} — use scopedSetting(key, type) so the shared fallback applies`);
}

// ---------------------------------------------------------------------------
// I. Duplicate knowledge: numbers and enums with one home.
// ---------------------------------------------------------------------------

const duplicateRules = [
  {
    name: "HTTP timeout",
    pattern: /(TIMEOUT_MS|timeout_?ms|TimeoutMs)\s*[:=]\s*(30_000|30000|15_000|15000|20_000|20000)\b/i,
    home: "packages/core/src/config/index.ts",
  },
  {
    name: "retry/backoff",
    pattern: /(backoff(Base|Max)?Ms|backoff_(base|max)_ms|retryCount|retry_count)\s*[:=]\s*(500|15_000|15000)\b/,
    home: "packages/core/src/config/index.ts",
  },
  {
    name: "MusicBrainz/provider pace",
    pattern: /(PACE_MS|paceMs|intervalMs|requestIntervalMs)\s*[:=]\s*2_000\b/i,
    home: "packages/core/src/config/index.ts",
  },
  {
    name: "seed goal ratio",
    pattern: /(seedGoalRatio|seed_goal_ratio)\s*[:=]\s*1(\.0)?\b/,
    home: "packages/core/src/config/index.ts",
  },
  {
    name: "import roots",
    pattern: /(downloadRoot|download_root|libraryRoot|library_root)\s*[:=]\s*["'][^"']+["']/,
    home: "packages/core/src/config/index.ts",
  },
  {
    // The diagnostic log's window, row cap and flush cadence are `logs.*`
    // settings. A `DEFAULT_`-prefixed copy beside them is the shape that made
    // the Settings page publish a retention an operator could edit and the sink
    // ignore.
    name: "log retention/flush",
    pattern: /\b(DEFAULT_RETENTION_DAYS|DEFAULT_MAX_ROWS|DEFAULT_FLUSH_INTERVAL_MS|DEFAULT_MAX_QUEUE)\s*[:=]\s*\d/,
    home: "packages/core/src/config/index.ts",
  },
  {
    // The list page bounds every route clamps to. `list.maxLimit` and
    // `list.defaultLimit` are theirs; a `?? 100` / `, 1000)` in a list module is
    // a third opinion about the same page size.
    name: "list page bound",
    pattern: /\blimit\s*\?\?\s*(100|1_000|1000)\b|Math\.min\([^)]*,\s*1_000\)/,
    home: "packages/core/src/config/index.ts",
  },
];
// Empty on purpose, and worth keeping: the last two entries were qBittorrent's
// 15 s and Jellyfin's 20 s hand-typed timeouts, removed when both adapters moved
// onto `CONFIG.http.timeoutMs`. The set stays so the next legitimate exception
// has a place to go that is a WARN by construction rather than a PASS by
// omission.
const documentedDuplicates = new Set([]);
const duplicateHits = [];
for (const file of sourceFiles) {
  if (file === duplicateRules[0].home || file.includes("/tests/") || file.startsWith("packages/ui/tests/")) continue;
  const text = read(file);
  for (const rule of duplicateRules) {
    text.split("\n").forEach((line, index) => {
      if (!rule.pattern.test(line)) return;
      duplicateHits.push({
        file,
        line: index + 1,
        rule: rule.name,
        documented: documentedDuplicates.has(file),
      });
    });
  }
}
if (duplicateHits.length === 0) {
  pass("dry", "the seven operational constants appear only in their config home");
} else {
  const undocumented = duplicateHits.filter((hit) => !hit.documented);
  const message = duplicateHits
    .map((hit) => `${hit.rule} at ${hit.file}:${hit.line}${hit.documented ? " (documented known drift)" : ""}`)
    .join(" | ");
  if (undocumented.length === 0) warn("dry", `documented duplicate defaults: ${message}`);
  else warn("dry", `duplicate defaults need review: ${message}`);
}

// One list bound: `config.list.maxLimit`/`defaultLimit` are what every SQLite
// list route clamps to, so a module that declares its own is the drift this rule
// exists to catch. The name test is deliberately narrow — a page size named for
// a remote API (`SLOTS_PAGE_SIZE`, `PAGE_SIZE`) is that API's contract and does
// not match our shape. The list below is the exceptions whose names do match but
// are still someone else's contract, one line of reason each; keep it by
// constant, never by path.
const remoteContractListBounds = [
  ["packages/core/src/integrations/jellyfin.ts", "JELLYFIN_MAX_LIMIT", "Jellyfin's Items API owns limit/start; this is that contract's page cap"],
  ["packages/core/src/integrations/media-browser.ts", "MEDIA_BROWSER_MAX_LIMIT", "Jellyfin's Items API owns limit/start; the browser clamps to that contract's page ceiling, not to CONFIG.list"],
  ["packages/core/src/integrations/jellyfin.ts", "JELLYFIN_DEFAULT_LIMIT", "Jellyfin's Items API owns limit/start; this is that contract's page default"],
  ["packages/server/src/compat.ts", "MAX_PAGE_SIZE", "the /api/v3 page cap the compat surface emulates for *arr clients"],
  ["packages/server/src/compat.ts", "DEFAULT_PAGE_SIZE", "the /api/v3 default page size the compat surface emulates for *arr clients"],
];
const listBoundShape = (name) =>
  /(?:^|_)(?:MAX|DEFAULT)(?:_[A-Z0-9]+)*_LIMIT$/.test(name) ||
  /^(?:MAX|DEFAULT)_(?:[A-Z0-9]+_)*(?:PAGE_SIZE|ROWS)$/.test(name);
const listBoundHits = [];
const excludedRemoteBounds = [];
for (const file of sourceFiles) {
  if (file.startsWith("packages/core/src/config/") || file.includes("/tests/")) continue;
  const text = read(file);
  text.split("\n").forEach((line, index) => {
    const declared = /^\s*(?:export\s+)?const\s+([A-Z][A-Z0-9_]*)\s*[:=]/.exec(line);
    if (declared === null || !listBoundShape(declared[1])) return;
    const excluded = remoteContractListBounds.find(
      ([owner, constant]) => owner === file && constant === declared[1],
    );
    if (excluded !== undefined) {
      excludedRemoteBounds.push(`${excluded[1]} (${excluded[2]})`);
      return;
    }
    listBoundHits.push(`${declared[1]} at ${file}:${index + 1}`);
  });
}
const remoteBoundNote =
  `${excludedRemoteBounds.length} remote-API contract names excluded with a reason (${excludedRemoteBounds.join("; ")}); ` +
  "SABnzbd SLOTS_PAGE_SIZE/SLOTS_MAX_PAGES and aria2 PAGE_SIZE are not matched because they carry no MAX_/DEFAULT_ prefix";
if (listBoundHits.length === 0) {
  pass("dry", `list bounds have one home in config.list; ${remoteBoundNote}`);
} else {
  fail(
    "dry",
    `module-declared list bound: ${listBoundHits.join(" | ")} — read CONFIG.list.maxLimit/defaultLimit instead; ${remoteBoundNote}`,
  );
}

const enumRules = [
  {
    name: "log levels",
    pattern: /\["trace",\s*"debug",\s*"info"/,
    homes: ["packages/core/src/logs/types.ts"],
  },
  {
    name: "download protocols",
    pattern: /\["torrent",\s*"usenet"\]/,
    homes: ["packages/core/src/domain.ts"],
  },
  {
    name: "import modes",
    pattern: /\["dry-run",\s*"apply"\]/,
    homes: ["packages/core/src/import/types.ts", "packages/core/src/config/imports.ts"],
  },
];
// A core vocabulary the UI mirrors by hand: the client has no core dependency,
// so it copies the union, and nothing compared the copy. `work` was declared,
// implemented in the adapter, and missing from both the route's private list and
// this union — so no client could name it. The route now names core's list; the
// union is still a copy, so it is compared here.
const subjectKindsSource = read("packages/core/src/metadata/types.ts");
const subjectKinds = (/export const SUBJECT_KINDS = \[([\s\S]*?)\] as const;/.exec(subjectKindsSource)?.[1] ?? "")
  .split(",")
  .map((entry) => /"([^"]+)"/.exec(entry)?.[1])
  .filter((entry) => typeof entry === "string");
const UI_WIRE_BARREL = "packages/ui/lib/types.ts";
const uiWireTargets = [...read(UI_WIRE_BARREL).matchAll(/^export \* from "\.\/([\w/.-]+)";$/gm)]
  .map((match) => `packages/ui/lib/${match[1]}.ts`);
const uiWireSource = [read(UI_WIRE_BARREL), ...uiWireTargets.filter((file) => has(file)).map((file) => read(file))].join("\n");
const uiSubjectUnion =
  /export type MetadataSubjectKind =([\s\S]*?);/.exec(uiWireSource)?.[1] ?? "";
const missingUiKinds = subjectKinds.filter((kind) => !uiSubjectUnion.includes(`"${kind}"`));
if (subjectKinds.length === 0) {
  warn("schema", "SUBJECT_KINDS could not be read; the UI mirror of it is unchecked");
} else if (missingUiKinds.length === 0) {
  pass("schema", `the UI subject-kind union carries all ${subjectKinds.length} core kinds`);
} else {
  fail("schema", `subject kinds the UI cannot name: ${missingUiKinds.join(", ")}`);
}

// The same mirror for the control kinds both clients copy. `/api/settings`
// published `general.timezone` as `kind: "timezone"` while the CLI and UI
// `SettingKind` unions stopped at seven members: the control component kept its
// own union, so the wire type was simply wrong and nothing compared it.
// Equality is required: a client member the server never sends is as stale as a
// missing one.
const unionMembers = (source, pattern) =>
  [...(pattern.exec(source)?.[1] ?? "").matchAll(/"([^"]+)"/g)].map((match) => match[1]);
const KIND_MIRRORS = [
  {
    name: "SettingKind",
    core: unionMembers(settingsSource, /export type SettingKind =([^;]+);/),
  },
  {
    // The union's one home is fields.ts; registry/types.ts re-exports it as an
    // alias, so the literal is read where it is declared.
    name: "ProviderFieldKind",
    core: unionMembers(read("packages/core/src/fields.ts"), /export const FIELD_KINDS = \[([^\]]+)\] as const;/),
  },
];
const KIND_MIRROR_FILES = {
  cli: [...read("packages/cli/src/api-types.ts").matchAll(/^export \* from "\.\/([\w/.-]+)\.js";$/gm)]
    .map((match) => `packages/cli/src/${match[1]}.ts`)
    .filter((file) => has(file)),
  ui: [UI_WIRE_BARREL, ...uiWireTargets.filter((file) => has(file))],
};
const kindMirrorProblems = [];
for (const mirror of KIND_MIRRORS) {
  if (mirror.core.length === 0) {
    kindMirrorProblems.push(`core ${mirror.name} could not be read`);
    continue;
  }
  const pattern = new RegExp(`export type ${mirror.name} =([^;]+);`);
  for (const [side, files] of Object.entries(KIND_MIRROR_FILES)) {
    const declared = files.map((file) => unionMembers(read(file), pattern)).find((members) => members.length > 0) ?? [];
    if (declared.length === 0) {
      kindMirrorProblems.push(`${side} declares no ${mirror.name}`);
      continue;
    }
    const missing = mirror.core.filter((member) => !declared.includes(member));
    const extra = declared.filter((member) => !mirror.core.includes(member));
    if (missing.length > 0) kindMirrorProblems.push(`${side} ${mirror.name} lacks ${missing.join(", ")}`);
    if (extra.length > 0) kindMirrorProblems.push(`${side} ${mirror.name} has ${extra.join(", ")}, which core does not`);
  }
}
if (kindMirrorProblems.length === 0) {
  pass("schema", `both clients' ${KIND_MIRRORS.map((mirror) => mirror.name).join(" and ")} unions match core`);
} else {
  fail("schema", `a client kind union disagrees with core: ${kindMirrorProblems.join("; ")}`);
}

// The two copies are directories behind barrels: `packages/cli/src/wire/*.ts`
// behind `api-types.ts`, and `packages/ui/lib/types/*.ts` behind
// `packages/ui/lib/types.ts`. Those are the two intentional copies; a third is
// drift, whatever it is called.
const CLI_WIRE_BARREL = "packages/cli/src/api-types.ts";
const expectedWireTypes = [CLI_WIRE_BARREL, UI_WIRE_BARREL];
const missingWireTypes = expectedWireTypes.filter((file) => !has(file));
const wireTypeFiles = sourceFiles.filter((file) => /(^|\/)api-types\.ts$/.test(file));
const wireModuleFiles = sourceFiles.filter((file) => /^packages\/[^/]+\/src\/(?:[^/]+\/)*wire\//.test(file));
const unexpectedWireTypes = [
  ...new Set([
    ...wireTypeFiles.filter((file) => file !== CLI_WIRE_BARREL),
    ...wireModuleFiles.filter((file) => !file.startsWith("packages/cli/src/wire/")),
  ]),
];
if (missingWireTypes.length > 0) {
  warn("dry", `the expected local wire types are missing: ${missingWireTypes.join(", ")}`);
} else if (unexpectedWireTypes.length === 0) {
  pass("dry", "the two intentional wire-type copies are cli/api-types.ts over wire/*.ts and ui/lib/types.ts over types/*.ts; no third copy");
} else {
  warn("dry", `another wire-type copy: ${unexpectedWireTypes.join(", ")}; import the published type or move it to core`);
}

// The two wire-type copies are compared field by field. "Two copies, on purpose"
// is a decision; two copies whose interfaces have quietly diverged is the drift
// the decision was supposed to cost. A side may be a list of files because the
// CLI declares its copy across `wire/*.ts`, and a module that is not re-exported
// by the barrel would be invisible — so the barrel's own declarations are
// counted and must be none. `extends` is followed across the whole set, because
// a mirrored base is still one of the mirrored types.
function wireInterfaces(paths, { local = false } = {}) {
  const declared = new Map();
  const duplicates = [];
  const headerPattern = local
    ? /^(?:export )?interface (\w+)(?:\s+extends\s+([\w, ]+))?\s*\{/
    : /^export interface (\w+)(?:\s+extends\s+([\w, ]+))?\s*\{/;
  for (const path of paths) {
    const lines = read(path).split("\n");
    for (let index = 0; index < lines.length; index += 1) {
      const header = headerPattern.exec(lines[index]);
      if (header === null) continue;
      const fields = new Set();
      let depth = 0;
      let opened = false;
      for (let cursor = index; cursor < lines.length; cursor += 1) {
        const line = lines[cursor];
        depth += (line.match(/\{/g) ?? []).length - (line.match(/\}/g) ?? []).length;
        if (cursor > index) {
          const field = /^\s{2}(?:readonly\s+)?([A-Za-z_$][\w$]*(?:\??))\s*[?:]/.exec(line);
          if (field !== null) fields.add(field[1]);
        }
        opened = opened || line.includes("{");
        if (opened && depth === 0) {
          index = cursor;
          break;
        }
      }
      if (declared.has(header[1])) duplicates.push(header[1]);
      declared.set(header[1], { fields, parents: header[2] === undefined ? [] : header[2].split(",").map((parent) => parent.trim()) });
    }
  }
  const resolved = new Map();
  const resolve = (name, seen = new Set()) => {
    if (resolved.has(name)) return resolved.get(name);
    const own = declared.get(name);
    if (own === undefined || seen.has(name)) return new Set();
    seen.add(name);
    const fields = new Set(own.fields);
    for (const parent of own.parents) for (const field of resolve(parent, seen)) fields.add(field);
    resolved.set(name, fields);
    return fields;
  };
  return { names: [...declared.keys()], fieldsOf: resolve, duplicates };
}

if (missingWireTypes.length === 0) {
  const cliWireTargets = [...read(CLI_WIRE_BARREL).matchAll(/^export \* from "\.\/([\w/.-]+)\.js";$/gm)].map(
    (match) => `packages/cli/src/${match[1]}.ts`,
  );
  const missingCliWireTargets = cliWireTargets.filter((file) => !has(file));
  const cliWireDeclarations = read(CLI_WIRE_BARREL)
    .split("\n")
    .filter((line) => /^export (interface|type) /.test(line));
  const cliWire = wireInterfaces([CLI_WIRE_BARREL, ...cliWireTargets.filter((file) => has(file))]);
  const missingUiWireTargets = uiWireTargets.filter((file) => !has(file));
  const uiWireModules = sourceFiles.filter((file) => /^packages\/ui\/lib\/types\/[^/]+\.ts$/.test(file));
  const unexportedUiWireModules = uiWireModules.filter((file) => !uiWireTargets.includes(file));
  const uiWireDeclarations = read(UI_WIRE_BARREL)
    .split("\n")
    .filter((line) => /^export (interface|type) /.test(line));
  const uiWire = wireInterfaces([UI_WIRE_BARREL, ...uiWireTargets.filter((file) => has(file))]);
  const sharedWireTypes = cliWire.names.filter((name) => uiWire.names.includes(name));
  const wireDrift = [];
  for (const name of sharedWireTypes) {
    const cliFields = cliWire.fieldsOf(name);
    const uiFields = uiWire.fieldsOf(name);
    const onlyCli = [...cliFields].filter((field) => !uiFields.has(field));
    const onlyUi = [...uiFields].filter((field) => !cliFields.has(field));
    if (onlyCli.length > 0 || onlyUi.length > 0) {
      const sides = [];
      if (onlyCli.length > 0) sides.push(`cli has ${onlyCli.join(", ")}`);
      if (onlyUi.length > 0) sides.push(`ui has ${onlyUi.join(", ")}`);
      wireDrift.push(`${name} (${sides.join("; ")})`);
    }
  }
  const cliWireModules = wireModuleFiles.filter((file) => file.startsWith("packages/cli/src/wire/"));
  const unexportedCliWireModules = cliWireModules.filter((file) => !cliWireTargets.includes(file));
  if (missingCliWireTargets.length > 0) {
    fail("dry", `the CLI wire barrel re-exports files that do not exist: ${missingCliWireTargets.join(", ")}`);
  } else if (unexportedCliWireModules.length > 0) {
    fail("dry", `a wire module is not re-exported by cli/api-types.ts: ${unexportedCliWireModules.join(", ")} — D3b would never compare it`);
  } else if (cliWireDeclarations.length > 0) {
    fail("dry", `the CLI wire barrel declares a type itself: ${cliWireDeclarations.map((line) => line.replace(/^export (?:interface|type) (\w+).*$/, "$1")).join(", ")} — move it into wire/`);
  } else if (missingUiWireTargets.length > 0) {
    fail("dry", `the UI wire barrel re-exports files that do not exist: ${missingUiWireTargets.join(", ")}`);
  } else if (unexportedUiWireModules.length > 0) {
    fail("dry", `a UI wire module is not re-exported by ui/lib/types.ts: ${unexportedUiWireModules.join(", ")} — D3b would never compare it`);
  } else if (uiWireDeclarations.length > 0) {
    fail("dry", `the UI wire barrel declares a type itself: ${uiWireDeclarations.map((line) => line.replace(/^export (?:interface|type) (\w+).*$/, "$1")).join(", ")} — move it into ui/lib/types/`);
  } else if (uiWire.duplicates.length > 0) {
    fail("dry", `a UI wire type is declared twice: ${[...new Set(uiWire.duplicates)].join(", ")} — one home per type`);
  } else if (cliWire.duplicates.length > 0) {
    fail("dry", `a wire type is declared twice: ${[...new Set(cliWire.duplicates)].join(", ")} — one home per type`);
  } else if (sharedWireTypes.length === 0) {
    warn("dry", "the two wire-type copies declare no interface in common; the mirror may be gone");
  } else if (wireDrift.length === 0) {
    pass("dry", `${sharedWireTypes.length} wire types are declared in both clients and every field set matches`);
  } else {
    fail(
      "dry",
      `wire types that disagree between cli/api-types.ts and ui/lib/types.ts: ${wireDrift.join(" | ")} — one of the two is stale; match the route that sends it`,
    );
  }
}

// D3b pairs by name, so one payload declared under two names is compared by
// nothing — the CLI's flat `JobView` cadence lived in that gap. This map names
// each payload once with every declaration of it, the sender first, and compares
// each copy's field set with the sender's. The two clients keep their own
// declarations: the UI's live copy is `lib/jobs.ts`, shared by the schedule
// cards and run history in Settings → Scheduled tasks. A declaration that has
// moved or been renamed fails loudly here rather than silently leaving the
// comparison.
const WIRE_PAIRS = [
  {
    payload: "GET /api/jobs jobs[]",
    declarations: [
      ["packages/core/src/jobs/types.ts", "JobInfo"],
      ["packages/cli/src/wire/jobs.ts", "JobView"],
      ["packages/ui/lib/jobs.ts", "JobInfo"],
    ],
  },
  {
    payload: "GET /api/library entries[]",
    declarations: [
      ["packages/server/src/library.ts", "LibraryRow"],
      ["packages/cli/src/wire/library.ts", "LibraryEntryView"],
      ["packages/ui/lib/types/library.ts", "LibraryRow"],
    ],
  },
  {
    payload: "GET /api/settings settings[]",
    declarations: [
      ["packages/core/src/settings.ts", "SettingDescription"],
      ["packages/cli/src/wire/settings.ts", "SettingDescription"],
      ["packages/ui/lib/types/settings.ts", "SettingsDescription"],
    ],
  },
];
const pairProblems = [];
for (const pair of WIRE_PAIRS) {
  const sides = pair.declarations.map(([file, name]) => {
    if (!has(file)) return { file, name, fields: null };
    const parsed = wireInterfaces([file], { local: true });
    return { file, name, fields: parsed.names.includes(name) ? parsed.fieldsOf(name) : null };
  });
  const missing = sides.filter((side) => side.fields === null);
  if (missing.length > 0) {
    pairProblems.push(`${pair.payload}: ${missing.map((side) => `${side.file} no longer declares ${side.name}`).join(", ")} — update WIRE_PAIRS`);
    continue;
  }
  const [sender, ...copies] = sides;
  for (const copy of copies) {
    const onlySender = [...sender.fields].filter((field) => !copy.fields.has(field));
    const onlyCopy = [...copy.fields].filter((field) => !sender.fields.has(field));
    if (onlySender.length === 0 && onlyCopy.length === 0) continue;
    const parts = [];
    if (onlySender.length > 0) parts.push(`${sender.name} has ${onlySender.join(", ")}`);
    if (onlyCopy.length > 0) parts.push(`${copy.name} has ${onlyCopy.join(", ")}`);
    pairProblems.push(`${pair.payload}: ${copy.file} ${copy.name} (${parts.join("; ")})`);
  }
}
if (pairProblems.length === 0) {
  pass("dry", `${WIRE_PAIRS.length} payloads declared under different names agree field for field (${WIRE_PAIRS.map((pair) => pair.declarations.map(([, name]) => name).join("/")).join(", ")})`);
} else {
  fail("dry", `differently-named wire copies disagree: ${pairProblems.join(" | ")}`);
}

// A torrent hash is 40 or 64 hex characters and every adapter used to spell
// that pattern itself. `torrent/hash.ts` is the home; `search/identity.ts` is a
// deliberate second normaliser (it strips separators for indexer dedupe and only
// accepts 40 hex), and `secrets/envelope.ts` decodes a 32-byte key, which is not
// a hash at all.
const HASH_PATTERN_HOMES = ["packages/core/src/torrent/hash.ts", "packages/core/src/search/identity.ts", "packages/core/src/secrets/envelope.ts"];
const hashPatternHits = [];
for (const file of sourceFiles) {
  if (file.includes("/tests/") || HASH_PATTERN_HOMES.includes(file)) continue;
  if (!/^packages\/(core|server)\/src\//.test(file)) continue;
  read(file).split("\n").forEach((line, index) => {
    if (/\[0-9a-f\]\{(32|40|64)\}/i.test(line) || /\[a-z2-7\]\{32\}/i.test(line)) {
      hashPatternHits.push(`${file}:${index + 1}`);
    }
  });
}
if (hashPatternHits.length === 0) {
  pass("dry", "torrent hash patterns have one home in torrent/hash.ts");
} else {
  fail("dry", `a hash pattern is declared outside its home: ${hashPatternHits.join(", ")} — import normaliseTorrentHash or infoHashFromMagnet instead`);
}

// A tag write is a movement of someone's metadata. The fence is deliberately a
// **FAIL on appearance outside these homes**: the container writer is one file,
// and the policy, preview and backup live beside it. Anywhere else is a parse,
// a migration or a route that has no business rewriting tags.
const TAG_WRITER_HOMES = [
  "packages/core/src/library/tag-write.ts",
  "packages/core/src/library/tag-repair.ts",
];
const tagWriterHits = [];
for (const file of sourceFiles) {
  if (file.includes("/tests/") || TAG_WRITER_HOMES.includes(file)) continue;
  if (!/^packages\/(core|server)\/src\//.test(file)) continue;
  read(file).split("\n").forEach((line, index) => {
    if (/\b(writeTags?|setTags?|tagFile|writeMetadata)\s*\(/.test(line) && !/\/\//.test(line)) {
      tagWriterHits.push(`${file}:${index + 1}`);
    }
  });
}
if (tagWriterHits.length === 0) {
  pass("dry", "embedded metadata is written only by the tag-write home and its policy");
} else {
  fail(
    "dry",
    `a tag writer appeared outside the policy home: ${tagWriterHits.join(", ")} — ` +
      "route it through tag-write.ts and the music.write_tags preview instead",
  );
}

const enumHits = [];
for (const file of sourceFiles) {
  if (file.includes("/tests/")) continue;
  const text = read(file);
  for (const rule of enumRules) {
    text.split("\n").forEach((line, index) => {
      if (rule.pattern.test(line) && !rule.homes.includes(file)) {
        enumHits.push(`${rule.name} at ${file}:${index + 1}`);
      }
    });
  }
}
if (enumHits.length === 0) {
  pass("dry", "log levels, download protocols and import modes have one literal home");
} else {
  warn("dry", `repeated enum literal: ${enumHits.join(" | ")}`);
}

// Error formatting is a failure-path helper: it must never throw and each
// package boundary keeps exactly one home. Server imports core's helper; the
// CLI and UI cannot import core, so those two mirrors are deliberate.
const ERROR_FORMAT_HOMES = new Set([
  "packages/core/src/errors.ts",
  "packages/cli/src/errors.ts",
  "packages/ui/lib/api.ts",
]);
const errorFormatHits = [];
for (const file of sourceFiles) {
  if (file.includes("/tests/") || ERROR_FORMAT_HOMES.has(file)) continue;
  if (!/^packages\/(core|server|cli|ui)\//.test(file)) continue;
  read(file).split("\n").forEach((line, index) => {
    if (/error instanceof Error\s*\?\s*error\.message\s*:\s*String\(error\)/.test(line)) {
      errorFormatHits.push(`${file}:${index + 1}`);
    }
  });
}
if (errorFormatHits.length === 0) {
  pass("dry", "error formatting has one safe home per package boundary");
} else {
  fail(
    "dry",
    `inline error formatting outside its package helper: ${errorFormatHits.join(", ")} — use messageOf/errorText`,
  );
}

// Event vocabulary crosses the core/UI boundary: core writes the type and the
// dashboard classifies and explains it. The UI copy is the intentional mirror,
// so it is compared here rather than trusted.
const stringMapEntries = (text, marker) => {
  const start = text.indexOf(marker);
  if (start < 0) return [];
  const end = text.indexOf("} as const;", start);
  if (end < 0) return [];
  return [...text.slice(start, end).matchAll(/(\w+):\s*"([^"]+)"/g)].map((match) => [match[1], match[2]]);
};
const coreEventTypes = stringMapEntries(
  has("packages/core/src/events/types.ts") ? read("packages/core/src/events/types.ts") : "",
  "export const EVENT_TYPE = {",
);
const uiEventTypes = stringMapEntries(read("packages/ui/lib/events/constants.ts"), "export const EVENT_TYPE = {");
const eventTypeProblems = [];
if (coreEventTypes.length === 0 || uiEventTypes.length === 0) {
  eventTypeProblems.push("EVENT_TYPE could not be read from core or UI");
} else {
  const coreMap = new Map(coreEventTypes);
  const uiMap = new Map(uiEventTypes);
  for (const [key, value] of coreMap) {
    if (!uiMap.has(key)) eventTypeProblems.push(`UI lacks EVENT_TYPE.${key} = "${value}"`);
    else if (uiMap.get(key) !== value) eventTypeProblems.push(`EVENT_TYPE.${key}: core "${value}" vs UI "${uiMap.get(key)}"`);
  }
  for (const [key, value] of uiMap) {
    if (!coreMap.has(key)) eventTypeProblems.push(`core lacks EVENT_TYPE.${key} = "${value}"`);
  }
}
const coreClassSource = read("packages/core/src/events/classes.ts");
const coreClassIds = [...(/export const EVENT_CLASS_IDS = \[([\s\S]*?)\] as const;/.exec(coreClassSource)?.[1] ?? "").matchAll(/"([^"]+)"/g)].map((match) => match[1]);
const uiClassBlock = /export const EVENT_CLASS_ID = \{([\s\S]*?)\} as const;/.exec(read("packages/ui/lib/events/constants.ts"))?.[1] ?? "";
const uiClassIds = [...uiClassBlock.matchAll(/:\s*"([^"]+)"/g)].map((match) => match[1]);
const coreClassWithSystem = [...coreClassIds, "system"];
if (JSON.stringify(coreClassWithSystem) !== JSON.stringify(uiClassIds)) {
  eventTypeProblems.push(`event class ids differ: core ${coreClassWithSystem.join(",")} vs UI ${uiClassIds.join(",")}`);
}
const coreAreaBlock = /export const EVENT_CLASS_AREAS[^=]*=\s*\{([\s\S]*?)\n\};/.exec(coreClassSource)?.[1] ?? "";
const coreClassAreas = new Map(
  [...coreAreaBlock.matchAll(/^\s*(\w+):\s*\[([^\]]*)\]/gm)].map((match) => [
    match[1],
    [...match[2].matchAll(/"([^"]+)"/g)].map((inner) => inner[1]).sort().join(","),
  ]),
);
const uiAreaBlock = /export const EVENT_AREA = \{([\s\S]*?)\} as const;/.exec(read("packages/ui/lib/events/constants.ts"))?.[1] ?? "";
const uiAreaValues = new Map(
  [...uiAreaBlock.matchAll(/(\w+):\s*"([^"]+)"/g)].map((match) => [match[1], match[2]]),
);
const uiClassAreaBlock = /const CLASS_BY_AREA[^=]*=\s*\{([\s\S]*?)\n\};/.exec(read("packages/ui/lib/events/classes.ts"))?.[1] ?? "";
const uiClassAreas = new Map();
for (const match of uiClassAreaBlock.matchAll(/\[EVENT_AREA\.(\w+)\]:\s*EVENT_CLASS_ID\.(\w+)/g)) {
  const area = uiAreaValues.get(match[1]);
  if (area === undefined) {
    eventTypeProblems.push(`UI EVENT_AREA.${match[1]} is not declared`);
    continue;
  }
  uiClassAreas.set(match[2], [...(uiClassAreas.get(match[2]) ?? []), area]);
}
for (const classId of coreClassIds) {
  const coreAreas = coreClassAreas.get(classId) ?? "";
  const uiAreas = [...(uiClassAreas.get(classId) ?? [])].sort().join(",");
  if (coreAreas !== uiAreas) {
    eventTypeProblems.push(`areas for "${classId}": core [${coreAreas}] vs UI [${uiAreas}]`);
  }
}
if (eventTypeProblems.length === 0) {
  pass(
    "schema",
    `core EVENT_TYPE (${coreEventTypes.length}) and event class/area map match the dashboard mirror`,
  );
} else {
  fail("schema", `event vocabulary mirrors disagree: ${eventTypeProblems.join(" | ")}`);
}

const coreOutboundEventTypes = stringMapEntries(
  has("packages/core/src/events/types.ts") ? read("packages/core/src/events/types.ts") : "",
  "export const OUTBOUND_EVENT_TYPE = {",
);
const knownEventValues = new Set([
  ...coreEventTypes.map(([, value]) => value),
  ...coreOutboundEventTypes.map(([, value]) => value),
]);
const eventLiteralHits = [];
for (const file of sourceFiles) {
  if (file.includes("/tests/") || file === "packages/core/src/events/types.ts") continue;
  if (!/^packages\/(core|server)\/src\/.*\.ts$/.test(file)) continue;
  read(file).split("\n").forEach((line, index) => {
    if (/^\s*(?:\*|\/\/)/.test(line)) return;
    for (const value of knownEventValues) {
      if (line.includes(`"${value}"`)) eventLiteralHits.push(`${file}:${index + 1} (${value})`);
    }
  });
}
if (eventLiteralHits.length === 0) {
  pass("schema", "persisted/outbound event type strings have one home in core events/types.ts");
} else {
  fail(
    "schema",
    `event type literal outside events/types.ts: ${eventLiteralHits.join(", ")} — use EVENT_TYPE/OUTBOUND_EVENT_TYPE`,
  );
}

// Persisted rows must not let JSON.parse's SyntaxError escape: one safe parser
// and each reader decides skip, fallback or a row/column-named refusal.
const directRowJsonParses = [];
for (const file of sourceFiles) {
  if (file.includes("/tests/") || !/^packages\/(core|server)\/src\/.*\.ts$/.test(file)) continue;
  read(file).split("\n").forEach((line, index) => {
    if (/JSON\.parse\(\s*row\./.test(line) && !/^\s*(?:\*|\/\/)/.test(line)) {
      directRowJsonParses.push(`${file}:${index + 1}`);
    }
  });
}
if (directRowJsonParses.length === 0) {
  pass("dry", "persisted row JSON is parsed through tryParseJson/tryParseJsonObject");
} else {
  fail(
    "dry",
    `direct JSON.parse of a persisted row column: ${directRowJsonParses.join(", ")} — use packages/core/src/json.ts`,
  );
}

const stripTrailingSlashHomes = new Set(["packages/core/src/text/values.ts"]);
const stripTrailingSlashHits = [];
for (const file of sourceFiles) {
  if (file.includes("/tests/") || stripTrailingSlashHomes.has(file)) continue;
  if (!/^packages\/(core|server)\/src\/.*\.ts$/.test(file)) continue;
  read(file).split("\n").forEach((line, index) => {
    if (/function\s+stripTrailingSlash\s*\(/.test(line)) {
      stripTrailingSlashHits.push(`${file}:${index + 1}`);
    }
  });
}
if (stripTrailingSlashHits.length === 0) {
  pass("dry", "stripTrailingSlash has one home in core/src/text/values.ts");
} else {
  fail(
    "dry",
    `duplicate stripTrailingSlash helper: ${stripTrailingSlashHits.join(", ")} — import the shared one`,
  );
}

const mediaKeyHomes = new Set(["packages/core/src/settings/media-indexers.ts"]);
const mediaKeyHits = [];
for (const file of sourceFiles) {
  if (file.includes("/tests/") || mediaKeyHomes.has(file)) continue;
  if (!/^packages\/(core|server)\/src\/.*\.ts$/.test(file)) continue;
  read(file).split("\n").forEach((line, index) => {
    if (/(?:\bkey\s*:\s*|return\s+)`media\.\$\{/.test(line) && !/^\s*(?:\*|\/\/)/.test(line)) {
      mediaKeyHits.push(`${file}:${index + 1}`);
    }
  });
}
if (mediaKeyHits.length === 0) {
  pass("dry", "media setting keys are built through mediaSettingKey");
} else {
  fail(
    "dry",
    `direct media.<type>.<leaf> key construction: ${mediaKeyHits.join(", ")} — use mediaSettingKey`,
  );
}

const stringMapValues = (file, marker) => {
  if (!has(file)) return [];
  const text = read(file);
  const start = text.indexOf(marker);
  if (start < 0) return [];
  const open = text.indexOf("{", start);
  if (open < 0) return [];
  let depth = 0;
  let end = -1;
  for (let cursor = open; cursor < text.length; cursor += 1) {
    if (text[cursor] === "{") depth += 1;
    else if (text[cursor] === "}") {
      depth -= 1;
      if (depth === 0) {
        end = cursor;
        break;
      }
    }
  }
  if (end < 0) return [];
  return [...text.slice(open + 1, end).matchAll(/:\s*"([^"]+)"/g)].map((match) => match[1]);
};
const vocabularyHomes = [
  ["DOWNLOAD_STATE", "packages/core/src/downloads/types.ts"],
  ["SEND_INTENT_STATE", "packages/core/src/downloads/types.ts"],
  ["CLIENT_STATE", "packages/core/src/clients/types.ts"],
  ["WANTED_STATE", "packages/core/src/wanted/types.ts"],
  ["WANTED_STATUS_PHASE", "packages/core/src/wanted/status.ts"],
  ["GRAB_END_REASON", "packages/core/src/downloads/end-reason.ts"],
  ["OUTCOME", "packages/core/src/domain.ts"],
  ["ACTION", "packages/core/src/domain.ts"],
  ["GATE", "packages/core/src/domain.ts"],
  ["DOWNLOAD_PROTOCOL", "packages/core/src/domain.ts"],
  ["OPERATION_ACTION", "packages/core/src/domain.ts"],
  ["OPERATION_OUTCOME", "packages/core/src/domain.ts"],
  ["UNDO_OUTCOME", "packages/core/src/domain.ts"],
  ["IMPORT_STATE", "packages/core/src/persist/imports/types.ts"],
  ["IMPORT_FILE_STATE", "packages/core/src/persist/imports/types.ts"],
  ["IMPORT_SOURCE", "packages/core/src/persist/imports/types.ts"],
  ["TASTE_CANDIDATE_STATUS", "packages/core/src/taste/candidates.ts"],
  ["TASTE_CANDIDATE_RELATION", "packages/core/src/taste/candidates.ts"],
  ["PLAYLIST_ACTION", "packages/core/src/playlists/vocabulary.ts"],
  ["PLAYLIST_STATUS", "packages/core/src/playlists/vocabulary.ts"],
];
const vocabularyValues = {};
for (const [name, file] of vocabularyHomes) vocabularyValues[name] = stringMapValues(file, `export const ${name} =`);
const propertyVocab = {
  state: new Set([
    ...vocabularyValues.DOWNLOAD_STATE,
    ...vocabularyValues.CLIENT_STATE,
    ...vocabularyValues.WANTED_STATE,
    ...vocabularyValues.IMPORT_STATE,
    ...vocabularyValues.IMPORT_FILE_STATE,
    ...vocabularyValues.SEND_INTENT_STATE,
  ]),
  outcome: new Set([
    ...vocabularyValues.OUTCOME,
    ...vocabularyValues.OPERATION_OUTCOME,
    ...vocabularyValues.UNDO_OUTCOME,
  ]),
  action: new Set([
    ...vocabularyValues.ACTION,
    ...vocabularyValues.OPERATION_ACTION,
    ...vocabularyValues.PLAYLIST_ACTION,
  ]),
  phase: new Set(vocabularyValues.WANTED_STATUS_PHASE),
  intent: new Set(vocabularyValues.SEND_INTENT_STATE),
  protocol: new Set(vocabularyValues.DOWNLOAD_PROTOCOL),
  gate: new Set(vocabularyValues.GATE),
};
// Remaining inline comparisons belong to local vocabularies that still need
// their own maps; the ceiling may only fall as those are migrated.
const STRICT_VOCAB_LITERAL_CEILING = 42;
const strictVocabHits = [];
for (const file of sourceFiles) {
  if (file.includes("/tests/") || !/^packages\/(core|server)\/src\/.*\.ts$/.test(file)) continue;
  read(file).split("\n").forEach((line, index) => {
    if (/^\s*(?:\*|\/\/)/.test(line)) return;
    for (const match of line.matchAll(/\b(state|outcome|action|phase|intent|protocol|gate)\s*(?:(?:===|!==|==|!=)\s*"([^"]+)"|:\s*"([^"]+)")/g)) {
      const value = match[2] ?? match[3];
      if (!propertyVocab[match[1]]?.has(value)) continue;
      const rest = line.slice((match.index ?? 0) + match[0].length);
      if (rest.trimStart().startsWith("|")) return;
      strictVocabHits.push(`${file}:${index + 1}`);
    }
  });
}
if (strictVocabHits.length === 0) {
  pass("dry", "strict vocabulary has no inline comparisons or assignments");
} else if (strictVocabHits.length <= STRICT_VOCAB_LITERAL_CEILING) {
  pass(
    "dry",
    `strict vocabulary inline-literal ratchet: ${strictVocabHits.length} remaining (ceiling ${STRICT_VOCAB_LITERAL_CEILING}; may only fall)`,
  );
} else {
  fail(
    "dry",
    `strict vocabulary inline literals grew to ${strictVocabHits.length} (ceiling ${STRICT_VOCAB_LITERAL_CEILING}): ${strictVocabHits.slice(0, 8).join(", ")}`,
  );
}

// ---------------------------------------------------------------------------
// J. UI hygiene and IA.
// ---------------------------------------------------------------------------

const shell = read("packages/ui/components/Shell.tsx");
const navHrefs = [...shell.matchAll(/href:\s*"([^"]+)"/g)].map((match) => match[1]);
const duplicateHrefs = navHrefs.filter((href, index) => navHrefs.indexOf(href) !== index);
if (duplicateHrefs.length === 0) {
  pass("ia", `${navHrefs.length} primary nav entries, no duplicate href`);
} else {
  fail("ia", `duplicate primary nav href: ${[...new Set(duplicateHrefs)].join(", ")}`);
}
const missingNavPages = navHrefs.filter((href) => {
  const page = href === "/" ? "packages/ui/app/page.tsx" : `packages/ui/app${href}/page.tsx`;
  return !has(page);
});
if (missingNavPages.length === 0) {
  pass("ia", "every primary nav href resolves to a page");
} else {
  fail("ia", `nav hrefs with no page: ${missingNavPages.join(", ")}`);
}
const pageRoutes = [];
for (const file of allFiles.filter((entry) => /^packages\/ui\/app\/.*page\.tsx$/.test(entry))) {
  const route = `/${dirname(relative("packages/ui/app", file))}`.replace(/\/\.$/, "/");
  pageRoutes.push(route === "/" ? "/" : route);
}
// The landing route has no nav entry by design: the sidebar lockup links there.
// Comments are stripped first, or a commented-out lockup would satisfy the check
// while the rendered sidebar has no link at all. `nav.test.tsx` asserts it on the
// rendered tree; this is the cheap static half.
const shellCode = shell
  .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
  .replace(/^\s*\/\/.*$/gm, "");
const homeLinked = navHrefs.includes("/") || /<BrandLockup[^>]*href="\/"/.test(shellCode);
const secondaryPages = pageRoutes.filter(
  (route) => !navHrefs.includes(route) && !(route === "/" && homeLinked),
);
// A page deliberately kept out of the main menu still needs a labelled link
// from another screen. `/setup` is the restartable startup wizard, housed in
// Settings → Settings tools so a fresh install does not advertise "start over"
// beside every primary destination. An undeclared secondary page stays a WARN.
const settingsScreenSource = [
  read("packages/ui/app/settings/page.tsx"),
  ...sourceFiles
    .filter((file) => file.startsWith("packages/ui/components/settings/page/"))
    .sort()
    .map((file) => read(file)),
].join("\n");
const SECONDARY_PAGES = new Map([
  ["/setup", { source: "packages/ui/app/settings/page.tsx", snippet: 'href="/setup">Setup wizard<', feature: "setup" }],
]);
const unlinkedSecondary = secondaryPages.filter((route) => {
  const declaration = SECONDARY_PAGES.get(route);
  return declaration === undefined || !settingsScreenSource.includes(declaration.snippet);
});
if (secondaryPages.length === 0) {
  pass("ia", "every dashboard page appears in the primary nav");
} else if (unlinkedSecondary.length === 0) {
  pass("ia", `${secondaryPages.length} secondary page${secondaryPages.length === 1 ? "" : "s"} linked outside the primary nav (${secondaryPages.join(", ")})`);
} else {
  warn("ia", `pages not in primary nav (must have a labelled secondary link): ${unlinkedSecondary.join(", ")}`);
}

function jsxInputs(text) {
  const tags = [];
  let index = 0;
  while ((index = text.indexOf("<input", index)) !== -1) {
    let cursor = index + 6;
    let depth = 0;
    let quote = null;
    for (; cursor < text.length; cursor += 1) {
      const character = text[cursor];
      if (quote) {
        if (character === quote && text[cursor - 1] !== "\\") quote = null;
        continue;
      }
      if (character === '"' || character === "'" || character === "`") {
        quote = character;
        continue;
      }
      if (character === "{") {
        depth += 1;
        continue;
      }
      if (character === "}") {
        depth -= 1;
        continue;
      }
      if (character === ">" && depth === 0) break;
    }
    tags.push(text.slice(index, cursor + 1));
    index = cursor + 1;
  }
  return tags;
}
const untypedInputs = [];
let inputCount = 0;
for (const file of allFiles.filter((entry) => /^packages\/ui\/(app|components)\/.*\.tsx$/.test(entry))) {
  for (const tag of jsxInputs(read(file))) {
    inputCount += 1;
    if (!/\btype\s*=/.test(tag)) untypedInputs.push(file);
  }
}
if (untypedInputs.length === 0) {
  pass("ui", `all ${inputCount} dashboard inputs declare a type`);
} else {
  fail(
    "ui",
    `${untypedInputs.length}/${inputCount} dashboard inputs rely on the default text type (${[...new Set(untypedInputs)].join(", ")})`,
  );
}

// The settings page must render through the typed control, not by guessing a
// shape from the runtime value. The negative checks are the ones that matter:
// a JSON textarea or a hand-rolled switch is how the old page drifted.
// Every kind the server can publish must have a control. A new kind without a
// case renders nothing at all, and the settings page would show a label above a
// blank row — which reads as "this setting has no value", not as "nobody
// implemented this control".
const publishedKinds = [...settingsSource.matchAll(/SettingKind =([\s\S]*?);/g)]
  .flatMap((match) => [...match[1].matchAll(/"([a-z]+)"/g)].map((word) => word[1]));
const controlSource = read("packages/ui/components/controls/SettingControl.tsx");
const missingKinds = [...new Set(publishedKinds)].filter(
  (kind) => !new RegExp(`case "${kind}"`).test(controlSource),
);
if (publishedKinds.length === 0) {
  warn("ui", "the published SettingKind could not be read; the control-coverage check is blind");
} else if (missingKinds.length === 0) {
  pass("ui", `all ${new Set(publishedKinds).size} published setting kinds have a control`);
} else {
  fail("ui", `a published setting kind has no control: ${missingKinds.join(", ")} — see SettingControl.tsx`);
}

const settingsPage = settingsScreenSource;
const settingRowSource = read("packages/ui/components/settings/SettingRow.tsx");
const settingsProblems = [];
const directSettingControl =
  /components\/controls/.test(settingsPage) && /<SettingControl/.test(settingsPage);
// Rows moved into SettingRow; the page still renders every setting through
// SettingControl when it delegates to that component and the row imports it.
const delegatedSettingControl =
  /<SettingRow/.test(settingsPage) &&
  /from "\.\.\/controls"/.test(settingRowSource) &&
  /<SettingControl/.test(settingRowSource);
if (!directSettingControl && !delegatedSettingControl) {
  settingsProblems.push("no SettingControl element");
}
if (/JSON\.parse\(\s*text\s*\)/.test(settingsPage)) settingsProblems.push("parses a JSON draft");
if (/type="checkbox"/.test(settingsPage)) settingsProblems.push("a checkbox instead of a switch");
if (settingsProblems.length === 0) {
  pass("ui", "the settings page renders through SettingControl, by the published kind");
} else {
  warn("ui", `the settings page may be guessing types again: ${settingsProblems.join(", ")}`);
}

// The media category picker has one catalogue: core's CATEGORY_TREE. The three
// category settings must publish itemKind "category", SettingControl must route
// that to CategoryListEditor, the editor must read the catalogue from
// /api/sites, and the route must serve CATEGORY_CATALOGUE derived from the tree.
// A local UI list or a numeric chip field would pass every other check while
// silently drifting from the validator and the Newznab projection.
const categorySpecs = [...settingsSource.matchAll(
  /"(media\.(?:music|movie|tv)\.indexers\.categories)": \{([\s\S]*?)\n {2}\},/g,
)];
const categoryWiring = [];
if (categorySpecs.length !== 3) {
  categoryWiring.push(`expected 3 media category setting specs, found ${categorySpecs.length}`);
}
if (categorySpecs.some((match) =>
  !/kind:\s*"list"/.test(match[2] ?? "") || !/itemKind:\s*"category"/.test(match[2] ?? ""))) {
  categoryWiring.push("a media category setting does not publish list/itemKind category");
}
if (!/setting\.itemKind === "category"/.test(controlSource)) {
  categoryWiring.push("SettingControl has no category picker branch");
}
const categoryEditorPath = "packages/ui/components/controls/category-list/CategoryListEditor.tsx";
if (!has(categoryEditorPath)) {
  categoryWiring.push("CategoryListEditor is missing");
} else if (!read(categoryEditorPath).includes('useApi<SitesResponse>("/api/sites")')) {
  categoryWiring.push("CategoryListEditor does not read the catalogue from /api/sites");
}
if (!/categories:\s*CATEGORY_CATALOGUE/.test(read("packages/server/src/sites.ts"))) {
  categoryWiring.push("GET /api/sites does not publish CATEGORY_CATALOGUE");
}
const categorySource = read("packages/core/src/indexers/categories.ts");
const treeStart = categorySource.indexOf("export const CATEGORY_TREE");
const treeBlock = treeStart === -1
  ? ""
  : categorySource.slice(treeStart, categorySource.indexOf("]);", treeStart));
const treeNodes = (treeBlock.match(/\{ id:/g) ?? []).length;
const treeLabels = (treeBlock.match(/\blabel:/g) ?? []).length;
if (!/export const CATEGORY_CATALOGUE[^=]*=\s*Object\.freeze\(\s*CATEGORY_TREE\.map/.test(categorySource)) {
  categoryWiring.push("CATEGORY_CATALOGUE is not derived from CATEGORY_TREE");
}
if (treeNodes === 0 || treeLabels !== treeNodes) {
  categoryWiring.push(`CATEGORY_TREE has ${treeNodes} nodes but ${treeLabels} labels`);
}
if (categoryWiring.length === 0) {
  pass("ui", "media category settings use the core-derived catalogue picker end to end");
} else {
  fail("ui", `category picker drift: ${categoryWiring.join("; ")}`);
}

// ---------------------------------------------------------------------------
// J2. The dashboard speaks to the person using it.
//
// The dashboard copy standard: a page explains what it is for and
// what a control does, and nothing else. The rule a check can enforce is narrow
// but it is the one that produced the complaint — an endpoint path or the phrase
// "ok means" inside a title, subtitle or hint, where a person reads it. Code
// comments, hook calls and `fetch` paths are excluded by construction: only the
// three copy-bearing attributes are read.
//
// `diagnostics` is the page whose job is to show exactly this, so it is
// allowlisted once, with the reason beside it.
// ---------------------------------------------------------------------------

const UI_COPY_ALLOWLIST = [
  // Its whole purpose is to show the wire surface and the migration state.
  "packages/ui/app/diagnostics/page.tsx",
];
const COPY_ATTRIBUTE = /\b(?:title|subtitle|hint)=(?:\{?["'`])([^"'`]*)/g;
const COPY_OFFENCES = [/\(\s*\/api\//, /\bok means\b/, /\bGET \/api\b/, /\bPOST \/api\b/];
// A JSX text node is the other half: the setup page carried "ok means …" and
// `POST /api/providers/:id/test` as body prose, which the attribute check cannot
// see. String literals in a module-level map are the same class — the page renders
// them verbatim — so a `const … = "…"`/#-comment-free line is read too. Comments
// are excluded, which is what keeps this from firing on the notes the code needs.
const jsxTextOffence = /\b(?:ok means|GET \/api|POST \/api|PATCH \/api|DELETE \/api)\b/;
const uiCopyFiles = sourceFiles.filter(
  (file) => /^packages\/ui\/(app|components)\//.test(file) && file.endsWith(".tsx"),
);
const copyProblems = [];
for (const file of uiCopyFiles) {
  if (UI_COPY_ALLOWLIST.includes(file)) continue;
  const text = read(file);
  for (const match of text.matchAll(COPY_ATTRIBUTE)) {
    const value = match[1] ?? "";
    if (COPY_OFFENCES.some((pattern) => pattern.test(value))) {
      copyProblems.push(`${file}: ${match[0].slice(0, 80)}`);
    }
  }
  // Body prose and module-level strings. Three exclusions, each for a reason:
  // a comment is for the maintainer, and the standard puts a technical fact behind
  // a `<details>` the person chooses to open — so a line inside one is allowed.
  let detailsDepth = 0;
  // Two comment kinds with two terminators: a `/** … */` JSDoc ends at `*/`, a
  // `{/* … */}` JSX comment ends at `*/}`. Conflating them let one JSDoc near the
  // top of a file swallow everything after it, which is how the first version of
  // this check passed while a `PATCH /api/settings` hint sat 300 lines below one.
  let blockComment = 0;
  let jsxComment = 0;
  let markerWithin = -1;
  for (const [index, line] of text.split("\n").entries()) {
    const trimmed = line.trim();
    // A JSX comment spans lines and is delimited differently from a line comment,
    // so its interior has to be tracked rather than matched.
    if (jsxComment > 0) {
      if (trimmed.includes("*/}")) jsxComment = 0;
      continue;
    }
    if (blockComment > 0) {
      if (trimmed.includes("*/")) blockComment = 0;
      continue;
    }
    if (trimmed.startsWith("{/*")) {
      if (!trimmed.includes("*/}")) jsxComment = 1;
      continue;
    }
    if (trimmed.startsWith("/*")) {
      if (!trimmed.includes("*/")) blockComment = 1;
      continue;
    }
    // The marker is a comment, so it has to be read before comments are skipped.
    if (trimmed.includes("ui-copy: details")) markerWithin = Number.POSITIVE_INFINITY;
    if (trimmed.startsWith("*") || trimmed.startsWith("//")) continue;
    if (/^<details\b/.test(trimmed)) detailsDepth += 1;
    const wasInsideDetails = detailsDepth > 0;
    if (/^<\/details>/.test(trimmed)) detailsDepth = Math.max(0, detailsDepth - 1);
    // A declaration is not copy — where it is *rendered* decides. The standard
    // allows a fact behind a `<details>` a person opens, and a table declared at
    // module scope is rendered there, so it says so on the declaration itself.
    // The marker travels with the code instead of an allowlist that rots.
    // The marker covers the declaration that follows it, up to its closing `];`,
    // because a table of paths is long and a fixed window would be a guess.
    if (markerWithin === Number.POSITIVE_INFINITY && /^\];/.test(trimmed)) markerWithin = index;
    const marked = index <= markerWithin;
    if (wasInsideDetails || detailsDepth > 0 || marked) continue;
    if (jsxTextOffence.test(line)) {
      copyProblems.push(`${file}:${index + 1}: ${trimmed.slice(0, 80)}`);
    }
  }
}
if (copyProblems.length === 0) {
  pass("ui", `${uiCopyFiles.length} dashboard files keep endpoint paths and "ok means" out of a title, subtitle or hint`);
} else {
  fail(
    "ui",
    `dashboard copy addressed to a reviewer rather than a user: ${copyProblems.join(" | ")}`,
  );
}

// A `ready` feature rendered through `Planned`, whose entire vocabulary is
// "blocked by". The clients page did this: a green `ready` badge sat directly
// above "Blocked by the SABnzbd adapter" for an adapter that exists.
const plannedOffences = [];
for (const file of sourceFiles.filter((entry) => /^packages\/ui\/app\//.test(entry) && entry.endsWith(".tsx"))) {
  const text = read(file);
  // A `Planned` whose `status` prop comes from the feature matrix is the shape
  // that produced the contradiction; a literal status is the page's own claim and
  // cannot disagree with the matrix.
  for (const match of text.matchAll(/<Planned\b[\s\S]{0,400}?>/g)) {
    // Any status expression that reads the feature matrix, whichever helper it
    // goes through: the point is that the number came from the matrix, not from
    // this page's own knowledge of itself.
    const statusAttribute = /status=\{([^}]*)\}/.exec(match[0]);
    if (statusAttribute !== null && /feature/i.test(statusAttribute[1] ?? "")) {
      plannedOffences.push(`${file}: ${match[0].replace(/\s+/g, " ").slice(0, 90)}`);
    }
  }
}
if (plannedOffences.length === 0) {
  pass("ui", "no ready feature takes its status from the matrix inside a Planned card");
} else {
  fail(
    "ui",
    `a Planned card takes its status from the feature matrix, so a ready feature renders as blocked: ${plannedOffences.join(" | ")}`,
  );
}

// The dashboard README's route table is the first map a contributor reads. It
// once marked six built pages as placeholders and missed eight routes. Pin each
// row to a page, and its State to the matrix status of the feature the nav item
// names; the descriptions stay prose.
const navFeatures = new Map(
  [...read("packages/ui/components/Shell.tsx").matchAll(/\{\s*href:\s*"([^"]+)"[^}]*\}/g)].map((match) => [
    match[1],
    /feature:\s*"([^"]+)"/.exec(match[0])?.[1],
  ]),
);
// A declared secondary page can still name the matrix row it surfaces; the
// route table's State column reads from the same declaration.
for (const [route, declaration] of SECONDARY_PAGES) {
  if (declaration.feature !== undefined) navFeatures.set(route, declaration.feature);
}
const uiPages = [
  ...new Set(
    allFiles
      .filter((file) => /^packages\/ui\/app\/.*page\.tsx$/.test(file))
      .map((file) => {
        const dir = dirname(relative("packages/ui/app", file));
        return dir === "." ? "/" : `/${dir}`;
      }),
  ),
];
const readmeRows = [...read("packages/ui/README.md").matchAll(/^\| `(\/[a-z/-]*)`[^|]*\|[^|]*\| ([^|]+) \|$/gm)].map(
  (match) => ({ route: match[1], state: match[2].trim() }),
);
const routeTableProblems = [];
for (const page of uiPages) {
  if (!readmeRows.some((row) => row.route === page)) routeTableProblems.push(`${page} has no row`);
}
for (const row of readmeRows) {
  if (!uiPages.includes(row.route)) {
    routeTableProblems.push(`${row.route} has no page`);
    continue;
  }
  const featureId = navFeatures.get(row.route);
  const expected = featureId === undefined ? "no row" : features.find((feature) => feature.id === featureId)?.status;
  if (expected === undefined || !row.state.startsWith(expected)) {
    routeTableProblems.push(`${row.route} says "${row.state}", the matrix says ${expected ?? `nothing for ${featureId}`}`);
  }
}
if (routeTableProblems.length === 0) {
  pass("docs", `packages/ui/README.md lists all ${uiPages.length} routes with the matrix status of each`);
} else {
  fail("docs", `packages/ui/README.md route table drifted: ${routeTableProblems.join(" | ")}`);
}

// ---------------------------------------------------------------------------
// K. Operations: the safety rails.
// ---------------------------------------------------------------------------

const rails = [
  ["scripts/test-safe.sh", /MemoryMax=/, "the memory cap"],
  ["scripts/docker-gate.sh", /docker compose up/, "the container gate"],
  ["scripts/smoke.sh", /smoke/, "the container acceptance check"],
  ["compose.yaml", /services:/, "the stack"],
];
const missingRails = rails.filter(([file, pattern]) => !has(file) || !pattern.test(read(file)));
if (missingRails.length === 0) {
  pass("ops", "test-safe, the docker gate, smoke and compose.yaml are present");
} else {
  fail("ops", `missing safety rail: ${missingRails.map(([file]) => file).join(", ")}`);
}
const composeFiles = allFiles
  .filter((file) => !file.includes("/") && /^(docker-)?compose(\.[^/]+)?\.ya?ml$/.test(file))
  .sort();
if (composeFiles.length === 1 && composeFiles[0] === "compose.yaml") {
  pass("ops", "compose.yaml is the only Compose file");
} else {
  fail("ops", `expected compose.yaml to be the only Compose file; found: ${composeFiles.join(", ") || "(none)"}`);
}
if (!/--test-timeout=60000/.test(read("scripts/test-safe.sh"))) {
  warn("ops", "scripts/test-safe.sh no longer passes --test-timeout=60000");
}
const meminfo = readFileSync("/proc/meminfo", "utf8");
const availableKb = Number(/MemAvailable:\s*(\d+)\s*kB/.exec(meminfo)?.[1] ?? "0");
if (availableKb >= 2 * 1024 * 1024) {
  pass("ops", `${Math.round(availableKb / 1024 / 1024 * 10) / 10} GiB available; a targeted test run is safe`);
} else {
  warn("ops", `only ${Math.round(availableKb / 1024 / 1024 * 10) / 10} GiB available; defer compiles, do docs or review`);
}

// ---------------------------------------------------------------------------
// L. Lockfile drift (WARN only: it is pre-existing in this tree).
// ---------------------------------------------------------------------------

const status = git("status", "--porcelain").split("\n").filter(Boolean);
const lockChanged = status.some((line) => line.slice(3).trim() === "package-lock.json");
// Only a **dependency** edit owes the lockfile anything. A `scripts` or `files`
// change does not, and a check that says it does teaches the next agent to run
// `npm install --package-lock-only` for a one-line lint edit and commit a lock
// diff that means nothing.
const LOCK_FIELDS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies", "engines", "packageManager"];
const lockFingerprint = (text) => {
  try {
    const manifest = JSON.parse(text);
    return JSON.stringify(LOCK_FIELDS.map((field) => manifest[field] ?? null));
  } catch {
    return "unparseable";
  }
};
const changedManifests = status
  .map((line) => line.slice(3).trim())
  .filter((path) => /(^|\/)package\.json$/.test(path));
const manifestsOwingALock = changedManifests.filter((path) => {
  const before = git("show", `HEAD:${path}`);
  if (before === "") return true;
  return lockFingerprint(before) !== lockFingerprint(read(path));
});
if (lockChanged) {
  warn("ops", "package-lock.json has uncommitted changes; commit it with the manifest change or restore it");
} else if (manifestsOwingALock.length > 0) {
  warn("ops", `dependencies changed in ${manifestsOwingALock.join(", ")} without package-lock.json; run npm install --package-lock-only`);
} else if (changedManifests.length > 0) {
  pass("ops", `package-lock.json is clean; ${changedManifests.length} package.json edit(s) touch no dependency, so they owe it nothing`);
} else {
  pass("ops", "package-lock.json is clean and matches the manifests");
}

// ---------------------------------------------------------------------------
// M. The lint ratchet.
// ---------------------------------------------------------------------------
//
// `npm run lint` fails on any **error**, and its `--max-warnings` is the baseline
// below. The ratchet has reached zero: 116 `!` assertions arrived with the linter,
// were worked down in three sweeps, and the remaining count is now a ceiling no
// commit may raise. A warning nobody fails on is a warning that grows.
//
// The baseline is read from the manifest rather than restated here, so the two
// cannot disagree; this check only asserts that a lint script exists and that its
// baseline has not been raised above `LINT_BASELINE_CEILING`.

const rootManifest = read("package.json");
const lintScript = /"lint":\s*"([^"]+)"/.exec(rootManifest)?.[1];
const lintBaseline = Number(/"lint":\s*"[^"]*--max-warnings\s+(\d+)"/.exec(rootManifest)?.[1] ?? NaN);
const LINT_BASELINE_CEILING = 0;
if (lintScript === undefined) {
  fail("solid", "package.json has no `lint` script; the linter would be a tool nobody runs");
} else if (Number.isNaN(lintBaseline)) {
  fail("solid", `\`npm run lint\` must bound its warnings with --max-warnings; got: ${lintScript}`);
} else if (lintBaseline > LINT_BASELINE_CEILING) {
  fail("solid", `the lint warning baseline rose to ${lintBaseline}; it may only fall from ${LINT_BASELINE_CEILING}`);
} else {
  pass("solid", `lint fails on errors and holds its warnings at ${lintBaseline} (ceiling ${LINT_BASELINE_CEILING}; the count may only fall)`);
}
if (!has("eslint.config.mjs")) {
  fail("solid", "eslint.config.mjs is missing; the lint script has no config");
} else if (!/typescript-eslint/.test(read("eslint.config.mjs"))) {
  fail("solid", "eslint.config.mjs does not extend typescript-eslint; a plain-ESLint config cannot see TypeScript");
}

// ---------------------------------------------------------------------------
// N. Release version consistency.
// ---------------------------------------------------------------------------
//
// The version is one fact with several published copies: the root manifest,
// every workspace manifest, the internal dependency pins, package-lock.json and
// CITATION.cff (plus a release tag when HEAD carries one). A release is not a
// release if one copy says 0.2.0 and another says 0.3.0.
const VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const versionProblems = [];
let releaseVersion = null;
let rootPackage = null;
try {
  rootPackage = JSON.parse(rootManifest);
  releaseVersion = rootPackage.version;
  if (typeof releaseVersion !== "string" || !VERSION_PATTERN.test(releaseVersion)) {
    versionProblems.push(`package.json version ${JSON.stringify(releaseVersion)} is not SemVer`);
  }
} catch {
  versionProblems.push("package.json is unreadable");
}
const workspaceManifests = allFiles
  .filter((file) => /^packages\/[^/]+\/package\.json$/.test(file))
  .sort()
  .flatMap((file) => {
    try {
      return [{ path: file, manifest: JSON.parse(read(file)) }];
    } catch {
      versionProblems.push(`${file} is unreadable`);
      return [];
    }
  });
if (workspaceManifests.length === 0) {
  versionProblems.push("no workspace manifests found under packages/*/package.json");
}
for (const { path: manifestPath, manifest } of workspaceManifests) {
  if (manifest.version !== releaseVersion) {
    versionProblems.push(`${manifestPath} version ${JSON.stringify(manifest.version)} != ${JSON.stringify(releaseVersion)}`);
  }
  for (const field of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
    for (const [dependency, range] of Object.entries(manifest[field] ?? {})) {
      if (!dependency.startsWith("@freebootarr/")) continue;
      const target = workspaceManifests.find((entry) => entry.manifest.name === dependency);
      if (target === undefined) {
        versionProblems.push(`${manifestPath} depends on unknown workspace ${dependency}`);
      } else if (range !== target.manifest.version) {
        versionProblems.push(`${manifestPath} pins ${dependency} at ${JSON.stringify(range)} but ${dependency} is ${JSON.stringify(target.manifest.version)}`);
      }
    }
  }
}
try {
  const lock = JSON.parse(read("package-lock.json"));
  if (lock.version !== releaseVersion) {
    versionProblems.push(`package-lock.json version ${JSON.stringify(lock.version)} != ${JSON.stringify(releaseVersion)}`);
  }
  if (lock.packages?.[""]?.version !== releaseVersion) {
    versionProblems.push(`package-lock.json root package version ${JSON.stringify(lock.packages?.[""]?.version)} != ${JSON.stringify(releaseVersion)}`);
  }
  for (const { path: manifestPath, manifest } of workspaceManifests) {
    const lockKey = manifestPath.replace(/\/package\.json$/, "");
    const entry = lock.packages?.[lockKey];
    if (entry === undefined) {
      versionProblems.push(`package-lock.json has no workspace entry for ${lockKey}`);
      continue;
    }
    if (entry.version !== manifest.version) {
      versionProblems.push(`package-lock.json ${lockKey} version ${JSON.stringify(entry.version)} != ${JSON.stringify(manifest.version)}`);
    }
    for (const [dependency, range] of Object.entries(entry.dependencies ?? {})) {
      if (!dependency.startsWith("@freebootarr/")) continue;
      const target = workspaceManifests.find((candidate) => candidate.manifest.name === dependency);
      if (target !== undefined && range !== target.manifest.version) {
        versionProblems.push(`package-lock.json ${lockKey} pins ${dependency} at ${JSON.stringify(range)} != ${JSON.stringify(target.manifest.version)}`);
      }
    }
  }
} catch {
  versionProblems.push("package-lock.json is unreadable");
}
if (!has("CITATION.cff")) {
  versionProblems.push("CITATION.cff is missing");
} else {
  const citation = read("CITATION.cff");
  const citationVersion = /^version:\s*"?([^"\n]+)"?\s*$/m.exec(citation)?.[1]?.trim();
  if (citationVersion === undefined) {
    versionProblems.push("CITATION.cff has no version");
  } else if (citationVersion !== releaseVersion) {
    versionProblems.push(`CITATION.cff version ${citationVersion} != ${releaseVersion}`);
  }
  if (!/^date-released:\s*"?\d{4}-\d{2}-\d{2}"?\s*$/m.test(citation)) {
    versionProblems.push("CITATION.cff has no date-released in YYYY-MM-DD form");
  }
}
const headTags = git("tag", "--points-at", "HEAD")
  .split("\n")
  .map((tag) => tag.trim())
  .filter(Boolean);
const releaseTags = headTags.filter((tag) => /^v\d/.test(tag));
if (releaseTags.length > 0 && !releaseTags.includes(`v${releaseVersion}`)) {
  versionProblems.push(`HEAD is tagged ${releaseTags.join(", ")} but the manifests say ${releaseVersion}`);
}
if (versionProblems.length === 0) {
  const tagNote = releaseTags.length > 0 ? `tag ${releaseTags.join(", ")}` : "no release tag at HEAD";
  pass(
    "release",
    `version ${releaseVersion} agrees across ${workspaceManifests.length} workspace manifests, package-lock.json, CITATION.cff and ${tagNote}`,
  );
} else {
  fail(
    "release",
    `release version drift: ${versionProblems.join("; ")} — bump the root/workspace manifests, internal pins, package-lock.json and CITATION.cff together`,
  );
}

// ---------------------------------------------------------------------------
// O. Module and class size ratchet.
// ---------------------------------------------------------------------------
//
// A god object is a design smell, not a line count, but the line count is the
// cheap tripwire that makes the smell visible before it becomes a rewrite. The
// ceilings are deliberately mechanical: an 800-line module and a 600-line /
// 25-method class are the review boundary; split by responsibility instead of
// raising the number. Legacy ceilings may only fall, and an entry whose module
// has dropped below the limit is stale and must be deleted.

const MODULE_LINE_LIMIT = 800;
const CLASS_LINE_LIMIT = 600;
const CLASS_METHOD_LIMIT = 25;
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

// ---------------------------------------------------------------------------
// Summary and exit status.
// ---------------------------------------------------------------------------

const order = { FAIL: 0, WARN: 1, PASS: 2 };
results.sort((left, right) => order[left.level] - order[right.level]);
const counts = { PASS: 0, WARN: 0, FAIL: 0 };
for (const result of results) {
  counts[result.level] += 1;
  console.log(`${result.level} [${result.family}] ${result.message}`);
}
console.log("");
console.log(`check-drift: ${counts.PASS} PASS, ${counts.WARN} WARN, ${counts.FAIL} FAIL`);
if (counts.FAIL > 0) {
  console.log("check-drift: a FAIL is real drift; fix it or record a dated allowlist entry with a reason.");
  process.exit(1);
}
console.log("check-drift: no FAIL. Review every WARN; WARNs are not silent passes.");

NODE
