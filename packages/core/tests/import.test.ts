import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  holdDirectoryFor,
  holdPathFor,
  importFiles,
  placeImport,
  planImport,
  sweepHeldCopies,
  upgradeTemporaryFor,
  type ImportCandidate,
  type ImportRequest,
  type PlaceOperations,
} from "../src/import/index.js";
import type {
  CandidateAssessment,
  ExistingFile,
  UpgradeOptions,
} from "../src/decide/index.js";

import { at } from "./support-at.js";

interface Bed {
  root: string;
  download: string;
  library: string;
}

const beds: string[] = [];

function makeBed(): Bed {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-import-"));
  beds.push(root);
  const download = path.join(root, "downloads");
  const library = path.join(root, "library");
  fs.mkdirSync(download, { recursive: true });
  fs.mkdirSync(library, { recursive: true });
  return { root, download, library };
}

after(() => {
  for (const root of beds) fs.rmSync(root, { recursive: true, force: true });
});

/** Write a file under the download root and describe it the way a client would. */
function put(bed: Bed, name: string, content: string): ImportCandidate {
  const sourcePath = path.join(bed.download, name);
  fs.mkdirSync(path.dirname(sourcePath), { recursive: true });
  fs.writeFileSync(sourcePath, content);
  return { sourcePath, relativeName: name, sizeBytes: Buffer.byteLength(content) };
}

function makeRequest(
  bed: Bed,
  files: readonly ImportCandidate[],
  overrides: Partial<ImportRequest> = {},
): ImportRequest {
  return {
    downloadRoot: bed.download,
    libraryRoot: bed.library,
    files,
    targetPath: (name) => path.basename(name),
    ...overrides,
  };
}

function listing(directory: string, prefix = ""): string[] {
  const entries: string[] = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const name = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    entries.push(entry.isDirectory() ? `${name}/` : name);
    if (entry.isDirectory()) entries.push(...listing(path.join(directory, entry.name), name));
  }
  return entries.sort();
}

function errorWithCode(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code });
}

function placedNames(result: { placed: readonly { path: string }[] }): string[] {
  return result.placed.map((entry) => path.basename(entry.path));
}

function assessment(
  rank: number,
  components: Readonly<Record<string, number>> = { cf: 1 },
): CandidateAssessment {
  return {
    candidateId: `candidate-${rank}`,
    release: {
      indexerId: "indexer-a",
      protocol: "torrent",
      sizeBytes: 4096,
      qualityRank: rank,
      revision: null,
    },
    rating: { raterId: "tv.quality", raterVersion: 1, rank, label: `rank ${rank}`, components },
    validation: { outcome: "approved", gate: null, reasons: [] },
  };
}

function existingFile(
  rank: number,
  components: Readonly<Record<string, number>> = { cf: 1 },
): ExistingFile {
  return {
    qualityRank: rank,
    revision: null,
    components,
    importedAt: "2026-05-30T00:00:00.000Z",
    raterId: "tv.quality",
    raterVersion: 1,
  };
}

function upgradeOptions(overrides: Partial<UpgradeOptions> = {}): UpgradeOptions {
  return { weights: { cf: 1 }, now: new Date("2026-06-01T12:00:00.000Z"), ...overrides };
}

/** The real library root, which is what the plan derives the hold path from. */
function realLibrary(bed: Bed): string {
  return fs.realpathSync(bed.library);
}

test("a dry run plans every file and touches nothing", async () => {
  const bed = makeBed();
  fs.mkdirSync(path.join(bed.library, "Show"));
  const episode = put(bed, "episode.mkv", "the episode");
  const subtitle = put(bed, "episode.srt", "the subtitle");
  const request = makeRequest(bed, [subtitle, episode], {
    targetPath: (name) => path.join("Show", name),
  });

  const before = listing(bed.root);
  const result = await importFiles(request);

  assert.equal(result.dryRun, true);
  assert.deepEqual(result.placed, []);
  assert.deepEqual(result.refused, []);
  assert.deepEqual(
    result.planned.steps.map((step) => step.kind),
    ["link", "sidecar"],
    "media is planned before its side file",
  );
  assert.deepEqual(listing(bed.root), before, "planning must not create, move or remove anything");

  // The plan is a description, not an action: asking to apply describes the same steps.
  const applying = await planImport({ ...request, mode: "apply" });
  assert.deepEqual(applying, result.planned);
});

test("a same-filesystem import is a hardlink and shares one inode", async () => {
  const bed = makeBed();
  const episode = put(bed, "episode.mkv", "payload");

  const result = await importFiles(makeRequest(bed, [episode], { mode: "apply" }));

  assert.deepEqual(result.refused, []);
  assert.equal(result.dryRun, false);
  assert.equal(result.placed.length, 1);
  assert.equal(at(result.placed, 0).how, "link");
  assert.equal(at(result.placed, 0).bytes, episode.sizeBytes);
  assert.equal(at(result.placed, 0).adopted, false, "a first import placed the bytes itself");

  const target = path.join(bed.library, "episode.mkv");
  assert.equal(fs.statSync(target).ino, fs.statSync(episode.sourcePath).ino);
  assert.equal(fs.statSync(target).nlink, 2);
  assert.equal(fs.readFileSync(target, "utf8"), "payload");
  assert.equal(fs.existsSync(episode.sourcePath), true, "a link leaves the seeding copy");
});

test("two mounts of one device plan a copy, because the kernel refuses a link between them", async () => {
  const bed = makeBed();
  const download = fs.realpathSync(bed.download);
  const library = realLibrary(bed);
  const episode = put(bed, "episode.mkv", "payload");
  const subtitle = put(bed, "episode.srt", "subtitle");
  const request = makeRequest(bed, [episode, subtitle]);

  const split = await planImport(request, { mountTargets: async () => ["/", download, library] });
  assert.deepEqual(split.refusals, []);
  assert.deepEqual(split.steps.map((step) => step.kind), ["copy", "sidecar"]);
  assert.match(at(split.steps, 0).because, /two mounts of one device \(".*downloads" and ".*library"\)/);
  assert.match(at(split.steps, 0).because, /mount one parent of both roots to link/);
  assert.match(at(split.steps, 1).because, /a side file across two mounts of one device/);

  // One parent mount over both roots is the shape compose.yaml recommends.
  const shared = await planImport(request, { mountTargets: async () => ["/", fs.realpathSync(bed.root)] });
  assert.deepEqual(shared.steps.map((step) => step.kind), ["link", "sidecar"]);

  // The kernel's answer across mounts; a copy still publishes its temporary by link.
  const sources = new Set([episode.sourcePath, subtitle.sourcePath]);
  const triedFromSource: string[] = [];
  const applied = await placeImport(split, {
    link: async (from, to) => {
      if (sources.has(from)) {
        triedFromSource.push(path.basename(from));
        throw errorWithCode("EXDEV");
      }
      await fs.promises.link(from, to);
    },
  });
  assert.deepEqual(applied.refused, []);
  assert.deepEqual(applied.placed.map((entry) => entry.how), ["copy", "copy"]);
  assert.deepEqual(triedFromSource, ["episode.srt"], "only a side file still tries a link first");
  assert.notEqual(fs.statSync(path.join(bed.library, "episode.mkv")).ino, fs.statSync(episode.sourcePath).ino);
});

test("a link the filesystem refuses falls back to a copy", async () => {
  const bed = makeBed();
  const episode = put(bed, "episode.mkv", "cross-device payload");
  const operations: PlaceOperations = {
    link: async () => {
      throw errorWithCode("EXDEV");
    },
  };

  const result = await importFiles(makeRequest(bed, [episode], { mode: "apply" }), operations);

  assert.deepEqual(result.refused, []);
  assert.equal(at(result.placed, 0).how, "copy");
  const target = path.join(bed.library, "episode.mkv");
  assert.notEqual(fs.statSync(target).ino, fs.statSync(episode.sourcePath).ino);
  assert.equal(fs.readFileSync(target, "utf8"), "cross-device payload");
  assert.equal(fs.existsSync(episode.sourcePath), true);
});

test("a copy interrupted mid-write leaves no final name and no visible temporary", async () => {
  const bed = makeBed();
  const episode = put(bed, "episode.mkv", "half a file");
  const operations: PlaceOperations = {
    link: async () => {
      throw errorWithCode("EPERM");
    },
    afterWrite: () => {
      throw new Error("simulated process death");
    },
  };

  const result = await importFiles(makeRequest(bed, [episode], { mode: "apply" }), operations);

  assert.deepEqual(result.placed, []);
  assert.equal(result.refused.length, 1);
  assert.equal(fs.existsSync(path.join(bed.library, "episode.mkv")), false);
  assert.deepEqual(fs.readdirSync(bed.library), [], "the temporary must be gone, not hidden");
});

test("a copy that cannot fit is refused before a byte is written", async () => {
  const bed = makeBed();
  const episode = put(bed, "episode.mkv", "needs room");
  const operations: PlaceOperations = {
    link: async () => {
      throw errorWithCode("EXDEV");
    },
    freeBytes: async () => 0,
  };

  const result = await importFiles(makeRequest(bed, [episode], { mode: "apply" }), operations);

  assert.deepEqual(result.placed, []);
  assert.deepEqual(result.refused.map((entry) => entry.code), ["no-space"]);
  assert.deepEqual(fs.readdirSync(bed.library), []);
});

test("a parent segment in the reported name is refused", async () => {
  const bed = makeBed();
  fs.writeFileSync(path.join(bed.root, "evil.mkv"), "outside the root");
  const escaped: ImportCandidate = {
    sourcePath: path.join(bed.root, "evil.mkv"),
    relativeName: "../evil.mkv",
    sizeBytes: 16,
  };

  const result = await importFiles(makeRequest(bed, [escaped]));

  assert.deepEqual(result.planned.steps, []);
  assert.deepEqual(result.refused.map((entry) => entry.code), ["traversal"]);
  assert.deepEqual(fs.readdirSync(bed.library), []);
});

test("a symlink source is refused by default and followed only when allowed", async () => {
  const bed = makeBed();
  // Inside the download root: following it is a convenience, not an escape.
  const real = path.join(bed.download, "seed", "episode.mkv");
  fs.mkdirSync(path.dirname(real), { recursive: true });
  fs.writeFileSync(real, "linked payload");
  const linkPath = path.join(bed.download, "episode.mkv");
  fs.symlinkSync(real, linkPath);
  const linked: ImportCandidate = {
    sourcePath: linkPath,
    relativeName: "episode.mkv",
    sizeBytes: Buffer.byteLength("linked payload"),
  };

  const refusedByDefault = await importFiles(makeRequest(bed, [linked]));
  assert.deepEqual(refusedByDefault.refused.map((entry) => entry.code), ["symlink-not-allowed"]);

  const followed = await importFiles(
    makeRequest(bed, [linked], { allowSymlinkSource: true, mode: "apply" }),
  );
  assert.deepEqual(followed.refused, []);
  assert.equal(at(followed.placed, 0).how, "link");
  assert.equal(fs.statSync(path.join(bed.library, "episode.mkv")).ino, fs.statSync(real).ino);
  assert.equal(fs.readFileSync(path.join(bed.library, "episode.mkv"), "utf8"), "linked payload");
});

test("a symlink that resolves outside the download root is refused even when allowed", async () => {
  const bed = makeBed();
  const outside = path.join(bed.root, "elsewhere", "private.mkv");
  fs.mkdirSync(path.dirname(outside), { recursive: true });
  fs.writeFileSync(outside, "not ours to take");
  const linkPath = path.join(bed.download, "private.mkv");
  fs.symlinkSync(outside, linkPath);

  const result = await importFiles(
    makeRequest(
      bed,
      [{ sourcePath: linkPath, relativeName: "private.mkv", sizeBytes: 15 }],
      { allowSymlinkSource: true, mode: "apply" },
    ),
  );

  assert.deepEqual(result.refused.map((entry) => entry.code), ["outside-download-root"]);
  assert.deepEqual(result.placed, []);
  assert.equal(fs.existsSync(path.join(bed.library, "private.mkv")), false);
});

test("a source swapped for a symlink between plan and place is refused", async () => {
  const bed = makeBed();
  const source = put(bed, "swap.mkv", "planned content");
  const outside = path.join(bed.root, "elsewhere", "secret.mkv");
  fs.mkdirSync(path.dirname(outside), { recursive: true });
  fs.writeFileSync(outside, "secret");

  // Plan and place are separate phases, so the swap happens between them.
  const plan = await planImport(makeRequest(bed, [source]));
  assert.deepEqual(plan.refusals, []);

  fs.rmSync(path.join(bed.download, "swap.mkv"));
  fs.symlinkSync(outside, path.join(bed.download, "swap.mkv"));

  const applied = await placeImport(plan);
  assert.deepEqual(applied.placed, []);
  assert.deepEqual(applied.refused.map((entry) => entry.code), ["not-a-regular-file"]);
  assert.equal(fs.existsSync(path.join(bed.library, "swap.mkv")), false);
});

test("an existing different file is refused while an identical one is adopted", async () => {
  const bed = makeBed();
  const identical = put(bed, "same.mkv", "identical bytes");
  const different = put(bed, "different.mkv", "our copy");
  fs.writeFileSync(path.join(bed.library, "same.mkv"), "identical bytes");
  fs.writeFileSync(path.join(bed.library, "different.mkv"), "their copy");
  const adoptedInode = fs.statSync(path.join(bed.library, "same.mkv")).ino;

  const result = await importFiles(makeRequest(bed, [identical, different], { mode: "apply" }));

  assert.deepEqual(result.refused.map((entry) => entry.code), ["target-exists"]);
  assert.deepEqual(placedNames(result), ["same.mkv"]);
  assert.equal(at(result.placed, 0).adopted, true, "identical bytes already in place are adopted");
  const adopted = fs.statSync(path.join(bed.library, "same.mkv"));
  assert.equal(adopted.ino, adoptedInode, "an adopted file is not replaced");
  assert.equal(adopted.nlink, 1, "adoption does not link the source");
  assert.equal(fs.readFileSync(path.join(bed.library, "different.mkv"), "utf8"), "their copy");
});

test("a re-import of unchanged content reports it as already present", async () => {
  const bed = makeBed();
  const episode = put(bed, "episode.mkv", "the same bytes every time");

  const first = await importFiles(makeRequest(bed, [episode], { mode: "apply" }));
  assert.deepEqual(first.refused, []);
  assert.equal(first.placed.length, 1);
  assert.equal(at(first.placed, 0).adopted, false);

  const libraryPath = path.join(bed.library, "episode.mkv");
  const inode = fs.statSync(libraryPath).ino;
  const bytes = fs.readFileSync(libraryPath, "utf8");

  const second = await importFiles(makeRequest(bed, [episode], { mode: "apply" }));
  assert.deepEqual(second.refused, [], "an identical target is not a refusal");
  assert.deepEqual(placedNames(second), ["episode.mkv"]);
  assert.equal(at(second.placed, 0).adopted, true, "the second pass found its own work");
  assert.equal(fs.statSync(libraryPath).ino, inode, "adoption replaces nothing");
  assert.equal(fs.readFileSync(libraryPath, "utf8"), bytes);
  assert.equal(
    fs.statSync(episode.sourcePath).nlink,
    2,
    "the seed link the first import made survives the second",
  );
});

test("adoption never removes the source, even when a move is allowed", async () => {
  const bed = makeBed();
  const episode = put(bed, "episode.mkv", "still seeding");
  fs.writeFileSync(path.join(bed.library, "episode.mkv"), "still seeding");

  const result = await importFiles(
    makeRequest(bed, [episode], { mode: "apply", allowMove: true }),
  );

  assert.deepEqual(result.refused, []);
  assert.equal(at(result.placed, 0).adopted, true);
  assert.equal(fs.existsSync(episode.sourcePath), true, "the seeding copy is not ours to take");
});

test("a target that appears between plan and place is adopted only for identical bytes", async () => {
  const bed = makeBed();
  const episode = put(bed, "episode.mkv", "raced bytes");

  const plan = await planImport(makeRequest(bed, [episode]));
  assert.deepEqual(plan.refusals, []);

  // A second worker places the same content after planning, so the link fails
  // with EEXIST and place() has to compare rather than assume a collision.
  const operations: PlaceOperations = {
    link: async (from, to) => {
      fs.copyFileSync(from, to);
      await fs.promises.link(from, to);
    },
  };

  const applied = await placeImport(plan, operations);
  assert.deepEqual(applied.refused, []);
  assert.equal(applied.placed.length, 1);
  assert.equal(at(applied.placed, 0).adopted, true);
  assert.equal(fs.readFileSync(path.join(bed.library, "episode.mkv"), "utf8"), "raced bytes");
});

test("a case-only collision with an existing name is refused", async () => {
  const bed = makeBed();
  const episode = put(bed, "Episode.mkv", "payload");
  fs.writeFileSync(path.join(bed.library, "episode.MKV"), "theirs");

  const result = await importFiles(makeRequest(bed, [episode], { mode: "apply" }));

  assert.deepEqual(result.placed, []);
  assert.deepEqual(result.refused.map((entry) => entry.code), ["case-collision"]);
  assert.equal(fs.readFileSync(path.join(bed.library, "episode.MKV"), "utf8"), "theirs");
});

test("a refused sidecar does not abort the file it belongs to", async () => {
  const bed = makeBed();
  const episode = put(bed, "episode.mkv", "payload");
  const subtitle = put(bed, "episode.srt", "ours");
  fs.writeFileSync(path.join(bed.library, "episode.srt"), "theirs");

  const result = await importFiles(makeRequest(bed, [episode, subtitle], { mode: "apply" }));

  assert.deepEqual(placedNames(result), ["episode.mkv"]);
  assert.deepEqual(result.refused.map((entry) => entry.code), ["target-exists"]);
  assert.equal(fs.readFileSync(path.join(bed.library, "episode.srt"), "utf8"), "theirs");
});

test("a move is allowed only on request and reports itself as a move", async () => {
  const bed = makeBed();
  const episode = put(bed, "episode.mkv", "moving");

  const withoutFlag = await importFiles(makeRequest(bed, [episode]));
  assert.equal(at(withoutFlag.planned.steps, 0).kind, "link");

  const result = await importFiles(
    makeRequest(bed, [episode], { mode: "apply", allowMove: true }),
  );

  assert.equal(at(result.planned.steps, 0).kind, "move");
  assert.equal(at(result.placed, 0).how, "move");
  assert.equal(fs.existsSync(episode.sourcePath), false);
  assert.equal(fs.readFileSync(path.join(bed.library, "episode.mkv"), "utf8"), "moving");
});

test("a protected destination is refused", async () => {
  const bed = makeBed();
  const episode = put(bed, "episode.mkv", "payload");
  const protectedDirectory = path.join(bed.library, "Keep");
  fs.mkdirSync(protectedDirectory);

  const result = await importFiles(
    makeRequest(bed, [episode], {
      targetPath: () => path.join("Keep", "episode.mkv"),
      protectPaths: [protectedDirectory],
      mode: "apply",
    }),
  );

  assert.deepEqual(result.placed, []);
  assert.deepEqual(result.refused.map((entry) => entry.code), ["protected"]);
});

test("a target that leaves the library root is refused", async () => {
  const bed = makeBed();
  const episode = put(bed, "episode.mkv", "payload");

  const escaping = await importFiles(
    makeRequest(bed, [episode], { targetPath: () => "../escape.mkv" }),
  );
  assert.deepEqual(escaping.refused.map((entry) => entry.code), ["traversal"]);

  const absolute = await importFiles(
    makeRequest(bed, [episode], { targetPath: () => path.join(bed.root, "escape.mkv") }),
  );
  assert.deepEqual(absolute.refused.map((entry) => entry.code), ["absolute-name"]);
});

test("a target that is a directory is refused", async () => {
  const bed = makeBed();
  const episode = put(bed, "episode.mkv", "payload");
  fs.mkdirSync(path.join(bed.library, "episode.mkv"));

  const result = await importFiles(makeRequest(bed, [episode], { mode: "apply" }));

  assert.deepEqual(result.placed, []);
  assert.deepEqual(result.refused.map((entry) => entry.code), ["target-is-directory"]);
});

test("a non-media extension and a directory source are refused", async () => {
  const bed = makeBed();
  const notes = put(bed, "notes.txt", "not media");
  fs.mkdirSync(path.join(bed.download, "season.mkv"));
  const folder: ImportCandidate = {
    sourcePath: path.join(bed.download, "season.mkv"),
    relativeName: "season.mkv",
    sizeBytes: 0,
  };

  const result = await importFiles(makeRequest(bed, [notes, folder]));

  assert.deepEqual(
    result.refused.map((entry) => entry.code),
    ["extension-not-allowed", "not-a-regular-file"],
  );
});

test("a source shorter than the client reported is refused as incomplete", async () => {
  const bed = makeBed();
  const partial = put(bed, "arriving.mkv", "0123456789");

  const result = await importFiles(
    makeRequest(
      bed,
      [{ ...partial, sizeBytes: 4096 }],
      { mode: "apply" },
    ),
  );

  assert.deepEqual(result.placed, []);
  assert.deepEqual(result.refused.map((entry) => entry.code), ["incomplete"]);
  assert.equal(fs.existsSync(path.join(bed.library, "arriving.mkv")), false);
});

test("an unreadable competing target refuses one file instead of aborting the batch", async () => {
  const bed = makeBed();
  const first = put(bed, "one.mkv", "first payload");
  const second = put(bed, "two.mkv", "second payload");

  // A same-size target that cannot be read: the comparison must not throw.
  const unreadable = path.join(bed.library, "one.mkv");
  fs.writeFileSync(unreadable, "blocked paylo");
  fs.chmodSync(unreadable, 0o000);

  const result = await importFiles(makeRequest(bed, [first, second], { mode: "apply" }));
  fs.chmodSync(unreadable, 0o644);

  assert.deepEqual(result.refused.map((entry) => entry.code), ["target-exists"]);
  assert.equal(result.placed.length, 1, "the second file must still be attempted");
  assert.ok(result.placed.some((entry) => entry.path.endsWith("two.mkv")));
});

test("a better candidate plans stage, hold and finalize, and never a deletion", async () => {
  const bed = makeBed();
  const libraryRoot = realLibrary(bed);
  const target = path.join(libraryRoot, "episode.mkv");
  fs.writeFileSync(target, "the copy in place");
  const targetStat = fs.statSync(target);
  const episode = put(bed, "episode.mkv", "the better copy");
  const request = makeRequest(
    bed,
    [{ ...episode, replaces: { candidate: assessment(8), existing: existingFile(7) } }],
    { upgrade: upgradeOptions() },
  );

  const plan = await planImport(request);

  assert.deepEqual(plan.refusals, []);
  assert.deepEqual(plan.steps.map((step) => step.kind), ["link", "hold", "finalize"]);

  const staged = at(plan.steps, 0);
  const held = at(plan.steps, 1);
  const finalized = at(plan.steps, 2);
  assert.equal(staged.from, episode.sourcePath);
  assert.equal(staged.to, upgradeTemporaryFor(target), "the new file is written beside the target");
  assert.equal(path.dirname(staged.to), path.dirname(target));
  assert.match(path.basename(staged.to), /^\./, "a staged name is dot-prefixed");
  assert.match(staged.because, /quality/, "the plan says which comparator step allowed the upgrade");

  // Hold-old before the new file reaches the target name.
  assert.equal(held.from, target);
  assert.equal(held.to, holdPathFor(libraryRoot, target, targetStat));
  assert.equal(held.kind, "hold");
  const holdIndex = plan.steps.findIndex((step) => step.kind === "hold");
  const finalIndex = plan.steps.findIndex((step) => step.kind === "finalize");
  assert.ok(holdIndex < finalIndex, "the old copy is held before the new one takes its name");

  assert.equal(finalized.from, staged.to);
  assert.equal(finalized.to, target);
  assert.ok(
    plan.steps.every((step) => step.to !== ""),
    "every step has a destination; a deletion would have none",
  );
  assert.ok(
    plan.steps.every((step) => ["link", "copy", "move", "hold", "finalize"].includes(step.kind)),
    "the plan contains no deletion step",
  );
  assert.equal(fs.existsSync(held.to), false, "planning creates no hold");
});

test("a staging refusal leaves the original in place and does not block unrelated files", async () => {
  const bed = makeBed();
  const target = path.join(realLibrary(bed), "episode.mkv");
  fs.writeFileSync(target, "the copy in place");
  const episode = put(bed, "episode.mkv", "the better copy");
  const unrelated = put(bed, "unrelated.mkv", "nothing to replace");
  const plan = await planImport(makeRequest(bed, [
    { ...episode, replaces: { candidate: assessment(8), existing: existingFile(7) } },
    unrelated,
  ], { upgrade: upgradeOptions() }));
  assert.deepEqual(plan.steps.map((step) => step.kind), ["link", "hold", "finalize", "link"]);

  const applied = await placeImport(plan, {
    link: async (from, to) => {
      if (to === upgradeTemporaryFor(target)) throw errorWithCode("EIO");
      await fs.promises.link(from, to);
    },
  });

  assert.deepEqual(placedNames(applied), ["unrelated.mkv"]);
  assert.deepEqual(applied.refused.map((entry) => entry.code), ["protected"]);
  assert.equal(fs.readFileSync(target, "utf8"), "the copy in place");
  assert.equal(fs.existsSync(holdDirectoryFor(bed.library, target)), false);
  assert.equal(fs.readFileSync(episode.sourcePath, "utf8"), "the better copy");
});

test("a conflicting staged file is not promoted after an otherwise valid upgrade plan", async () => {
  const bed = makeBed();
  const target = path.join(realLibrary(bed), "episode.mkv");
  fs.writeFileSync(target, "the copy in place");
  const episode = put(bed, "episode.mkv", "the better copy");
  const request = makeRequest(bed, [
    { ...episode, replaces: { candidate: assessment(8), existing: existingFile(7) } },
  ], { upgrade: upgradeOptions() });
  const temporary = upgradeTemporaryFor(target);
  fs.linkSync(episode.sourcePath, temporary);
  const plan = await planImport(request);
  assert.deepEqual(plan.steps.map((step) => step.kind), ["hold", "finalize"]);
  fs.unlinkSync(temporary);
  fs.writeFileSync(temporary, "different data");

  const applied = await placeImport(plan);

  assert.deepEqual(applied.placed, []);
  assert.deepEqual(applied.refused.map((entry) => entry.code), ["replacement-conflict"]);
  assert.equal(fs.readFileSync(target, "utf8"), "the copy in place");
  assert.equal(fs.readFileSync(temporary, "utf8"), "different data");
  assert.equal(fs.existsSync(at(plan.steps, 0).to), false);
});

test("an equal or worse candidate still refuses with the old reason and the decision explanation", async () => {
  const bed = makeBed();
  const libraryRoot = realLibrary(bed);
  fs.writeFileSync(path.join(libraryRoot, "episode.mkv"), "the copy in place");
  const equal = put(bed, "episode.mkv", "an equal-rank copy");

  const refusedEqual = await planImport(
    makeRequest(
      bed,
      [{ ...equal, replaces: { candidate: assessment(7), existing: existingFile(7) } }],
      { upgrade: upgradeOptions() },
    ),
  );
  assert.deepEqual(refusedEqual.steps, []);
  assert.deepEqual(refusedEqual.refusals.map((entry) => entry.code), ["target-exists"]);
  assert.match(at(refusedEqual.refusals, 0).message, /import never overwrites/);
  assert.match(at(refusedEqual.refusals, 0).message, /already scores 1/);
  assert.match(at(refusedEqual.refusals, 0).message, /already_imported/);

  fs.writeFileSync(path.join(libraryRoot, "worse.mkv"), "a better copy in place");
  const worse = put(bed, "worse.mkv", "a worse copy");

  const refusedWorse = await planImport(
    makeRequest(
      bed,
      [{ ...worse, replaces: { candidate: assessment(6), existing: existingFile(7) } }],
      { upgrade: upgradeOptions() },
    ),
  );
  assert.deepEqual(refusedWorse.steps, []);
  assert.deepEqual(refusedWorse.refusals.map((entry) => entry.code), ["target-exists"]);
  assert.match(at(refusedWorse.refusals, 0).message, /quality rank 7; candidate is rank 6/);
  assert.match(at(refusedWorse.refusals, 0).message, /upgrade_denied/);
});

test("a non-upgrade decision never produces a hold path", async () => {
  const bed = makeBed();
  const libraryRoot = realLibrary(bed);
  const target = path.join(libraryRoot, "episode.mkv");
  fs.writeFileSync(target, "the copy in place");
  const equal = put(bed, "episode.mkv", "an equal-rank copy");

  const plan = await planImport(
    makeRequest(
      bed,
      [{ ...equal, replaces: { candidate: assessment(7), existing: existingFile(7) } }],
      { upgrade: upgradeOptions() },
    ),
  );

  assert.deepEqual(plan.steps, []);
  assert.equal(plan.refusals.length, 1);
  assert.equal(JSON.stringify(plan).includes(".held"), false);
  assert.equal(fs.existsSync(holdDirectoryFor(libraryRoot, target)), false);
});

test("the hold path is derived from the copy held, not random per call", async () => {
  const bed = makeBed();
  const libraryRoot = realLibrary(bed);
  const target = path.join(libraryRoot, "episode.mkv");
  fs.writeFileSync(target, "the copy in place");
  const targetStat = fs.statSync(target);
  const episode = put(bed, "episode.mkv", "the better copy");
  const request = makeRequest(
    bed,
    [{ ...episode, replaces: { candidate: assessment(8), existing: existingFile(7) } }],
    { upgrade: upgradeOptions() },
  );

  const holdOf = (plan: Awaited<ReturnType<typeof planImport>>): string | undefined =>
    plan.steps.find((step) => step.kind === "hold")?.to;
  const first = await planImport(request);
  const second = await planImport({ ...request, upgrade: upgradeOptions() });

  assert.equal(holdOf(first), holdOf(second));
  assert.equal(holdOf(first), holdPathFor(libraryRoot, target, targetStat));
  assert.equal(path.dirname(holdOf(first) ?? ""), holdDirectoryFor(libraryRoot, target));
});

test("a hold that cannot be a same-filesystem rename refuses with its own reason", async () => {
  const bed = makeBed();
  const libraryRoot = realLibrary(bed);
  const target = path.join(libraryRoot, "episode.mkv");
  fs.writeFileSync(target, "the copy in place");
  const targetDevice = fs.statSync(target).dev;
  const episode = put(bed, "episode.mkv", "the better copy");

  const plan = await planImport(
    makeRequest(
      bed,
      [{ ...episode, replaces: { candidate: assessment(8), existing: existingFile(7) } }],
      { upgrade: upgradeOptions() },
    ),
    { deviceOf: async () => targetDevice + 1 },
  );

  assert.deepEqual(plan.steps, []);
  assert.deepEqual(plan.refusals.map((entry) => entry.code), ["cross-device-hold"]);
  assert.match(at(plan.refusals, 0).message, /never a copy followed by a delete/);
  assert.equal(fs.existsSync(holdDirectoryFor(libraryRoot, target)), false);
});

test("a hold across two mounts of one device refuses before anything is staged", async () => {
  const bed = makeBed();
  const libraryRoot = realLibrary(bed);
  const show = path.join(libraryRoot, "Show");
  fs.mkdirSync(show);
  const target = path.join(show, "episode.mkv");
  fs.writeFileSync(target, "the copy in place");
  const episode = put(bed, "episode.mkv", "the better copy");

  const plan = await planImport(
    makeRequest(
      bed,
      [{ ...episode, replaces: { candidate: assessment(8), existing: existingFile(7) } }],
      { upgrade: upgradeOptions(), targetPath: (name) => path.join("Show", name) },
    ),
    { mountTargets: async () => ["/", fs.realpathSync(bed.root), show] },
  );

  assert.deepEqual(plan.steps, []);
  assert.deepEqual(plan.refusals.map((entry) => entry.code), ["cross-device-hold"]);
  assert.match(at(plan.refusals, 0).message, /refuses a rename between mounts/);
  assert.equal(fs.existsSync(upgradeTemporaryFor(target)), false);
});

test("re-planning after a completed hold does not create a second hold", async () => {
  const bed = makeBed();
  const libraryRoot = realLibrary(bed);
  const target = path.join(libraryRoot, "episode.mkv");
  fs.writeFileSync(target, "the copy in place");
  const episode = put(bed, "episode.mkv", "the better copy");
  const request = makeRequest(
    bed,
    [{ ...episode, replaces: { candidate: assessment(8), existing: existingFile(7) } }],
    { upgrade: upgradeOptions() },
  );

  const first = await planImport(request);
  const holdStep = first.steps.find((step) => step.kind === "hold");
  assert.ok(holdStep !== undefined);
  fs.mkdirSync(path.dirname(holdStep.to), { recursive: true });
  fs.renameSync(target, holdStep.to);

  const replanned = await planImport(request);
  assert.deepEqual(replanned.refusals, []);
  assert.equal(replanned.steps.some((step) => step.kind === "hold"), false);
  assert.equal(fs.readdirSync(path.dirname(holdStep.to)).length, 1, "one hold, still");
  assert.equal(fs.readFileSync(holdStep.to, "utf8"), "the copy in place");

  // A crash after staging and holding: the staged new file is complete, the
  // target is empty and the previous copy is held. Only the rename is left.
  fs.linkSync(episode.sourcePath, upgradeTemporaryFor(target));
  const resumed = await planImport(request);
  assert.deepEqual(resumed.refusals, []);
  assert.deepEqual(resumed.steps.map((step) => step.kind), ["finalize"]);
  assert.equal(at(resumed.steps, 0).from, upgradeTemporaryFor(target));
  assert.equal(at(resumed.steps, 0).to, target);
  assert.equal(fs.readdirSync(path.dirname(holdStep.to)).length, 1, "resuming never adds a hold");
  const applied = await placeImport(resumed);
  assert.deepEqual(applied.refused, []);
  assert.equal(fs.readFileSync(target, "utf8"), "the better copy");
  assert.equal(fs.readFileSync(holdStep.to, "utf8"), "the copy in place");
});

test("the plan detects an occupied hold instead of overwriting it", async () => {
  const bed = makeBed();
  const libraryRoot = realLibrary(bed);
  const target = path.join(libraryRoot, "episode.mkv");
  fs.writeFileSync(target, "the copy in place");
  const holdPath = holdPathFor(libraryRoot, target, fs.statSync(target));
  fs.mkdirSync(path.dirname(holdPath), { recursive: true });
  fs.writeFileSync(holdPath, "an earlier held copy");
  const episode = put(bed, "episode.mkv", "the better copy");

  const plan = await planImport(
    makeRequest(
      bed,
      [{ ...episode, replaces: { candidate: assessment(8), existing: existingFile(7) } }],
      { upgrade: upgradeOptions() },
    ),
  );

  assert.deepEqual(plan.steps, []);
  assert.deepEqual(plan.refusals.map((entry) => entry.code), ["hold-exists"]);
  assert.equal(fs.readFileSync(holdPath, "utf8"), "an earlier held copy");
});

test("decideUpgrade is consulted through the plan, with the profile's rules", async () => {
  const bed = makeBed();
  const libraryRoot = realLibrary(bed);
  fs.writeFileSync(path.join(libraryRoot, "episode.mkv"), "the copy in place");
  const episode = put(bed, "episode.mkv", "a much better copy");
  const files = [{ ...episode, replaces: { candidate: assessment(9), existing: existingFile(7) } }];

  const disabled = await planImport(
    makeRequest(bed, files, { upgrade: upgradeOptions({ upgradesAllowed: false }) }),
  );
  assert.deepEqual(disabled.steps, []);
  assert.deepEqual(disabled.refusals.map((entry) => entry.code), ["target-exists"]);
  assert.match(at(disabled.refusals, 0).message, /upgrades are disabled for this profile/);

  const allowed = await planImport(makeRequest(bed, files, { upgrade: upgradeOptions() }));
  assert.deepEqual(allowed.refusals, []);
  assert.deepEqual(allowed.steps.map((step) => step.kind), ["link", "hold", "finalize"]);

  // A candidate the profile did not approve can never replace a file, however
  // highly it is rated: the plan does not re-litigate admissibility.
  const deferred = {
    ...episode,
    replaces: {
      candidate: {
        ...assessment(9),
        validation: { outcome: "deferred" as const, gate: "already_imported" as const, reasons: [] },
      },
      existing: existingFile(7),
    },
  };
  const notApproved = await planImport(makeRequest(bed, [deferred], { upgrade: upgradeOptions() }));
  assert.deepEqual(notApproved.steps, []);
  assert.deepEqual(notApproved.refusals.map((entry) => entry.code), ["target-exists"]);
  assert.match(at(notApproved.refusals, 0).message, /deferred, so it cannot replace a file/);
});

test("a hold step renames the library file into the hold directory and vacates the name", async () => {
  const bed = makeBed();
  const target = path.join(bed.library, "album", "track.flac");
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, "old copy");
  const holdDir = holdDirectoryFor(bed.library, target);
  const holdPath = path.join(holdDir, "held-copy");

  const applied = await placeImport({
    steps: [{ kind: "hold", from: target, to: holdPath, because: "upgrade" }],
    refusals: [],
    roots: { downloadRoot: bed.download, libraryRoot: bed.library },
  });

  assert.deepEqual(applied.refused, []);
  assert.equal(applied.placed.length, 1);
  // The old bytes survive under the hold name, byte for byte, and the library
  // name is free for the replacement rather than deleted.
  assert.equal(fs.readFileSync(holdPath, "utf8"), "old copy");
  assert.equal(fs.existsSync(target), false);
});

test("a hold never overwrites an occupied hold path", async () => {
  const bed = makeBed();
  const target = path.join(bed.library, "track.flac");
  fs.writeFileSync(target, "current");
  const holdPath = path.join(holdDirectoryFor(bed.library, target), "already-there");
  fs.mkdirSync(path.dirname(holdPath), { recursive: true });
  fs.writeFileSync(holdPath, "earlier copy");

  const applied = await placeImport({
    steps: [{ kind: "hold", from: target, to: holdPath, because: "upgrade" }],
    refusals: [],
    roots: { downloadRoot: bed.download, libraryRoot: bed.library },
  });

  assert.deepEqual(applied.placed, []);
  assert.deepEqual(applied.refused.map((entry) => entry.code), ["hold-exists"]);
  assert.equal(fs.readFileSync(holdPath, "utf8"), "earlier copy");
  assert.equal(fs.readFileSync(target, "utf8"), "current");
});

test("a finalize step renames the staged replacement onto the vacated name", async () => {
  const bed = makeBed();
  const target = path.join(bed.library, "track.flac");
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const staged = upgradeTemporaryFor(target);
  fs.writeFileSync(staged, "better copy");

  const applied = await placeImport({
    steps: [{ kind: "finalize", from: staged, to: target, because: "upgrade" }],
    refusals: [],
    roots: { downloadRoot: bed.download, libraryRoot: bed.library },
  });

  assert.deepEqual(applied.refused, []);
  assert.equal(fs.readFileSync(target, "utf8"), "better copy");
  assert.equal(fs.existsSync(staged), false);
});

test("a finalize onto a name that was taken again is refused and keeps the staged copy", async () => {
  const bed = makeBed();
  const target = path.join(bed.library, "track.flac");
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const staged = upgradeTemporaryFor(target);
  fs.writeFileSync(staged, "better copy");
  // Something claimed the name between the hold and the finalize.
  fs.writeFileSync(target, "someone else");

  const applied = await placeImport({
    steps: [{ kind: "finalize", from: staged, to: target, because: "upgrade" }],
    refusals: [],
    roots: { downloadRoot: bed.download, libraryRoot: bed.library },
  });

  assert.deepEqual(applied.placed, []);
  assert.deepEqual(applied.refused.map((entry) => entry.code), ["replacement-conflict"]);
  assert.equal(fs.readFileSync(target, "utf8"), "someone else");
  // The staged bytes are still there for a retry; nothing was deleted.
  assert.equal(fs.readFileSync(staged, "utf8"), "better copy");
});

// ------------------------------------------------------- the file-set guard

test("a sample beside the feature is refused by name and both sources stay put", async () => {
  const bed = makeBed();
  const feature = put(bed, "Film.2020.1080p.mkv", "f".repeat(2 * 1024 * 1024));
  const sample = put(bed, "Film.2020.sample.mkv", "sample bytes");
  const before = fs.readFileSync(sample.sourcePath);

  const result = await importFiles(makeRequest(bed, [feature, sample], { mode: "apply" }));

  assert.deepEqual(
    result.refused.map((entry) => entry.code),
    ["sample-file"],
  );
  assert.equal(result.refused[0]?.path, sample.sourcePath);
  assert.match(result.refused[0]?.message ?? "", /sample/);
  assert.deepEqual(
    result.placed.map((entry) => path.basename(entry.path)),
    ["Film.2020.1080p.mkv"],
    "the feature is placed; the sample is not",
  );
  // A refusal never touches the source: same bytes, same place.
  assert.equal(fs.existsSync(sample.sourcePath), true);
  assert.deepEqual(fs.readFileSync(sample.sourcePath), before);
  assert.equal(fs.existsSync(path.join(bed.library, "Film.2020.sample.mkv")), false);
});

test("a file that is a fraction of its sibling feature is refused as a sample", async () => {
  const bed = makeBed();
  const feature = put(bed, "feature.mkv", "f".repeat(2 * 1024 * 1024));
  const tiny = put(bed, "extra.mkv", "tiny");
  fs.mkdirSync(path.join(bed.library, "Same"));
  const request = () =>
    makeRequest(bed, [feature, tiny], { targetPath: (name) => path.join("Same", name) });

  const result = await importFiles(request());

  assert.deepEqual(
    result.refused.map((entry) => entry.code),
    ["sample-file"],
  );
  assert.match(result.refused[0]?.message ?? "", /feature\.mkv/);
  assert.match(result.refused[0]?.message ?? "", /2097152 bytes/);
  assert.match(result.refused[0]?.message ?? "", /4 bytes/);
  assert.equal(fs.readFileSync(tiny.sourcePath, "utf8"), "tiny");
});

test("an album's shorter tracks are not samples: the size arm is a video rule", async () => {
  const bed = makeBed();
  // A real album made the point: a 26 MB closing track beside 5-6 MB songs,
  // and the ratio refused four of them. Track length varies; a sample does not.
  const closing = put(bed, "12 Woman and Man.mp3", "x".repeat(4 * 1024 * 1024));
  const first = put(bed, "01 Fiesta.mp3", "y".repeat(900 * 1024));
  const second = put(bed, "02 Blue Balloon.mp3", "z".repeat(700 * 1024));

  const result = await importFiles(makeRequest(bed, [closing, first, second]));

  assert.deepEqual(result.refused, []);
  assert.equal(result.planned.steps.length, 3);
});

test("a lone small file is not a sample: the size arm needs a larger sibling", async () => {
  const bed = makeBed();
  const tiny = put(bed, "short.mkv", "tiny");

  const result = await importFiles(makeRequest(bed, [tiny]));

  assert.deepEqual(result.refused, []);
  assert.equal(result.planned.steps.length, 1);
});

test("a sample word inside a longer word is not a sample", async () => {
  const bed = makeBed();
  // Whole words only: `Samples` and `Previewer` are titles, not sample markers.
  const a = put(bed, "Samples.mkv", "a");
  const b = put(bed, "Previewer.mkv", "b");

  const result = await importFiles(makeRequest(bed, [a, b]));

  assert.deepEqual(result.refused, []);
  assert.equal(result.planned.steps.length, 2);
});

test("a track whose title is a sample word is not a sample beside its peers", async () => {
  const bed = makeBed();
  // An album: three tracks of comparable size, one of which is a real song
  // called "Proof". The name alone is not evidence when the file stands beside
  // files of its own size, or every such album would lose a track.
  const first = put(bed, "01 - Opening.flac", "a".repeat(2 * 1024 * 1024));
  const proof = put(bed, "03 - Proof.flac", "p".repeat(2 * 1024 * 1024));
  const last = put(bed, "04 - Closing.flac", "z".repeat(2 * 1024 * 1024));

  const result = await importFiles(makeRequest(bed, [first, proof, last]));

  assert.deepEqual(result.refused, []);
  assert.equal(result.planned.steps.length, 3);
});

test("a stated disc with no sibling part is refused as an incomplete set", async () => {
  const bed = makeBed();
  const first = put(bed, "Movie CD1.mkv", "first disc");

  const result = await importFiles(makeRequest(bed, [first], { mode: "apply" }));

  assert.deepEqual(
    result.refused.map((entry) => entry.code),
    ["set-incomplete"],
  );
  assert.match(result.refused[0]?.message ?? "", /part 1/);
  assert.equal(fs.existsSync(first.sourcePath), true);
  assert.deepEqual(fs.readFileSync(first.sourcePath, "utf8"), "first disc");
  assert.deepEqual(fs.readdirSync(bed.library), []);
});

test("a complete CD1 and CD2 pair plans", async () => {
  const bed = makeBed();
  const disc1 = put(bed, "Movie CD1.mkv", "first disc");
  const disc2 = put(bed, "Movie CD2.mkv", "second disc");

  const result = await importFiles(makeRequest(bed, [disc1, disc2]));

  assert.deepEqual(result.refused, []);
  assert.equal(result.planned.steps.length, 2);
});

test("an ordinal in the middle of a title is not an ordinal", async () => {
  const bed = makeBed();
  const film = put(bed, "The Part 1 Story.mkv", "maybe a sequel, maybe a title");

  const result = await importFiles(makeRequest(bed, [film]));

  assert.deepEqual(result.refused, []);
  assert.equal(result.planned.steps.length, 1);
});

test("a file smaller than the release the decision approved is an incomplete set", async () => {
  const bed = makeBed();
  const film = put(bed, "Film.2020.1080p.mkv", "x".repeat(1024));

  const result = await importFiles(
    makeRequest(bed, [film], { subject: { title: "Film", sizeBytes: 2_000_000 } }),
  );

  assert.deepEqual(
    result.refused.map((entry) => entry.code),
    ["set-incomplete"],
  );
  assert.match(result.refused[0]?.message ?? "", /2000000 bytes/);
});

test("a file that parses as a different release than the subject is refused", async () => {
  const bed = makeBed();
  const film = put(bed, "Wrong.Film.2019.1080p.mkv", "payload");
  const before = fs.readFileSync(film.sourcePath);

  const result = await importFiles(
    makeRequest(bed, [film], {
      subject: { title: "Right Film", year: 2019 },
      mode: "apply",
    }),
  );

  assert.deepEqual(
    result.refused.map((entry) => entry.code),
    ["subject-mismatch"],
  );
  const message = result.refused[0]?.message ?? "";
  assert.match(message, /"Wrong Film"/);
  assert.match(message, /"Right Film"/);
  assert.match(message, /confidence 0\.7/);
  assert.deepEqual(fs.readFileSync(film.sourcePath), before);
  assert.deepEqual(fs.readdirSync(bed.library), []);
});

test("a year more than one away from the subject is refused even when the title agrees", async () => {
  const bed = makeBed();
  const film = put(bed, "Right.Film.2019.1080p.mkv", "payload");

  const result = await importFiles(
    makeRequest(bed, [film], { subject: { title: "Right Film", year: 2021 } }),
  );

  assert.deepEqual(
    result.refused.map((entry) => entry.code),
    ["subject-mismatch"],
  );
});

test("a file that agrees with the subject plans, and a failed parse is not evidence", async () => {
  const bed = makeBed();
  const agrees = put(bed, "Right.Film.2020.1080p.mkv", "payload");
  const unparseable = put(bed, "Movie.mkv", "payload");

  const matching = await importFiles(
    makeRequest(bed, [agrees], { subject: { title: "Right Film", year: 2019 } }),
  );
  assert.deepEqual(matching.refused, []);
  assert.equal(matching.planned.steps.length, 1);

  const failed = await importFiles(
    makeRequest(bed, [unparseable], { subject: { title: "Something Else" } }),
  );
  assert.deepEqual(failed.refused, [], "a name the parser refuses is not a mismatch");
  assert.equal(failed.planned.steps.length, 1);

  // A generic parse that consumed no marker is a guess, not evidence: its
  // confidence lands exactly on the default floor, so only this rule keeps it
  // from refusing a real import.
  const guessed = put(bed, "upgrade-v2.mkv", "payload");
  const fallback = await importFiles(
    makeRequest(bed, [guessed], { subject: { title: "Upgrade E2E" } }),
  );
  assert.deepEqual(fallback.refused, []);
  assert.equal(fallback.planned.steps.length, 1);
});

// ------------------------------------------- the shared path-component rule

test("a target with an unsafe segment is refused with that rule's own code", async () => {
  const bed = makeBed();
  const episode = put(bed, "episode.mkv", "payload");

  const forbidden = await importFiles(
    makeRequest(bed, [episode], { targetPath: () => path.join("Show", "epi:sode.mkv") }),
  );
  assert.deepEqual(forbidden.refused.map((entry) => entry.code), ["segment-forbidden"]);
  assert.match(forbidden.refused[0]?.message ?? "", /: \* \? " < > \|/);

  const empty = await importFiles(
    makeRequest(bed, [episode], { targetPath: () => "Show//episode.mkv" }),
  );
  assert.deepEqual(empty.refused.map((entry) => entry.code), ["segment-empty"]);

  const trailing = await importFiles(
    makeRequest(bed, [episode], { targetPath: () => "Show/episode.mkv." }),
  );
  assert.deepEqual(trailing.refused.map((entry) => entry.code), ["segment-trailing"]);

  const reserved = await importFiles(
    makeRequest(bed, [episode], { targetPath: () => "CON.mkv" }),
  );
  assert.deepEqual(reserved.refused.map((entry) => entry.code), ["segment-reserved"]);

  // The preserved arms keep their old codes.
  const traversal = await importFiles(
    makeRequest(bed, [episode], { targetPath: () => "../escape.mkv" }),
  );
  assert.deepEqual(traversal.refused.map((entry) => entry.code), ["traversal"]);

  const absolute = await importFiles(
    makeRequest(bed, [episode], { targetPath: () => "/escape.mkv" }),
  );
  assert.deepEqual(absolute.refused.map((entry) => entry.code), ["absolute-name"]);
});

test("an unsafe segment in the reported name is refused per component", async () => {
  const bed = makeBed();
  const colon = put(bed, "Show/epi:sode.mkv", "payload");

  const result = await importFiles(makeRequest(bed, [colon]));
  assert.deepEqual(result.refused.map((entry) => entry.code), ["segment-forbidden"]);

  const doubled = await importFiles(
    makeRequest(bed, [{ ...colon, relativeName: "Show//episode.mkv" }]),
  );
  assert.deepEqual(doubled.refused.map((entry) => entry.code), ["segment-empty"]);
});

test("a bracketed part is still a stated ordinal", async () => {
  const bed = makeBed();
  const part = put(bed, "Movie [Part 2].mkv", "a part");

  const result = await importFiles(makeRequest(bed, [part]));

  assert.deepEqual(result.refused.map((entry) => entry.code), ["set-incomplete"]);
});

test("a client id on the request changes nothing: the service maps before this point", async () => {
  const bed = makeBed();
  const file = put(bed, "Show/episode.mkv", "payload");

  const result = await importFiles(
    makeRequest(bed, [file], { clientId: "qbt-1", mode: "apply" }),
  );

  assert.deepEqual(result.refused, []);
  assert.equal(result.placed.length, 1);
  assert.equal(fs.readFileSync(path.join(bed.library, "episode.mkv"), "utf8"), "payload");
});

// --------------------------------------------------------- held-copy retention

const DAY = 86_400_000;

/** A hold for one target, aged by `days`, beside whatever the library holds. */
function putHold(
  bed: Bed,
  target: string,
  stamp: string,
  options: { readonly days?: number; readonly withLibraryCopy?: boolean } = {},
): { hold: string; target: string } {
  const directory = holdDirectoryFor(bed.library, path.join(bed.library, target));
  fs.mkdirSync(directory, { recursive: true });
  const hold = path.join(directory, stamp);
  fs.writeFileSync(hold, "the held copy");
  const ageMs = (options.days ?? 0) * DAY;
  if (ageMs > 0) {
    const when = new Date(Date.now() - ageMs);
    fs.utimesSync(hold, when, when);
  }
  if (options.withLibraryCopy !== false) {
    fs.mkdirSync(path.dirname(path.join(bed.library, target)), { recursive: true });
    fs.writeFileSync(path.join(bed.library, target), "the current copy");
  }
  return { hold, target: path.join(bed.library, target) };
}

test("a legacy hold's age is its mtime, not the timestamp in its name", () => {
  // `holdPathFor` writes `<mtimeMs>-<size>` into the hold's name, and nothing
  // reads it back: the suffix is what makes two versions of one target distinct,
  // not a clock. For old holds without a separate timestamp, a hold whose name
  // claims forty days ago but whose bytes were written a moment ago is fresh.
  const bed = makeBed();
  const claimed = `${Date.now() - 40 * DAY}-13`;
  const { hold } = putHold(bed, "Film/film.mkv", claimed, { days: 0 });

  return sweepHeldCopies(bed.library, { apply: true, retentionDays: 30 }).then((result) => {
    assert.deepEqual(result.removed, [], "a freshly written hold is not expired");
    assert.deepEqual(result.kept.map((entry) => entry.reason), ["retained"]);
    assert.equal(fs.existsSync(hold), true);
  });
});

test("new holds expire from when they were held, without touching the linked source's mtime", async () => {
  const bed = makeBed();
  const original = put(bed, "old.mkv", "old media");
  const target = path.join(bed.library, "track.mkv");
  const oldTime = new Date("2000-01-01T00:00:00Z");
  fs.utimesSync(original.sourcePath, oldTime, oldTime);
  fs.linkSync(original.sourcePath, target);
  const held = holdPathFor(bed.library, target, fs.statSync(target));
  const { refused } = await placeImport({
    steps: [{ kind: "hold", from: target, to: held, because: "upgrade" }],
    refusals: [],
    roots: { downloadRoot: bed.download, libraryRoot: bed.library },
  });
  assert.deepEqual(refused, []);
  fs.writeFileSync(target, "new media");
  assert.equal(fs.statSync(original.sourcePath).mtimeMs, oldTime.getTime());
  assert.equal(fs.statSync(held).mtimeMs, oldTime.getTime());

  const heldNow = Date.now();
  const early = await sweepHeldCopies(bed.library, { apply: true, retentionDays: 30, now: () => heldNow });
  assert.deepEqual(early.kept.map((entry) => entry.reason), ["retained"]);
  assert.equal(fs.readFileSync(held, "utf8"), "old media");
  const later = await sweepHeldCopies(bed.library, {
    apply: true, retentionDays: 30, now: () => heldNow + 31 * DAY,
  });
  assert.deepEqual(later.removed.map((entry) => entry.path), [held]);
  assert.equal(fs.existsSync(path.dirname(held)), false, "the timestamp is removed with the hold");
  assert.equal(fs.readFileSync(original.sourcePath, "utf8"), "old media");
});

test("an expired hold whose library file still exists is removed", async () => {
  const bed = makeBed();
  const { hold } = putHold(bed, "Film/film.mkv", "1-100", { days: 40 });

  const result = await sweepHeldCopies(bed.library, { apply: true, retentionDays: 30 });

  assert.deepEqual(result.removed.map((entry) => entry.reason), ["expired"]);
  assert.equal(fs.existsSync(hold), false);
  assert.equal(fs.readFileSync(path.join(bed.library, "Film/film.mkv"), "utf8"), "the current copy");
});

test("a hold younger than the window is kept", async () => {
  const bed = makeBed();
  const { hold } = putHold(bed, "Film/film.mkv", "1-100", { days: 2 });

  const result = await sweepHeldCopies(bed.library, { apply: true, retentionDays: 30 });

  assert.deepEqual(result.removed, []);
  assert.deepEqual(result.kept.map((entry) => entry.reason), ["retained"]);
  assert.equal(fs.existsSync(hold), true);
});

test("a hold whose library target is gone is the only copy and is never pruned", async () => {
  const bed = makeBed();
  // The crash window: the hold succeeded and the finalize never did.
  const { hold } = putHold(bed, "Film/film.mkv", "1-100", { days: 400, withLibraryCopy: false });

  const result = await sweepHeldCopies(bed.library, { apply: true, retentionDays: 30 });

  assert.deepEqual(result.removed, []);
  assert.deepEqual(result.kept.map((entry) => entry.reason), ["only-copy"]);
  assert.equal(fs.existsSync(hold), true);
});

test("a retention of zero disables the sweep", async () => {
  const bed = makeBed();
  const { hold } = putHold(bed, "Film/film.mkv", "1-100", { days: 400 });

  const result = await sweepHeldCopies(bed.library, { apply: true, retentionDays: 0 });

  assert.deepEqual(result.removed, []);
  assert.deepEqual(result.kept.map((entry) => entry.reason), ["disabled"]);
  assert.equal(fs.existsSync(hold), true);
});

test("a dry run reports the expired hold and removes nothing", async () => {
  const bed = makeBed();
  const { hold } = putHold(bed, "Film/film.mkv", "1-100", { days: 40 });

  const result = await sweepHeldCopies(bed.library, { retentionDays: 30 });

  assert.equal(result.dryRun, true);
  assert.equal(result.removed.length, 1);
  assert.equal(fs.existsSync(hold), true);
});

test("a link inside .held is refused and never followed", async () => {
  const bed = makeBed();
  const outside = path.join(bed.root, "outside.mkv");
  fs.writeFileSync(outside, "not a hold");
  const directory = holdDirectoryFor(bed.library, path.join(bed.library, "Film/film.mkv"));
  fs.mkdirSync(directory, { recursive: true });
  const link = path.join(directory, "1-100");
  fs.symlinkSync(outside, link);
  fs.mkdirSync(path.dirname(path.join(bed.library, "Film/film.mkv")), { recursive: true });
  fs.writeFileSync(path.join(bed.library, "Film/film.mkv"), "the current copy");

  const result = await sweepHeldCopies(bed.library, { apply: true, retentionDays: 30 });

  assert.deepEqual(result.removed, []);
  assert.deepEqual(result.refused.map((entry) => entry.detail), ["not-regular"]);
  assert.equal(fs.existsSync(outside), true, "the link's target is untouched");
  assert.equal(fs.existsSync(link), true);
});

test("an emptied hold directory goes, and one that still holds something stays", async () => {
  const bed = makeBed();
  const gone = putHold(bed, "Gone/film.mkv", "1-100", { days: 40 });
  const stays = putHold(bed, "Stays/film.mkv", "1-100", { days: 40 });
  // A sidecar in the second directory is not a hold, so the directory is not empty.
  fs.writeFileSync(path.join(path.dirname(stays.hold), "notes.txt"), "keep me");

  const result = await sweepHeldCopies(bed.library, { apply: true, retentionDays: 30 });

  assert.equal(result.removed.length, 2);
  assert.equal(fs.existsSync(gone.hold), false);
  assert.equal(fs.existsSync(path.dirname(gone.hold)), false, "the empty hold directory is removed");
  assert.equal(fs.existsSync(stays.hold), false);
  assert.equal(fs.existsSync(path.dirname(stays.hold)), true, "a directory with content stays");
  assert.equal(fs.existsSync(path.join(path.dirname(stays.hold), "notes.txt")), true);
});

test("an unreachable host on an absent .held tree is treated as no holds, not a warning", async () => {
  const bed = makeBed();
  const result = await sweepHeldCopies(bed.library, {
    apply: true,
    retentionDays: 30,
    operations: {
      lstat: async (file) => {
        if (path.basename(file) === ".held") throw errorWithCode("EHOSTDOWN");
        return fs.promises.lstat(file);
      },
    },
  });

  assert.deepEqual(result.removed, []);
  assert.deepEqual(result.refused, []);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.dryRun, false);
});

test("a read-only library root refuses the whole import plan before placing anything", async () => {
  const bed = makeBed();
  const episode = put(bed, "episode.mkv", "payload");
  const plan = await planImport(makeRequest(bed, [episode]), {
    rootFacts: async () => ({
      exists: true,
      directory: true,
      readable: true,
      writable: false,
      mount: false,
      ephemeral: false,
      ownerUid: 1000,
      ownerGid: 1000,
      mode: "0555",
      serverUid: 1000,
      serverGid: 1000,
      statError: null,
    }),
  });

  assert.deepEqual(plan.steps, []);
  assert.deepEqual(plan.refusals.map((entry) => entry.code), ["library-read-only"]);
  assert.equal(plan.refusals[0]?.path, fs.realpathSync(bed.library));
  assert.match(plan.refusals[0]?.message ?? "", /read-only/i);
  assert.match(plan.refusals[0]?.message ?? "", /mount the share read-write/);
  assert.match(plan.refusals[0]?.message ?? "", /Docker Compose/);
});

test("a write that hits a read-only filesystem is refused as library-read-only", async () => {
  const bed = makeBed();
  const episode = put(bed, "episode.mkv", "payload");
  const target = path.join(fs.realpathSync(bed.library), "episode.mkv");
  const plan = {
    steps: [{ kind: "link" as const, from: episode.sourcePath, to: target, because: "same disk" }],
    refusals: [],
    roots: { downloadRoot: fs.realpathSync(bed.download), libraryRoot: fs.realpathSync(bed.library) },
  };

  const result = await placeImport(plan, {
    link: async () => {
      throw errorWithCode("EROFS");
    },
  });

  assert.deepEqual(result.placed, []);
  assert.deepEqual(result.refused.map((entry) => entry.code), ["library-read-only"]);
});

test("a tv season pack accepts episode files smaller than the pack's stated size", async () => {
  const bed = makeBed();
  const first = put(bed, "The.Show.S01.1080p/The.Show.S01E01.1080p.mkv", "x".repeat(1024));
  const second = put(bed, "The.Show.S01.1080p/The.Show.S01E02.1080p.mkv", "y".repeat(1024));

  const result = await importFiles(
    makeRequest(bed, [first, second], {
      subject: {
        title: "The Show",
        season: 1,
        episodes: [],
        seasonPack: true,
        sizeBytes: 4_000_000_000,
      },
    }),
  );

  assert.deepEqual(result.refused, []);
  assert.equal(result.planned.steps.length, 2);
});

test("a tv episode subject refuses an episode the decision did not approve", async () => {
  const bed = makeBed();
  const approved = put(bed, "The.Show.S01E02.1080p.mkv", "the approved episode");
  const other = put(bed, "The.Show.S01E03.1080p.mkv", "a different episode");

  const result = await importFiles(
    makeRequest(bed, [approved, other], {
      subject: { title: "The Show", season: 1, episodes: [2] },
      mode: "apply",
    }),
  );

  assert.deepEqual(
    result.refused.map((entry) => entry.code),
    ["subject-mismatch"],
  );
  assert.match(result.refused[0]?.message ?? "", /season 1.*episodes 3, expected 2|episodes 3, expected 2/);
  assert.equal(result.placed.length, 1);
  assert.equal(path.basename(at(result.placed, 0).path), "The.Show.S01E02.1080p.mkv");
});
