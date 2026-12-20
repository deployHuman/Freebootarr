import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { closeDb, migrate } from "@freebootarr/core";

import type {
  LibraryAdoptResult,
  LibraryEntry,
  LibraryScan,
  LibraryScanPage,
  MetadataRefreshReport,
} from "@freebootarr/core";
import { autoImportScan } from "../src/library-auto-import.js";

const NOW = "2026-12-17T10:00:00.000Z";
const state = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-auto-import-"));
process.env.OVERTURE_DB = path.join(state, "app.db");
after(() => {
  closeDb();
  fs.rmSync(state, { recursive: true, force: true });
});
migrate();

function entry(mediaType: "movie" | "music"): LibraryEntry {
  return {
    id: mediaType === "movie" ? 1 : 2,
    recordedAt: NOW,
    decidedAt: null,
    decisionId: null,
    origin: "adopted",
    mediaType,
    subjectKind: mediaType === "movie" ? "movie" : "release-group",
    subjectId: mediaType === "movie" ? "tmdb:603" : "rg-abbey",
    subjectName: mediaType === "movie" ? "The Matrix" : "Abbey Road",
    path: mediaType === "movie" ? "/movies/The Matrix.mkv" : "/music/Abbey Road/01.flac",
    sizeBytes: 10,
    placedHow: "adopted",
    quality: null,
    components: null,
    revision: null,
    updatedAt: null,
  } as unknown as LibraryEntry;
}

test("scan auto-import refreshes new media and targets NFO/artwork writes at the new screen titles", async () => {
  const scan = { id: "scan-1", state: "done" } as unknown as LibraryScan;
  const page = {
    scan,
    items: [
      { id: 1, action: "adopt", subject: { id: "tmdb:603", name: "The Matrix" } },
      { id: 2, action: "adopt", subject: { id: "rg-abbey", name: "Abbey Road" } },
    ],
    counts: {},
  } as unknown as LibraryScanPage;
  const refreshedKeys: (readonly string[])[] = [];
  const written: { catalogKeys: readonly string[]; actor: string; at: string }[] = [];
  const adopted: unknown[] = [];

  const result = await autoImportScan(
    scan,
    { autoImport: true },
    {
      page: () => page,
      adopt: async (): Promise<LibraryAdoptResult> => ({
        scanId: "scan-1",
        dryRun: false,
        items: [
          {
            itemId: 1,
            path: "/movies/The Matrix.mkv",
            mediaType: "movie",
            action: "adopted",
            entry: entry("movie"),
            proposed: null,
            code: null,
            message: null,
          },
          {
            itemId: 2,
            path: "/music/Abbey Road/01.flac",
            mediaType: "music",
            action: "adopted",
            entry: entry("music"),
            proposed: null,
            code: null,
            message: null,
          },
        ],
        counts: { adopted: 2, wouldAdopt: 0, alreadyOwned: 0, refused: 0 },
      }),
      refresh: async (options): Promise<MetadataRefreshReport> => {
        refreshedKeys.push(options.catalogKeys ?? []);
        return {
          dryRun: false,
          scanned: 2,
          written: 2,
          local: 1,
          online: 1,
          review: 0,
          missing: 0,
          skipped: 0,
          errors: 0,
          items: [],
        };
      },
      writeScreenMedia: async (input) => {
        written.push(input);
      },
      recordRefreshRun: (input) => {
        adopted.push(input);
      },
      now: () => NOW,
    },
  );

  assert.ok(result);
  assert.deepEqual([...refreshedKeys[0] ?? []].sort(), [
    "movie:movie:tmdb:603",
    "music:release-group:rg-abbey",
  ]);
  assert.equal(written.length, 1);
  assert.deepEqual(written[0]?.catalogKeys, ["movie:movie:tmdb:603"]);
  assert.equal(written[0]?.actor, "core:library");
  assert.equal(written[0]?.at, NOW);
  assert.equal(adopted.length, 1);
});
