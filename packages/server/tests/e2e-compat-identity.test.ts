/**
 * The identity chain, driven through the real app.
 *
 * Seerr can only match a library row to a title it knows if the row carries a
 * provider id it can read: `tmdb:`/`tvdb:`/`imdb:`. The chain that has to carry
 * it has three links, and each one is a different module:
 *
 * 1. `POST /api/decisions` records the approved decision, verbatim subject id;
 * 2. `POST /api/import` places bytes and `recordLibraryPlacements` copies the
 *    decision's subject id onto the library row;
 * 3. `GET /api/v3/movie` projects `tmdbId` from that prefixed subject id.
 *
 * The spec starts one step earlier, at `POST /api/wanted`, because that is how
 * a client's request would record the id it knows. The wanted store is not what
 * the projection reads, but it proves the id is not transformed on the way in.
 *
 * This spec drives the chain over HTTP and reads the effect back through a
 * second route, because a projection that only works on a hand-built
 * `LibraryEntry` says nothing about what the importer writes.
 *
 * The second half is the direction that is worse to get wrong: `movieIdentify`
 * falls back to a slug of the title, so the film `1917` without a year has the
 * subject id `1917`. Reading that as TMDB 1917 would point a client at a
 * different film. So the row with that subject reports `tmdbId: null`, and a
 * `?tmdbId=1917` filter does not find it.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { callJson, postJson, startE2eApp, type E2eApp } from "./e2e-support.js";

let app: E2eApp;
let bed: string;
let downloadRoot: string;
let libraryRoot: string;

const MATRIX = "The Matrix (1999)/The Matrix.mkv";
const MATRIX_BYTES = "the bytes of The Matrix";
const NINETEEN_SEVENTEEN = "1917/1917.mkv";
const NINETEEN_SEVENTEEN_BYTES = "the bytes of 1917";

before(async () => {
  bed = fs.mkdtempSync(path.join(process.cwd(), ".tmp-e2e-compat-identity-"));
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

function targetPath(relativeName: string): string {
  return path.join(fs.realpathSync(libraryRoot), relativeName);
}

async function recordDecision(subjectId: string, subjectName: string): Promise<number> {
  const response = await postJson(app, "/api/decisions", {
    mediaType: "movie",
    subjectKind: "movie",
    subjectId,
    subjectName,
    action: "import",
    outcome: "approved",
  });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body.decision.id as number;
}

async function importMovie(
  relativeName: string,
  bytes: string,
  decisionId: number,
): Promise<{ id: number; path: string }> {
  const source = path.join(downloadRoot, relativeName);
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.writeFileSync(source, bytes);

  const applied = await postJson(app, "/api/import", {
    downloadRoot,
    libraryRoot,
    files: [{ relativeName, sizeBytes: Buffer.byteLength(bytes) }],
    apply: true,
    decisionId,
  });
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.equal(applied.body.importState, "committed");
  assert.equal(applied.body.placed.length, 1, JSON.stringify(applied.body.refused));

  const target = targetPath(relativeName);
  assert.equal(fs.readFileSync(target, "utf8"), bytes);

  // The row is the importer's, not this spec's: read it back through the
  // library route and let that id drive the compat assertions.
  const library = await callJson(app, `/api/library?q=${encodeURIComponent(relativeName)}`);
  assert.equal(library.status, 200, JSON.stringify(library.body));
  const row = (library.body.entries as { id: number; path: string; decisionId: number }[]).find(
    (entry) => entry.path === target && entry.decisionId === decisionId,
  );
  assert.ok(row, `the applied import wrote a library row at ${target}`);
  return { id: row.id, path: target };
}

test("a prefixed subject id reaches the placed row and the v3 movie", async () => {
  // The wanted item records the provider identity the operator asked for. The
  // wanted store is not what the projection reads, but it proves the id a
  // person (or a client) would supply is not transformed on the way in.
  const wanted = await postJson(app, "/api/wanted", {
    domainId: "movie.feature",
    subjectId: "tmdb:603",
    subjectName: "The Matrix",
  });
  assert.equal(wanted.status, 201, JSON.stringify(wanted.body));
  assert.equal(wanted.body.item.subjectId, "tmdb:603");

  // Then the two links that matter: an approved decision for that subject, and
  // a real import that places bytes and writes the library row under it.
  const decisionId = await recordDecision("tmdb:603", "The Matrix (1999)");
  const row = await importMovie(MATRIX, MATRIX_BYTES, decisionId);

  const library = await callJson(app, `/api/library?mediaType=movie`);
  assert.equal(library.status, 200);
  const placed = (library.body.entries as { id: number; subjectId: string }[]).find(
    (entry) => entry.id === row.id,
  );
  assert.equal(placed?.subjectId, "tmdb:603", "the importer copied the decision's subject id");

  // Link 4: the projection reads that prefix as the identity it spells.
  const movies = await callJson(app, "/api/v3/movie");
  assert.equal(movies.status, 200, JSON.stringify(movies.body));
  const resources = movies.body as {
    id: number;
    tmdbId: number | null;
    hasExternalId: boolean;
  }[];
  const movie = resources.find((candidate) => candidate.id === row.id);
  assert.ok(movie, "the placed row is listed by /api/v3/movie");
  assert.equal(movie.tmdbId, 603);
  assert.equal(movie.hasExternalId, true);

  const byTmdb = await callJson(app, "/api/v3/movie?tmdbId=603");
  assert.equal(byTmdb.status, 200);
  assert.deepEqual(
    byTmdb.body.map((candidate: { id: number }) => candidate.id),
    [row.id],
    "the tmdbId filter matches the row the importer wrote",
  );

  // The single-resource route agrees with the list, because a client that
  // resolves a match by id must not read a different answer.
  const one = await callJson(app, `/api/v3/movie/${row.id}`);
  assert.equal(one.status, 200);
  assert.equal(one.body.tmdbId, 603);
});

test("a bare numeric subject id is not read as a TMDB id", async () => {
  // `movieIdentify` falls back to a slug of the title, so the film "1917" with
  // no year has the subject id `1917` (with a year it is `1917-2019`, which is
  // not numeric). Reading that bare number as TMDB 1917 is exactly the
  // plausible lie this surface refuses: the row says it carries no identity,
  // and the filter that would find the wrong film finds nothing.
  const decisionId = await recordDecision("1917", "1917");
  const row = await importMovie(NINETEEN_SEVENTEEN, NINETEEN_SEVENTEEN_BYTES, decisionId);

  const movies = await callJson(app, "/api/v3/movie");
  assert.equal(movies.status, 200);
  const resources = movies.body as {
    id: number;
    tmdbId: number | null;
    imdbId: string | null;
    hasExternalId: boolean;
  }[];
  const movie = resources.find((candidate) => candidate.id === row.id);
  assert.ok(movie, "the slug-subject row is listed");
  assert.equal(movie.tmdbId, null);
  assert.equal(movie.imdbId, null);
  assert.equal(movie.hasExternalId, false);

  const byTmdb = await callJson(app, "/api/v3/movie?tmdbId=1917");
  assert.equal(byTmdb.status, 200);
  assert.deepEqual(byTmdb.body, [], "a slug is not a claim about TMDB id 1917");
});

test("system status still reports the SQLite version, now read by core", async () => {
  // The route used to query SQLite itself; the WARN in scripts/check-drift.sh
  // was that direct access. The value must still be there, read from
  // `systemInfo()` instead.
  const status = await callJson(app, "/api/v3/system/status");
  assert.equal(status.status, 200, JSON.stringify(status.body));
  assert.match(String(status.body.sqliteVersion), /^\d+\.\d+\.\d+$/);
});

test("a create persists a monitored row, a wanted item and a readable movie", async () => {
  // Seerr adds a request with POST /api/v3/movie. The compat title row is the
  // monitored row the GET reads back, distinct from a placement; the policy and
  // the wanted item make the title visible to the rest of Freebootarr.
  const create = await postJson(app, "/api/v3/movie", {
    tmdbId: 604,
    title: "The Matrix Reloaded",
    qualityProfileId: 2,
    rootFolderPath: libraryRoot,
    monitored: true,
    year: 2003,
  });
  assert.equal(create.status, 201, JSON.stringify(create.body));
  assert.ok(create.body.id >= 1_000_000_000);
  assert.equal(create.body.tmdbId, 604);
  assert.equal(create.body.monitored, true);
  assert.equal(create.body.hasFile, false);

  const after = await callJson(app, "/api/v3/movie");
  assert.equal(after.status, 200);
  const listed = (after.body as { id: number; title: string }[]).find(
    (movie) => movie.id === create.body.id,
  );
  assert.ok(listed, "POST /movie is readable through GET /movie");
  assert.equal(listed.title, "The Matrix Reloaded");

  const wanted = await callJson(app, "/api/wanted?domainId=movie.feature");
  const item = (wanted.body.items as { subjectId: string; state: string; reason: string }[]).find(
    (entry) => entry.subjectId === "tmdb:604",
  );
  assert.ok(item, "a monitored movie create adds a wanted item");
  assert.equal(item.state, "wanted");
  assert.equal(item.reason, "compat create");

  const series = await postJson(app, "/api/v3/series", {
    tvdbId: 81190,
    title: "Better Call Saul",
    qualityProfileId: 1,
    rootFolderPath: libraryRoot,
    monitored: true,
  });
  assert.equal(series.status, 201, JSON.stringify(series.body));
  assert.equal(series.body.tvdbId, 81190);
  assert.equal(series.body.monitored, true);
  assert.equal((await postJson(app, "/api/v3/movie", { tmdbId: "nope", title: "Bad" })).status, 400);
});
