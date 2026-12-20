import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import {
  ROOT, pass, warn, fail, run, git, tracked, untracked, allFiles,
  read, has, readTsTree, sourceFiles, features, featureChunks, settingsSource,
} from "../context.mjs";

export default function check() {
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


}
