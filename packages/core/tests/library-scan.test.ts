/**
 * The scan engine: the ladder, the bounds and the read-only promise.
 *
 * The fixture tree is the plan's: a Picard-tagged FLAC album, an untagged album
 * whose durations match a MusicBrainz release a fake supplies, a folder-shape
 * album that cannot be more than possible, a multi-disc release, a movie with an
 * NFO carrying a TMDB id, a name-only movie, TV (always unmatched in this
 * release), a unicode path and a symlink that leaves the root.
 *
 * The assertions are the plan's proofs: a scan writes no library row, leaves
 * every byte untouched, is repeatable, and never follows a link outside the
 * root.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { flac, mp3, signature, write } from "./support-media.js";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-library-scan-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type Core = typeof import("../src/index.js");

let core: Core;

before(async () => {
  core = await import("../src/index.js");
  core.migrate();
});

after(() => {
  core?.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

interface Fixture {
  readonly root: string;
  readonly musicRoot: string;
  readonly movieRoot: string;
  readonly tvRoot: string;
}

function fixture(label: string): Fixture {
  const root = path.join(stateDir, label);
  const musicRoot = path.join(root, "music");
  const movieRoot = path.join(root, "movies");
  const tvRoot = path.join(root, "tv");

  write(
    path.join(musicRoot, "Picard Artist", "Picard Album", "01 - One.flac"),
    flac({
      MUSICBRAINZ_ALBUMID: "11111111-1111-1111-1111-111111111111",
      MUSICBRAINZ_ARTISTID: "22222222-2222-2222-2222-222222222222",
      MUSICBRAINZ_TRACKID: "33333333-3333-3333-3333-333333333333",
      ALBUM: "Picard Album",
      ALBUMARTIST: "Picard Artist",
      TITLE: "One",
      TRACKNUMBER: "1",
      DATE: "2024-01-01",
    }),
  );

  write(
    path.join(musicRoot, "Untagged Artist", "Untagged Album", "01 - Two.mp3"),
    mp3(1000),
  );
  write(
    path.join(musicRoot, "Untagged Artist", "Untagged Album", "02 - Three.mp3"),
    mp3(1000),
  );

  write(
    path.join(musicRoot, "Shape Artist", "Shape Album", "01 - Four.flac"),
    flac({ ALBUM: "Shape Album", ALBUMARTIST: "Shape Artist", TITLE: "Four", TRACKNUMBER: "1" }),
  );
  write(
    path.join(musicRoot, "Shape Artist", "Geërfde Album", "01 - Vyf.flac"),
    flac({ ALBUM: "Geërfde Album", ALBUMARTIST: "Shape Artist", TITLE: "Vyf", TRACKNUMBER: "1" }),
  );

  write(
    path.join(musicRoot, "Tagged Artist", "Multi Disc", "Disc 1", "01 - A.flac"),
    flac({
      MUSICBRAINZ_ALBUMID: "44444444-4444-4444-4444-444444444444",
      ALBUM: "Multi Disc",
      ALBUMARTIST: "Tagged Artist",
      TITLE: "A",
      TRACKNUMBER: "1",
      DISCNUMBER: "1/2",
      DISCTOTAL: "2",
    }),
  );
  write(
    path.join(musicRoot, "Tagged Artist", "Multi Disc", "Disc 2", "01 - B.flac"),
    flac({
      MUSICBRAINZ_ALBUMID: "44444444-4444-4444-4444-444444444444",
      ALBUM: "Multi Disc",
      ALBUMARTIST: "Tagged Artist",
      TITLE: "B",
      TRACKNUMBER: "1",
      DISCNUMBER: "2/2",
      DISCTOTAL: "2",
    }),
  );

  write(
    path.join(movieRoot, "Nfo Movie (2026)", "Nfo Movie (2026) 1080p BluRay x264-GRP.mkv"),
    "video",
  );
  write(
    path.join(movieRoot, "Nfo Movie (2026)", "movie.nfo"),
    `<?xml version="1.0"?><movie><title>Nfo Movie</title><year>2026</year><tmdbid>603</tmdbid></movie>`,
  );
  write(
    path.join(movieRoot, "Name Movie (2025)", "Name Movie (2025) 720p WEB-DL.mkv"),
    "video",
  );

  write(path.join(tvRoot, "Show", "Season 01", "Show - S01E01.mkv"), "video");
  write(
    path.join(tvRoot, "Nfo Show (2019)", "tvshow.nfo"),
    `<?xml version="1.0"?><tvshow><title>Nfo Show</title><year>2019</year><uniqueid type="tmdb">1399</uniqueid></tvshow>`,
  );
  write(
    path.join(tvRoot, "Nfo Show (2019)", "Season 02", "Nfo Show - S02E03 - The Third.mkv"),
    "video",
  );

  const outside = path.join(root, "outside.mkv");
  write(outside, "outside");
  fs.mkdirSync(path.join(musicRoot, "Escape"), { recursive: true });
  fs.symlinkSync(outside, path.join(musicRoot, "Escape", "outside.mkv"));

  return { root, musicRoot, movieRoot, tvRoot };
}

const LOOKUP = {
  async search(query: { artist: string | null; album: string }) {
    if (query.album === "Untagged Album") {
      return [{ id: "untagged-release", title: "Untagged Album", artist: "Untagged Artist", confidence: 0.9 }];
    }
    return [];
  },
  async tracks(releaseId: string) {
    if (releaseId !== "untagged-release") return null;
    // 1000 frames × 1152 samples / 44 100 Hz = 26 122 ms, twice.
    return {
      id: releaseId,
      title: "Untagged Album",
      durationsMs: [26_122, 26_122],
      trackCount: 2,
    };
  },
};

test("a scan previews confirmed, possible and unmatched files without adopting any", async () => {
  const tree = fixture("preview");
  const before = signature(tree.root);
  const libraryRowsBefore = core.libraryStats().total;

  const scan = await core.runLibraryScan(
    {
      roots: [
        { path: tree.musicRoot, mediaType: "music" },
        { path: tree.movieRoot, mediaType: "movie" },
        { path: tree.tvRoot, mediaType: "tv" },
      ],
    },
    { lookup: LOOKUP },
  );

  assert.equal(scan.state, "done");
  assert.equal(core.libraryStats().total, libraryRowsBefore, "a scan writes no library row");
  assert.equal(signature(tree.root), before, "a scan leaves every byte untouched");

  const page = core.getLibraryScanPage(scan.id, { limit: 100 });
  assert.ok(page !== null);
  const items = page?.items ?? [];
  const byPath = new Map(items.map((item) => [item.path, item]));

  const picard = byPath.get(path.join(tree.musicRoot, "Picard Artist", "Picard Album", "01 - One.flac"));
  assert.equal(picard?.confidence, "confirmed");
  assert.equal(picard?.rung, 1);
  assert.equal(picard?.subject?.id, "11111111-1111-1111-1111-111111111111");
  assert.equal(picard?.subject?.kind, "release");
  assert.equal(picard?.action, "adopt");
  assert.equal(picard?.facts.quality?.label, "Lossless 16-bit");

  const untagged = byPath.get(path.join(tree.musicRoot, "Untagged Artist", "Untagged Album", "01 - Two.mp3"));
  assert.equal(untagged?.confidence, "confirmed");
  assert.equal(untagged?.rung, 4);
  assert.equal(untagged?.subject?.id, "untagged-release");

  const shape = byPath.get(path.join(tree.musicRoot, "Shape Artist", "Shape Album", "01 - Four.flac"));
  assert.equal(shape?.confidence, "possible");
  assert.equal(shape?.rung, 3);
  assert.equal(shape?.action, "adopt");

  const unicode = byPath.get(path.join(tree.musicRoot, "Shape Artist", "Geërfde Album", "01 - Vyf.flac"));
  assert.ok(unicode !== undefined, "a unicode path is one item, not a warning");

  const multiDisc = byPath.get(path.join(tree.musicRoot, "Tagged Artist", "Multi Disc", "Disc 1", "01 - A.flac"));
  assert.equal(multiDisc?.confidence, "confirmed");
  assert.equal(multiDisc?.facts.template.multiDisc, true);
  assert.equal(multiDisc?.facts.template.disc, 1);

  const nfo = byPath.get(path.join(tree.movieRoot, "Nfo Movie (2026)", "Nfo Movie (2026) 1080p BluRay x264-GRP.mkv"));
  assert.equal(nfo?.confidence, "confirmed");
  assert.equal(nfo?.rung, 1);
  assert.equal(nfo?.subject?.id, "tmdb:603");
  assert.equal(nfo?.subject?.name, "Nfo Movie (2026)");
  assert.equal(nfo?.facts.quality?.label, "Blu-ray 1080p");

  const named = byPath.get(path.join(tree.movieRoot, "Name Movie (2025)", "Name Movie (2025) 720p WEB-DL.mkv"));
  assert.equal(named?.confidence, "confirmed");
  assert.equal(named?.rung, 2);
  assert.equal(named?.subject?.id, "name-movie-2025");

  // A show with no NFO is a folder shape: importable, but only possible.
  const tv = byPath.get(path.join(tree.tvRoot, "Show", "Season 01", "Show - S01E01.mkv"));
  assert.equal(tv?.confidence, "possible");
  assert.equal(tv?.rung, 3);
  assert.equal(tv?.subject?.kind, "episode");
  assert.equal(tv?.subject?.id, "folder:show:s1e1");
  assert.equal(tv?.subject?.name, "Show");
  assert.equal(tv?.action, "adopt");
  assert.equal(tv?.reason, "folder-shape");
  assert.deepEqual(tv?.facts.template, {
    series: "Show",
    season: 1,
    episode: 1,
    ext: "mkv",
  });

  // The NFO's provider id is an identity, and the episode's own name carries
  // the encode a quality ladder reads.
  const bound = byPath.get(
    path.join(tree.tvRoot, "Nfo Show (2019)", "Season 02", "Nfo Show - S02E03 - The Third.mkv"),
  );
  assert.equal(bound?.confidence, "confirmed");
  assert.equal(bound?.rung, 1);
  assert.equal(bound?.subject?.id, "tmdb:1399:s2e3");
  assert.equal(bound?.subject?.name, "Nfo Show");
  assert.equal(bound?.facts.quality, null, "a name with no source or resolution is unrated");

  assert.equal(
    items.some((item) => item.path === path.join(tree.root, "outside.mkv")),
    false,
    "a symlink that leaves the root is not followed",
  );
  assert.ok(scan.warnings.some((warning) => warning.startsWith("walk-refused: symlink-outside-root")));

  assert.equal(scan.counts.byConfidence.confirmed, 8);
  assert.equal(scan.counts.byConfidence.possible, 3);
  assert.equal(scan.counts.byConfidence.unmatched, 0);
});

/** The effective settings, with the batch size under test in place of the default. */
function withBatchSize(size: number): ReturnType<typeof core.effectiveSettings> {
  const settings = core.effectiveSettings();
  return { ...settings, library: { ...settings.library, scan_batch_size: size } };
}

test("a scan records each batch as it goes, so a long walk shows movement", async () => {
  const tree = fixture("batched");
  const seen: number[] = [];
  const scan = await core.runLibraryScan(
    {
      roots: [
        { path: tree.musicRoot, mediaType: "music" },
        { path: tree.movieRoot, mediaType: "movie" },
        { path: tree.tvRoot, mediaType: "tv" },
      ],
    },
    {
      lookup: LOOKUP,
      settings: withBatchSize(2),
      onProgress: (progress) => seen.push(progress.counts.total),
    },
  );

  assert.equal(scan.state, "done");
  assert.ok(seen.length > 1, "a batch is reported before the scan is finished");
  assert.deepEqual(seen, [...seen].sort((left, right) => left - right), "counts only grow");
  assert.equal(seen.at(-1), scan.counts.total, "the last tick is the whole preview");
});

test("a batch never splits an album, because an album is what rung 4 compares", async () => {
  // A fixed-count cut put half an album in one batch and half in the next, and
  // `compareDurations` requires the whole album's track count — so the album
  // became two half-albums, both unmatched. A batch of one file makes that
  // failure certain if the cut is by count alone.
  const tree = fixture("album-whole");
  const scan = await core.runLibraryScan(
    { roots: [{ path: tree.musicRoot, mediaType: "music" }] },
    { lookup: LOOKUP, settings: withBatchSize(1) },
  );

  assert.equal(scan.state, "done");
  const page = core.getLibraryScanPage(scan.id, { limit: 100 });
  const items = page?.items ?? [];
  const untagged = items.filter((item) => item.path.includes("Untagged Album"));
  assert.equal(untagged.length, 2);
  for (const item of untagged) {
    assert.equal(item.rung, 4, "both halves of the album reached the duration rung");
    assert.equal(item.confidence, "confirmed");
    assert.equal(item.subject?.id, "untagged-release", "and the same release");
    assert.equal(item.facts.audio?.trackCount, 2, "the album's real track count, not a batch's");
  }
});

test("an album bigger than the batch size is one batch, not a truncated one", async () => {
  const tree = fixture("album-large");
  // Eight tracks in one folder, batches of two: the album must still be read as
  // one unit, because no batch boundary falls inside an album.
  for (let index = 1; index <= 8; index += 1) {
    write(
      path.join(tree.musicRoot, "Big Artist", "Big Album", `${String(index).padStart(2, "0")} - Track.mp3`),
      mp3(1000),
    );
  }
  const scan = await core.runLibraryScan(
    { roots: [{ path: tree.musicRoot, mediaType: "music" }] },
    { settings: withBatchSize(2) },
  );
  const page = core.getLibraryScanPage(scan.id, { limit: 200 });
  const big = (page?.items ?? []).filter((item) => item.path.includes("Big Album"));
  assert.equal(big.length, 8);
  assert.ok(
    big.every((item) => item.facts.audio?.trackCount === 8),
    "every track of the album saw the whole album",
  );
});

test("a scan cancelled mid-walk keeps the batches it already recorded", async () => {
  const tree = fixture("cancel-midway");
  const started = await core.startLibraryScan(
    { roots: [{ path: tree.musicRoot, mediaType: "music" }] },
    {
      lookup: LOOKUP,
      settings: withBatchSize(2),
      // The route cancels by id, so this is the same path a person's click
      // takes. The first recorded batch is the last thing that happens before
      // the abort lands, so what the preview keeps is a batch, not a fragment.
      onProgress: (progress) => {
        core.cancelLibraryScan(progress.id);
      },
    },
  );
  const deadline = Date.now() + 15_000;
  let scan = core.getLibraryScan(started.id);
  while (scan !== null && scan.state === "running" && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    scan = core.getLibraryScan(started.id);
  }

  assert.equal(scan?.state, "cancelled");
  const page = core.getLibraryScanPage(started.id, { limit: 100 });
  assert.ok((page?.items.length ?? 0) > 0, "the batch written before the cancel is still there");
  assert.ok(
    (page?.items.length ?? 0) < scan.counts.total + 1,
    "and the scan did not record more after the cancel",
  );
  assert.equal(core.libraryStats().total, 0, "a cancelled scan adopts nothing");
});

test("two starts at the same moment cannot both walk the library", async () => {
  // `prepare` is asynchronous, so a guard that only checks `active.size` before
  // it lets both requests through: two walks of the same share, and the second
  // one's interrupted-scan repair marks the first one's live row `failed`.
  const tree = fixture("double-start");
  const first = core.startLibraryScan(
    { roots: [{ path: tree.musicRoot, mediaType: "music" }] },
    { lookup: LOOKUP },
  );
  const second = core.startLibraryScan(
    { roots: [{ path: tree.musicRoot, mediaType: "music" }] },
    { lookup: LOOKUP },
  );

  const settled = await Promise.allSettled([first, second]);
  const rejected = settled.filter((entry) => entry.status === "rejected");
  assert.equal(rejected.length, 1, "exactly one start is refused");
  const reason = rejected[0] as PromiseRejectedResult;
  assert.match(String(reason.reason), /already running/);

  const accepted = settled.find((entry) => entry.status === "fulfilled") as PromiseFulfilledResult<{
    id: string;
  }>;
  const deadline = Date.now() + 15_000;
  let scan = core.getLibraryScan(accepted.value.id);
  while (scan !== null && scan.state === "running" && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    scan = core.getLibraryScan(accepted.value.id);
  }
  assert.equal(scan?.state, "done", "and the one that ran was never marked interrupted");
});

test("a scan left running by a stopped process is closed at start, not left claiming to run", async () => {
  const tree = fixture("recover");
  // A row written by a process that then went away: `running`, and nothing in
  // this process owns it.
  core.insertScan({
    id: "orphan-scan",
    startedAt: "2026-12-11T10:00:00.000Z",
    roots: [{ path: tree.musicRoot, mediaType: "music", realPath: tree.musicRoot, error: null }],
    mediaTypes: ["music"],
    fingerprint: false,
  });

  const closed = core.recoverInterruptedScans();
  assert.ok(closed >= 1, "the orphan is repaired");
  const scan = core.getLibraryScan("orphan-scan");
  assert.equal(scan?.state, "failed");
  assert.match(scan?.reason ?? "", /^interrupted: /);
  assert.equal(core.recoverInterruptedScans(), 0, "and a second pass has nothing to do");
});

test("the scan reads at the concurrency the operator configured, not the shipped default", async () => {
  // `library.read_concurrency` is published on the settings page. It used to be
  // read by nobody — `identifyFiles` fell back to the compiled default, so an
  // operator lowering it to spare a small NAS saw no change at all.
  const tree = fixture("concurrency-honoured");
  // Identification opens each file to read its tags, so `open` is the call that
  // measures how many files are being read at once.
  const original = fs.promises.open;
  let inFlight = 0;
  let peak = 0;
  const patched = async (...call: Parameters<typeof original>): Promise<unknown> => {
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 5));
    try {
      return await original(...call);
    } finally {
      inFlight -= 1;
    }
  };
  (fs.promises as unknown as { open: typeof patched }).open = patched;
  try {
    const settings = core.effectiveSettings();
    await core.runLibraryScan(
      { roots: [{ path: tree.musicRoot, mediaType: "music" }] },
      {
        lookup: LOOKUP,
        settings: { ...settings, library: { ...settings.library, read_concurrency: 2 } },
      },
    );
  } finally {
    (fs.promises as unknown as { open: typeof original }).open = original;
  }

  assert.ok(peak > 0, "the fixture read files through the patched call");
  assert.ok(peak <= 2, `never more than the configured two at once (peak ${peak})`);
});

test("a scan asks the foreground gate before each file it reads", async () => {
  const tree = fixture("yields");
  let asked = 0;
  const scan = await core.runLibraryScan(
    { roots: [{ path: tree.musicRoot, mediaType: "music" }] },
    {
      lookup: LOOKUP,
      pause: async () => {
        asked += 1;
      },
    },
  );

  assert.equal(scan.state, "done");
  assert.ok(asked > 0, "the scan is interruptible per file, not per album");
  assert.ok(asked <= scan.counts.total, "and it asks no more often than it reads");
});

test("a release lookup that fails leaves the lower rungs answering instead of failing the scan", async () => {
  const tree = fixture("lookup-fails");
  const scan = await core.runLibraryScan(
    { roots: [{ path: tree.musicRoot, mediaType: "music" }] },
    {
      lookup: {
        async search() {
          throw new Error("MusicBrainz rate-limited release");
        },
        async tracks() {
          throw new Error("MusicBrainz rate-limited release");
        },
      },
    },
  );

  assert.equal(scan.state, "done", "one unavailable provider is not a failed scan");
  const page = core.getLibraryScanPage(scan.id, { limit: 100 });
  const items = page?.items ?? [];
  assert.ok(items.length > 0, "the walk still produced a preview");
  const shape = items.find((item) => item.path.endsWith("01 - Four.flac"));
  assert.equal(shape?.rung, 3, "the folder-shape rung answers where the lookup could not");
  const tagged = items.find((item) => item.path.endsWith("01 - One.flac"));
  assert.equal(tagged?.rung, 1, "a tagged file never needed the provider at all");
});

test("a rescan is repeatable and keeps the same file identity", async () => {
  const tree = fixture("repeat");
  const request = { roots: [{ path: tree.movieRoot, mediaType: "movie" as const }] };
  const first = await core.runLibraryScan(request);
  const second = await core.runLibraryScan(request);
  const firstPage = core.getLibraryScanPage(first.id, { limit: 100 });
  const secondPage = core.getLibraryScanPage(second.id, { limit: 100 });

  const project = (items: readonly { path: string; confidence: string; subject: { id: string } | null; identity: { dev: number; ino: number; mtimeMs: number; sizeBytes: number } }[]) =>
    items.map((item) => [item.path, item.confidence, item.subject?.id ?? null, item.identity.dev, item.identity.ino, item.identity.sizeBytes, item.identity.mtimeMs]);
  assert.deepEqual(project(secondPage?.items ?? []), project(firstPage?.items ?? []));
});

test("the fingerprint rung is named unavailable when nothing can supply it", async () => {
  const tree = fixture("fingerprint-unavailable");
  const scan = await core.runLibraryScan(
    { roots: [{ path: tree.musicRoot, mediaType: "music" }], fingerprint: true },
    { lookup: LOOKUP },
  );
  assert.equal(scan.fingerprint, false);
  assert.ok(scan.warnings.some((warning) => warning.startsWith("fingerprint-unavailable")));
});

test("the fingerprint rung confirms an untagged album when it is available", async () => {
  const tree = fixture("fingerprint-available");
  const scan = await core.runLibraryScan(
    { roots: [{ path: tree.musicRoot, mediaType: "music" }], fingerprint: true },
    {
      fingerprint: {
        available: async () => ({ ok: true }),
        identify: async () => ({
          confidence: "confirmed",
          rung: 5,
          subject: { kind: "release", id: "fingerprint-release", name: "Fingerprint Album" },
          reason: "acoustid-match",
        }),
      },
    },
  );
  assert.equal(scan.fingerprint, true);
  const page = core.getLibraryScanPage(scan.id, { limit: 100 });
  const items = page?.items ?? [];
  const fingerprintMatches = items.filter((item) => item.rung === 5);
  assert.ok(fingerprintMatches.length >= 4, "untagged and folder-shape albums all reach rung 5");
  assert.ok(fingerprintMatches.every((item) => item.subject?.id === "fingerprint-release"));
});

test("a cancelled scan says so and writes no library row", async () => {
  const tree = fixture("cancel");
  const controller = new AbortController();
  controller.abort();
  const scan = await core.runLibraryScan(
    { roots: [{ path: tree.musicRoot, mediaType: "music" }] },
    { signal: controller.signal },
  );
  assert.equal(scan.state, "cancelled");
  assert.equal(core.libraryStats().total, 0);
});

test("an unreadable file is a refusal, not a failed scan", async () => {
  const tree = fixture("unreadable-file");
  const bad = path.join(tree.musicRoot, "Bad Artist", "Bad Album", "01 - Broken.mp3");
  write(bad, mp3(10));
  const original = fs.promises.lstat;
  const patched = async (target: unknown): Promise<unknown> => {
    if (String(target) === bad) {
      const error = new Error("EIO: i/o error") as NodeJS.ErrnoException;
      error.code = "EIO";
      throw error;
    }
    return (original as (path: never) => Promise<unknown>)(target as never);
  };
  (fs.promises as unknown as { lstat: typeof patched }).lstat = patched;
  try {
    const scan = await core.runLibraryScan({
      roots: [{ path: tree.musicRoot, mediaType: "music" }],
    });
    assert.equal(scan.state, "done");
    assert.ok(
      scan.warnings.some((warning) => warning.startsWith(`walk-refused: unreadable-file: ${bad}`)),
      "the unreadable file is named with its path",
    );
    const page = core.getLibraryScanPage(scan.id, { limit: 100 });
    assert.ok(page !== null);
    assert.equal(page.items.some((item) => item.path === bad), false);
    assert.ok(page.items.some((item) => item.path.endsWith("01 - One.flac")));
  } finally {
    (fs.promises as unknown as { lstat: typeof original }).lstat = original;
  }
});

test("an oversized or linked NFO is no facts, and the refusal is named", async () => {
  const root = path.join(stateDir, "nfo-bounds");
  fs.mkdirSync(root, { recursive: true });
  const movie = path.join(root, "Bounded Movie (2026).mkv");
  fs.writeFileSync(movie, "the sidecar, not the file, is what matters");

  // `.nfo` is an ordinary extension, so this is a legal sidecar of a size no
  // scan should hold in memory; the shared cap answers "no facts".
  const huge = path.join(root, "Bounded Movie (2026).nfo");
  const oversized = `<movie><tmdbid>999</tmdbid></movie>${"x".repeat(core.LOCAL_NFO_MAX_BYTES)}`;
  fs.writeFileSync(huge, oversized);

  const refusals: { path: string; reason: string; bytes?: number; cap?: number }[] = [];
  assert.equal(
    await core.readNfo(movie, (refusal) => refusals.push(refusal)),
    null,
    "an NFO past the shared cap is refused, not read into the heap",
  );
  assert.deepEqual(
    refusals.map((refusal) => refusal.reason),
    ["over-cap"],
    "the cap is reported rather than silently dropped",
  );
  assert.equal(refusals[0]?.path, huge);
  assert.equal(refusals[0]?.bytes, oversized.length);
  assert.equal(refusals[0]?.cap, core.LOCAL_NFO_MAX_BYTES);
  fs.rmSync(huge);

  const elsewhere = path.join(stateDir, "elsewhere.nfo");
  fs.writeFileSync(elsewhere, "<movie><tmdbid>603</tmdbid></movie>");
  const link = path.join(root, "movie.nfo");
  fs.symlinkSync(elsewhere, link);
  const linked: string[] = [];
  assert.equal(
    await core.readNfo(movie, (refusal) => linked.push(refusal.reason)),
    null,
    "a linked sidecar is not followed",
  );
  assert.deepEqual(linked, ["not-a-regular-file"]);
  fs.rmSync(link);

  // The ordinary convention still answers, so the bound did not disable the
  // rung it protects; a clean sidecar reports nothing.
  fs.writeFileSync(huge, "<movie><tmdbid>604</tmdbid></movie>");
  const clean: string[] = [];
  assert.equal(
    (await core.readNfo(movie, (refusal) => clean.push(refusal.reason)))?.tmdbId,
    "604",
  );
  assert.deepEqual(clean, [], "a file that was read is not a refusal");
});

test("an ID3 tag over the metadata cap is refused and named", async () => {
  const root = path.join(stateDir, "id3-cap");
  fs.mkdirSync(root, { recursive: true });

  // A ten-byte header claiming a tag larger than `MAX_METADATA_BYTES`: the
  // reader must refuse it from the header alone, and say why.
  const declared = core.MAX_METADATA_BYTES + 1;
  const syncsafe = [
    (declared >> 21) & 0x7f,
    (declared >> 14) & 0x7f,
    (declared >> 7) & 0x7f,
    declared & 0x7f,
  ];
  const header = Buffer.from([0x49, 0x44, 0x33, 3, 0, 0, ...syncsafe]);
  const huge = path.join(root, "big.mp3");
  fs.writeFileSync(huge, header);

  const refusals: { path: string; reason: string; bytes?: number; cap?: number }[] = [];
  assert.equal(
    await core.readEmbeddedTags(huge, header.length, (refusal) => refusals.push(refusal)),
    null,
  );
  assert.deepEqual(refusals.map((refusal) => refusal.reason), ["id3-tag-too-large"]);
  assert.equal(refusals[0]?.path, huge);
  assert.equal(refusals[0]?.bytes, declared);
  assert.equal(refusals[0]?.cap, core.MAX_METADATA_BYTES);

  // A clean file answers and reports nothing: the callback is for bounds, not
  // for "this file simply has no ID3 tag".
  const clean = path.join(root, "clean.mp3");
  write(clean, mp3(12));
  const reported: string[] = [];
  const tags = await core.readEmbeddedTags(clean, fs.statSync(clean).size, (refusal) =>
    reported.push(refusal.reason),
  );
  assert.notEqual(tags, null, "the untagged file still yields its audio facts");
  assert.deepEqual(reported, []);
});

test("a scan records a capped sidecar instead of losing it silently", async () => {
  const root = path.join(stateDir, "nfo-scan-refusal");
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, "Bounded Movie (2026).mkv"), "not video, only a name");
  const oversized = `<movie/>${"x".repeat(core.LOCAL_NFO_MAX_BYTES)}`;
  fs.writeFileSync(path.join(root, "Bounded Movie (2026).nfo"), oversized);

  const scan = await core.runLibraryScan({
    roots: [{ path: root, mediaType: "movie" }],
  });

  assert.equal(scan.state, "done", "a refused sidecar does not fail the scan");
  const warning = scan.warnings.find((line) => line.startsWith("file-refused:"));
  assert.ok(warning, "the refusal reaches the scan row a person and the UI read");
  assert.match(warning, /^file-refused: 1 nfo:over-cap/);
  assert.match(warning, new RegExp(`first was ${oversized.length} bytes`));
  assert.match(warning, /Bounded Movie \(2026\)\.nfo/, "the bad file is named");
});
