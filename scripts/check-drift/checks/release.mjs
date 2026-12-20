import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import {
  ROOT, pass, warn, fail, run, git, tracked, untracked, allFiles,
  read, has, readTsTree, sourceFiles, features, featureChunks, settingsSource,
} from "../context.mjs";

export default function check() {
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


}
