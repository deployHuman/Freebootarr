import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import {
  ROOT, pass, warn, fail, run, git, tracked, untracked, allFiles,
  read, has, readTsTree, sourceFiles, features, featureChunks, settingsSource,
} from "../context.mjs";

export default function check() {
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


}
