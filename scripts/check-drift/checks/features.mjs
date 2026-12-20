import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import {
  ROOT, pass, warn, fail, run, git, tracked, untracked, allFiles,
  read, has, readTsTree, sourceFiles, features, featureChunks, settingsSource,
} from "../context.mjs";

export default function check() {
// ---------------------------------------------------------------------------
// E. The feature matrix, its routes and its documents.
// ---------------------------------------------------------------------------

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


}
