import { test } from "node:test";
import assert from "node:assert/strict";

import { EVENT_TYPE, FACT_LABEL, explainEvent } from "../lib/events";
import type { EventExplanation } from "../lib/events";
import type { EventRecord, MediaType } from "../lib/types";

function event(
  input: Pick<EventRecord, "type" | "payload"> &
    Partial<{
      actor: string;
      mediaType: MediaType | null;
      subjectKind: string | null;
      subjectId: string | null;
      runId: string | null;
    }>,
): EventRecord {
  return {
    id: 1,
    at: "2026-12-18T12:00:00.000Z",
    actor: "core:library",
    mediaType: null,
    subjectKind: null,
    subjectId: null,
    runId: null,
    ...input,
  };
}

function fact(result: EventExplanation, label: string): string | undefined {
  return result.facts.find((entry) => entry.label === label)?.value;
}

function assertTailored(result: EventExplanation): void {
  assert.doesNotMatch(`${result.title} ${result.explanation}`, /tailored explanation yet/);
}

test("library.organised names the file, destination and journal run", () => {
  const result = explainEvent(
    event({
      type: EVENT_TYPE.libraryOrganised,
      actor: "core:library",
      mediaType: "movie",
      subjectKind: "movie",
      subjectId: "tmdb:603",
      runId: "organise-run-1",
      payload: {
        runId: "organise-run-1",
        itemId: 42,
        from: "/downloads/The.Matrix.1999.1080p.mkv",
        to: "/library/movies/The Matrix (1999)/The Matrix (1999).mkv",
      },
    }),
  );

  assert.equal(result.classId, "library");
  assert.equal(result.classLabel, "Library");
  assert.equal(result.subclass, "Library · file organised");
  assert.equal(
    result.title,
    "Organised “/downloads/The.Matrix.1999.1080p.mkv” to “/library/movies/The Matrix (1999)/The Matrix (1999).mkv”",
  );
  assertTailored(result);
  assert.match(result.explanation, /moved the file to its library path/);
  assert.equal(fact(result, FACT_LABEL.run), "organise-run-1");
  assert.equal(fact(result, FACT_LABEL.itemId), "42");
  assert.equal(fact(result, FACT_LABEL.from), "/downloads/The.Matrix.1999.1080p.mkv");
  assert.equal(fact(result, FACT_LABEL.to), "/library/movies/The Matrix (1999)/The Matrix (1999).mkv");
  assert.equal(fact(result, FACT_LABEL.media), "movie");
  assert.deepEqual(
    result.actions.map((action) => action.href),
    ["/library"],
  );
  assert.equal(result.decision, null);
});

test("library.held explains that the conflicting target was moved aside", () => {
  const result = explainEvent(
    event({
      type: EVENT_TYPE.libraryHeld,
      actor: "core:library",
      mediaType: "movie",
      subjectKind: "movie",
      subjectId: "tmdb:603",
      runId: "organise-run-1",
      payload: {
        runId: "organise-run-1",
        itemId: 42,
        from: "/library/movies/The Matrix (1999)/The Matrix (1999).mkv",
        to: "/library/.held/organise/The Matrix (1999).mkv",
      },
    }),
  );

  assert.equal(result.subclass, "Library · file held aside");
  assert.equal(
    result.title,
    "Held conflicting file “/library/movies/The Matrix (1999)/The Matrix (1999).mkv”",
  );
  assertTailored(result);
  assert.match(result.explanation, /instead of being overwritten/);
  assert.equal(fact(result, FACT_LABEL.run), "organise-run-1");
  assert.equal(
    fact(result, FACT_LABEL.to),
    "/library/.held/organise/The Matrix (1999).mkv",
  );
});

test("library.undone names the reversed move and restored path", () => {
  const result = explainEvent(
    event({
      type: EVENT_TYPE.libraryUndone,
      actor: "core:library",
      runId: "undo-run-1",
      payload: {
        runId: "undo-run-1",
        reversedMoveId: 7,
        from: "/library/movies/The Matrix (1999)/The Matrix (1999).mkv",
        to: "/downloads/The.Matrix.1999.1080p.mkv",
      },
    }),
  );

  assert.equal(result.subclass, "Library · organise undone");
  assert.equal(
    result.title,
    "Restored “/downloads/The.Matrix.1999.1080p.mkv” to its previous path",
  );
  assertTailored(result);
  assert.match(result.explanation, /reversed one journaled move/);
  assert.equal(fact(result, FACT_LABEL.run), "undo-run-1");
  assert.equal(fact(result, FACT_LABEL.reversedMoveId), "7");
  assert.equal(fact(result, FACT_LABEL.from), "/library/movies/The Matrix (1999)/The Matrix (1999).mkv");
  assert.equal(fact(result, FACT_LABEL.to), "/downloads/The.Matrix.1999.1080p.mkv");
});

test("library.metadata.written names the write id, kind, target and digest", () => {
  const result = explainEvent(
    event({
      type: EVENT_TYPE.libraryMetadataWritten,
      actor: "library",
      mediaType: "movie",
      subjectKind: "movie",
      subjectId: "tmdb:603",
      runId: "write-run-1",
      payload: {
        writeId: 17,
        catalogKey: "movie:movie:tmdb:603",
        kind: "nfo",
        targetPath: "/library/movies/The Matrix (1999)/movie.nfo",
        backupPath: "/library/movies/The Matrix (1999)/.backup/movie.nfo.1",
        sha256: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
        bytes: 1024,
      },
    }),
  );

  assert.equal(result.classId, "library");
  assert.equal(result.subclass, "Library · metadata written");
  assert.equal(
    result.title,
    "Wrote nfo: /library/movies/The Matrix (1999)/movie.nfo",
  );
  assertTailored(result);
  assert.match(result.explanation, /journaled the write/);
  assert.equal(fact(result, FACT_LABEL.writeId), "17");
  assert.equal(fact(result, FACT_LABEL.catalogKey), "movie:movie:tmdb:603");
  assert.equal(fact(result, FACT_LABEL.kind), "nfo");
  assert.equal(
    fact(result, FACT_LABEL.targetPath),
    "/library/movies/The Matrix (1999)/movie.nfo",
  );
  assert.equal(
    fact(result, FACT_LABEL.backupPath),
    "/library/movies/The Matrix (1999)/.backup/movie.nfo.1",
  );
  assert.equal(
    fact(result, FACT_LABEL.sha256),
    "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
  );
  assert.equal(fact(result, FACT_LABEL.bytes), "1024");
  assert.equal(fact(result, FACT_LABEL.run), "write-run-1");
  assert.equal(fact(result, FACT_LABEL.media), "movie");
  assert.deepEqual(
    result.actions.map((action) => action.href),
    ["/library"],
  );
  assert.equal(result.decision, null);
});

test("library.metadata.written keeps the music enrichment source and library.metadata.undone reverses it", () => {
  const written = explainEvent(
    event({
      type: EVENT_TYPE.libraryMetadataWritten,
      actor: "library",
      mediaType: "music",
      subjectKind: "release",
      subjectId: "b1392450-e666-4e3c-a4f7-1f4e1c5f8a10",
      runId: "enrich-run-1",
      payload: {
        source: "music-enrich",
        writeId: 21,
        catalogKey: "music:release:b1392450-e666-4e3c-a4f7-1f4e1c5f8a10",
        kind: "cover",
        targetPath: "/srv/music/Radiohead/OK Computer/cover.jpg",
        backupPath: null,
        sha256: "abc123",
        bytes: 43210,
      },
    }),
  );
  assert.equal(fact(written, FACT_LABEL.origin), "music-enrich");
  assert.equal(fact(written, FACT_LABEL.kind), "cover");

  const undone = explainEvent(
    event({
      type: EVENT_TYPE.libraryMetadataUndone,
      actor: "library",
      mediaType: "music",
      subjectKind: "release",
      subjectId: "b1392450-e666-4e3c-a4f7-1f4e1c5f8a10",
      runId: "enrich-run-1",
      payload: {
        writeId: 21,
        catalogKey: "music:release:b1392450-e666-4e3c-a4f7-1f4e1c5f8a10",
        kind: "cover",
        targetPath: "/srv/music/Radiohead/OK Computer/cover.jpg",
        backupPath: null,
      },
    }),
  );

  assert.equal(undone.subclass, "Library · metadata write undone");
  assert.equal(
    undone.title,
    "Undid cover write: /srv/music/Radiohead/OK Computer/cover.jpg",
  );
  assertTailored(undone);
  assert.match(undone.explanation, /reversed/);
  assert.equal(fact(undone, FACT_LABEL.writeId), "21");
  assert.equal(fact(undone, FACT_LABEL.catalogKey), "music:release:b1392450-e666-4e3c-a4f7-1f4e1c5f8a10");
  assert.equal(fact(undone, FACT_LABEL.kind), "cover");
  assert.equal(fact(undone, FACT_LABEL.run), "enrich-run-1");
  assert.equal(undone.decision, null);
});

test("library.tags.repaired lists the changed fields and the backup path", () => {
  const result = explainEvent(
    event({
      type: EVENT_TYPE.libraryTagsRepaired,
      actor: "library",
      mediaType: "music",
      subjectKind: "release",
      subjectId: "b1392450-e666-4e3c-a4f7-1f4e1c5f8a10",
      runId: "tag-run-1",
      payload: {
        itemId: 77,
        path: "/srv/music/Radiohead/OK Computer/01 Airbag.flac",
        backupPath: "/srv/music/.held/tag/01 Airbag.flac.1734523200000",
        changes: [
          { field: "TITLE", before: "Old Idea", after: "Airbag" },
          { field: "ALBUM", before: null, after: "OK Computer" },
        ],
      },
    }),
  );

  assert.equal(result.subclass, "Library · music tags repaired");
  assert.equal(
    result.title,
    "Repaired music tags: /srv/music/Radiohead/OK Computer/01 Airbag.flac",
  );
  assertTailored(result);
  assert.match(result.explanation, /byte-identical backup/);
  assert.equal(fact(result, FACT_LABEL.itemId), "77");
  assert.equal(fact(result, FACT_LABEL.path), "/srv/music/Radiohead/OK Computer/01 Airbag.flac");
  assert.equal(
    fact(result, FACT_LABEL.backupPath),
    "/srv/music/.held/tag/01 Airbag.flac.1734523200000",
  );
  assert.equal(
    fact(result, FACT_LABEL.changes),
    "TITLE: Old Idea → Airbag; ALBUM: (empty) → OK Computer",
  );
  assert.equal(result.decision, null);
});

test("library.tags.repaired accepts the music-enrich source with a catalog key", () => {
  const result = explainEvent(
    event({
      type: EVENT_TYPE.libraryTagsRepaired,
      actor: "library",
      mediaType: "music",
      subjectKind: "release",
      subjectId: "b1392450-e666-4e3c-a4f7-1f4e1c5f8a10",
      runId: "enrich-run-1",
      payload: {
        source: "music-enrich",
        catalogKey: "music:release:b1392450-e666-4e3c-a4f7-1f4e1c5f8a10",
        path: "/srv/music/Radiohead/OK Computer/01 Airbag.flac",
        backupPath: "/srv/music/.held/tag/01 Airbag.flac.1734523200000",
        changes: [{ field: "ALBUMARTIST", before: null, after: "Radiohead" }],
      },
    }),
  );

  assert.equal(result.subclass, "Library · music tags repaired");
  assertTailored(result);
  assert.equal(
    fact(result, FACT_LABEL.catalogKey),
    "music:release:b1392450-e666-4e3c-a4f7-1f4e1c5f8a10",
  );
  assert.equal(fact(result, FACT_LABEL.changes), "ALBUMARTIST: (empty) → Radiohead");
});

test("library.music.enriched names the album, artist and write counts", () => {
  const result = explainEvent(
    event({
      type: EVENT_TYPE.libraryMusicEnriched,
      actor: "library",
      mediaType: "music",
      subjectKind: "release",
      subjectId: "b1392450-e666-4e3c-a4f7-1f4e1c5f8a10",
      runId: "enrich-run-1",
      payload: {
        catalogKey: "music:release:b1392450-e666-4e3c-a4f7-1f4e1c5f8a10",
        releaseId: "b1392450-e666-4e3c-a4f7-1f4e1c5f8a10",
        title: "OK Computer",
        artist: "Radiohead",
        status: "done",
        files: 12,
        tagsWritten: 12,
        tagsSkipped: 0,
        tagsRefused: 0,
        artifactsWritten: 1,
        artifactsSkipped: 2,
        artifactsRefused: 0,
      },
    }),
  );

  assert.equal(result.classId, "library");
  assert.equal(result.subclass, "Library · music enriched");
  assert.equal(result.title, "Enriched “OK Computer” by Radiohead");
  assertTailored(result);
  assert.match(result.explanation, /MusicBrainz resolved the album/);
  assert.equal(fact(result, FACT_LABEL.title), "OK Computer");
  assert.equal(fact(result, FACT_LABEL.artist), "Radiohead");
  assert.equal(
    fact(result, FACT_LABEL.catalogKey),
    "music:release:b1392450-e666-4e3c-a4f7-1f4e1c5f8a10",
  );
  assert.equal(fact(result, FACT_LABEL.releaseId), "b1392450-e666-4e3c-a4f7-1f4e1c5f8a10");
  assert.equal(fact(result, FACT_LABEL.status), "done");
  assert.equal(fact(result, FACT_LABEL.files), "12");
  assert.equal(fact(result, FACT_LABEL.tagsWritten), "12");
  assert.equal(fact(result, FACT_LABEL.artifactsWritten), "1");
  assert.equal(fact(result, FACT_LABEL.artifactsSkipped), "2");
  assert.equal(fact(result, FACT_LABEL.run), "enrich-run-1");
  assert.deepEqual(
    result.actions.map((action) => action.href),
    ["/library"],
  );
  assert.equal(result.decision, null);
});

test("library.music.enriched says when an album needs review", () => {
  const result = explainEvent(
    event({
      type: EVENT_TYPE.libraryMusicEnriched,
      actor: "library",
      mediaType: "music",
      subjectKind: "release",
      subjectId: "rel-1",
      runId: "enrich-run-2",
      payload: {
        catalogKey: "music:release:rel-1",
        releaseId: "rel-1",
        title: "In Rainbows",
        artist: "Radiohead",
        status: "review",
        files: 10,
        tagsWritten: 9,
        tagsSkipped: 0,
        tagsRefused: 1,
        artifactsWritten: 0,
        artifactsSkipped: 0,
        artifactsRefused: 1,
      },
    }),
  );

  assert.equal(result.subclass, "Library · music enrichment review");
  assert.equal(result.title, "Music enrichment needs review: “In Rainbows”");
  assertTailored(result);
  assert.match(result.explanation, /needs review/);
  assert.equal(fact(result, FACT_LABEL.tagsRefused), "1");
});

test("library.music.enrich_failed reports the reason and failed write counts", () => {
  const result = explainEvent(
    event({
      type: EVENT_TYPE.libraryMusicEnrichFailed,
      actor: "library",
      mediaType: "music",
      subjectKind: "release",
      subjectId: "rel-1",
      runId: "enrich-run-3",
      payload: {
        catalogKey: "music:release:rel-1",
        reason: "1 tag write(s) and 0 sidecar write(s) failed",
        counts: {
          files: 10,
          matched: 10,
          tagsPlanned: 10,
          tagsWritten: 9,
          tagsSkipped: 0,
          tagsRefused: 0,
          tagsFailed: 1,
          artifactsWritten: 0,
          artifactsPlanned: 0,
          artifactsSkipped: 0,
          artifactsRefused: 0,
          artifactsFailed: 0,
        },
      },
    }),
  );

  assert.equal(result.subclass, "Library · music enrichment failed");
  assert.equal(result.title, "Music enrichment failed for music:release:rel-1");
  assertTailored(result);
  assert.match(result.explanation, /failed writes/);
  assert.equal(fact(result, FACT_LABEL.catalogKey), "music:release:rel-1");
  assert.equal(fact(result, FACT_LABEL.reason), "1 tag write(s) and 0 sidecar write(s) failed");
  assert.equal(fact(result, FACT_LABEL.failed), "1 tag write, 0 sidecar writes");
  assert.equal(fact(result, FACT_LABEL.files), "10");
  assert.equal(fact(result, FACT_LABEL.tagsWritten), "9");
  assert.equal(fact(result, FACT_LABEL.run), "enrich-run-3");
});

test("library.music.enrich_queued reports the page size and whether more remain", () => {
  const result = explainEvent(
    event({
      type: EVENT_TYPE.libraryMusicEnrichQueued,
      actor: "ui:operator",
      mediaType: "music",
      runId: "queue-run-1",
      payload: {
        runId: "queue-run-1",
        queued: 20,
        limit: 25,
        offset: 0,
        skipped: 5,
        complete: false,
      },
    }),
  );

  assert.equal(result.subclass, "Library · music enrichment queued");
  assert.equal(result.title, "Queued 20 albums for enrichment (more available)");
  assertTailored(result);
  assert.match(result.explanation, /already tracked/);
  assert.equal(fact(result, FACT_LABEL.run), "queue-run-1");
  assert.equal(fact(result, FACT_LABEL.items), "20");
  assert.equal(fact(result, FACT_LABEL.skipped), "5");
  assert.equal(fact(result, FACT_LABEL.complete), "no");
});

test("library.metadata.researched records the provider query, year and warnings", () => {
  const result = explainEvent(
    event({
      type: EVENT_TYPE.libraryMetadataResearched,
      actor: "ui:operator",
      mediaType: "movie",
      subjectKind: "movie",
      subjectId: "tmdb:603",
      payload: {
        candidateId: 12,
        provider: "tmdb",
        query: "The Matrix",
        year: 1999,
        found: 4,
        written: 4,
        warnings: ["query was widened to include alternate titles"],
      },
    }),
  );

  assert.equal(result.subclass, "Library · metadata researched");
  assert.equal(result.title, "Metadata re-search found 4 candidates, 4 written");
  assertTailored(result);
  assert.match(result.explanation, /re-ran the metadata provider search/);
  assert.equal(fact(result, FACT_LABEL.candidateId), "12");
  assert.equal(fact(result, FACT_LABEL.provider), "tmdb");
  assert.equal(fact(result, FACT_LABEL.query), "The Matrix");
  assert.equal(fact(result, FACT_LABEL.year), "1999");
  assert.equal(fact(result, FACT_LABEL.found), "4");
  assert.equal(fact(result, FACT_LABEL.written), "4");
  assert.equal(
    fact(result, FACT_LABEL.warnings),
    "query was widened to include alternate titles",
  );
});

test("library.metadata.decided states whether the candidate was accepted, rejected or blocked", () => {
  const accepted = explainEvent(
    event({
      type: EVENT_TYPE.libraryMetadataDecided,
      actor: "ui:operator",
      mediaType: "movie",
      subjectKind: "movie",
      subjectId: "tmdb:603",
      payload: {
        candidateId: 12,
        provider: "tmdb",
        providerId: "603",
        state: "accepted",
        reason: "Correct match",
      },
    }),
  );
  assert.equal(accepted.subclass, "Library · metadata accepted");
  assert.equal(accepted.title, "Accepted metadata match from tmdb");
  assertTailored(accepted);
  assert.match(accepted.explanation, /accepted as the title's metadata/);
  assert.equal(fact(accepted, FACT_LABEL.candidateId), "12");
  assert.equal(fact(accepted, FACT_LABEL.providerId), "603");
  assert.equal(fact(accepted, FACT_LABEL.state), "accepted");
  assert.equal(fact(accepted, FACT_LABEL.reason), "Correct match");

  const blocked = explainEvent(
    event({
      type: EVENT_TYPE.libraryMetadataDecided,
      actor: "ui:operator",
      mediaType: "movie",
      payload: {
        candidateId: 12,
        provider: "tmdb",
        providerId: "603",
        state: "never",
        reason: null,
      },
    }),
  );
  assert.equal(blocked.subclass, "Library · metadata never");
  assert.equal(blocked.title, "Blocked metadata match from tmdb");
  assertTailored(blocked);
  assert.match(blocked.explanation, /never-suggest/);
  assert.equal(blocked.decision, null);
});

test("library.policy.changed summarises the before and after policy and why it changed", () => {
  const result = explainEvent(
    event({
      type: EVENT_TYPE.libraryPolicyChanged,
      actor: "ui:operator",
      mediaType: "tv",
      subjectKind: "series",
      subjectId: "tmdb:123",
      payload: {
        before: {
          catalogKey: "tv:series:tmdb:123",
          mediaType: "tv",
          subjectKind: "series",
          subjectId: "tmdb:123",
          tracking: "future",
          favourite: false,
          priority: 0,
          origin: "manual",
          reason: null,
          createdAt: "2026-12-01T10:00:00.000Z",
          updatedAt: "2026-12-01T10:00:00.000Z",
          updatedBy: "ui:operator",
        },
        after: {
          catalogKey: "tv:series:tmdb:123",
          mediaType: "tv",
          subjectKind: "series",
          subjectId: "tmdb:123",
          tracking: "all",
          favourite: true,
          priority: 10,
          origin: "manual",
          reason: "Catch up on older seasons",
          createdAt: "2026-12-01T10:00:00.000Z",
          updatedAt: "2026-12-18T12:00:00.000Z",
          updatedBy: "ui:operator",
        },
      },
    }),
  );

  assert.equal(result.classId, "library");
  assert.equal(result.subclass, "Library · policy changed");
  assert.equal(
    result.title,
    "Library policy changed for tv:series:tmdb:123: tracking future → all, favourite off → on, priority 0 → 10",
  );
  assertTailored(result);
  assert.match(result.explanation, /Tracking decides whether Freebootarr follows future releases/);
  assert.equal(fact(result, FACT_LABEL.catalogKey), "tv:series:tmdb:123");
  assert.equal(fact(result, FACT_LABEL.tracking), "all");
  assert.equal(
    fact(result, FACT_LABEL.before),
    "tracking future, favourite off, priority 0, origin manual",
  );
  assert.equal(
    fact(result, FACT_LABEL.after),
    "tracking all, favourite on, priority 10, origin manual",
  );
  assert.equal(fact(result, FACT_LABEL.origin), "manual");
  assert.equal(fact(result, FACT_LABEL.reason), "Catch up on older seasons");
  assert.equal(fact(result, FACT_LABEL.changedBy), "ui:operator");
  assert.deepEqual(
    result.actions.map((action) => action.href),
    ["/library"],
  );
  assert.equal(result.decision, null);
});

test("library.policy.changed describes creating a first policy", () => {
  const result = explainEvent(
    event({
      type: EVENT_TYPE.libraryPolicyChanged,
      actor: "ui:operator",
      mediaType: "music",
      subjectKind: "release",
      subjectId: "b1392450-e666-4e3c-a4f7-1f4e1c5f8a10",
      payload: {
        before: null,
        after: {
          catalogKey: "music:release:b1392450-e666-4e3c-a4f7-1f4e1c5f8a10",
          mediaType: "music",
          subjectKind: "release",
          subjectId: "b1392450-e666-4e3c-a4f7-1f4e1c5f8a10",
          tracking: "owned",
          favourite: true,
          priority: 0,
          origin: "manual",
          reason: null,
          createdAt: "2026-12-18T12:00:00.000Z",
          updatedAt: "2026-12-18T12:00:00.000Z",
          updatedBy: "ui:operator",
        },
      },
    }),
  );

  assert.equal(
    result.title,
    "Set library policy for music:release:b1392450-e666-4e3c-a4f7-1f4e1c5f8a10: tracking owned",
  );
  assertTailored(result);
  assert.equal(fact(result, FACT_LABEL.before), undefined);
  assert.equal(
    fact(result, FACT_LABEL.after),
    "tracking owned, favourite on, priority 0, origin manual",
  );
});

test("library.backfill.completed reports the page counts and the next offset", () => {
  const result = explainEvent(
    event({
      type: EVENT_TYPE.libraryBackfillCompleted,
      actor: "ui:operator",
      payload: {
        runId: "backfill-1",
        scanned: 25,
        matched: 10,
        wouldCreate: 3,
        created: 3,
        skipped: 7,
        complete: false,
        nextOffset: 25,
      },
    }),
  );

  assert.equal(result.subclass, "Library · backfill completed");
  assert.equal(
    result.title,
    "Library backfill page finished: 3 wanted items created, more available",
  );
  assertTailored(result);
  assert.match(result.explanation, /tracking=all policies/);
  assert.equal(fact(result, FACT_LABEL.run), "backfill-1");
  assert.equal(fact(result, FACT_LABEL.metadataScanned), "25");
  assert.equal(fact(result, FACT_LABEL.matched), "10");
  assert.equal(fact(result, FACT_LABEL.created), "3");
  assert.equal(fact(result, FACT_LABEL.skipped), "7");
  assert.equal(fact(result, FACT_LABEL.complete), "no");
  assert.equal(fact(result, FACT_LABEL.nextOffset), "25");
  assert.equal(result.decision, null);
});

test("library.backfill.completed says when the backfill is complete", () => {
  const result = explainEvent(
    event({
      type: EVENT_TYPE.libraryBackfillCompleted,
      payload: {
        runId: "backfill-2",
        scanned: 4,
        matched: 1,
        wouldCreate: 1,
        created: 1,
        skipped: 0,
        complete: true,
        nextOffset: null,
      },
    }),
  );

  assert.equal(
    result.title,
    "Library backfill finished: 1 wanted item created",
  );
  assertTailored(result);
  assert.equal(fact(result, FACT_LABEL.complete), "yes");
  assert.equal(fact(result, FACT_LABEL.nextOffset), undefined);
});

test("library.adopted keeps its existing wording and facts", () => {
  const result = explainEvent(
    event({
      type: EVENT_TYPE.libraryAdopted,
      actor: "core:library",
      mediaType: "movie",
      payload: {
        path: "/library/movies/The Matrix (1999)/The Matrix (1999).mkv",
        scanId: "scan-1",
        itemId: 9,
        origin: "scan",
      },
    }),
  );

  assert.equal(result.subclass, "Library · file adopted");
  assert.equal(
    result.title,
    "Adopted “/library/movies/The Matrix (1999)/The Matrix (1999).mkv”",
  );
  assert.equal(
    result.explanation,
    "The library scan recorded an existing file as owned by Freebootarr. Adopting reads the file and writes the library record; it never changes the media file.",
  );
  assert.equal(fact(result, FACT_LABEL.path), "/library/movies/The Matrix (1999)/The Matrix (1999).mkv");
  assert.equal(fact(result, FACT_LABEL.scan), "scan-1");
  assert.equal(fact(result, FACT_LABEL.scanItem), "9");
  assert.equal(fact(result, FACT_LABEL.origin), "scan");
  assert.deepEqual(
    result.actions.map((action) => action.href),
    ["/library"],
  );
  assert.equal(result.decision, null);
});
