/**
 * The catalog page as a read model.
 *
 * The page, the drawer and the policy toggle used to answer by rebuilding the
 * whole library. These specs drive the real app and hold it to three promises:
 * a page equals `buildCatalog`'s titles and counts, a source write is visible on
 * the next read, and a detail read asks the aggregate about one subject.
 */

import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";

import {
  callJson,
  deleteJson,
  patchJson,
  postJson,
  startE2eApp,
  type E2eApp,
  type JsonResponse,
} from "./e2e-support.js";

const at = "2026-12-11T12:00:00.000Z";

let app: E2eApp;

before(async () => {
  app = await startE2eApp();
});

after(async () => {
  await app.close();
});

beforeEach(async () => {
  const db = app.core.db();
  for (const table of [
    "library_entries",
    "subject_policies",
    "subject_metadata",
    "metadata_candidates",
  ]) {
    db.exec(`DELETE FROM ${table}`);
  }
  db.exec("DELETE FROM catalog_titles");
  db.exec(
    "UPDATE catalog_state SET version = 0, built_version = -1, wanted_revision = NULL, built_at_ms = NULL",
  );
  const wanted = await callJson(app, "/api/wanted");
  for (const item of wanted.body.items as { id: string }[]) {
    await deleteJson(app, `/api/wanted/${encodeURIComponent(item.id)}`);
  }
});

function addEntry(input: {
  readonly mediaType: "music" | "movie" | "tv";
  readonly subjectKind: string;
  readonly subjectId: string;
  readonly subjectName: string;
  readonly filePath: string;
  readonly bytes: number;
  readonly recordedAt: string;
  readonly qualityLabel?: string | undefined;
}): void {
  app.core
    .db()
    .prepare(
      `INSERT INTO library_entries
         (recorded_at_ms, decided_at_ms, decision_id, origin, media_type, subject_kind, subject_id,
          subject_name, path, size_bytes, placed_how, quality_json, components_json,
          revision_json, updated_at_ms)
       VALUES (epoch_ms(?), NULL, NULL, 'adopted', ?, ?, ?, ?, ?, ?, 'adopted', ?, '{}', NULL, NULL)`,
    )
    .run(
      input.recordedAt,
      input.mediaType,
      input.subjectKind,
      input.subjectId,
      input.subjectName,
      input.filePath,
      input.bytes,
      input.qualityLabel === undefined
        ? null
        : JSON.stringify({ label: input.qualityLabel, rank: 8 }),
    );
}

function writePolicy(
  mediaType: "music" | "movie" | "tv",
  subjectKind: string,
  subjectId: string,
  tracking: "never" | "owned" | "future" | "all",
  priority = 0,
): void {
  app.core.writeSubjectPolicy({
    catalogKey: app.core.catalogKeyOf(mediaType, subjectKind, subjectId),
    mediaType,
    subjectKind,
    subjectId,
    tracking,
    favourite: priority > 0,
    priority,
    origin: "manual",
    reason: null,
    createdAt: at,
    updatedAt: at,
    updatedBy: "test",
  });
}

function writeMetadata(input: {
  readonly mediaType: "music" | "movie" | "tv";
  readonly subjectKind: string;
  readonly subjectId: string;
  readonly name: string;
  readonly year: number | null;
}): void {
  const catalogKey = app.core.catalogKeyOf(
    input.mediaType,
    input.subjectKind,
    input.subjectId,
  );
  app.core.writeSubjectMetadata({
    catalogKey,
    mediaType: input.mediaType,
    subjectKind: input.subjectKind,
    subjectId: input.subjectId,
    name: input.name,
    sortName: null,
    year: input.year,
    overview: `${input.name} overview`,
    provider: "tmdb",
    providerId: input.subjectId,
    poster: {
      kind: "provider",
      provider: "tmdb",
      id: input.subjectId,
      size: "w342",
      source: "tmdb",
    },
    backdrop: null,
    details: null,
    artwork: [],
    localNfoPath: null,
    localArt: [],
    provenance: { name: "tmdb" },
    state: "online",
    fetchedAt: at,
    updatedAt: at,
  });
}

/** Seven titles covering every status, a TV rollup and a metadata override. */
async function seedEveryStatus(): Promise<void> {
  addEntry({
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:1",
    subjectName: "Alpha",
    filePath: "/library/alpha.mkv",
    bytes: 1000,
    recordedAt: "2026-12-01T00:00:00.000Z",
    qualityLabel: "bluray-1080p",
  });
  addEntry({
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:2",
    subjectName: "Beta",
    filePath: "/library/beta.mkv",
    bytes: 2000,
    recordedAt: "2026-12-02T00:00:00.000Z",
    qualityLabel: "web-1080p",
  });
  addEntry({
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:4",
    subjectName: "Delta",
    filePath: "/library/delta.mkv",
    bytes: 4000,
    recordedAt: "2026-12-04T00:00:00.000Z",
  });
  addEntry({
    mediaType: "music",
    subjectKind: "release",
    subjectId: "release:a",
    subjectName: "Gamma",
    filePath: "/music/gamma.flac",
    bytes: 3000,
    recordedAt: "2026-12-03T00:00:00.000Z",
    qualityLabel: "flac-24",
  });
  addEntry({
    mediaType: "tv",
    subjectKind: "episode",
    subjectId: "tvdb:9:s1e1",
    subjectName: "Show S01E01",
    filePath: "/tv/show-s1e1.mkv",
    bytes: 500,
    recordedAt: "2026-12-05T00:00:00.000Z",
    qualityLabel: "web-1080p",
  });
  addEntry({
    mediaType: "tv",
    subjectKind: "episode",
    subjectId: "tvdb:9:s1e2",
    subjectName: "Show S01E02",
    filePath: "/tv/show-s1e2.mkv",
    bytes: 600,
    recordedAt: "2026-12-06T00:00:00.000Z",
    qualityLabel: "web-2160p",
  });
  writePolicy("movie", "movie", "tmdb:3", "all", 5);
  writePolicy("movie", "movie", "tmdb:4", "never");
  writePolicy("movie", "movie", "tmdb:5", "owned");
  writeMetadata({
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:1",
    name: "Alpha Prime",
    year: 1999,
  });
  writeMetadata({
    mediaType: "tv",
    subjectKind: "series",
    subjectId: "tvdb:9",
    name: "The Show",
    year: 2020,
  });
  // Partial is "owns something, still wants something": one wanted item for a
  // title that already has a file. Without it the fixture covers only owned,
  // wanted, missing and never, and `?status=partial` would pass on an empty page.
  const wanted = await postJson(app, "/api/wanted", {
    domainId: "movie.feature",
    subjectId: "tmdb:1",
    subjectName: "Alpha",
  });
  if (wanted.status !== 201) {
    throw new Error(`wanted fixture failed: ${String(wanted.status)} ${JSON.stringify(wanted.body)}`);
  }
}

async function oracle(query: {
  mediaType?: "music" | "movie" | "tv";
  status?: "owned" | "partial" | "wanted" | "missing" | "never";
  text?: string;
  sort?: "recent" | "title" | "year" | "priority" | "size";
  limit: number;
  offset: number;
}): Promise<unknown> {
  const wanted = (await callJson(app, "/api/wanted")).body.items as {
    mediaType: "music" | "movie" | "tv";
    subjectKind: string;
    subjectId: string;
    subjectName: string;
    state: string;
    updatedAt: string;
  }[];
  return app.core.buildCatalog({
    groups: app.core.selectCatalogGroups(),
    wanted,
    policies: app.core.selectSubjectPolicies(),
    metadata: app.core.selectSubjectMetadata(),
    query,
  });
}

test("a page equals buildCatalog's titles, counts and order", async () => {
  await seedEveryStatus();

  const cases: { route: string; query: Parameters<typeof oracle>[0] }[] = [
    { route: "", query: { limit: 100, offset: 0 } },
    { route: "?limit=2&offset=2", query: { limit: 2, offset: 2 } },
    { route: "?limit=10&offset=50", query: { limit: 10, offset: 50 } },
    {
      route: "?mediaType=movie",
      query: { mediaType: "movie", limit: 100, offset: 0 },
    },
    { route: "?status=never", query: { status: "never", limit: 100, offset: 0 } },
    { route: "?status=partial", query: { status: "partial", limit: 100, offset: 0 } },
    { route: "?q=alpha", query: { text: "alpha", limit: 100, offset: 0 } },
    { route: "?q=SHOW", query: { text: "SHOW", limit: 100, offset: 0 } },
    {
      route: "?sort=title&limit=3&offset=1",
      query: { sort: "title", limit: 3, offset: 1 },
    },
    { route: "?sort=year&limit=3", query: { sort: "year", limit: 3, offset: 0 } },
    {
      route: "?sort=priority&limit=3&offset=1",
      query: { sort: "priority", limit: 3, offset: 1 },
    },
    { route: "?sort=size&limit=3", query: { sort: "size", limit: 3, offset: 0 } },
  ];

  for (const entry of cases) {
    const page = await callJson(app, `/api/library/catalog${entry.route}`);
    assert.equal(page.status, 200, entry.route);
    assert.deepEqual(page.body, await oracle(entry.query), entry.route);
  }

  const page = await callJson(app, "/api/library/catalog");
  assert.deepEqual(page.body.counts, {
    titles: 7,
    owned: 3,
    partial: 1,
    wanted: 1,
    missing: 1,
    never: 1,
  });
});

test("a page does not run the whole-library aggregate", async () => {
  for (let index = 0; index < 40; index += 1) {
    addEntry({
      mediaType: "movie",
      subjectKind: "movie",
      subjectId: `tmdb:${100 + index}`,
      subjectName: `Film ${index}`,
      filePath: `/library/film-${index}.mkv`,
      bytes: 100 + index,
      recordedAt: at,
      qualityLabel: index % 2 === 0 ? "bluray-1080p" : "web-1080p",
    });
  }
  // The first read builds the projection; the second is the page this test is
  // about, and no source write happened between them.
  assert.equal((await callJson(app, "/api/library/catalog?limit=10")).status, 200);

  const statements: string[] = [];
  const db = app.core.db();
  const original = db.prepare.bind(db);
  (db as unknown as { prepare: typeof original }).prepare = ((sql: string) => {
    statements.push(sql);
    return original(sql);
  });
  let page: JsonResponse;
  try {
    page = await callJson(app, "/api/library/catalog?limit=10&sort=title");
  } finally {
    (db as unknown as { prepare: typeof original }).prepare = original;
  }

  assert.equal(page.status, 200);
  assert.equal(page.body.titles.length, 10);
  assert.ok(
    statements.some((sql) => sql.includes("FROM catalog_titles")),
    "the page reads the projection",
  );
  assert.equal(
    statements.some((sql) => sql.includes("FROM library_entries")),
    false,
    "a settled page reads no placement rows at all",
  );
});

test("a placement write bumps the version and the next page rebuilds", async () => {
  addEntry({
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:1",
    subjectName: "Alpha",
    filePath: "/library/alpha.mkv",
    bytes: 1000,
    recordedAt: at,
  });
  const first = await callJson(app, "/api/library/catalog");
  assert.equal(first.body.titles.length, 1);
  const built = app.core.selectCatalogProjectionStamp();
  assert.equal(built.builtVersion, built.version);

  addEntry({
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:2",
    subjectName: "Beta",
    filePath: "/library/beta.mkv",
    bytes: 2000,
    recordedAt: "2026-12-12T00:00:00.000Z",
  });
  const bumped = app.core.selectCatalogProjectionStamp();
  assert.equal(bumped.version, built.version + 1);
  assert.notEqual(bumped.builtVersion, bumped.version);

  const second = await callJson(app, "/api/library/catalog");
  assert.equal(second.body.titles.length, 2);
  assert.equal(second.body.titles[0].catalogKey, "movie:movie:tmdb:2");
  assert.deepEqual(second.body.counts, {
    titles: 2,
    owned: 2,
    partial: 0,
    wanted: 0,
    missing: 0,
    never: 0,
  });
  assert.equal(app.core.selectCatalogProjectionStamp().builtVersion, bumped.version);
});

test("a policy write flips the card on the next page", async () => {
  addEntry({
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:1",
    subjectName: "Alpha",
    filePath: "/library/alpha.mkv",
    bytes: 1000,
    recordedAt: at,
  });
  assert.equal((await callJson(app, "/api/library/catalog")).body.titles[0].status, "owned");

  const statements: string[] = [];
  const db = app.core.db();
  const original = db.prepare.bind(db);
  (db as unknown as { prepare: typeof original }).prepare = ((sql: string) => {
    statements.push(sql);
    return original(sql);
  });
  let changed: JsonResponse;
  try {
    changed = await patchJson(
      app,
      "/api/library/policy/movie%3Amovie%3Atmdb%3A1",
      { tracking: "never" },
    );
  } finally {
    (db as unknown as { prepare: typeof original }).prepare = original;
  }
  assert.equal(changed.status, 200);
  assert.equal(
    statements.some((sql) => sql.includes("FROM subject_policies ORDER BY updated_at_ms DESC")),
    false,
    "the toggle must not list every policy to change one",
  );
  assert.equal(
    statements.some((sql) => sql.includes("FROM subject_metadata ORDER BY updated_at_ms DESC")),
    false,
    "the toggle must not list every metadata row",
  );

  const page = await callJson(app, "/api/library/catalog?status=never");
  assert.equal(page.body.titles.length, 1);
  assert.equal(page.body.titles[0].status, "never");
  assert.equal(page.body.titles[0].fileCount, 1);
});

test("a wanted write rebuilds, though the wanted list is not SQL", async () => {
  const empty = await callJson(app, "/api/library/catalog");
  assert.equal(empty.body.titles.length, 0);
  const before = app.core.selectCatalogProjectionStamp();

  const added = await postJson(app, "/api/wanted", {
    domainId: "movie.feature",
    subjectId: "tmdb:88",
    subjectName: "Wanted Film",
  });
  assert.equal(added.status, 201);
  // No read has run since the write, so the stamp still names the old revision.
  assert.equal(
    app.core.selectCatalogProjectionStamp().wantedRevision,
    before.wantedRevision,
  );

  const page = await callJson(app, "/api/library/catalog");
  assert.equal(page.body.titles.length, 1);
  assert.equal(page.body.titles[0].catalogKey, "movie:movie:tmdb:88");
  assert.equal(page.body.titles[0].status, "wanted");
  assert.notEqual(
    app.core.selectCatalogProjectionStamp().wantedRevision,
    before.wantedRevision,
  );
});

test("the drawer's aggregate asks about one subject", async () => {
  addEntry({
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:1",
    subjectName: "Alpha",
    filePath: "/library/alpha.mkv",
    bytes: 1000,
    recordedAt: at,
  });
  addEntry({
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:2",
    subjectName: "Beta",
    filePath: "/library/beta.mkv",
    bytes: 2000,
    recordedAt: at,
  });

  const statements: string[] = [];
  const db = app.core.db();
  const original = db.prepare.bind(db);
  (db as unknown as { prepare: typeof original }).prepare = ((sql: string) => {
    statements.push(sql);
    return original(sql);
  });
  let detail: JsonResponse;
  try {
    detail = await callJson(
      app,
      "/api/library/catalog/movie%3Amovie%3Atmdb%3A1",
    );
  } finally {
    (db as unknown as { prepare: typeof original }).prepare = original;
  }

  assert.equal(detail.status, 200);
  assert.equal(detail.body.title.catalogKey, "movie:movie:tmdb:1");
  const aggregates = statements.filter(
    (sql) =>
      sql.includes("FROM library_entries") &&
      sql.includes("GROUP BY media_type, subject_kind, subject_id"),
  );
  assert.equal(aggregates.length, 1);
  assert.match(
    aggregates[0] ?? "",
    /catalog_key = \?/,
    "the aggregate must be narrowed to the drawer's one subject",
  );
  assert.equal(
    statements.some((sql) => sql.includes("FROM subject_policies ORDER BY updated_at_ms DESC")),
    false,
    "the drawer must not list every policy",
  );
  assert.equal(
    statements.some((sql) => sql.includes("FROM subject_metadata ORDER BY updated_at_ms DESC")),
    false,
    "the drawer must not list every metadata row",
  );
});
