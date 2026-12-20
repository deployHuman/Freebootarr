/**
 * The library route, mounted the way the parent mounts it.
 *
 * `app.ts` belongs to another workstream, so the test builds the same router
 * around `handleLibrary` that the app will: the same URL parsing, the same
 * error envelope. The source is a port fake rather than the database — the
 * SQL is tested in `packages/core/tests/library.test.ts`, and this test owns
 * the HTTP contract (status codes, envelope, query parsing, pass-through).
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

import type { LibraryDeps, LibraryRow } from "../src/library.js";

const QUALITY = { raterId: "tv-ladder", raterVersion: 1, rank: 3, label: "WEB 1080p" };

const ROWS: LibraryRow[] = [
  {
    id: 1,
    recordedAt: "2026-12-04T21:00:00.000Z",
    decidedAt: "2026-12-04T20:59:00.000Z",
    decisionId: 11,
    origin: "import" as const,
    mediaType: "tv",
    subjectKind: "episode",
    subjectId: "show-s01e01",
    subjectName: "Show",
    path: "/library/Show/Season 01/Show - S01E01.mkv",
    sizeBytes: 4096,
    placedHow: "link",
    quality: QUALITY,
    components: null,
    revision: null,
    updatedAt: null,
  },
  {
    id: 2,
    recordedAt: "2026-12-04T21:01:00.000Z",
    decidedAt: "2026-12-04T21:00:30.000Z",
    decisionId: 12,
    origin: "import" as const,
    mediaType: "tv",
    subjectKind: "episode",
    subjectId: "show-s01e02",
    subjectName: "Show",
    path: "/library/Show/Season 01/Show - S01E02.mkv",
    sizeBytes: 2048,
    placedHow: "copy",
    quality: { ...QUALITY, label: "WEB 720p", rank: 2 },
    components: null,
    revision: null,
    updatedAt: null,
  },
  {
    id: 3,
    recordedAt: "2026-12-04T21:02:00.000Z",
    decidedAt: "2026-12-04T21:01:30.000Z",
    decisionId: 13,
    origin: "import" as const,
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "another-movie-2024",
    subjectName: "Another Movie",
    path: "/library/Movies/Another Movie (2024)/Another Movie.mkv",
    sizeBytes: 8192,
    placedHow: "move",
    quality: null,
    components: null,
    revision: null,
    updatedAt: null,
  },
  {
    id: 4,
    recordedAt: "2026-12-04T21:03:00.000Z",
    decidedAt: "2026-12-04T21:02:30.000Z",
    decisionId: 14,
    origin: "import" as const,
    mediaType: "music",
    subjectKind: "release",
    subjectId: "mbid-release-1",
    subjectName: "The Band — First Album",
    path: "/library/Music/The Band/First Album/01 - One.flac",
    sizeBytes: 900,
    placedHow: "link",
    quality: { raterId: "music-ladder", raterVersion: 1, rank: 2, label: "FLAC 16/44.1" },
    components: null,
    revision: null,
    updatedAt: null,
  },
];

let lastQuery: unknown = null;

const deps: LibraryDeps = {
  list(query) {
    lastQuery = query;
    const limit = query.limit ?? 100;
    const offset = query.offset ?? 0;
    const text = query.text?.toLowerCase();
    const quality = query.quality?.toLowerCase();

    const entries = ROWS.filter((row) => {
      if (query.mediaType !== undefined && row.mediaType !== query.mediaType) return false;
      if (text !== undefined) {
        const haystack = `${row.subjectName}\n${row.subjectId}\n${row.path}`.toLowerCase();
        if (!haystack.includes(text)) return false;
      }
      if (quality !== undefined && row.quality?.label.toLowerCase() !== quality) return false;
      return true;
    });

    return {
      entries: [...entries].sort((left, right) => right.id - left.id).slice(offset, offset + limit),
      limit,
      offset,
    };
  },
  get(id) {
    return ROWS.find((row) => row.id === id) ?? null;
  },
  stats() {
    const byMediaType = { music: 0, movie: 0, tv: 0 };
    const byQuality = new Map<string, number>();
    for (const row of ROWS) {
      byMediaType[row.mediaType] += 1;
      if (row.quality !== null) {
        byQuality.set(row.quality.label, (byQuality.get(row.quality.label) ?? 0) + 1);
      }
    }
    return {
      total: ROWS.length,
      byMediaType,
      byQuality: [...byQuality.entries()].map(([label, count]) => ({ label, count })),
    };
  },
};

type LibraryModule = typeof import("../src/library.js");
type HttpModule = typeof import("../src/http.js");

let library: LibraryModule;
let httpModule: HttpModule;
let server: http.Server;
let base: string;

before(async () => {
  library = await import("../src/library.js");
  httpModule = await import("../src/http.js");

  const createRouter = (): http.RequestListener => (request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    try {
      if (library.handleLibrary(request, response, url, url.pathname, request.method ?? "GET", deps)) {
        return;
      }
      httpModule.send(response, 404, { error: { message: "not found" } });
    } catch (error) {
      if (response.headersSent) {
        response.destroy();
        return;
      }
      if (error instanceof httpModule.HttpError) {
        httpModule.send(response, error.status, { error: { message: error.message } });
        return;
      }
      httpModule.send(response, 500, { error: { message: "internal error" } });
    }
  };

  server = http.createServer(createRouter());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  base = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

interface Reply {
  status: number;
  data: any;
  allow?: string | undefined;
}

async function call(route: string, init?: RequestInit): Promise<Reply> {
  const response = await fetch(`${base}${route}`, init);
  const data = (await response.json());
  return {
    status: response.status,
    data,
    allow: response.headers.get("allow") ?? undefined,
  };
}

test("the list answers the row contract and the page it applied", async () => {
  const { status, data } = await call("/api/library");
  assert.equal(status, 200);
  assert.equal(data.entries.length, 4);
  assert.deepEqual(data.page, { limit: 100, offset: 0, returned: 4 });

  // Field by field: a new field on the record must not leak by default.
  assert.deepEqual(Object.keys(data.entries[0]).sort(), [
    "components",
    "decidedAt",
    "decisionId",
    "id",
    "mediaType",
    "origin",
    "path",
    "placedHow",
    "quality",
    "recordedAt",
    "revision",
    "sizeBytes",
    "subjectId",
    "subjectKind",
    "subjectName",
    "updatedAt",
  ]);
  assert.deepEqual(
    data.entries[0].quality,
    { raterId: "music-ladder", raterVersion: 1, rank: 2, label: "FLAC 16/44.1" },
    "newest first, quality included",
  );
  assert.deepEqual(data.entries[3].quality, QUALITY);
});

test("filters are parsed once and passed through, not re-invented", async () => {
  const { status, data } = await call(
    "/api/library?mediaType=tv&q=show&quality=WEB+1080p",
  );
  assert.equal(status, 200);
  assert.equal(data.entries.length, 1);
  assert.equal(data.entries[0].id, 1);
  assert.deepEqual(lastQuery, {
    mediaType: "tv",
    text: "show",
    quality: "WEB 1080p",
    limit: undefined,
    offset: undefined,
  });

  // An empty parameter is absence, not an empty filter.
  await call("/api/library?q=&quality=");
  assert.deepEqual(lastQuery, {
    mediaType: undefined,
    text: undefined,
    quality: undefined,
    limit: undefined,
    offset: undefined,
  });
});

test("pagination is the record's answer, and nonsense is a 400", async () => {
  const { status, data } = await call("/api/library?limit=2&offset=1");
  assert.equal(status, 200);
  assert.deepEqual(data.page, { limit: 2, offset: 1, returned: 2 });
  assert.deepEqual(
    data.entries.map((entry: { id: number }) => entry.id),
    [3, 2],
  );

  assert.equal((await call("/api/library?limit=0")).status, 400);
  assert.equal((await call("/api/library?limit=abc")).status, 400);
  assert.equal((await call("/api/library?offset=-1")).status, 400);
  assert.equal((await call("/api/library?mediaType=book")).status, 400);
});

test("stats agree with the list", async () => {
  const list = await call("/api/library");
  const { status, data } = await call("/api/library/stats");

  assert.equal(status, 200);
  assert.equal(data.stats.total, list.data.entries.length);
  assert.deepEqual(data.stats.byMediaType, { music: 1, movie: 1, tv: 2 });
  assert.equal(
    Object.values(data.stats.byMediaType as Record<string, number>).reduce(
      (sum, count) => sum + count,
      0,
    ),
    data.stats.total,
  );
  assert.equal(
    (data.stats.byQuality as { count: number }[]).reduce((sum, row) => sum + row.count, 0),
    3,
    "three rows carry a quality; the movie recorded none",
  );
});

test("one entry by id, and absence is a 404 rather than an empty entry", async () => {
  const found = await call("/api/library/2");
  assert.equal(found.status, 200);
  assert.equal(found.data.entry.id, 2);
  assert.equal(found.data.entry.path, "/library/Show/Season 01/Show - S01E02.mkv");

  assert.equal((await call("/api/library/999")).status, 404);
  assert.equal((await call("/api/library/abc")).status, 400);
  assert.equal((await call("/api/library/1e3")).status, 400);
  assert.equal((await call("/api/library/0")).status, 400);
  assert.equal((await call("/api/library/1/extra")).status, 404);
});

test("the library is read-only over HTTP", async () => {
  const response = await call("/api/library", { method: "POST", body: "{}" });
  assert.equal(response.status, 405);
  assert.equal(response.allow, "GET");

  const stats = await call("/api/library/stats", { method: "DELETE" });
  assert.equal(stats.status, 405);
});

test("a path beside the library is not the library", async () => {
  const response = await call("/api/libraryx");
  assert.equal(response.status, 404);
  assert.deepEqual(response.data, { error: { message: "not found" } });
});
