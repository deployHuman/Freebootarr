import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

import { openSubtitlesHash } from "../src/subtitles/hash.js";
import { fromOpenSubtitlesLanguage, toOpenSubtitlesLanguage } from "../src/subtitles/languages.js";
import { isExistingSubtitleFor, sidecarPathFor } from "../src/subtitles/naming.js";
import { rankSubtitleCandidates } from "../src/subtitles/rank.js";
import type { SubtitleCandidate, SubtitleProvider, SubtitleSearchRequest } from "../src/subtitles/types.js";
import { checkSubtitleProvider } from "../src/subtitles/check.js";

const stateDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-subtitles-"));
process.env.FREEBOOTARR_STATE_DIR = stateDirectory;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_DB;

type Core = typeof import("../src/index.js");

let core: Core;
let libraryRoot: string;

before(async () => {
  core = await import("../src/index.js");
  core.migrate();
  libraryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-subtitles-library-"));
});

after(() => {
  core?.closeDb();
  fs.rmSync(stateDirectory, { recursive: true, force: true });
  if (libraryRoot !== undefined) fs.rmSync(libraryRoot, { recursive: true, force: true });
});

function request(overrides: Partial<SubtitleSearchRequest> = {}): SubtitleSearchRequest {
  return {
    mediaType: "movie",
    title: "Example",
    year: 2020,
    imdbId: "tt0133093",
    tmdbId: "603",
    tvdbId: null,
    season: null,
    episode: null,
    fileName: "Example.2020.1080p.mkv",
    fileSizeBytes: 1000,
    movieHash: "0123456789abcdef",
    languages: ["en"],
    hearingImpaired: "avoid",
    forced: "avoid",
    includeMachineTranslated: false,
    includeAiTranslated: false,
    limit: 10,
    ...overrides,
  };
}

function candidate(overrides: Partial<SubtitleCandidate> = {}): SubtitleCandidate {
  return {
    provider: "fake",
    providerSubtitleId: "1",
    providerFileId: "101",
    providerLanguage: "en",
    language: "en",
    forced: false,
    hearingImpaired: false,
    machineTranslated: false,
    aiTranslated: false,
    releaseName: "Example.2020.1080p",
    fileName: "Example.2020.srt",
    hashMatch: false,
    downloadCount: 10,
    ratings: 0,
    fromTrusted: false,
    score: 0,
    reasons: [],
    ...overrides,
  };
}

test("language mapping and sidecar naming follow media-server conventions", () => {
  assert.equal(toOpenSubtitlesLanguage("sv-SE"), "sv");
  assert.equal(toOpenSubtitlesLanguage("pt-BR"), "pt-br");
  assert.equal(fromOpenSubtitlesLanguage("pt-BR"), "pt-BR");
  assert.equal(fromOpenSubtitlesLanguage("en"), "en");
  const video = "/library/Example (2020)/Example (2020).mkv";
  assert.equal(sidecarPathFor(video, "en-US"), "/library/Example (2020)/Example (2020).en.srt");
  assert.equal(
    sidecarPathFor(video, "en", { forced: true, hearingImpaired: true }),
    "/library/Example (2020)/Example (2020).en.forced.sdh.srt",
  );
  assert.equal(
    isExistingSubtitleFor(["Example (2020).mkv", "Example (2020).en.srt"], video, "en-US"),
    "/library/Example (2020)/Example (2020).en.srt",
  );
  assert.equal(isExistingSubtitleFor(["Example (2020).en.forced.srt"], video, "en"), null);
});

test("TV subtitle targets list each episode once across episode groups", () => {
  const tvRoot = path.join(libraryRoot, "tv-targets");
  const files = [
    { subjectId: "tmdb:456:s1e1", path: path.join(tvRoot, "Show (2024)", "Season 01", "Show - S01E01.mkv") },
    { subjectId: "tmdb:456:s1e2", path: path.join(tvRoot, "Show (2024)", "Season 01", "Show - S01E02.mkv") },
    { subjectId: "tmdb:999:s1e1", path: path.join(tvRoot, "Other (2024)", "Season 01", "Other - S01E01.mkv") },
  ];
  core.insertAdoptedLibraryRows(
    files.map((file) => ({
      recordedAt: "2026-12-17T20:00:00.000Z",
      decidedAt: null,
      decisionId: null,
      origin: "adopted" as const,
      mediaType: "tv" as const,
      subjectKind: "episode",
      subjectId: file.subjectId,
      subjectName: "Show",
      path: file.path,
      sizeBytes: 1024,
      placedHow: "adopted" as const,
      qualityJson: null,
      componentsJson: null,
      revisionJson: null,
      updatedAt: null,
    })),
  );
  const settings = core.defaults();
  settings.import.library_root = libraryRoot;
  const targets = core
    .collectSubtitleTargets({}, settings)
    .filter((target) => target.mediaType === "tv");
  assert.deepEqual(
    targets.map((target) => target.mediaPath).sort(),
    files.map((file) => file.path).sort(),
    "each episode appears once, not once per episode group",
  );
});

test("subtitle targets ignore side files and skip existing sidecars before the limit", async () => {
  const dir = path.join(libraryRoot, "limit-order");
  fs.mkdirSync(dir, { recursive: true });
  const alpha = path.join(dir, "Alpha (2020).mkv");
  const zeta = path.join(dir, "Zeta (2020).mkv");
  const nfo = path.join(dir, "Zeta (2020).nfo");
  const image = path.join(dir, "Zeta (2020)-poster.jpg");
  for (const file of [alpha, zeta, nfo, image]) fs.writeFileSync(file, Buffer.alloc(64, 1));
  fs.writeFileSync(path.join(dir, "Zeta (2020).en.srt"), "1\n00:00:01,000 --> 00:00:02,000\nExisting\n");
  core.insertAdoptedLibraryRows(
    [alpha, zeta, nfo, image].map((file) => ({
      recordedAt: "2026-12-17T20:00:00.000Z",
      decidedAt: null,
      decisionId: null,
      origin: "adopted" as const,
      mediaType: "movie" as const,
      subjectKind: "feature",
      subjectId: "tmdb:604",
      subjectName: "Limit Order",
      path: file,
      sizeBytes: 64,
      placedHow: "adopted" as const,
      qualityJson: null,
      componentsJson: null,
      revisionJson: null,
      updatedAt: null,
    })),
  );
  const settings = core.defaults();
  settings.import.library_root = libraryRoot;
  settings.subtitles.enabled = true;
  settings.subtitles.write = true;
  settings.subtitles.providers = ["fake"];
  settings.subtitles.languages = ["en"];
  const provider: SubtitleProvider = {
    id: "fake",
    label: "Fake",
    async search() {
      return [candidate({ fileName: "Alpha (2020).srt" })];
    },
    async download() {
      return {
        files: [{ name: "Alpha (2020).srt", bytes: new TextEncoder().encode("1\n00:00:01,000 --> 00:00:02,000\nHi\n"), format: "srt" }],
        remaining: 99,
        resetAt: null,
      };
    },
    async probe() {
      return { status: 200, reason: null };
    },
  };
  const service = {
    providers: new Map([["fake", provider]]),
    providerOrder: ["fake"],
    readSettings: () => settings,
    now: () => "2026-12-17T20:10:00.000Z",
  };
  const report = await core.fetchSubtitles(
    {
      actor: "test",
      dryRun: true,
      mediaPaths: [alpha, zeta, nfo, image],
      limit: 1,
    },
    service,
  );
  assert.equal(report.planned, 1);
  assert.equal(report.skipped, 1);
  assert.equal(report.refused, 0);
  assert.equal(report.scanned, 2);
  assert.deepEqual(
    report.items.map((item) => item.mediaPath),
    [alpha],
    "the satisfied sidecar target does not consume the limit",
  );
  assert.deepEqual(
    core
      .collectSubtitleTargets({ mediaPaths: [alpha, zeta, nfo, image] }, settings)
      .map((target) => target.mediaPath)
      .sort(),
    [alpha, zeta].sort(),
    "NFOs and images are never subtitle targets",
  );
});

test("interrupted subtitle runs are closed and planned writes failed on recovery", () => {
  const mediaPath = path.join(libraryRoot, "Recovered (2024)", "Recovered.mkv");
  const run = core.insertSubtitleRun({
    id: "interrupted-subtitle-run",
    actor: "test",
    dryRun: false,
    startedAt: "2026-12-18T10:00:00.000Z",
    summary: { state: "running" },
  });
  core.insertSubtitleWrite({
    runId: run.id,
    catalogKey: core.catalogKeyOf("movie", "feature", "tmdb:603"),
    mediaType: "movie",
    mediaPath,
    language: "en",
    flags: "",
    provider: null,
    providerFileId: null,
    targetPath: path.join(libraryRoot, "Recovered (2024)", "Recovered.en.srt"),
    backupPath: null,
    sha256: null,
    bytes: null,
    outcome: "planned",
    code: null,
    reason: null,
    at: "2026-12-18T10:00:00.000Z",
  });
  assert.equal(core.recoverInterruptedSubtitleRuns("2026-12-18T10:05:00.000Z"), 1);
  const row = core
    .db()
    .prepare("SELECT state, reason, finished_at FROM subtitle_runs WHERE id = ?")
    .get(run.id) as { state: string; reason: string | null; finished_at: string | null };
  assert.equal(row.state, "failed");
  assert.match(row.reason ?? "", /interrupted/);
  assert.equal(row.finished_at, "2026-12-18T10:05:00.000Z");
  const writes = core.selectSubtitleWritesForRun(run.id);
  assert.equal(writes.length, 1);
  assert.equal(writes[0]?.outcome, "failed");
  assert.equal(writes[0]?.code, "interrupted");
});

test("movie hash is the OpenSubtitles size-plus-chunks checksum", async () => {
  const file = path.join(stateDirectory, "hash.bin");
  fs.writeFileSync(file, Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]));
  const expectedSum = 0x0807060504030201n;
  const expected = ((8n + expectedSum + expectedSum) & 0xffffffffffffffffn).toString(16).padStart(16, "0");
  assert.equal(await openSubtitlesHash(file), expected);
  assert.equal(await openSubtitlesHash(path.join(stateDirectory, "missing.bin")), null);
});

test("candidate ranking prefers a hash match and filters translated subtitles", () => {
  const ranked = rankSubtitleCandidates(
    [
      candidate({ providerFileId: "a", score: 0, downloadCount: 1000 }),
      candidate({ providerFileId: "b", hashMatch: true }),
      candidate({ providerFileId: "c", machineTranslated: true, hashMatch: true }),
    ],
    request(),
  );
  assert.deepEqual(
    ranked.map((entry) => entry.providerFileId),
    ["b", "a"],
  );
  assert.ok(ranked[0]?.reasons.includes("moviehash-match"));
});

test("a conforming fake provider passes the subtitle provider check", async () => {
  const provider: SubtitleProvider = {
    id: "fake",
    label: "Fake",
    async search() {
      return [candidate()];
    },
    async download() {
      return {
        files: [{ name: "Example.srt", bytes: new TextEncoder().encode("1\n00:00:01,000 --> 00:00:02,000\nHello\n"), format: "srt" }],
        remaining: 9,
        resetAt: null,
      };
    },
    async probe() {
      return { status: 200, reason: null };
    },
  };
  assert.deepEqual(await checkSubtitleProvider(provider), []);
});

test("fetch writes a sidecar only on apply, then undo removes it", async () => {
  const movieDir = path.join(libraryRoot, "Example (2020)");
  fs.mkdirSync(movieDir, { recursive: true });
  const mediaPath = path.join(movieDir, "Example (2020).mkv");
  fs.writeFileSync(mediaPath, Buffer.alloc(1024, 7));
  const catalogKey = core.catalogKeyOf("movie", "feature", "tmdb:603");
  core.insertAdoptedLibraryRows([
    {
      recordedAt: "2026-12-17T20:00:00.000Z",
      decidedAt: null,
      decisionId: null,
      origin: "adopted",
      mediaType: "movie",
      subjectKind: "feature",
      subjectId: "tmdb:603",
      subjectName: "Example",
      path: mediaPath,
      sizeBytes: 1024,
      placedHow: "adopted",
      qualityJson: null,
      componentsJson: null,
      revisionJson: null,
      updatedAt: null,
    },
  ]);
  const settings = core.defaults();
  settings.import.library_root = libraryRoot;
  settings.subtitles.enabled = true;
  settings.subtitles.write = true;
  settings.subtitles.providers = ["fake"];
  settings.subtitles.languages = ["en"];
  const downloads: string[] = [];
  const provider: SubtitleProvider = {
    id: "fake",
    label: "Fake",
    async search() {
      return [candidate()];
    },
    async download(chosen) {
      downloads.push(chosen.providerFileId);
      return {
        files: [
          {
            name: "Example.srt",
            bytes: new TextEncoder().encode("1\n00:00:01,000 --> 00:00:02,000\nHello\n"),
            format: "srt",
          },
        ],
        remaining: 99,
        resetAt: null,
      };
    },
    async probe() {
      return { status: 200, reason: null };
    },
  };
  const service = {
    providers: new Map([["fake", provider]]),
    providerOrder: ["fake"],
    readSettings: () => settings,
    now: () => "2026-12-17T20:05:00.000Z",
  };

  const preview = await core.fetchSubtitles(
    { actor: "test", dryRun: true, catalogKeys: [catalogKey], mediaPaths: [mediaPath] },
    service,
  );
  assert.equal(preview.planned, 1);
  assert.equal(downloads.length, 0);
  assert.equal(fs.existsSync(path.join(movieDir, "Example (2020).en.srt")), false);

  const applied = await core.fetchSubtitles(
    { actor: "test", dryRun: false, catalogKeys: [catalogKey], mediaPaths: [mediaPath] },
    service,
  );
  assert.equal(applied.written, 1);
  assert.equal(downloads.length, 1);
  assert.ok(applied.runId);
  const sidecar = path.join(movieDir, "Example (2020).en.srt");
  assert.ok(fs.existsSync(sidecar));
  assert.match(fs.readFileSync(sidecar, "utf8"), /Hello/);

  const eventsBefore = (
    core.db().prepare("SELECT count(*) AS n FROM events WHERE type = 'subtitle.refused'").get() as { n: number }
  ).n;
  const second = await core.fetchSubtitles(
    { actor: "test", dryRun: false, catalogKeys: [catalogKey], mediaPaths: [mediaPath] },
    service,
  );
  assert.equal(second.skipped, 1);
  assert.equal(second.written, 0);
  assert.equal(second.refused, 0, "an existing sidecar is skipped, not refused");
  assert.equal(second.items.length, 0);
  assert.equal(core.selectSubtitleWritesForRun(second.runId ?? "").length, 0);
  const eventsAfter = (
    core.db().prepare("SELECT count(*) AS n FROM events WHERE type = 'subtitle.refused'").get() as { n: number }
  ).n;
  assert.equal(eventsAfter, eventsBefore, "skipping an existing sidecar emits no refusal event");

  const undone = await core.undoSubtitleRun(applied.runId ?? "", { dryRun: false, actor: "test" });
  assert.equal(undone.undone, 1);
  assert.equal(fs.existsSync(sidecar), false);

  const rewritten = await core.fetchSubtitles(
    { actor: "test", dryRun: false, catalogKeys: [catalogKey], mediaPaths: [mediaPath] },
    service,
  );
  assert.equal(rewritten.written, 1);
  assert.ok(fs.existsSync(sidecar));
  fs.rmSync(sidecar);
  fs.symlinkSync(mediaPath, sidecar);
  const refusedUndo = await core.undoSubtitleRun(rewritten.runId ?? "", { dryRun: false, actor: "test" });
  assert.equal(refusedUndo.undone, 0);
  assert.equal(refusedUndo.refused, 1);
  assert.ok(fs.lstatSync(sidecar).isSymbolicLink(), "a link is never read or removed as a sidecar");
  fs.unlinkSync(sidecar);
});
