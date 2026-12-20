import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

import {
  buildCatalog,
  catalogKeyOf,
  catalogStatusOf,
  queryCatalog,
  type CatalogGroup,
  type CatalogPage,
  type CatalogQuery,
  type CatalogWantedItem,
  type SubjectMetadataRecord,
  type SubjectPolicyRecord,
} from "../src/library/catalog.js";

// The projection is a table, so these tests need the one process connection.
// The state directory is set before anything opens it; the pure catalog tests
// in this file never touch the database, only the projection group below does.
const stateDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-catalog-"));
process.env.OVERTURE_STATE_DIR = stateDirectory;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type DbModule = typeof import("../src/db.js");
type PersistModule = typeof import("../src/persist/metadata.js");
type ProjectionModule = typeof import("../src/library/catalog-projection.js");

let dbmod: DbModule;
let persist: PersistModule;
let projection: ProjectionModule;

before(async () => {
  dbmod = await import("../src/db.js");
  const migrations = await import("../src/migrations.js");
  migrations.migrate();
  persist = await import("../src/persist/metadata.js");
  projection = await import("../src/library/catalog-projection.js");
});

after(() => {
  dbmod?.closeDb();
  fs.rmSync(stateDirectory, { recursive: true, force: true });
});

const at = "2026-12-11T12:00:00.000Z";

function group(
  mediaType: CatalogGroup["mediaType"],
  kind: string,
  id: string,
  name: string,
  fileCount: number,
  lastAddedAt = at,
): CatalogGroup {
  return {
    mediaType,
    subjectKind: kind,
    subjectId: id,
    subjectName: name,
    fileCount,
    totalBytes: fileCount * 100,
    qualityLabels: ["flac-24"],
    firstAddedAt: lastAddedAt,
    lastAddedAt,
  };
}

function metadata(
  catalogKey: string,
  mediaType: SubjectMetadataRecord["mediaType"],
  kind: string,
  id: string,
  name: string,
  state: SubjectMetadataRecord["state"] = "online",
): SubjectMetadataRecord {
  return {
    catalogKey,
    mediaType,
    subjectKind: kind,
    subjectId: id,
    name,
    sortName: null,
    year: 2024,
    overview: "Overview",
    provider: "tmdb",
    providerId: "1",
    poster: { kind: "provider", provider: "tmdb", id: "1", size: "w342", source: "tmdb" },
    backdrop: null,
    details: null,
    artwork: [],
    localNfoPath: null,
    localArt: [],
    provenance: { name: "tmdb" },
    state,
    fetchedAt: at,
    updatedAt: at,
  };
}

function policy(
  catalogKey: string,
  mediaType: SubjectPolicyRecord["mediaType"],
  kind: string,
  id: string,
  tracking: SubjectPolicyRecord["tracking"],
): SubjectPolicyRecord {
  return {
    catalogKey,
    mediaType,
    subjectKind: kind,
    subjectId: id,
    tracking,
    favourite: tracking === "all",
    priority: tracking === "all" ? 5 : 0,
    origin: "manual",
    reason: null,
    createdAt: at,
    updatedAt: at,
    updatedBy: "test",
  };
}

test("a movie key is its media type and subject identity", () => {
  assert.equal(catalogKeyOf("movie", "movie", "tmdb:603"), "movie:movie:tmdb:603");
  assert.equal(catalogKeyOf("music", "release", "release:abc"), "music:release:release:abc");
});

test("a TV episode key collapses to the series, including absolute numbering", () => {
  assert.equal(catalogKeyOf("tv", "episode", "tvdb:81189:s1e2"), "tv:series:tvdb:81189");
  assert.equal(catalogKeyOf("tv", "episode", "tvdb:81189:s1e2,3"), "tv:series:tvdb:81189");
  assert.equal(catalogKeyOf("tv", "episode", "tvdb:81189:absolute-5"), "tv:series:tvdb:81189");
  assert.equal(catalogKeyOf("tv", "series", "tvdb:81189"), "tv:series:tvdb:81189");
});

test("status keeps a never policy visible even when files exist", () => {
  assert.equal(catalogStatusOf({ fileCount: 2, wantedCount: 0, tracking: "never" }), "never");
  assert.equal(catalogStatusOf({ fileCount: 2, wantedCount: 1, tracking: "all" }), "partial");
  assert.equal(catalogStatusOf({ fileCount: 2, wantedCount: 0, tracking: "owned" }), "owned");
  assert.equal(catalogStatusOf({ fileCount: 0, wantedCount: 1, tracking: "owned" }), "wanted");
  assert.equal(catalogStatusOf({ fileCount: 0, wantedCount: 0, tracking: "all" }), "wanted");
});

test("the catalog merges placements, wanted items, policies and metadata", () => {
  const movieKey = catalogKeyOf("movie", "movie", "tmdb:603");
  const missingKey = catalogKeyOf("movie", "movie", "tmdb:999");
  const neverKey = catalogKeyOf("movie", "movie", "tmdb:111");
  const page = buildCatalog({
    groups: [
      group("movie", "movie", "tmdb:603", "The Matrix", 1),
      group("movie", "movie", "tmdb:111", "A Film", 1),
    ],
    wanted: [
      {
        mediaType: "movie",
        subjectKind: "movie",
        subjectId: "tmdb:603",
        subjectName: "The Matrix",
        state: "wanted",
        updatedAt: at,
      } satisfies CatalogWantedItem,
    ],
    policies: [
      policy(neverKey, "movie", "movie", "tmdb:111", "never"),
      policy(missingKey, "movie", "movie", "tmdb:999", "all"),
    ],
    metadata: [
      metadata(movieKey, "movie", "movie", "tmdb:603", "The Matrix"),
      // Metadata alone is a cache entry, not a card.
      metadata(catalogKeyOf("movie", "movie", "tmdb:404"), "movie", "movie", "tmdb:404", "Ghost"),
    ],
    query: { limit: 10, offset: 0 },
  });

  assert.equal(page.titles.length, 3);
  const byKey = new Map(page.titles.map((title) => [title.catalogKey, title]));
  const matrix = byKey.get(movieKey);
  assert.equal(matrix?.name, "The Matrix");
  assert.equal(matrix?.status, "partial");
  assert.equal(matrix?.poster?.kind, "provider");
  assert.equal(matrix?.metadataState, "online");
  assert.equal(byKey.get(neverKey)?.status, "never");
  assert.equal(byKey.get(neverKey)?.fileCount, 1);
  assert.equal(byKey.get(missingKey)?.status, "wanted");
  assert.equal(byKey.has(catalogKeyOf("movie", "movie", "tmdb:404")), false);

  assert.deepEqual(page.counts, {
    titles: 3,
    owned: 0,
    partial: 1,
    wanted: 1,
    missing: 0,
    never: 1,
  });
});

test("two TV episode groups become one series card", () => {
  const page = buildCatalog({
    groups: [
      group("tv", "episode", "tvdb:81189:s1e1", "Show S01E01", 1, "2026-12-01T00:00:00.000Z"),
      group("tv", "episode", "tvdb:81189:s1e2", "Show S01E02", 1, "2026-12-02T00:00:00.000Z"),
    ],
    wanted: [],
    policies: [],
    metadata: [
      metadata("tv:series:tvdb:81189", "tv", "series", "tvdb:81189", "The Show"),
    ],
    query: { limit: 10, offset: 0 },
  });

  assert.equal(page.titles.length, 1);
  const series = page.titles[0];
  assert.equal(series?.mediaType, "tv");
  assert.equal(series?.subjectKind, "series");
  assert.equal(series?.subjectId, "tvdb:81189");
  assert.equal(series?.fileCount, 2);
  assert.equal(series?.name, "The Show");
  assert.equal(series?.lastAddedAt, "2026-12-02T00:00:00.000Z");
});

test("filters, sorting and pagination operate on the title projection", () => {
  const page = buildCatalog({
    groups: [
      group("music", "release", "release:a", "Alpha", 1, "2026-12-01T00:00:00.000Z"),
      group("music", "release", "release:b", "Beta", 1, "2026-12-02T00:00:00.000Z"),
      group("movie", "movie", "tmdb:1", "Film", 1, "2026-12-03T00:00:00.000Z"),
    ],
    wanted: [],
    policies: [],
    metadata: [],
    query: { mediaType: "music", text: "a", sort: "title", limit: 1, offset: 1 },
  });

  assert.equal(page.titles.length, 1);
  assert.equal(page.titles[0]?.name, "Beta");
  assert.equal(page.page.returned, 1);
  assert.equal(page.counts.titles, 2);
});

function resetCatalogTables(): void {
  const db = dbmod.db();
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
  fs.rmSync(path.join(stateDirectory, "wanted"), { recursive: true, force: true });
}

function addEntry(input: {
  readonly mediaType: CatalogGroup["mediaType"];
  readonly subjectKind: string;
  readonly subjectId: string;
  readonly subjectName: string;
  readonly filePath: string;
  readonly bytes: number;
  readonly recordedAt: string;
  readonly qualityLabel?: string | undefined;
}): void {
  dbmod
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
      input.qualityLabel === undefined ? null : JSON.stringify({ label: input.qualityLabel, rank: 8 }),
    );
}

function writePolicy(
  mediaType: SubjectPolicyRecord["mediaType"],
  subjectKind: string,
  subjectId: string,
  tracking: SubjectPolicyRecord["tracking"],
  priority = 0,
): void {
  persist.writeSubjectPolicy({
    catalogKey: catalogKeyOf(mediaType, subjectKind, subjectId),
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
  readonly mediaType: SubjectMetadataRecord["mediaType"];
  readonly subjectKind: string;
  readonly subjectId: string;
  readonly name: string;
  readonly year: number | null;
  readonly state?: SubjectMetadataRecord["state"] | undefined;
}): void {
  const catalogKey = catalogKeyOf(input.mediaType, input.subjectKind, input.subjectId);
  persist.writeSubjectMetadata({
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
    state: input.state ?? "online",
    fetchedAt: at,
    updatedAt: at,
  });
}

function wantedItem(
  mediaType: CatalogWantedItem["mediaType"],
  subjectKind: string,
  subjectId: string,
  subjectName: string,
): CatalogWantedItem {
  return { mediaType, subjectKind, subjectId, subjectName, state: "wanted", updatedAt: at };
}

function wantedFileRevision(): { revision: string; verifiable: boolean } {
  try {
    const stats = fs.statSync(path.join(stateDirectory, "wanted", "items.json"), {
      bigint: true,
    });
    return {
      revision: `test:${stats.ino}:${stats.size}:${stats.mtimeNs}`,
      verifiable: true,
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { revision: "absent", verifiable: true };
    }
    return { revision: "unreadable", verifiable: false };
  }
}

function liveDeps(wanted: () => readonly CatalogWantedItem[]) {
  return {
    wantedRevision: wantedFileRevision,
    groups: () => persist.selectCatalogGroups(),
    wanted,
    policies: () => persist.selectSubjectPolicies(),
    metadata: () => persist.selectSubjectMetadata(),
  };
}

/** Seven titles covering every status, a TV rollup and a metadata override. */
function seedEveryStatus(): readonly CatalogWantedItem[] {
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
  return [wantedItem("movie", "movie", "tmdb:1", "Alpha")];
}

test("every status is counted the same by the page and the counts pass", () => {
  resetCatalogTables();
  const wanted = seedEveryStatus();
  const page = buildCatalog({
    groups: persist.selectCatalogGroups(),
    wanted,
    policies: persist.selectSubjectPolicies(),
    metadata: persist.selectSubjectMetadata(),
    query: { limit: 100, offset: 0 },
  });

  assert.deepEqual(page.counts, {
    titles: 7,
    owned: 3,
    partial: 1,
    wanted: 1,
    missing: 1,
    never: 1,
  });
  const byKey = new Map(page.titles.map((title) => [title.catalogKey, title]));
  assert.equal(byKey.get("movie:movie:tmdb:1")?.name, "Alpha Prime");
  assert.equal(byKey.get("movie:movie:tmdb:1")?.status, "partial");
  assert.equal(byKey.get("movie:movie:tmdb:3")?.status, "wanted");
  assert.equal(byKey.get("movie:movie:tmdb:4")?.status, "never");
  assert.equal(byKey.get("movie:movie:tmdb:5")?.status, "missing");
  assert.equal(byKey.get("tv:series:tvdb:9")?.fileCount, 2);
  assert.deepEqual(byKey.get("tv:series:tvdb:9")?.qualityLabels, [
    "web-1080p",
    "web-2160p",
  ]);
});

test("the projection answers a page with the same titles, counts and order", () => {
  resetCatalogTables();
  const wanted = seedEveryStatus();
  const deps = liveDeps(() => wanted);
  const queries: readonly CatalogQuery[] = [
    { limit: 2, offset: 0 },
    { limit: 2, offset: 2 },
    { limit: 10, offset: 50 },
    { mediaType: "movie", limit: 10, offset: 0 },
    { status: "wanted", limit: 10, offset: 0 },
    { status: "never", limit: 10, offset: 0 },
    { status: "partial", limit: 10, offset: 0 },
    { text: "alpha", limit: 10, offset: 0 },
    { text: "SHOW", limit: 10, offset: 0 },
    { sort: "title", limit: 3, offset: 1 },
    { sort: "year", limit: 3, offset: 1 },
    { sort: "priority", limit: 3, offset: 1 },
    { sort: "size", limit: 3, offset: 1 },
    { sort: "recent", limit: 3, offset: 1 },
  ];
  for (const query of queries) {
    const expected = buildCatalog({
      groups: persist.selectCatalogGroups(),
      wanted,
      policies: persist.selectSubjectPolicies(),
      metadata: persist.selectSubjectMetadata(),
      query,
    });
    const actual = projection.selectCatalogPage(deps, query);
    assert.deepEqual(actual, expected, `query ${JSON.stringify(query)}`);
  }
});

test("a source write bumps the version and the next read rebuilds", () => {
  resetCatalogTables();
  addEntry({
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:1",
    subjectName: "Alpha",
    filePath: "/library/alpha.mkv",
    bytes: 10,
    recordedAt: at,
  });
  const deps = liveDeps(() => []);
  const first = projection.selectCatalogPage(deps, { limit: 10, offset: 0 });
  assert.equal(first.titles.length, 1);
  const built = persist.selectCatalogProjectionStamp();
  assert.equal(built.builtVersion, built.version);

  addEntry({
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:2",
    subjectName: "Beta",
    filePath: "/library/beta.mkv",
    bytes: 20,
    recordedAt: "2026-12-12T00:00:00.000Z",
  });
  const bumped = persist.selectCatalogProjectionStamp();
  assert.equal(bumped.version, built.version + 1);
  assert.notEqual(bumped.builtVersion, bumped.version);

  const second = projection.selectCatalogPage(deps, { limit: 10, offset: 0 });
  assert.equal(second.titles.length, 2);
  assert.equal(second.titles[0]?.catalogKey, "movie:movie:tmdb:2");
  assert.equal(persist.selectCatalogProjectionStamp().builtVersion, bumped.version);
});

test("a wanted file replacement rebuilds without a SQL trigger", () => {
  resetCatalogTables();
  addEntry({
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:1",
    subjectName: "Alpha",
    filePath: "/library/alpha.mkv",
    bytes: 10,
    recordedAt: at,
  });
  let wanted: CatalogWantedItem[] = [];
  const deps = liveDeps(() => wanted);
  const first = projection.selectCatalogPage(deps, { limit: 10, offset: 0 });
  assert.equal(first.titles.length, 1);
  const before = persist.selectCatalogProjectionStamp();
  assert.equal(before.wantedRevision, "absent");

  fs.mkdirSync(path.join(stateDirectory, "wanted"), { recursive: true });
  fs.writeFileSync(
    path.join(stateDirectory, "wanted", "items.json"),
    JSON.stringify({ version: 1, items: [] }),
  );
  wanted = [wantedItem("movie", "movie", "tmdb:88", "Wanted Film")];

  const second = projection.selectCatalogPage(deps, { limit: 10, offset: 0 });
  assert.equal(second.titles.length, 2);
  const card = second.titles.find((title) => title.catalogKey === "movie:movie:tmdb:88");
  assert.equal(card?.status, "wanted");
  const after = persist.selectCatalogProjectionStamp();
  assert.notEqual(after.wantedRevision, before.wantedRevision);
  assert.equal(after.builtVersion, after.version);
});

test("catalog groups count media files, not sidecar ledger rows", () => {
  resetCatalogTables();
  addEntry({
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:1",
    subjectName: "Alpha",
    filePath: "/library/alpha.mkv",
    bytes: 1000,
    recordedAt: at,
    qualityLabel: "bluray-1080p",
  });
  addEntry({
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:1",
    subjectName: "Alpha",
    filePath: "/library/alpha.nfo",
    bytes: 12,
    recordedAt: at,
  });
  addEntry({
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:1",
    subjectName: "Alpha",
    filePath: "/library/poster.jpg",
    bytes: 34,
    recordedAt: at,
  });

  const groups = persist.selectCatalogGroups();
  assert.equal(groups.length, 1);
  assert.equal(groups[0]?.fileCount, 1);
  assert.equal(groups[0]?.totalBytes, 1000);
  assert.deepEqual(groups[0]?.qualityLabels, ["bluray-1080p"]);
  assert.equal(
    persist.selectLibraryFilePaths({
      mediaType: "movie",
      subjectKind: "movie",
      subjectId: "tmdb:1",
      limit: 10,
    }).length,
    3,
    "the metadata reader still sees the sidecar paths",
  );
});

test("the drawer's aggregate asks about one subject, not every group", () => {
  resetCatalogTables();
  addEntry({
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:1",
    subjectName: "Alpha",
    filePath: "/library/alpha.mkv",
    bytes: 10,
    recordedAt: at,
  });
  addEntry({
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:2",
    subjectName: "Beta",
    filePath: "/library/beta.mkv",
    bytes: 20,
    recordedAt: at,
  });
  addEntry({
    mediaType: "tv",
    subjectKind: "episode",
    subjectId: "tvdb:9:s1e1",
    subjectName: "Show S01E01",
    filePath: "/tv/show-s1e1.mkv",
    bytes: 30,
    recordedAt: at,
  });
  addEntry({
    mediaType: "tv",
    subjectKind: "episode",
    subjectId: "tvdb:10:s1e1",
    subjectName: "Other S01E01",
    filePath: "/tv/other-s1e1.mkv",
    bytes: 40,
    recordedAt: at,
  });

  assert.deepEqual(
    persist.selectCatalogGroups(undefined, "movie:movie:tmdb:1").map((group) => group.subjectId),
    ["tmdb:1"],
  );
  assert.deepEqual(
    persist
      .selectCatalogGroups(undefined, "tv:series:tvdb:9")
      .map((group) => group.subjectId),
    ["tvdb:9:s1e1"],
  );

  const seen: { mediaType?: string; catalogKey?: string }[] = [];
  const seenPolicies: (string | undefined)[] = [];
  const seenMetadata: (string | undefined)[] = [];
  const deps = {
    groups: (mediaType?: CatalogGroup["mediaType"], catalogKey?: string) => {
      seen.push({
        ...(mediaType === undefined ? {} : { mediaType }),
        ...(catalogKey === undefined ? {} : { catalogKey }),
      });
      return persist.selectCatalogGroups(mediaType, catalogKey);
    },
    wanted: () => [],
    policies: (catalogKey?: string) => {
      seenPolicies.push(catalogKey);
      return persist.selectSubjectPolicies(catalogKey);
    },
    metadata: (catalogKey?: string) => {
      seenMetadata.push(catalogKey);
      return persist.selectSubjectMetadata(catalogKey);
    },
  };

  const statements: string[] = [];
  const database = dbmod.db();
  const original = database.prepare.bind(database);
  database.prepare = ((sql: string) => {
    statements.push(sql);
    return original(sql);
  });
  let page: CatalogPage;
  try {
    page = queryCatalog(deps, { catalogKey: "movie:movie:tmdb:1", limit: 1, offset: 0 });
  } finally {
    database.prepare = original;
  }

  assert.equal(seen[0]?.catalogKey, "movie:movie:tmdb:1");
  assert.deepEqual(seenPolicies, ["movie:movie:tmdb:1"]);
  assert.deepEqual(seenMetadata, ["movie:movie:tmdb:1"]);
  assert.equal(page.titles.length, 1);
  assert.equal(page.titles[0]?.catalogKey, "movie:movie:tmdb:1");
  const aggregate = statements.find(
    (sql) =>
      sql.includes("FROM library_entries") &&
      sql.includes("GROUP BY media_type, subject_kind, subject_id"),
  );
  assert.ok(aggregate !== undefined, "the aggregate must still run for the detail read");
  assert.match(aggregate, /catalog_key = \?/);
  assert.equal(
    statements.some((sql) => sql.includes("FROM subject_policies ORDER BY updated_at_ms DESC")),
    false,
    "a detail read must not list every policy",
  );
  assert.equal(
    statements.some((sql) => sql.includes("FROM subject_metadata ORDER BY updated_at_ms DESC")),
    false,
    "a detail read must not list every metadata row",
  );
});

test("operator characters in LIKE filters are literals", () => {
  resetCatalogTables();
  persist.insertMetadataCandidates([
    {
      catalogKey: "movie:movie:tmdb:1",
      mediaType: "movie",
      subjectName: "Percent",
      provider: "tmdb",
      providerId: "1",
      kind: "movie",
      name: "100% Pure",
      originalTitle: null,
      overview: null,
      posterPath: null,
      year: 2001,
      score: 0.5,
      source: "online",
      evidence: {},
      createdAt: at,
    },
    {
      catalogKey: "movie:movie:tmdb:2",
      mediaType: "movie",
      subjectName: "Underscore",
      provider: "tmdb",
      providerId: "2",
      kind: "movie",
      name: "a_b",
      originalTitle: null,
      overview: null,
      posterPath: null,
      year: 2002,
      score: 0.5,
      source: "online",
      evidence: {},
      createdAt: at,
    },
    {
      catalogKey: "movie:movie:tmdb:3",
      mediaType: "movie",
      subjectName: "Plain",
      provider: "tmdb",
      providerId: "3",
      kind: "movie",
      name: "Plain",
      originalTitle: null,
      overview: null,
      posterPath: null,
      year: 2003,
      score: 0.5,
      source: "online",
      evidence: {},
      createdAt: at,
    },
    {
      catalogKey: "movie:movie:tmdb:4",
      mediaType: "movie",
      subjectName: "Backslash",
      provider: "tmdb",
      providerId: "4",
      kind: "movie",
      name: "back\\slash",
      originalTitle: null,
      overview: null,
      posterPath: null,
      year: 2004,
      score: 0.5,
      source: "online",
      evidence: {},
      createdAt: at,
    },
  ]);

  assert.deepEqual(
    persist.selectMetadataCandidates({ text: "%", limit: 10, offset: 0 }).candidates.map((candidate) => candidate.name),
    ["100% Pure"],
  );
  assert.deepEqual(
    persist.selectMetadataCandidates({ text: "_", limit: 10, offset: 0 }).candidates.map((candidate) => candidate.name),
    ["a_b"],
  );
  assert.deepEqual(
    persist.selectMetadataCandidates({ text: "\\", limit: 10, offset: 0 }).candidates.map((candidate) => candidate.name),
    ["back\\slash"],
  );

  addEntry({
    mediaType: "tv",
    subjectKind: "episode",
    subjectId: "tvdb:1000:s1e1",
    subjectName: "Thousand",
    filePath: "/tv/thousand.mkv",
    bytes: 10,
    recordedAt: at,
  });
  addEntry({
    mediaType: "tv",
    subjectKind: "episode",
    subjectId: "tvdb:100%:s1e1",
    subjectName: "Percent series",
    filePath: "/tv/percent.mkv",
    bytes: 20,
    recordedAt: at,
  });
  assert.deepEqual(
    persist.selectLibraryFilePaths({
      mediaType: "tv",
      subjectKind: "episode",
      subjectId: "tvdb:100%",
      limit: 10,
    }),
    ["/tv/percent.mkv"],
  );
});

test("metadata candidates keep the provider title, overview and poster", () => {
  resetCatalogTables();
  persist.insertMetadataCandidates([
    {
      catalogKey: "tv:series:folder:clarksons-farm",
      mediaType: "tv",
      subjectName: "Clarksons Farm",
      provider: "tmdb",
      providerId: "117648",
      kind: "series",
      name: "Clarksons gård",
      originalTitle: "Clarkson's Farm",
      overview: "A year on the farm.",
      posterPath: "/clarksons.jpg",
      year: 2021,
      score: 0,
      source: "online",
      evidence: { query: "Clarksons Farm" },
      createdAt: at,
    },
  ]);
  const stored = persist.selectMetadataCandidates({
    catalogKey: "tv:series:folder:clarksons-farm",
    limit: 1,
    offset: 0,
  }).candidates[0];
  assert.equal(stored?.originalTitle, "Clarkson's Farm");
  assert.equal(stored?.overview, "A year on the farm.");
  assert.equal(stored?.posterPath, "/clarksons.jpg");
});
