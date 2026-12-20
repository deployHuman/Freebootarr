import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import {
  ROOT, pass, warn, fail, run, git, tracked, untracked, allFiles,
  read, has, readTsTree, sourceFiles, features, featureChunks, settingsSource,
} from "../context.mjs";

export default function check() {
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


}
