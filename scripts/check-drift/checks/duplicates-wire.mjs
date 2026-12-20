import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import {
  ROOT, pass, warn, fail, run, git, tracked, untracked, allFiles,
  read, has, readTsTree, sourceFiles, features, featureChunks, settingsSource,
} from "../context.mjs";

export default function check() {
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


}
