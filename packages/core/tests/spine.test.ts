/**
 * The spine, end to end, in one test.
 *
 * Everything else is tested at its own boundary. This proves the boundaries
 * compose in the order the product promises:
 *
 *   rate → validate → rank → grab → observe → import → record
 *
 * A fake indexer stands where a live one would, and `MemoryClient` stands where
 * qBittorrent would, so nothing here touches a network or waits on real time.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { at } from "./support-at.js";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-spine-"));
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-spine-files-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;

type Core = typeof import("../src/index.js");

let core: Core;
let downloadRoot: string;
let libraryRoot: string;

before(async () => {
  core = await import("../src/index.js");
  core.migrate();

  downloadRoot = path.join(workDir, "downloads");
  libraryRoot = path.join(workDir, "library");
  fs.mkdirSync(downloadRoot, { recursive: true });
  fs.mkdirSync(libraryRoot, { recursive: true });
});

after(() => {
  core?.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
  fs.rmSync(workDir, { recursive: true, force: true });
});

/** Two releases of one episode: a WEB 1080p and a WEB 720p. */
function releases() {
  const make = (id: string, resolution: "720p" | "1080p", sizeBytes: number) => ({
    id,
    title: `Show.S01E01.${resolution}.WEB-DL-GRP`,
    sizeBytes,
    publishedAt: "2026-12-01T00:00:00Z",
    categories: [5000],
    indexerCategories: ["TV/HD"],
    downloadUrl: `https://indexer.invalid/dl/${id}`,
    infoUrl: null,
    guid: id,
    protocol: "torrent" as const,
    seeders: 20,
    peers: 3,
    magnetUri: `magnet:?xt=urn:btih:${id}`,
    infoHash: id,
  });

  return [make("a".repeat(40), "720p", 800_000_000), make("b".repeat(40), "1080p", 1_600_000_000)];
}

test("a release name is parsed into the fields the engine needs", async () => {
  const parsed = core.parseReleaseName("Show.S01E02.1080p.WEB-DL.DDP5.1.H.264-NTb");

  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  assert.equal(parsed.release.title, "Show");
  assert.deepEqual(parsed.release.seasons, [1]);
  assert.deepEqual(parsed.release.episodes, [2]);
  assert.equal(parsed.release.quality.source?.value, "web");
  assert.equal(parsed.release.quality.resolution?.value, "1080p");
  assert.equal(parsed.release.group?.name, "NTb");

  // A resolution is not an episode number, however much it looks like one.
  const resolutionTrap = core.parseReleaseName("Show.1920x1080");
  assert.equal(resolutionTrap.ok, true);
  if (resolutionTrap.ok) {
    assert.deepEqual(resolutionTrap.release.episodes, []);
    assert.equal(resolutionTrap.release.quality.resolution?.value, "1080p");
  }

  const junk = core.parseReleaseName("a".repeat(32));
  assert.equal(junk.ok, false);
});

test("a release travels from a search result to a file in the library", async () => {
  // 1. Parse each release name, then rate and validate what it yielded.
  const { tv } = core.createPolicies();
  const assessments = releases().map((release) => {
    const parsed = core.parseReleaseName(release.title);
    assert.equal(parsed.ok, true);
    if (!parsed.ok) throw new Error("fixture must parse");

    const season = parsed.release.seasons[0];
    const candidate = {
      title: parsed.release.title,
      source: parsed.release.quality.source?.value as "web",
      resolution: parsed.release.quality.resolution?.value as "720p" | "1080p",
      ...(season === undefined ? {} : { season }),
      episodes: parsed.release.episodes,
    };
    const rating = tv.rate(candidate);
    const validation = tv.validate(candidate);

    return {
      candidateId: release.id,
      release: {
        indexerId: "fake",
        protocol: release.protocol,
        sizeBytes: release.sizeBytes,
        publishedAt: release.publishedAt,
        seeders: release.seeders,
        revision: null,
      },
      rating,
      validation,
    };
  });

  // 2. Rank them: the 1080p must win on quality, not on size or seeders.
  const result = core.assessAll(assessments, { weights: {} });
  assert.equal(result.ranked.length, 2);
  assert.equal(result.excluded.length, 0);

  const winner = at(result.ranked, 0);
  assert.equal(winner.rating.label, "WEB 1080p");
  assert.equal(winner.candidateId, "b".repeat(40));

  const explanation = core.explainWin(result.ranked, { weights: {} });
  assert.equal(explanation.winner, "b".repeat(40));
  assert.equal(explanation.beats[0]?.reason, "quality");

  // 3. Grab it with two clients; the first refuses, the second accepts.
  const now = Date.parse("2026-12-04T12:00:00Z");
  const refusing = new core.MemoryClient({ id: "refusing" });
  const accepting = new core.MemoryClient({ id: "accepting" });
  refusing.failWith("unavailable", "connection refused");

  const manager = new core.GrabManager({
    clients: [refusing, accepting],
    store: new core.MemoryGrabStore(),
    now: () => now,
    protocolOf: () => "torrent",
    categoryFor: () => "tv",
  });

  const grab = await manager.grab({
    releaseId: winner.candidateId,
    link: `magnet:?xt=urn:btih:${winner.candidateId}`,
  });

  assert.equal(grab.clientId, "accepting");
  assert.equal(grab.state, "sent");
  assert.equal(grab.attempts, 2, "the refused send and the accepted one are both recorded");

  const itemId = grab.clientItemId;
  assert.ok(itemId !== null, "the accepted client must report an item id");
  assert.ok(itemId.length > 0, "the accepted client must report an item id");

  // 4. The client finishes the download and the manager observes it.
  accepting.advance(itemId, "finished", { progress: 1 });
  const observed = await manager.observe();
  assert.equal(observed[0]?.grab.state, "finished");

  // 5. The client's save path holds a real file; the importer links it in.
  const saveDir = path.join(downloadRoot, "Show.S01E01.1080p.WEB-DL-GRP");
  fs.mkdirSync(saveDir, { recursive: true });
  const sourceFile = path.join(saveDir, "show.s01e01.1080p.mkv");
  fs.writeFileSync(sourceFile, Buffer.alloc(4096, 7));

  const imported = await core.importFiles({
    downloadRoot,
    libraryRoot,
    mode: "apply",
    files: [
      {
        sourcePath: sourceFile,
        relativeName: path.join("Show.S01E01.1080p.WEB-DL-GRP", "show.s01e01.1080p.mkv"),
        sizeBytes: 4096,
      },
    ],
    targetPath: () => path.join("Show", "Season 01", "Show - S01E01.mkv"),
  });

  assert.deepEqual(imported.refused, []);
  assert.equal(imported.placed.length, 1);
  assert.equal(imported.placed[0]?.how, "link", "same volume, so the import must link");

  const libraryFile = path.join(libraryRoot, "Show", "Season 01", "Show - S01E01.mkv");
  assert.ok(fs.existsSync(libraryFile));
  assert.equal(fs.statSync(libraryFile).ino, fs.statSync(sourceFile).ino);
  assert.equal(fs.readFileSync(libraryFile).length, 4096);

  // 6. The whole chain is recorded, including the quality that placed it.
  const decision = core.recordDecision({
    mediaType: "tv",
    subjectKind: "episode",
    subjectId: "show-s01e01",
    subjectName: "Show",
    action: "grab",
    outcome: winner.validation.outcome,
    gate: winner.validation.gate,
    reasons: winner.validation.reasons,
    quality: {
      raterId: winner.rating.raterId,
      raterVersion: winner.rating.raterVersion,
      rank: winner.rating.rank,
      label: winner.rating.label,
    },
  });

  assert.equal(decision.outcome, "approved");
  assert.equal(decision.quality?.label, "WEB 1080p");
  assert.equal(decision.reasons, null);

  const stored = core.queryDecisions({ subjectId: "show-s01e01" });
  assert.equal(stored.length, 1);
  assert.equal(stored[0]?.quality?.rank, winner.rating.rank);

  const events = core.listEvents({ type: "decision.recorded" });
  assert.equal(events.length, 1);
});

test("a dry run of the same import touches nothing", async () => {
  const sourceFile = path.join(downloadRoot, "show.s01e02.720p.mkv");
  fs.writeFileSync(sourceFile, Buffer.alloc(128, 1));

  const result = await core.importFiles({
    downloadRoot,
    libraryRoot,
    files: [
      {
        sourcePath: sourceFile,
        relativeName: "show.s01e02.720p.mkv",
        sizeBytes: 128,
      },
    ],
    targetPath: () => path.join("Show", "Season 01", "Show - S01E02.mkv"),
  });

  assert.equal(result.dryRun, true);
  assert.deepEqual(result.placed, []);
  assert.equal(
    fs.existsSync(path.join(libraryRoot, "Show", "Season 01", "Show - S01E02.mkv")),
    false,
  );
});

test("an unidentifiable release never reaches a client", async () => {
  const { tv } = core.createPolicies();
  const candidate = { title: "Show", season: 1, episodes: [3] };
  const rating = tv.rate(candidate);
  const validation = tv.validate(candidate);

  assert.equal(validation.outcome, "rejected");
  assert.equal(validation.gate, "quality_unknown");
  assert.equal(rating.rank, -1);

  const assessment = {
    candidateId: "unknown",
    release: { indexerId: "fake", protocol: "torrent" as const, sizeBytes: 1, revision: null },
    rating,
    validation,
  };

  const result = core.assessAll([assessment], { weights: {} });
  assert.equal(result.ranked.length, 0, "a rejected candidate is never ranked");
  assert.equal(result.excluded[0]?.gate, "quality_unknown");
});
