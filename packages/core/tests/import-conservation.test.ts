import assert from "node:assert/strict";
import { test } from "node:test";

import { checkConservation } from "../src/import/conservation.js";
import type {
  FileIdentity,
  ImportPlan,
  ImportRefusal,
  ImportRefusalReport,
  PlacementResult,
  PlanStep,
} from "../src/import/types.js";

const DOWNLOADS = "/downloads";
const LIBRARY = "/library";

function identity(size: number): FileIdentity {
  return { dev: 1, ino: 2, size, mtimeMs: 3 };
}

function step(kind: PlanStep["kind"], from: string, to: string, size?: number): PlanStep {
  const base: PlanStep = { kind, from, to, because: "test" };
  return size === undefined ? base : { ...base, expectedSource: identity(size) };
}

function plan(steps: readonly PlanStep[], refusals: readonly ImportRefusalReport[] = []): ImportPlan {
  return {
    steps: [...steps],
    refusals: [...refusals],
    roots: { downloadRoot: DOWNLOADS, libraryRoot: LIBRARY },
  };
}

function placed(path: string, bytes: number, adopted?: boolean): PlacementResult {
  const base: PlacementResult = { path, how: "copy", bytes };
  return adopted === undefined ? base : { ...base, adopted };
}

function refused(path: string, code: ImportRefusal = "target-exists"): ImportRefusalReport {
  return { path, code, message: `"${path}" was refused` };
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const nested of Object.values(value as Record<string, unknown>)) deepFreeze(nested);
  }
  return value;
}

test("a link plan that placed every target is conserved", () => {
  const source = `${DOWNLOADS}/Album/01 Song.flac`;
  const target = `${LIBRARY}/Album/01 Song.flac`;

  const report = checkConservation({
    plan: plan([step("link", source, target, 512)]),
    placed: [placed(target, 512)],
    refused: [],
  });

  assert.equal(report.conserved, true);
  assert.equal(report.checked, 1);
  assert.deepEqual(report.missing, []);
  assert.deepEqual(report.unexpected, []);
  assert.deepEqual(report.refusals, []);
});

test("a planned touch with neither placement nor refusal is missing", () => {
  const source = `${DOWNLOADS}/Album/01 Song.flac`;
  const target = `${LIBRARY}/Album/01 Song.flac`;

  const report = checkConservation({
    plan: plan([step("copy", source, target, 512)]),
    placed: [],
    refused: [],
  });

  assert.equal(report.conserved, false);
  assert.equal(report.checked, 1);
  assert.deepEqual(report.missing, [target]);
  assert.equal(report.refusals.length, 1);
  assert.equal(report.refusals[0]?.path, target);
  assert.equal(report.refusals[0]?.code, "conservation-mismatch");
  assert.match(report.refusals[0]?.message ?? "", /01 Song\.flac/);
});

test("a planned touch explained by a refusal is conserved and still checked", () => {
  const source = `${DOWNLOADS}/Album/02 Song.flac`;
  const target = `${LIBRARY}/Album/02 Song.flac`;

  const report = checkConservation({
    plan: plan([step("link", source, target, 512)]),
    placed: [],
    refused: [refused(source, "target-exists")],
  });

  assert.equal(report.conserved, true);
  assert.equal(report.checked, 1);
  assert.deepEqual(report.missing, []);
  assert.deepEqual(report.refusals, []);
});

test("a replacement is conserved by its finalize step alone", () => {
  const source = `${DOWNLOADS}/Film/Film.mkv`;
  const target = `${LIBRARY}/Film/Film.mkv`;
  const staging = `${target}.freebootarr-upgrade-Film.mkv.partial`;
  const held = `${LIBRARY}/.held/Film/Film.mkv`;

  const replacement = plan([
    step("copy", source, staging, 4096),
    step("hold", target, held, 3000),
    step("finalize", staging, target, 4096),
  ]);

  const report = checkConservation({
    plan: replacement,
    placed: [placed(target, 4096)],
    refused: [],
  });

  assert.equal(report.conserved, true);
  assert.equal(report.checked, 1, "only the finalize step names a library target");
  assert.deepEqual(report.unexpected, []);
});

test("a failed replacement stage is explained by a refusal that names its source", () => {
  const source = `${DOWNLOADS}/Film/Film.mkv`;
  const target = `${LIBRARY}/Film/Film.mkv`;
  const staging = `${target}.freebootarr-upgrade-Film.mkv.partial`;
  const held = `${LIBRARY}/.held/Film/Film.mkv`;

  const replacement = plan([
    step("copy", source, staging, 4096),
    step("hold", target, held, 3000),
    step("finalize", staging, target, 4096),
  ]);

  // `place()` reports the failing step's own source, which for a stage is the
  // file that never arrived — not the finalize step's `from`.
  const report = checkConservation({
    plan: replacement,
    placed: [],
    refused: [refused(source, "protected")],
  });

  assert.equal(report.conserved, true, "the chain ties the refusal to the target");
  assert.equal(report.checked, 1);
  assert.deepEqual(report.missing, []);
});

test("the staged copy alone does not conserve a replacement", () => {
  const source = `${DOWNLOADS}/Film/Film.mkv`;
  const target = `${LIBRARY}/Film/Film.mkv`;
  const staging = `${target}.freebootarr-upgrade-Film.mkv.partial`;
  const held = `${LIBRARY}/.held/Film/Film.mkv`;

  const replacement = plan([
    step("copy", source, staging, 4096),
    step("hold", target, held, 3000),
    step("finalize", staging, target, 4096),
  ]);

  const report = checkConservation({
    plan: replacement,
    placed: [placed(staging, 4096)],
    refused: [],
  });

  assert.equal(report.conserved, false);
  assert.deepEqual(report.missing, [target]);
  assert.deepEqual(report.unexpected, [], "the staging path is planned work, not a stray file");
});

test("a replacement that placed its staging file, its hold and its target is conserved", () => {
  const source = `${DOWNLOADS}/Film/Film.mkv`;
  const target = `${LIBRARY}/Film/Film.mkv`;
  const staging = `${target}.freebootarr-upgrade-Film.mkv.partial`;
  const held = `${LIBRARY}/.held/Film/Film.mkv`;

  const replacement = plan([
    step("copy", source, staging, 4096),
    step("hold", target, held, 3000),
    step("finalize", staging, target, 4096),
  ]);

  const report = checkConservation({
    plan: replacement,
    placed: [placed(staging, 4096), placed(held, 0), placed(target, 4096)],
    refused: [],
  });

  assert.equal(report.conserved, true);
  assert.deepEqual(report.unexpected, []);
});

test("a placement shorter than the planned source is a finding naming both sizes", () => {
  const source = `${DOWNLOADS}/Album/01 Song.flac`;
  const target = `${LIBRARY}/Album/01 Song.flac`;

  const report = checkConservation({
    plan: plan([step("copy", source, target, 512)]),
    placed: [placed(target, 400)],
    refused: [],
  });

  assert.equal(report.conserved, false);
  assert.deepEqual(report.missing, []);
  assert.equal(report.refusals.length, 1);
  assert.equal(report.refusals[0]?.path, target);
  assert.equal(report.refusals[0]?.code, "conservation-mismatch");
  assert.match(report.refusals[0]?.message ?? "", /400/);
  assert.match(report.refusals[0]?.message ?? "", /512/);
});

test("a placement the plan never asked for is unexpected", () => {
  const source = `${DOWNLOADS}/Album/01 Song.flac`;
  const target = `${LIBRARY}/Album/01 Song.flac`;
  const stray = `${LIBRARY}/Album/99 Bonus.flac`;

  const report = checkConservation({
    plan: plan([step("link", source, target, 512)]),
    placed: [placed(target, 512), placed(stray, 512)],
    refused: [],
  });

  assert.equal(report.conserved, false);
  assert.deepEqual(report.unexpected, [stray]);
  assert.equal(report.refusals.length, 1);
  assert.equal(report.refusals[0]?.path, stray);
  assert.equal(report.refusals[0]?.code, "conservation-mismatch");
});

test("an adopted placement accounts for its touch", () => {
  const source = `${DOWNLOADS}/Album/01 Song.flac`;
  const target = `${LIBRARY}/Album/01 Song.flac`;

  const report = checkConservation({
    plan: plan([step("link", source, target, 512)]),
    placed: [placed(target, 512, true)],
    refused: [],
  });

  assert.equal(report.conserved, true);
  assert.equal(report.checked, 1);
  assert.deepEqual(report.refusals, []);
});

test("two steps that name one target are checked once", () => {
  const target = `${LIBRARY}/Album/01 Song.flac`;

  const report = checkConservation({
    plan: plan([step("link", `${DOWNLOADS}/a/01 Song.flac`, target, 512), step("sidecar", `${DOWNLOADS}/a/01 Song.nfo`, target, 512)]),
    placed: [placed(target, 512), placed(target, 512)],
    refused: [],
  });

  assert.equal(report.checked, 1);
  assert.equal(report.conserved, true);
  assert.deepEqual(report.unexpected, []);
});

test("an empty plan with no placements is conserved and checked nothing", () => {
  const report = checkConservation({ plan: plan([]), placed: [], refused: [refused(LIBRARY, "bulk-guard")] });

  assert.equal(report.conserved, true);
  assert.equal(report.checked, 0);
  assert.deepEqual(report.refusals, []);
});

test("a frozen input is read without mutation", () => {
  const source = `${DOWNLOADS}/Album/01 Song.flac`;
  const target = `${LIBRARY}/Album/01 Song.flac`;
  const input = deepFreeze({
    plan: plan([step("copy", source, target, 512), step("hold", target, `${LIBRARY}/.held/Album/01 Song.flac`, 400)]),
    placed: [placed(target, 400)],
    refused: [],
  });
  const before = structuredClone(input);

  const first = checkConservation(input);
  const second = checkConservation(input);

  assert.deepEqual(input, before);
  assert.deepEqual(first, second);
  assert.equal(first.checked, 1);
  assert.equal(first.conserved, false);
  assert.deepEqual(first.missing, []);
  assert.equal(first.refusals[0]?.path, target);
});
