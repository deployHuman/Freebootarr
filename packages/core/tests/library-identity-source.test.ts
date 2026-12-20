/**
 * The external identity source: Lidarr's own record, read and reused.
 *
 * The source maps by a file's relative path under the app's root folder, because
 * the two containers usually mount the same bytes at different prefixes. A
 * source that is down is a warning, never a failed scan.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { flac, write } from "./support-media.js";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-identity-"));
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

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function lidarrFetch(wantedPath: string): (input: string) => Promise<Response> {
  return async (input) => {
    const url = new URL(input);
    if (url.pathname === "/api/v1/rootfolder") {
      return response([{ path: wantedPath }]);
    }
    if (url.pathname === "/api/v1/artist") {
      return response([
        { id: 1, artistName: "Artist", path: `${wantedPath}/Artist` },
      ]);
    }
    if (url.pathname === "/api/v1/album") {
      return response([
        {
          id: 10,
          title: "Album",
          foreignAlbumId: "group-1",
          releases: [
            { foreignReleaseId: "release-1", title: "Album", monitored: true },
          ],
        },
      ]);
    }
    if (url.pathname === "/api/v1/trackfile") {
      return response([
        { albumId: 10, path: `${wantedPath}/Artist/Album/01 - One.flac` },
        { albumId: 10, path: "/elsewhere/Artist/Album/02 - Two.flac" },
      ]);
    }
    return response({ error: "not found" }, 404);
  };
}

test("relativeToRoot picks the longest matching root", () => {
  assert.equal(
    core.relativeToRoot(["/music", "/music/Artist"], "/music/Artist/Album/01.flac"),
    "Album/01.flac",
  );
  assert.equal(core.relativeToRoot(["/music"], "/music"), null);
  assert.equal(core.relativeToRoot(["/music"], "/other/file.flac"), null);
});

test("Lidarr's track files become relative confirmed identities", async () => {
  const source = core.createLidarrIdentitySource({
    baseUrl: "http://lidarr.lan:8686",
    apiKey: "test-lidarr-key",
    concurrency: 2,
    maxArtists: 10,
    timeoutMs: 5_000,
    fetch: lidarrFetch("/music"),
  });
  const result = await source.load();
  assert.deepEqual(result.warnings, []);
  assert.equal(result.stats.artists, 1);
  assert.equal(result.stats.trackFiles, 2);
  assert.equal(result.stats.unmapped, 1);
  assert.deepEqual(result.entries, [
    {
      relativePath: "Artist/Album/01 - One.flac",
      mediaType: "music",
      subject: { kind: "release", id: "release-1", name: "Album" },
      reason: "lidarr-trackfile",
    },
  ]);
});

test("a Lidarr that cannot answer is a warning, not a failure", async () => {
  const source = core.createLidarrIdentitySource({
    baseUrl: "http://lidarr.lan:8686",
    apiKey: "test-lidarr-key",
    concurrency: 1,
    maxArtists: 10,
    timeoutMs: 5_000,
    fetch: (async () => response({ error: "nope" }, 500)),
  });
  const result = await source.load();
  assert.deepEqual(result.entries, []);
  assert.ok(result.warnings.some((warning) => warning.startsWith("lidarr-unavailable:")));
});

test("a scan trusts the external record as rung 1", async () => {
  const musicRoot = path.join(stateDir, "music");
  write(path.join(musicRoot, "Artist", "Album", "01 - One.flac"), flac({}));
  const scan = await core.runLibraryScan(
    { roots: [{ path: musicRoot, mediaType: "music" }] },
    {
      identitySource: {
        async load() {
          return {
            entries: [
              {
                relativePath: "Artist/Album/01 - One.flac",
                mediaType: "music",
                subject: { kind: "release", id: "release-1", name: "Album" },
                reason: "lidarr-trackfile",
              },
            ],
            warnings: [],
            stats: { artists: 1, trackFiles: 1, unmapped: 0 },
          };
        },
      },
    },
  );
  const page = core.getLibraryScanPage(scan.id, { limit: 10 });
  const item = page?.items[0];
  assert.equal(item?.confidence, "confirmed");
  assert.equal(item?.rung, 1);
  assert.equal(item?.reason, "lidarr-trackfile");
  assert.equal(item?.subject?.id, "release-1");
});
