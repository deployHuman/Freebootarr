import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

import { applyBulkGuard, touchedTargets } from "../src/import/bulk.js";
import type { ImportPlan, PlanStep } from "../src/import/types.js";

let root = "";

before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "freebootarr-bulk-"));
});

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

function step(kind: PlanStep["kind"], to: string): PlanStep {
  return { kind, from: `${to}.source`, to, because: "test" };
}

function plan(steps: PlanStep[], overrides: Partial<ImportPlan> = {}): ImportPlan {
  return {
    steps,
    refusals: [],
    roots: { downloadRoot: path.join(root, "downloads"), libraryRoot: path.join(root, "library") },
    ...overrides,
  };
}

/** Fill a directory with `count` empty files, so a share test has a denominator. */
async function seed(directory: string, count: number): Promise<void> {
  await fs.mkdir(directory, { recursive: true });
  for (let index = 0; index < count; index += 1) {
    await fs.writeFile(path.join(directory, `existing-${index}.flac`), "");
  }
}

test("a plan counts library targets, not the hold and staging steps of a replacement", () => {
  const target = path.join(root, "library", "Album", "01 Song.flac");
  const steps = [
    step("copy", `${target}.freebootarr-upgrade-01 Song.flac.partial`),
    step("hold", path.join(root, "library", ".held", "Album", "01 Song.flac")),
    step("finalize", target),
  ];

  assert.deepEqual(touchedTargets(steps), [target]);
});

test("a small plan is not refused and still reports what it would touch", async () => {
  const directory = path.join(root, "small");
  await seed(directory, 4);
  const steps = [step("copy", path.join(directory, "new-a.flac")), step("copy", path.join(directory, "new-b.flac"))];

  const guarded = await applyBulkGuard(plan(steps));

  assert.equal(guarded.steps.length, 2, "nothing is dropped under the bounds");
  assert.equal(guarded.bulk?.targets, 2);
  assert.equal(guarded.bulk?.refused, false);
  assert.equal(guarded.bulk?.overridden, false);
});

test("past the target limit the plan is emptied and names the count", async () => {
  const directory = path.join(root, "many");
  await seed(directory, 0);
  // The default limit is 100; 101 targets is one past it.
  const steps = Array.from({ length: 101 }, (_unused, index) =>
    step("copy", path.join(directory, `file-${index}.flac`)),
  );

  const guarded = await applyBulkGuard(plan(steps));

  assert.equal(guarded.steps.length, 0, "an apply moves nothing");
  assert.equal(guarded.bulk?.overLimit, true);
  assert.equal(guarded.bulk?.refused, true);
  assert.equal(guarded.refusals[0]?.code, "bulk-guard");
  assert.match(guarded.refusals[0]?.message ?? "", /101 targets in one apply/);
});

test("a share of a collection is refused even when the count is small", async () => {
  const directory = path.join(root, "archive");
  // 40 existing files: 6 more is 13% of 46, past the default tenth.
  await seed(directory, 40);
  const steps = Array.from({ length: 6 }, (_unused, index) =>
    step("copy", path.join(directory, `incoming-${index}.flac`)),
  );

  const guarded = await applyBulkGuard(plan(steps));

  assert.equal(guarded.steps.length, 0);
  assert.equal(guarded.bulk?.overShare, true);
  assert.equal(guarded.bulk?.overLimit, false, "six files is nowhere near the count limit");
  assert.equal(guarded.bulk?.largestShareDirectory, directory);
  assert.match(guarded.refusals[0]?.message ?? "", /13% of the files in/);
});

test("a share of a handful of files is not a collection and does not refuse", async () => {
  const directory = path.join(root, "tiny");
  // Three files: adding two is 40% of five, and means nothing.
  await seed(directory, 3);
  const steps = [step("copy", path.join(directory, "a.flac")), step("copy", path.join(directory, "b.flac"))];

  const guarded = await applyBulkGuard(plan(steps));

  assert.equal(guarded.steps.length, 2);
  assert.equal(guarded.bulk?.overShare, false);
  assert.equal(guarded.bulk?.refused, false);
});

test("a large new album folder is not refused by the share guard", async () => {
  const directory = path.join(root, "new-album");
  // Nothing exists yet: 25 tracks are 100% of their own new directory, not a
  // share of a collection.
  const steps = Array.from({ length: 25 }, (_unused, index) =>
    step("copy", path.join(directory, `${String(index + 1).padStart(2, "0")} - Track.flac`)),
  );

  const guarded = await applyBulkGuard(plan(steps));

  assert.equal(guarded.steps.length, 25, "a new album imports normally");
  assert.equal(guarded.bulk?.overShare, false);
  assert.equal(guarded.bulk?.refused, false);
});

test("the operator's override keeps the plan and says it was overridden", async () => {
  const directory = path.join(root, "override");
  await seed(directory, 40);
  const steps = Array.from({ length: 6 }, (_unused, index) =>
    step("copy", path.join(directory, `forced-${index}.flac`)),
  );

  const guarded = await applyBulkGuard(plan(steps), { allowBulk: true });

  assert.equal(guarded.steps.length, 6, "an override moves the files");
  assert.equal(guarded.bulk?.refused, false);
  assert.equal(guarded.bulk?.overridden, true);
  assert.equal(guarded.bulk?.overShare, true, "the report still says the bound was passed");
});

test("the refusal keeps the rest of the plan's reasons", async () => {
  const directory = path.join(root, "keep-refusals");
  await seed(directory, 40);
  const steps = Array.from({ length: 6 }, (_unused, index) =>
    step("copy", path.join(directory, `x-${index}.flac`)),
  );
  const guarded = await applyBulkGuard(
    plan(steps, {
      refusals: [{ path: "/dl/other.flac", code: "sample-file", message: "the name says sample" }],
    }),
  );

  assert.equal(guarded.refusals.length, 2);
  assert.equal(guarded.refusals[1]?.code, "sample-file");
});

test("directories inside a destination are not counted as existing files", async () => {
  const directory = path.join(root, "with-subfolders");
  await seed(directory, 3);
  await fs.mkdir(path.join(directory, "not-a-file"), { recursive: true });
  const steps = [
    step("copy", path.join(directory, "a.flac")),
    step("copy", path.join(directory, "b.flac")),
  ];
  const guarded = await applyBulkGuard(plan(steps));
  assert.equal(guarded.bulk?.refused, false);
  assert.equal(guarded.steps.length, 2);
});
