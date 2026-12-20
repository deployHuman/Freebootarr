import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import {
  ROOT, pass, warn, fail, run, git, tracked, untracked, allFiles,
  read, has, readTsTree, sourceFiles, features, featureChunks, settingsSource,
} from "../context.mjs";

export default function check() {
// ---------------------------------------------------------------------------
// Vocabulary, error and parser homes (second half of section I).
// ---------------------------------------------------------------------------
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

const stringErrorHomes = new Set([
  "packages/core/src/errors.ts",
  "packages/cli/src/errors.ts",
  "packages/ui/lib/api.ts",
]);
const stringErrorHits = [];
for (const file of sourceFiles) {
  if (file.includes("/tests/") || stringErrorHomes.has(file)) continue;
  if (!/^packages\/(core|server|cli|ui)\//.test(file)) continue;
  read(file).split("\n").forEach((line, index) => {
    if (/\bString\(\s*error\s*\)/.test(line) && !/^\s*(?:\*|\/\/)/.test(line)) {
      stringErrorHits.push(`${file}:${index + 1}`);
    }
  });
}
if (stringErrorHits.length === 0) {
  pass("dry", "no raw String(error) outside the package error helpers");
} else {
  fail(
    "dry",
    `raw String(error) outside the package error helpers: ${stringErrorHits.join(", ")} — use messageOf/toError`,
  );
}

const duplicateMissingHelperNames = ["isMissingFile", "isMissingError", "isMissingTable"];
const duplicateMissingHelpers = [];
for (const file of sourceFiles) {
  if (file.includes("/tests/") || file === "packages/core/src/persist/errors.ts") continue;
  if (!/^packages\/(core|server|cli|ui)\//.test(file)) continue;
  read(file).split("\n").forEach((line, index) => {
    for (const name of duplicateMissingHelperNames) {
      if (new RegExp(`\\bfunction\\s+${name}\\s*\\(`).test(line)) {
        duplicateMissingHelpers.push(`${file}:${index + 1} (${name})`);
      }
    }
  });
}
if (duplicateMissingHelpers.length === 0) {
  pass("dry", "missing-file/missing-table helpers use the shared errors homes");
} else {
  fail(
    "dry",
    `duplicate missing helper: ${duplicateMissingHelpers.join(", ")} — use isMissing/isMissingTable`,
  );
}

const slugRegexHits = [];
for (const file of sourceFiles) {
  if (file.includes("/tests/") || file === "packages/ui/lib/text.ts") continue;
  if (!/^packages\/(core|server|cli|ui)\/(src|lib|app|components)\//.test(file)) continue;
  read(file).split("\n").forEach((line, index) => {
    if (/replace\(\s*\/\[\^a-z0-9\]\+\/g\s*,\s*"-"\s*\)/.test(line)) {
      slugRegexHits.push(`${file}:${index + 1}`);
    }
  });
}
if (slugRegexHits.length === 0) {
  pass("dry", "slug derivation uses asciiSlug/unicodeSlug");
} else {
  fail(
    "dry",
    `local slug regex outside the shared helpers: ${slugRegexHits.join(", ")} — use asciiSlug/unicodeSlug`,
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
  ["ARR_SETTING_ACTION", "packages/core/src/arr-import/types.ts"],
  ["ARR_PROVIDER_ACTION", "packages/core/src/arr-import/types.ts"],
  ["ARR_APPLY_RESULT", "packages/core/src/arr-import/types.ts"],
  ["COMPAT_QUEUE_STATE", "packages/core/src/compat/types.ts"],
  ["LIBRARY_BACKFILL_ACTION", "packages/core/src/library/backfill.ts"],
  ["ORGANISE_STEP_OUTCOME", "packages/core/src/library/organise/types.ts"],
  ["LIBRARY_MOVE_OUTCOME", "packages/core/src/persist/library-moves.ts"],
  ["SCAN_STATE", "packages/core/src/library/scan-types.ts"],
  ["PLUGIN_HOST_STATE", "packages/core/src/plugins/host/types.ts"],
  ["RECOVERY_ACTION_OUTCOME", "packages/core/src/recovery/types.ts"],
  ["RECOVERY_RESTORE_OUTCOME", "packages/core/src/recovery/types.ts"],
  ["PROVIDER_BACKUP_ACTION", "packages/core/src/registry/store/backup.ts"],
  ["WANTED_BULK_ACTION", "packages/core/src/wanted/types.ts"],
  ["DISCOVER_CARD_STATE", "packages/core/src/discover/types.ts"],
  ["METADATA_CANDIDATE_STATE", "packages/core/src/library/catalog.ts"],
  ["METADATA_REFRESH_RUN_STATE", "packages/core/src/persist/metadata/writes.ts"],
  ["SERIES_TRACKING_ITEM_ACTION", "packages/server/src/jobs/series-tracking-vocabulary.ts"],
  ["SERIES_TRACKING_POLICY_ACTION", "packages/server/src/jobs/series-tracking-vocabulary.ts"],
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
    ...vocabularyValues.COMPAT_QUEUE_STATE,
    ...vocabularyValues.SCAN_STATE,
    ...vocabularyValues.PLUGIN_HOST_STATE,
    ...vocabularyValues.DISCOVER_CARD_STATE,
    ...vocabularyValues.METADATA_CANDIDATE_STATE,
    ...vocabularyValues.METADATA_REFRESH_RUN_STATE,
  ]),
  outcome: new Set([
    ...vocabularyValues.OUTCOME,
    ...vocabularyValues.OPERATION_OUTCOME,
    ...vocabularyValues.UNDO_OUTCOME,
    ...vocabularyValues.ARR_APPLY_RESULT,
    ...vocabularyValues.ORGANISE_STEP_OUTCOME,
    ...vocabularyValues.LIBRARY_MOVE_OUTCOME,
    ...vocabularyValues.RECOVERY_ACTION_OUTCOME,
    ...vocabularyValues.RECOVERY_RESTORE_OUTCOME,
  ]),
  action: new Set([
    ...vocabularyValues.ACTION,
    ...vocabularyValues.OPERATION_ACTION,
    ...vocabularyValues.PLAYLIST_ACTION,
    ...vocabularyValues.ARR_SETTING_ACTION,
    ...vocabularyValues.ARR_PROVIDER_ACTION,
    ...vocabularyValues.LIBRARY_BACKFILL_ACTION,
    ...vocabularyValues.PROVIDER_BACKUP_ACTION,
    ...vocabularyValues.WANTED_BULK_ACTION,
    ...vocabularyValues.SERIES_TRACKING_ITEM_ACTION,
    ...vocabularyValues.SERIES_TRACKING_POLICY_ACTION,
  ]),
  phase: new Set(vocabularyValues.WANTED_STATUS_PHASE),
  intent: new Set(vocabularyValues.SEND_INTENT_STATE),
  protocol: new Set(vocabularyValues.DOWNLOAD_PROTOCOL),
  gate: new Set(vocabularyValues.GATE),
};
// Every mapped vocabulary value has one home; any surviving inline literal is
// drift, not a ratchet budget.
const strictVocabHits = [];
for (const file of sourceFiles) {
  if (file.includes("/tests/") || !/^packages\/(core|server)\/src\/.*\.ts$/.test(file)) continue;
  read(file).split("\n").forEach((line, index) => {
    if (/^\s*(?:\*|\/\/)/.test(line)) return;
    for (const match of line.matchAll(/\b(state|outcome|action|phase|intent|protocol|gate)\s*(?:(?:===|!==|==|!=)\s*"([^"]+)"|:\s*"([^"]+)")/g)) {
      const value = match[2] ?? match[3];
      if (!propertyVocab[match[1]]?.has(value)) continue;
      const rest = line.slice((match.index ?? 0) + match[0].length);
      if (/^\|(?!\|)/.test(rest.trimStart())) return;
      strictVocabHits.push(`${file}:${index + 1}`);
    }
  });
}
if (strictVocabHits.length === 0) {
  pass("dry", "strict vocabulary has no inline comparisons or assignments");
} else {
  fail(
    "dry",
    `strict vocabulary inline literals: ${strictVocabHits.join(", ")} — use the exported map`,
  );
}


}
