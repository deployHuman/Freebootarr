import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import {
  ROOT, pass, warn, fail, run, git, tracked, untracked, allFiles,
  read, has, readTsTree, sourceFiles, features, featureChunks, settingsSource,
} from "../context.mjs";

export default function check() {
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
// from another screen. `/setup` is the restartable startup wizard, housed on
// the Settings overview so a fresh install does not advertise "start over"
// beside every primary destination. An undeclared secondary page stays a WARN.
const settingsScreenSource = [
  read("packages/ui/app/settings/page.tsx"),
  ...sourceFiles
    .filter((file) => file.startsWith("packages/ui/components/settings/page/"))
    .sort()
    .map((file) => read(file)),
].join("\n");
const SECONDARY_PAGES = new Map([
  ["/setup", { source: "packages/ui/components/settings/page/SettingsOverview.tsx", snippet: 'href="/setup">Setup wizard<', feature: "setup" }],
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


}
