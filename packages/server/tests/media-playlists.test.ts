import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const stateDir = fs.mkdtempSync(path.join(process.cwd(), ".tmp-media-playlists-"));
process.env.OVERTURE_STATE_DIR = stateDir;
process.env.FREEBOOTARR_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type Core = typeof import("@freebootarr/core");
type MediaPlaylists = typeof import("../src/media-playlists.js");
let core: Core;
let mediaPlaylists: MediaPlaylists;

const NOW = "2026-12-16T12:00:00.000Z";

before(async () => {
  core = await import("@freebootarr/core");
  core.migrate();
  mediaPlaylists = await import("../src/media-playlists.js");
});

after(() => {
  core.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

function settings(enabled: boolean): import("@freebootarr/core").Settings {
  const base = core.effectiveSettings();
  return {
    ...base,
    general: { ...base.general, timezone: "UTC" },
    import: { ...base.import, library_root: "/music" },
    playlists: { ...base.playlists, enabled },
  };
}

function fakePort(events: string[]): import("@freebootarr/core").MediaServerPort {
  let created = 0;
  return {
    test: async () => undefined,
    refreshLibrary: async () => undefined,
    search: async () => [],
    item: async () => null,
    recentlyAdded: async () => [],
    users: async () => [{ id: "admin-id", name: "Admin", isAdministrator: true }],
    playlists: {
      list: async () => [],
      entries: async () => null,
      create: async (_userId, input) => {
        created += 1;
        events.push(`create:${input.name}`);
        return { id: `pl-${created}` };
      },
      addItems: async () => undefined,
      removeItems: async () => undefined,
      deletePlaylist: async () => undefined,
      findAlbum: async () => null,
    },
  };
}

function context(created: { events: { type: string; payload: Record<string, unknown> }[] }) {
  return {
    now: Date.parse(NOW),
    signal: new AbortController().signal,
    log: { info: () => undefined, warn: () => undefined, error: () => undefined },
    emit: (type: string, payload?: Record<string, unknown>) => {
      created.events.push({ type, payload: payload ?? {} });
    },
  } as unknown as import("@freebootarr/core").JobContext;
}

test("the media-playlists job is truthfully unwired while playlists.enabled is off", async () => {
  const handler = mediaPlaylists.createMediaPlaylistsHandler({
    settings: settings(false),
    targets: () => ({ targets: [], skipped: [] }),
    backfill: () => 0,
  });
  const summary = (await handler(context({ events: [] }))) as import("../src/media-playlists.js").MediaPlaylistsJobSummary;
  assert.equal(summary.wired, false);
  assert.match(summary.reason ?? "", /playlists\.enabled/);
});

test("the media-playlists job is unwired when no enabled media server supports playlists", async () => {
  const handler = mediaPlaylists.createMediaPlaylistsHandler({
    settings: settings(true),
    targets: () => ({ targets: [], skipped: [] }),
    backfill: () => 0,
  });
  const summary = (await handler(context({ events: [] }))) as import("../src/media-playlists.js").MediaPlaylistsJobSummary;
  assert.equal(summary.wired, false);
  assert.match(summary.reason ?? "", /no enabled media server/);
});

test("the media-playlists job applies the sync, runs the discovery backfill and emits an event", async () => {
  const calls: string[] = [];
  let backfilled = 0;
  const handler = mediaPlaylists.createMediaPlaylistsHandler({
    settings: settings(true),
    now: () => NOW,
    targets: () => ({
      targets: [
        {
          id: "jellyfin-1",
          name: "Jellyfin",
          implementation: "jellyfin",
          playlistUserId: null,
          port: fakePort(calls),
        },
      ],
      skipped: [],
    }),
    backfill: () => {
      backfilled += 1;
      return 0;
    },
  });
  const events: { type: string; payload: Record<string, unknown> }[] = [];
  const summary = (await handler(context({ events }))) as import("../src/media-playlists.js").MediaPlaylistsJobSummary;
  assert.equal(summary.wired, true);
  assert.equal(summary.created, 1);
  assert.equal(summary.errors, 0);
  assert.equal(backfilled, 1);
  assert.deepEqual(calls, ["create:New this month"]);
  assert.equal(events.length, 1);
  assert.equal(events[0]?.type, "media.playlists.synced");
  assert.equal(events[0]?.payload.created, 1);
});

test("backfillDiscoveryImports records legacy discovery imports from the wanted store", async () => {
  const now = "2026-12-10T10:00:00.000Z";
  core.db()
    .prepare(
      `INSERT INTO decisions (id, at_ms, media_type, subject_kind, subject_id, subject_name, action, outcome)
       VALUES (9500, epoch_ms(?), 'music', 'release', 'deezer:legacy', 'Legacy — Album', 'grab', 'approved')`,
    )
    .run(now);
  core.insertLibraryRows([
    {
      recordedAt: now,
      decidedAt: now,
      decisionId: 9500,
      origin: "import",
      mediaType: "music",
      subjectKind: "release",
      subjectId: "deezer:legacy",
      subjectName: "Legacy — Album",
      path: "/music/Legacy/Album (2026)/01 - Song.flac",
      sizeBytes: 1024,
      placedHow: "copy",
      qualityJson: null,
      componentsJson: null,
      revisionJson: null,
      updatedAt: now,
    },
  ]);
  const wantedDir = path.join(stateDir, "wanted");
  fs.mkdirSync(wantedDir, { recursive: true });
  fs.writeFileSync(
    path.join(wantedDir, "items.json"),
    JSON.stringify({
      version: 1,
      items: [
        {
          id: core.wantedId("music.release", "deezer:legacy"),
          domainId: "music.release",
          mediaType: "music",
          subjectKind: "release",
          subjectId: "deezer:legacy",
          subjectName: "Legacy — Album",
          state: "imported",
          reason: null,
          createdAt: now,
          updatedAt: now,
          runId: "run-old",
        },
      ],
    }),
  );
  const additions = await import("../src/discovery-additions.js");
  assert.equal(additions.backfillDiscoveryImports(), 1);
  assert.equal(additions.backfillDiscoveryImports(), 0);
  const row = core.db()
    .prepare("SELECT decision_id, subject_id, discovery_run_id FROM music_discovery_additions WHERE decision_id = 9500")
    .get() as { decision_id: number; subject_id: string; discovery_run_id: string } | undefined;
  assert.deepEqual(row === undefined ? null : { ...row }, {
    decision_id: 9500,
    subject_id: "deezer:legacy",
    discovery_run_id: "run-old",
  });
});
