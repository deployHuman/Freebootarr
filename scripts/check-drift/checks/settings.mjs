import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import {
  ROOT, pass, warn, fail, run, git, tracked, untracked, allFiles,
  read, has, readTsTree, sourceFiles, features, featureChunks, settingsSource,
} from "../context.mjs";

export default function check() {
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


}
