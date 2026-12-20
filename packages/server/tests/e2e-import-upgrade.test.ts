/**
 * An upgrade, driven through the real app.
 *
 * The planner and the executor already hold the old copy and finalize the new
 * one; this spec proves the wiring an operator actually reaches: an approved
 * decision, a library row and `import.allow_upgrades` produce the intent
 * server-side, and `POST /api/import` applies it. Everything is read back over
 * HTTP and on disk — the library route, the import record and the bytes — not
 * from the handler's return value alone.
 *
 * The old file is placed by a real import under its own decision, so the
 * library row the upgrade compares against is the row the importer writes. The
 * upgrade's source has a different download name and an explicit target,
 * because a link shares one inode: overwriting the old download name would
 * rewrite the library copy and there would be nothing to upgrade.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  callJson,
  patchJson,
  postJson,
  settingValue,
  startE2eApp,
  type E2eApp,
} from "./e2e-support.js";

let app: E2eApp;
let bed: string;
let downloadRoot: string;
let libraryRoot: string;

const RELATIVE = "Movie/upgrade.mkv";
const OLD_BYTES = "the old copy of the film";
const NEW_BYTES = "the new copy of the film, which is longer";

before(async () => {
  bed = fs.mkdtempSync(path.join(process.cwd(), ".tmp-e2e-import-upgrade-"));
  downloadRoot = path.join(bed, "downloads");
  libraryRoot = path.join(bed, "library");
  fs.mkdirSync(downloadRoot, { recursive: true });
  fs.mkdirSync(libraryRoot, { recursive: true });
  app = await startE2eApp();
});

after(async () => {
  await app.close();
  fs.rmSync(bed, { recursive: true, force: true });
});

function targetPath(): string {
  return path.join(fs.realpathSync(libraryRoot), RELATIVE);
}

async function recordDecision(input: {
  readonly subjectId: string;
  readonly rank: number;
  readonly components: Record<string, number>;
}): Promise<number> {
  const response = await postJson(app, "/api/decisions", {
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: input.subjectId,
    subjectName: "Upgrade E2E",
    action: "import",
    outcome: "approved",
    quality: {
      raterId: "e2e-ladder",
      raterVersion: 1,
      rank: input.rank,
      label: `rank ${input.rank}`,
    },
    components: input.components,
    score: app.core.scoreComponents(
      { ...input.components },
      app.core.effectiveSettings().weights,
    ),
    release: {
      indexerId: "e2e-indexer",
      guid: `${input.subjectId}-release`,
      sizeBytes: 1024,
    },
  });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body.decision.id as number;
}

test("a strictly better decision upgrades through the route and holds the old copy", async () => {
  const oldDecision = await recordDecision({
    subjectId: "e2e-upgrade-old",
    rank: 1,
    components: { chart: 0.2 },
  });

  // A real import places the old bytes and writes the library row the upgrade
  // will read back; nothing is seeded by hand.
  const oldSource = path.join(downloadRoot, RELATIVE);
  fs.mkdirSync(path.dirname(oldSource), { recursive: true });
  fs.writeFileSync(oldSource, OLD_BYTES);
  const oldTime = new Date("2000-01-01T00:00:00Z");
  fs.utimesSync(oldSource, oldTime, oldTime);
  const first = await postJson(app, "/api/import", {
    downloadRoot,
    libraryRoot,
    files: [{ relativeName: RELATIVE, sizeBytes: Buffer.byteLength(OLD_BYTES) }],
    apply: true,
    decisionId: oldDecision,
  });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.importState, "committed");
  const target = targetPath();
  assert.equal(fs.readFileSync(target, "utf8"), OLD_BYTES);

  const betterDecision = await recordDecision({
    subjectId: "e2e-upgrade-new",
    rank: 3,
    components: { chart: 0.9 },
  });

  // The operator's switch is a setting, not a request field.
  const configured = await patchJson(app, "/api/settings", {
    updates: [{ key: "import.allow_upgrades", value: true }],
  });
  assert.equal(configured.status, 200, JSON.stringify(configured.body));
  assert.equal(settingValue(configured.body, "import.allow_upgrades"), true);

  const newSource = path.join(downloadRoot, "Movie", "upgrade-v2.mkv");
  fs.writeFileSync(newSource, NEW_BYTES);
  const applied = await postJson(app, "/api/import", {
    downloadRoot,
    libraryRoot,
    files: [
      {
        relativeName: "Movie/upgrade-v2.mkv",
        sourcePath: newSource,
        sizeBytes: Buffer.byteLength(NEW_BYTES),
        target: RELATIVE,
      },
    ],
    apply: true,
    decisionId: betterDecision,
  });

  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.equal(applied.body.applied, true);
  assert.equal(applied.body.importState, "committed");
  assert.equal(applied.body.refused.length, 0, JSON.stringify(applied.body.refused));
  assert.equal(applied.body.placed.length, 1);
  assert.equal(applied.body.placed[0].path, target);
  assert.equal(applied.body.plan.summary.hold, 1);
  assert.equal(applied.body.plan.summary.finalize, 1);
  const holdStep = applied.body.plan.steps.find(
    (step: { kind: string }) => step.kind === "hold",
  );
  assert.ok(holdStep, "the plan shows the hold");
  assert.match(holdStep.because, /upgrading \(quality\)/);
  const refused = applied.body.plan.refusals.map((refusal: { code: string }) => refusal.code);
  assert.equal(
    refused.includes("target-exists"),
    false,
    "a proven upgrade is not a target-exists refusal",
  );

  // The library name holds the new bytes; the old copy is complete under .held.
  assert.equal(fs.readFileSync(target, "utf8"), NEW_BYTES);
  const holds = await callJson(app, `/api/import/held?libraryRoot=${encodeURIComponent(libraryRoot)}`);
  assert.equal(holds.status, 200, JSON.stringify(holds.body));
  assert.equal(holds.body.count, 1, "exactly one held copy, without its timestamp marker");
  const held = holds.body.holds[0].path as string;
  assert.equal(fs.readFileSync(held, "utf8"), OLD_BYTES);
  const swept = await postJson(app, "/api/import/held/sweep", { libraryRoot, apply: true });
  assert.equal(swept.status, 200, JSON.stringify(swept.body));
  assert.deepEqual(swept.body.removed, [], "a newly held old file is not yet eligible for pruning");
  assert.equal(fs.readFileSync(held, "utf8"), OLD_BYTES);
  assert.equal(fs.statSync(oldSource).mtimeMs, oldTime.getTime(), "holding did not alter the seeding inode");

  // The record names the target once and no intermediate name.
  const files = await new app.core.SqlImportStore().getFiles(String(applied.body.importId));
  assert.equal(files.length, 1);
  assert.equal(files[0]?.targetPath, target);
  assert.equal(files[0]?.sourcePath, newSource);
  assert.equal(files[0]?.state, "placed");
  for (const row of files) {
    assert.equal(row.targetPath.includes(`${path.sep}.held${path.sep}`), false);
    assert.equal(row.targetPath.endsWith(".partial"), false);
  }

  // Read the effect back through the library route, not the handler.
  const library = await callJson(
    app,
    `/api/library?q=${encodeURIComponent(RELATIVE)}`,
  );
  assert.equal(library.status, 200);
  const entries = library.body.entries as { path: string; decisionId: number }[];
  const atTarget = entries.filter((entry) => entry.path === target);
  assert.equal(
    atTarget.filter((entry) => entry.decisionId === betterDecision).length,
    1,
    "the applied import wrote one library row at the target",
  );
  // The previous placement stays as older evidence: the schema keys a row by
  // (decision, path), so the upgrade adds the fact that replaced it rather
  // than erasing it. The newest row is the one the library now reports.
  assert.equal(
    entries.some((entry) => entry.decisionId === oldDecision && entry.path === target),
    true,
    "the earlier placement is still recorded",
  );
  assert.equal(
    entries.filter((entry) => entry.path.includes(`${path.sep}.held${path.sep}`)).length,
    0,
    "no library row names a held copy, so no compat projection can",
  );
  assert.equal(app.core.getLibraryEntryByPath(target)?.decisionId, betterDecision);
});

test("per-media upgrade_allowed and quality cutoff can refuse a replacement", async () => {
  const v3 = path.join(downloadRoot, "Movie", "upgrade-v3.mkv");
  fs.writeFileSync(v3, "a third copy that must not replace the second");
  const newer = await recordDecision({
    subjectId: "e2e-upgrade-v3",
    rank: 4,
    components: { chart: 0.95 },
  });

  const off = await patchJson(app, "/api/settings", {
    updates: [{ key: "media.movie.quality.upgrade_allowed", value: false }],
  });
  assert.equal(off.status, 200, JSON.stringify(off.body));
  const refused = await postJson(app, "/api/import/plan", {
    downloadRoot,
    libraryRoot,
    files: [
      {
        relativeName: "Movie/upgrade-v3.mkv",
        sourcePath: v3,
        sizeBytes: Buffer.byteLength(fs.readFileSync(v3, "utf8")),
        target: RELATIVE,
      },
    ],
    decisionId: newer,
  });
  assert.equal(refused.status, 200, JSON.stringify(refused.body));
  assert.equal(
    refused.body.plan.refusals.some((entry: { code: string }) => entry.code === "target-exists"),
    true,
    "the per-media switch leaves the occupied target untouched",
  );

  await patchJson(app, "/api/settings", {
    updates: [{ key: "media.movie.quality.upgrade_allowed", value: true }],
  });
  const cutoff = await patchJson(app, "/api/settings", {
    updates: [{ key: "media.movie.quality.cutoff", value: "web-576p" }],
  });
  assert.equal(cutoff.status, 200, JSON.stringify(cutoff.body));
  const stopped = await postJson(app, "/api/import/plan", {
    downloadRoot,
    libraryRoot,
    files: [
      {
        relativeName: "Movie/upgrade-v3.mkv",
        sourcePath: v3,
        sizeBytes: Buffer.byteLength(fs.readFileSync(v3, "utf8")),
        target: RELATIVE,
      },
    ],
    decisionId: newer,
  });
  assert.equal(stopped.status, 200, JSON.stringify(stopped.body));
  const kept = stopped.body.plan.refusals.find(
    (entry: { code: string; message: string }) => entry.code === "target-exists",
  );
  assert.ok(kept !== undefined);
  assert.match(kept.message, /cutoff_met/);
  assert.equal(
    stopped.body.plan.steps.some((step: { kind: string }) => step.kind === "hold"),
    false,
  );
});

test("a disabled media type refuses a decision-backed import before planning", async () => {
  const decision = await recordDecision({
    subjectId: "e2e-disabled-import",
    rank: 1,
    components: { chart: 0.5 },
  });
  const disabled = await patchJson(app, "/api/settings", {
    updates: [{ key: "media.movie.enabled", value: false }],
  });
  assert.equal(disabled.status, 200, JSON.stringify(disabled.body));
  try {
    const refused = await postJson(app, "/api/import/plan", {
      downloadRoot,
      libraryRoot,
      files: [{ relativeName: "Movie/not-planned.mkv" }],
      decisionId: decision,
    });
    assert.equal(refused.status, 403, JSON.stringify(refused.body));
    assert.equal(refused.body.error.details.code, "media-disabled");
  } finally {
    await patchJson(app, "/api/settings", {
      updates: [{ key: "media.movie.enabled", value: true }],
    });
  }
});
