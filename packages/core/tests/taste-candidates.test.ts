import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { MediaFavourite } from "../src/integrations/media-server.js";

const initial = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-candidates-"));
process.env.OVERTURE_STATE_DIR = initial;
const dirs: string[] = [initial];

type Core = {
  db: typeof import("../src/db.js");
  migrations: typeof import("../src/migrations.js");
  taste: typeof import("../src/taste/index.js");
};

let core: Core;

before(async () => {
  core = {
    db: await import("../src/db.js"),
    migrations: await import("../src/migrations.js"),
    taste: await import("../src/taste/index.js"),
  };
});

after(() => {
  core.db.closeDb();
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  core.db.closeDb();
  delete process.env.OVERTURE_DB;
  delete process.env.FREEBOOTARR_DB;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-candidates-"));
  dirs.push(dir);
  process.env.OVERTURE_STATE_DIR = dir;
  core.migrations.migrate();
});

const ARTIST = "b10bbbfc-cf9e-42e0-be17-e2c3e1d2600d";
const TRACK_ARTIST = "11111111-1111-1111-1111-111111111111";
const VA = "89ad4ac3-39f7-470e-963a-56509c546377";
const BLOCKED = "22222222-2222-2222-2222-222222222222";
const DRY = "33333333-3333-3333-3333-333333333333";

function favourite(overrides: Partial<MediaFavourite> = {}): MediaFavourite {
  return {
    id: "item-1",
    kind: "track",
    name: "Song",
    albumName: "Album",
    albumArtistName: "Artist",
    artistName: "Artist",
    providerIds: { musicbrainzalbumartist: ARTIST, musicbrainzartist: TRACK_ARTIST },
    ...overrides,
  };
}

test("a track points at its album artist and a compilation falls back to the track artist", () => {
  const plan = core.taste.planFavouriteCandidates([
    favourite(),
    favourite({ id: "item-2", name: "Another song" }),
    favourite({
      id: "item-3",
      albumArtistName: "Various Artists",
      providerIds: { musicbrainzalbumartist: VA, musicbrainzartist: TRACK_ARTIST },
    }),
    favourite({
      id: "item-4",
      kind: "album",
      name: "Album two",
      albumArtistName: "Artist",
      providerIds: { musicbrainzalbumartist: ARTIST },
    }),
    favourite({
      id: "item-5",
      name: "No ids",
      albumArtistName: "Unknown",
      artistName: "Unknown",
      providerIds: {},
    }),
  ]);

  assert.equal(plan.candidates.length, 2);
  const artist = plan.candidates.find((entry) => entry.subjectId === ARTIST);
  assert.ok(artist);
  assert.equal(artist.mediaType, "music");
  assert.equal(artist.subjectKind, "artist");
  assert.equal(artist.provider, "musicbrainz");
  assert.equal(artist.evidence.length, 3, "two tracks and one album fold into one candidate");
  assert.equal(artist.name, "Artist");

  const trackArtist = plan.candidates.find((entry) => entry.subjectId === TRACK_ARTIST);
  assert.ok(trackArtist, "the compilation uses the track artist, not Various Artists");
  assert.equal(trackArtist.evidence.length, 1);

  assert.equal(plan.unresolved.length, 1);
  assert.equal(plan.unresolved[0]?.reason, "missing-mbid");
  assert.equal(plan.unresolved[0]?.mediaType, "music");
});

test("movies and series become candidates with their provider, and missing ids stay unresolved", () => {
  const plan = core.taste.planFavouriteCandidates([
    {
      id: "movie-1",
      kind: "movie",
      name: "The Quiet Signal",
      providerIds: { tmdb: "81234", imdb: "tt1234567" },
    },
    {
      id: "series-1",
      kind: "series",
      name: "Signal Lost",
      providerIds: { tvdb: "7654321", imdb: "tt7654321" },
    },
    {
      id: "series-2",
      kind: "series",
      name: "No ids",
      providerIds: {},
    },
    {
      id: "movie-2",
      kind: "movie",
      name: "Another film",
      providerIds: { imdb: "tt9999999" },
    },
  ]);

  const movie = plan.candidates.find((entry) => entry.subjectId === "81234");
  assert.ok(movie);
  assert.equal(movie.mediaType, "movie");
  assert.equal(movie.subjectKind, "movie");
  assert.equal(movie.provider, "tmdb");
  assert.equal(movie.name, "The Quiet Signal");

  const series = plan.candidates.find((entry) => entry.subjectId === "7654321");
  assert.ok(series);
  assert.equal(series.mediaType, "tv");
  assert.equal(series.subjectKind, "series");
  assert.equal(series.provider, "tvdb");

  const imdbMovie = plan.candidates.find((entry) => entry.subjectId === "tt9999999");
  assert.ok(imdbMovie);
  assert.equal(imdbMovie.provider, "imdb");

  assert.equal(plan.unresolved.length, 1);
  assert.equal(plan.unresolved[0]?.mediaType, "tv");
  assert.equal(plan.unresolved[0]?.reason, "missing-provider-id");
});

test("sync is idempotent, a rejection survives, and a blocked artist is ignored", () => {
  const first = core.taste.syncFavouriteCandidates({
    source: "jellyfin",
    instanceId: "jf-1",
    userId: "user-1",
    favourites: [favourite({ id: "track-1" }), favourite({ id: "track-2" })],
    actor: "system:test",
  });
  assert.equal(first.pending, 1);
  assert.equal(first.evidence, 2);

  const inbox = core.taste.listTasteCandidateInbox({ status: "pending" });
  assert.equal(inbox.candidates.length, 1);
  const candidate = inbox.candidates[0];
  assert.ok(candidate);
  assert.equal(candidate.subjectId, ARTIST);
  assert.equal(candidate.mbid, ARTIST);
  assert.equal(candidate.mediaType, "music");
  assert.equal(candidate.relation, "new");
  assert.equal(candidate.evidence.length, 2);

  const accepted = core.taste.acceptTasteCandidate(candidate.id, "ui:test");
  assert.ok(accepted);
  assert.equal(accepted.changed, true);
  assert.equal(accepted.candidate.status, "accepted");
  assert.equal(accepted.candidate.relation, "accepted");
  assert.equal(core.taste.findTasteArtist(ARTIST)?.role, "seed");

  // A second read with the same favourite must not create a second candidate
  // and must not undo the person's acceptance.
  const again = core.taste.syncFavouriteCandidates({
    source: "jellyfin",
    instanceId: "jf-1",
    userId: "user-1",
    favourites: [favourite({ id: "track-1" })],
    actor: "system:test",
  });
  assert.equal(again.accepted, 1);
  assert.equal(core.taste.listTasteCandidateInbox({ status: "pending" }).candidates.length, 0);
  assert.equal(core.taste.listTasteCandidateInbox().candidates.length, 1);
  assert.equal(core.taste.listTasteCandidateInbox({ overlap: true }).candidates.length, 1);

  // A rejection is a decision, not a cache entry.
  const rejectedPlan = core.taste.syncFavouriteCandidates({
    source: "jellyfin",
    instanceId: "jf-1",
    userId: "user-2",
    favourites: [favourite({
      id: "track-3",
      albumArtistName: "Other",
      providerIds: { musicbrainzalbumartist: "44444444-4444-4444-4444-444444444444" },
    })],
    actor: "system:test",
  });
  assert.equal(rejectedPlan.pending, 1);
  const rejected = core.taste.listTasteCandidateInbox({ status: "pending" }).candidates[0];
  assert.ok(rejected);
  assert.equal(core.taste.rejectTasteCandidate(rejected.id, "ui:test")?.candidate.status, "rejected");

  const repeated = core.taste.syncFavouriteCandidates({
    source: "jellyfin",
    instanceId: "jf-1",
    userId: "user-2",
    favourites: [favourite({
      id: "track-3",
      albumArtistName: "Other",
      providerIds: { musicbrainzalbumartist: "44444444-4444-4444-4444-444444444444" },
    })],
    actor: "system:test",
  });
  assert.equal(repeated.rejected, 1);
  assert.equal(core.taste.listTasteCandidateInbox({ status: "pending" }).candidates.length, 0);

  // A blocked artist is recorded as ignored, never silently treated as a seed.
  core.taste.saveTasteArtist({ role: "blocked", mbid: BLOCKED }, "ui:test");
  const blocked = core.taste.syncFavouriteCandidates({
    source: "jellyfin",
    instanceId: "jf-1",
    userId: "user-1",
    favourites: [favourite({
      id: "track-4",
      albumArtistName: "Blocked",
      providerIds: { musicbrainzalbumartist: BLOCKED },
    })],
    actor: "system:test",
  });
  assert.equal(blocked.alreadyBlocked, 1);
  const ignored = core.taste.listTasteCandidateInbox({ status: "ignored" }).candidates[0];
  assert.ok(ignored);
  assert.equal(ignored.reason, "already-blocked");
  assert.equal(ignored.relation, "blocked");
  assert.throws(
    () => core.taste.acceptTasteCandidate(ignored.id, "ui:test"),
    (error: unknown) =>
      error instanceof core.taste.TasteCandidateError && error.code === "blocked",
  );
});

test("movie and series likes are accepted as likes and the inbox filters by media and overlap", () => {
  core.taste.syncFavouriteCandidates({
    source: "jellyfin",
    instanceId: "jf-1",
    userId: "user-1",
    favourites: [
      {
        id: "movie-1",
        kind: "movie",
        name: "The Quiet Signal",
        providerIds: { tmdb: "81234" },
      },
      {
        id: "series-1",
        kind: "series",
        name: "Signal Lost",
        providerIds: { tmdb: "99123" },
      },
      favourite({ id: "track-1" }),
    ],
    actor: "system:test",
  });

  const movies = core.taste.listTasteCandidateInbox({ mediaType: "movie" });
  assert.equal(movies.total, 1);
  assert.equal(movies.mediaCounts.movie, 1);
  assert.equal(movies.candidates[0]?.subjectId, "81234");
  assert.equal(movies.candidates[0]?.mbid, null);

  const accepted = core.taste.acceptTasteCandidate(movies.candidates[0]?.id ?? 0, "ui:test");
  assert.ok(accepted);
  assert.equal(accepted.candidate.status, "accepted");
  assert.equal(core.taste.findTasteArtist("81234"), undefined);

  const overlap = core.taste.listTasteCandidateInbox({ overlap: true });
  assert.equal(overlap.total, 1);
  assert.equal(overlap.relations.accepted, 1);
  assert.equal(overlap.candidates[0]?.subjectKind, "movie");

  const tv = core.taste.listTasteCandidateInbox({ mediaType: "tv" });
  assert.equal(tv.total, 1);
  assert.equal(tv.candidates[0]?.provider, "tmdb");
  assert.equal(tv.candidates[0]?.subjectKind, "series");
});

test("a dry run previews the same counts without writing", () => {
  const preview = core.taste.syncFavouriteCandidates({
    source: "jellyfin",
    instanceId: "jf-1",
    userId: "user-1",
    favourites: [
      favourite({
        id: "track-dry",
        providerIds: { musicbrainzalbumartist: DRY },
      }),
    ],
    actor: "system:test",
    dryRun: true,
  });

  assert.equal(preview.dryRun, true);
  assert.equal(preview.pending, 1);
  assert.equal(preview.evidence, 1);
  assert.equal(core.taste.listTasteCandidateInbox().candidates.length, 0);
});
