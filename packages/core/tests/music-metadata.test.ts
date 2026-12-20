import { test } from "node:test";
import assert from "node:assert/strict";

import {
  buildAlbumJson,
  buildAlbumNfo,
  buildCanonicalMusicTags,
  matchReleaseTracks,
  parseMusicBrainzRelease,
  rankMusicReleaseCandidates,
  scoreReleaseMetadata,
  type MusicFileTagFacts,
} from "../src/index.js";

const RELEASE_ID = "11111111-1111-1111-1111-111111111111";
const GROUP_ID = "22222222-2222-2222-2222-222222222222";
const TRACK_1 = "33333333-3333-3333-3333-333333333331";
const TRACK_2 = "33333333-3333-3333-3333-333333333332";
const REC_1 = "44444444-4444-4444-4444-444444444441";
const REC_2 = "44444444-4444-4444-4444-444444444442";

const rawRelease = {
  id: RELEASE_ID,
  title: "Blue Album",
  date: "2001-05-15",
  country: "GB",
  status: "Official",
  barcode: "1234567890123",
  "artist-credit": [
    { name: "The Band", joinphrase: "", artist: { id: "artist-1", name: "The Band" } },
  ],
  "release-group": {
    id: GROUP_ID,
    title: "Blue Album",
    "primary-type": "Album",
    "secondary-types": [],
    "first-release-date": "2001-05-15",
  },
  "label-info": [{ label: { name: "Blue Label" }, "catalog-number": "BLUE-001" }],
  genres: [{ name: "Rock" }, { name: "Indie Rock" }],
  media: [
    {
      position: 1,
      format: "CD",
      tracks: [
        {
          id: TRACK_1,
          number: "1",
          title: "First Song",
          length: 180000,
          recording: {
            id: REC_1,
            title: "First Song",
            length: 180000,
            isrcs: ["GBAAA0100001"],
            "artist-credit": [
              { name: "The Band", joinphrase: "", artist: { id: "artist-1", name: "The Band" } },
            ],
          },
        },
        {
          id: TRACK_2,
          number: "2",
          title: "Second Song",
          length: 240000,
          recording: { id: REC_2, title: "Second Song", length: 240000 },
        },
      ],
    },
  ],
};

test("a MusicBrainz release payload parses into canonical facts", () => {
  const meta = parseMusicBrainzRelease(rawRelease);
  assert.ok(meta !== null);
  assert.equal(meta.releaseId, RELEASE_ID);
  assert.equal(meta.artist, "The Band");
  assert.equal(meta.albumArtist, "The Band");
  assert.equal(meta.albumArtistId, "artist-1");
  assert.equal(meta.label, "Blue Label");
  assert.equal(meta.catalogNumber, "BLUE-001");
  assert.equal(meta.barcode, "1234567890123");
  assert.equal(meta.country, "GB");
  assert.equal(meta.status, "Official");
  assert.equal(meta.releaseGroupId, GROUP_ID);
  assert.equal(meta.releaseType, "Album");
  assert.deepEqual(meta.genres, ["Rock", "Indie Rock"]);
  assert.equal(meta.releaseGroupPrimaryType, "Album");
  assert.equal(meta.trackCount, 2);
  assert.equal(meta.discCount, 1);
  assert.equal(meta.tracks[0]?.isrcs[0], "GBAAA0100001");
  assert.equal(meta.tracks[0]?.recordingId, REC_1);
  assert.equal(parseMusicBrainzRelease({ id: "nope", title: "x" }), null);
});

test("canonical tags honour the basic, ids and release-details toggles", () => {
  const meta = parseMusicBrainzRelease(rawRelease);
  assert.ok(meta !== null);
  const track = meta.tracks[0];
  assert.ok(track !== undefined);
  const all = buildCanonicalMusicTags(meta, track, { basic: true, ids: true, release_details: true });
  assert.equal(all.TITLE, "First Song");
  assert.equal(all.ARTIST, "The Band");
  assert.equal(all.ALBUMARTIST, "The Band");
  assert.equal(all.ALBUM, "Blue Album");
  assert.equal(all.TRACKNUMBER, "1");
  assert.equal(all.TRACKTOTAL, "2");
  assert.equal(all.DISCNUMBER, "1");
  assert.equal(all.DISCTOTAL, "1");
  assert.equal(all.DATE, "2001-05-15");
  assert.equal(all.GENRE, "Rock");
  assert.equal(all.MUSICBRAINZ_ALBUMID, RELEASE_ID);
  assert.equal(all.MUSICBRAINZ_RELEASEGROUPID, GROUP_ID);
  assert.equal(all.MUSICBRAINZ_TRACKID, TRACK_1);
  assert.equal(all.MUSICBRAINZ_RECORDINGID, REC_1);
  assert.equal(all.LABEL, "Blue Label");
  assert.equal(all.CATALOGNUMBER, "BLUE-001");
  assert.equal(all.ISRC, "GBAAA0100001");
  assert.equal(all.MUSICBRAINZ_ALBUMTYPE, "Album");

  const basic = buildCanonicalMusicTags(meta, track, { basic: true, ids: false, release_details: false });
  assert.equal(basic.TITLE, "First Song");
  assert.equal(basic.MUSICBRAINZ_ALBUMID, undefined);
  assert.equal(basic.LABEL, undefined);
});

test("album.nfo and album.json carry the release and track list", () => {
  const meta = parseMusicBrainzRelease(rawRelease);
  assert.ok(meta !== null);
  const nfo = buildAlbumNfo(meta);
  assert.match(nfo, /<album>/);
  assert.match(nfo, /<title>Blue Album<\/title>/);
  assert.match(nfo, /<musicbrainzalbumid>11111111-1111-1111-1111-111111111111<\/musicbrainzalbumid>/);
  assert.match(nfo, /<title>Second Song<\/title>/);
  assert.match(nfo, /<duration>240<\/duration>/);
  const json = JSON.parse(buildAlbumJson(meta)) as Record<string, unknown>;
  assert.equal(json.releaseId, RELEASE_ID);
  assert.equal((json.tracks as unknown[]).length, 2);
});

test("track matching trusts numbers, then unique titles, then unique durations", () => {
  const meta = parseMusicBrainzRelease(rawRelease);
  assert.ok(meta !== null);
  const numbered: MusicFileTagFacts[] = [
    { path: "/m/01.flac", title: "First Song", track: 1, disc: 1, durationMs: null, album: null, artist: null, albumArtist: null, date: null, releaseId: null },
    { path: "/m/02.flac", title: "Second Song", track: 2, disc: 1, durationMs: null, album: null, artist: null, albumArtist: null, date: null, releaseId: null },
  ];
  assert.equal(matchReleaseTracks(meta, numbered).matched[0]?.title, "First Song");
  const byTitle: MusicFileTagFacts[] = [
    { path: "/m/a.flac", title: "Second Song", track: null, disc: null, durationMs: null, album: null, artist: null, albumArtist: null, date: null, releaseId: null },
    { path: "/m/b.flac", title: "First Song", track: null, disc: null, durationMs: null, album: null, artist: null, albumArtist: null, date: null, releaseId: null },
  ];
  assert.equal(matchReleaseTracks(meta, byTitle).matched[0]?.title, "Second Song");
  const swappedNumbers: MusicFileTagFacts[] = [
    { path: "/m/s1.flac", title: "Second Song", track: 1, disc: 1, durationMs: null, album: "Blue Album", artist: "The Band", albumArtist: "The Band", date: null, releaseId: null },
    { path: "/m/s2.flac", title: "First Song", track: 2, disc: 1, durationMs: null, album: "Blue Album", artist: "The Band", albumArtist: "The Band", date: null, releaseId: null },
  ];
  const swapped = matchReleaseTracks(meta, swappedNumbers);
  assert.equal(swapped.matched[0]?.title, "Second Song");
  assert.equal(swapped.matched[1]?.title, "First Song");
  const byDuration: MusicFileTagFacts[] = [
    { path: "/m/c.flac", title: null, track: null, disc: null, durationMs: 181000, album: null, artist: null, albumArtist: null, date: null, releaseId: null },
    { path: "/m/d.flac", title: null, track: null, disc: null, durationMs: 239000, album: null, artist: null, albumArtist: null, date: null, releaseId: null },
  ];
  assert.equal(matchReleaseTracks(meta, byDuration).matched[0]?.title, "First Song");
  const conflictingTitle: MusicFileTagFacts[] = [
    { path: "/m/wrong.flac", title: "Completely Different", track: 1, disc: 1, durationMs: null, album: null, artist: null, albumArtist: null, date: null, releaseId: null },
  ];
  const wrong = matchReleaseTracks(meta, conflictingTitle);
  assert.equal(wrong.matched[0], null);
  assert.equal(wrong.ambiguous, true);
  const unmatched: MusicFileTagFacts[] = [
    { path: "/m/x.flac", title: "Other", track: 9, disc: 1, durationMs: null, album: null, artist: null, albumArtist: null, date: null, releaseId: null },
  ];
  const result = matchReleaseTracks(meta, unmatched);
  assert.equal(result.ambiguous, true);
  assert.deepEqual(result.unmatchedFiles, [0]);
});

test("vinyl track display numbers use the medium position for canonical track numbers", () => {
  const vinyl = {
    ...rawRelease,
    media: [
      {
        position: 1,
        format: "12\" Vinyl",
        tracks: [
          { position: 1, id: "v1", number: "A1", title: "Side A One", recording: { id: "vr1" } },
          { position: 2, id: "v2", number: "A2", title: "Side A Two", recording: { id: "vr2" } },
          { position: 3, id: "v3", number: "B1", title: "Side B One", recording: { id: "vr3" } },
          { position: 4, id: "v4", number: "B2", title: "Side B Two", recording: { id: "vr4" } },
        ],
      },
    ],
  };
  const meta = parseMusicBrainzRelease(vinyl);
  assert.ok(meta !== null);
  assert.deepEqual(meta.tracks.map((track) => track.track), [1, 2, 3, 4]);
  assert.deepEqual(meta.tracks.map((track) => track.title), [
    "Side A One",
    "Side A Two",
    "Side B One",
    "Side B Two",
  ]);
});

test("release candidates rank and score by artist, title, year and track count", () => {
  const meta = parseMusicBrainzRelease(rawRelease);
  assert.ok(meta !== null);
  const candidates = rankMusicReleaseCandidates(
    [
      {
        provider: "musicbrainz",
        providerId: RELEASE_ID,
        kind: "release",
        name: "Blue Album",
        sortName: null,
        disambiguation: null,
        score: 100,
        confidence: 1,
        artist: "The Band",
        date: { value: "2001", precision: "year" },
        primaryType: "Album",
        secondaryTypes: [],
        matchedAlias: null,
        country: null,
        area: null,
        beginArea: null,
        lifeSpan: null,
        gender: null,
        tags: [],
      },
      {
        provider: "musicbrainz",
        providerId: GROUP_ID,
        kind: "release",
        name: "Completely Different",
        sortName: null,
        disambiguation: null,
        score: 40,
        confidence: 0.4,
        artist: "Other",
        date: null,
        primaryType: null,
        secondaryTypes: [],
        matchedAlias: null,
        country: null,
        area: null,
        beginArea: null,
        lifeSpan: null,
        gender: null,
        tags: [],
      },
    ],
    { artist: "The Band", album: "Blue Album", year: 2001, trackCount: 2 },
  );
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0]?.candidate.providerId, RELEASE_ID);
  assert.ok(scoreReleaseMetadata(meta, { artist: "The Band", album: "Blue Album", year: 2001, trackCount: 2 }) > 10);
});
