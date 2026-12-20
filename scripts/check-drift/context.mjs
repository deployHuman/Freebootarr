// Shared context and helpers for the drift checks. Every check module gets
// these bindings from here so a value such as the file list or the feature
// matrix is read once, not once per check.
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

export const ROOT = process.cwd();
export const results = [];
const add = (level, family, message) => results.push({ level, family, message });
export const pass = (family, message) => add("PASS", family, message);
export const warn = (family, message) => add("WARN", family, message);
export const fail = (family, message) => add("FAIL", family, message);

export function run(command, args) {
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
export const git = (...args) => run("git", args).trimEnd();
export const tracked = git("ls-files", "-z").split("\0").filter(Boolean);
export const untracked = git("ls-files", "--others", "--exclude-standard", "-z").split("\0").filter(Boolean);
export const allFiles = [...tracked, ...untracked];
export const read = (path) => readFileSync(join(ROOT, path), "utf8");
export const has = (path) => existsSync(join(ROOT, path));
export function readTsTree(dir) {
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

export const sourceFiles = allFiles.filter((file) => /\.(ts|tsx|mjs|js)$/.test(file) && !file.includes("/dist/"));

const featuresSource = read("packages/server/src/features.ts");
export const featureChunks = featuresSource.slice(featuresSource.indexOf("export const FEATURES")).split(/\n  \},\n/);
export const features = [];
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

// The settings surface lives in `settings.ts` plus `settings/specs.ts` and
// `settings/resolve.ts`. Reading it as one text keeps the checks about its
// content rather than about which file a block currently sits in.
export const settingsSource = [
  read("packages/core/src/settings.ts"),
  readTsTree("packages/core/src/settings"),
].join("\n");

export function report() {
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
}
