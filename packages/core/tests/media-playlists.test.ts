import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-media-playlists-"));
process.env.OVERTURE_STATE_DIR = stateDir;
process.env.FREEBOOTARR_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type Core = typeof import("../src/index.js");
type Settings = import("../src/index.js").Settings;
type MediaServerPort = import("../src/index.js").MediaServerPort;
type MediaServerUser = import("../src/index.js").MediaServerUser;
type MediaPlaylistIntegration = import("../src/index.js").MediaPlaylistIntegration;
type MediaPlaylistsSyncReport = import("../src/index.js").MediaPlaylistsSyncReport;
type MediaPlaylistEntry = import("../src/index.js").MediaPlaylistEntry;

let core: Core;

before(async () => {
  core = await import("../src/index.js");
  core.migrate();
});

after(() => {
  core.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

beforeEach(() => {
  core.closeDb();
  process.env.OVERTURE_DB = path.join(fs.mkdtempSync(path.join(stateDir, "case-")), "app.db");
  core.migrate();
});

const DEC = "2026-12-16T12:00:00.000Z";

function settingsFor(overrides: {
  enabled?: boolean;
  retention?: number;
  discoveryEnabled?: boolean;
  newThisMonthEnabled?: boolean;
  newThisMonthName?: string;
  discoveryTemplate?: string;
  timeZone?: string;
} = {}): Settings {
  const base = core.effectiveSettings();
  return {
    ...base,
    general: { ...base.general, timezone: overrides.timeZone ?? "UTC" },
    import: { ...base.import, library_root: "/music" },
    media: {
      ...base.media,
      music: { ...base.media.music, library_root: "", wanted: base.media.music.wanted },
    },
    playlists: {
      ...base.playlists,
      enabled: overrides.enabled ?? true,
      new_this_month_enabled: overrides.newThisMonthEnabled ?? true,
      new_this_month_name: overrides.newThisMonthName ?? "New this month",
      discovery_enabled: overrides.discoveryEnabled ?? true,
      discovery_name_template: overrides.discoveryTemplate ?? "Discovery — {month} {year}",
      retention_months: overrides.retention ?? 12,
    },
  };
}

interface SeedImport {
  readonly decisionId: number;
  readonly subjectId: string;
  readonly subjectName: string;
  readonly files: readonly string[];
  readonly recordedAt: string;
  readonly discovery?: boolean;
  readonly runId?: string;
  readonly releaseMbid?: string;
}

function seedImport(options: SeedImport): void {
  core.db()
    .prepare(
      `INSERT INTO decisions
         (id, at_ms, media_type, subject_kind, subject_id, subject_name, action, outcome)
       VALUES (?, epoch_ms(?), 'music', 'release', ?, ?, 'grab', 'approved')`,
    )
    .run(options.decisionId, options.recordedAt, options.subjectId, options.subjectName);
  core.insertLibraryRows(
    options.files.map((file) => ({
      recordedAt: options.recordedAt,
      decidedAt: options.recordedAt,
      decisionId: options.decisionId,
      origin: "import" as const,
      mediaType: "music",
      subjectKind: "release",
      subjectId: options.subjectId,
      subjectName: options.subjectName,
      path: `/music/${file}`,
      sizeBytes: 1024,
      placedHow: "copy",
      qualityJson: null,
      componentsJson: null,
      revisionJson: null,
      updatedAt: options.recordedAt,
    })),
  );
  if (options.releaseMbid !== undefined) {
    core.db()
      .prepare(
        `INSERT OR REPLACE INTO music_enrichment
           (catalog_key, media_type, subject_id, root, decision_id, wanted_id, status,
            attempts, next_attempt_at_ms, release_mbid, last_error, enqueued_at_ms, updated_at_ms,
            processed_at_ms, run_id, detail_json)
         VALUES (?, 'music', ?, '/music', ?, NULL, 'done', 1, NULL, ?, NULL, epoch_ms(?), epoch_ms(?), epoch_ms(?), NULL, NULL)`,
      )
      .run(
        `music:release:${options.subjectId}`,
        options.subjectId,
        options.decisionId,
        options.releaseMbid,
        options.recordedAt,
        options.recordedAt,
        options.recordedAt,
      );
  }
  if (options.discovery === true) {
    core.recordMusicDiscoveryAddition({
      decisionId: options.decisionId,
      wantedId: `wanted-${options.decisionId}`,
      subjectId: options.subjectId,
      discoveryRunId: options.runId ?? "run-discovery",
      importedAt: options.recordedAt,
    });
  }
}

interface FakeAlbum {
  readonly albumId: string;
  readonly name: string;
  readonly path: string;
  readonly providerIds: Readonly<Record<string, string>>;
  readonly tracks: readonly { readonly itemId: string; readonly path: string }[];
}

interface FakeRemotePlaylist {
  id: string;
  name: string;
  mediaType: string | null;
  path: string | null;
  entries: MediaPlaylistEntry[];
}

function fakePort(options: {
  users?: readonly MediaServerUser[] | null;
  albums?: Readonly<Record<string, FakeAlbum>>;
} = {}): {
  port: MediaServerPort;
  playlists: Map<string, FakeRemotePlaylist>;
  calls: string[];
} {
  const playlists = new Map<string, FakeRemotePlaylist>();
  const calls: string[] = [];
  const trackPaths = new Map<string, string>();
  for (const album of Object.values(options.albums ?? {})) {
    for (const track of album.tracks) trackPaths.set(track.itemId, track.path);
  }
  let playlistSeq = 0;
  let entrySeq = 0;
  const port: MediaServerPort = {
    test: async () => undefined,
    refreshLibrary: async () => undefined,
    search: async () => [],
    item: async () => null,
    recentlyAdded: async () => [],
    ...(options.users === null
      ? {}
      : { users: async () => options.users ?? [{ id: "admin-id", name: "Admin", isAdministrator: true }] }),
    playlists: {
      list: async (userId) => {
        calls.push(`list:${userId}`);
        return [...playlists.values()].map((playlist) => ({
          id: playlist.id,
          name: playlist.name,
          mediaType: playlist.mediaType,
          itemCount: playlist.entries.length,
          path: playlist.path,
        }));
      },
      entries: async (playlistId) => {
        calls.push(`entries:${playlistId}`);
        const playlist = playlists.get(playlistId);
        return playlist === undefined ? null : playlist.entries.map((entry) => ({ ...entry }));
      },
      create: async (userId, input) => {
        calls.push(`create:${input.name}:${userId}`);
        const id = `pl-${(playlistSeq += 1)}`;
        playlists.set(id, {
          id,
          name: input.name,
          mediaType: input.mediaType === "audio" ? "Audio" : "Video",
          path: `/config/data/playlists/${id}`,
          entries: [],
        });
        return { id };
      },
      addItems: async (playlistId, userId, itemIds) => {
        calls.push(`add:${playlistId}:${itemIds.length}:${userId}`);
        const playlist = playlists.get(playlistId);
        if (playlist === undefined) throw new Error("playlist missing");
        for (const itemId of itemIds) {
          playlist.entries.push({
            entryId: `${playlistId}-e${(entrySeq += 1)}`,
            itemId,
            name: null,
            path: trackPaths.get(itemId) ?? null,
            discNumber: null,
            trackNumber: null,
          });
        }
      },
      removeItems: async (playlistId, entryIds) => {
        calls.push(`remove:${playlistId}:${entryIds.length}`);
        const playlist = playlists.get(playlistId);
        if (playlist === undefined) return;
        playlist.entries = playlist.entries.filter((entry) => !entryIds.includes(entry.entryId));
      },
      deletePlaylist: async (playlistId) => {
        calls.push(`delete:${playlistId}`);
        playlists.delete(playlistId);
      },
      findAlbum: async (_userId, query) => {
        calls.push(`findAlbum:${query.title}`);
        const album = options.albums?.[query.title];
        if (album === undefined) return null;
        return {
          albumId: album.albumId,
          name: album.name,
          path: album.path,
          providerIds: album.providerIds,
          tracks: album.tracks.map((track) => ({
            itemId: track.itemId,
            name: null,
            path: track.path,
            discNumber: null,
            trackNumber: null,
          })),
        };
      },
    },
  };
  return { port, playlists, calls };
}

function integrationOf(
  port: MediaServerPort,
  options: { id?: string; playlistUserId?: string | null } = {},
): MediaPlaylistIntegration {
  return {
    id: options.id ?? "jellyfin-1",
    name: "Jellyfin",
    implementation: "jellyfin",
    playlistUserId: options.playlistUserId ?? null,
    port,
  };
}

function NITROUS_ALBUM(): FakeAlbum {
  return {
    albumId: "album-1",
    name: "NITROUS",
    path: "/media/music/Don Toliver/NITROUS (2026)",
    providerIds: { musicbrainzalbum: "mbid-1" },
    tracks: [
      { itemId: "t1", path: "/media/music/Don Toliver/NITROUS (2026)/01 - CENTERSTAGE.flac" },
      { itemId: "t2", path: "/media/music/Don Toliver/NITROUS (2026)/02 - VOGUE.flac" },
    ],
  };
}

function seedNitrous(discovery = true): void {
  seedImport({
    decisionId: 9001,
    subjectId: "deezer:1162213402",
    subjectName: "Don Toliver — NITROUS",
    files: [
      "Don Toliver/NITROUS (2026)/01 - CENTERSTAGE.flac",
      "Don Toliver/NITROUS (2026)/02 - VOGUE.flac",
    ],
    recordedAt: "2026-12-16T20:00:00.000Z",
    discovery,
    releaseMbid: "mbid-1",
  });
}

function itemsOf(report: MediaPlaylistsSyncReport, integrationIndex = 0) {
  return report.integrations[integrationIndex]?.playlists ?? [];
}

test("month periods use the configured time zone and the name template fills its tokens", () => {
  const december = core.playlistPeriodAt(Date.parse(DEC), "UTC");
  assert.equal(december.key, "2026-12");
  assert.equal(december.label, "December 2026");
  assert.equal(december.start, "2026-12-01T00:00:00.000Z");
  assert.equal(december.end, "2027-01-01T00:00:00.000Z");

  const stockholmNewYear = core.playlistPeriodAt(
    Date.parse("2026-12-31T23:30:00.000Z"),
    "Europe/Stockholm",
  );
  assert.equal(stockholmNewYear.key, "2027-01");
  assert.equal(stockholmNewYear.start, "2026-12-31T23:00:00.000Z");
  assert.equal(stockholmNewYear.end, "2027-01-31T23:00:00.000Z");

  assert.equal(
    core.renderPlaylistName("Discovery — {month} {year}", december),
    "Discovery — December 2026",
  );
  assert.equal(
    core.renderPlaylistName("Discovery {month_number}-{year}", december),
    "Discovery 12-2026",
  );
  assert.throws(() => core.renderPlaylistName("Discovery {bogus}", december), /unknown/);
  assert.throws(() => core.renderPlaylistName("a/b", december), /cannot contain/);
  assert.equal(core.validatePlaylistName("New this month"), null);
  assert.notEqual(core.validatePlaylistName(""), null);
});

test("month keys shift across years and the diff keeps a prefix, removes stale entries and rebuilds on reorder", () => {
  assert.equal(core.shiftPeriodKey("2026-12", -11), "2026-01");
  assert.equal(core.shiftPeriodKey("2026-01", -1), "2025-12");
  assert.equal(core.shiftPeriodKey("2026-12", 1), "2027-01");

  const entry = (entryId: string, itemId: string): MediaPlaylistEntry => ({
    entryId,
    itemId,
    name: null,
    path: null,
    discNumber: null,
    trackNumber: null,
  });

  const empty = core.planPlaylistDiff(["a", "b"], []);
  assert.deepEqual(empty.addItemIds, ["a", "b"]);
  assert.equal(empty.unchanged, false);

  const prefix = core.planPlaylistDiff(["a", "b", "c"], [entry("e1", "a"), entry("e2", "b")]);
  assert.deepEqual(prefix.addItemIds, ["c"]);
  assert.deepEqual(prefix.removeEntryIds, []);
  assert.equal(prefix.rebuild, false);

  const stale = core.planPlaylistDiff(
    ["a", "b"],
    [entry("e1", "a"), entry("e2", "x"), entry("e3", "a")],
  );
  assert.deepEqual(stale.removeEntryIds, ["e2", "e3"]);
  assert.deepEqual(stale.addItemIds, ["b"]);
  assert.equal(stale.rebuild, false);

  const reordered = core.planPlaylistDiff(["a", "b"], [entry("e1", "b"), entry("e2", "a")]);
  assert.equal(reordered.rebuild, true);
  assert.deepEqual(reordered.removeEntryIds, ["e1", "e2"]);
  assert.deepEqual(reordered.addItemIds, ["a", "b"]);

  const gap = core.planPlaylistDiff(["a", "b", "c"], [entry("e1", "b"), entry("e2", "c")]);
  assert.equal(gap.rebuild, true, "a missing item ahead of kept entries needs a rebuild to keep order");

  const same = core.planPlaylistDiff(["a", "b"], [entry("e1", "a"), entry("e2", "b")]);
  assert.equal(same.unchanged, true);
  assert.equal(same.added, 0);
  assert.equal(same.removed, 0);
});

test("a dry run previews creation without touching the server or the database, and apply creates both playlists", async () => {
  seedNitrous();
  const server = fakePort({ albums: { NITROUS: NITROUS_ALBUM() } });
  const settings = settingsFor();
  const events: { type: string; payload: Record<string, unknown> }[] = [];

  const preview = await core.syncMediaPlaylists({
    integrations: [integrationOf(server.port)],
    settings,
    now: DEC,
    dryRun: true,
    actor: "test",
    emit: (type, payload) => events.push({ type, payload }),
  });
  assert.equal(preview.dryRun, true);
  assert.equal(preview.integrations[0]?.status, "preview");
  assert.equal(preview.integrations[0]?.ownerUserId, "admin-id");
  assert.equal(preview.integrations[0]?.ownerSource, "administrator");
  const previewItems = itemsOf(preview);
  assert.deepEqual(
    previewItems.map((item) => [item.kind, item.name, item.action, item.desiredCount, item.addCount]),
    [
      ["new_this_month", "New this month", "create", 2, 2],
      ["discovery_month", "Discovery — December 2026", "create", 2, 2],
    ],
  );
  assert.equal(core.selectMediaPlaylists().length, 0);
  assert.equal(server.playlists.size, 0);
  assert.equal(server.calls.some((call) => call.startsWith("create:")), false);
  assert.equal(events.length, 0, "a dry run emits nothing");

  const applied = await core.syncMediaPlaylists({
    integrations: [integrationOf(server.port)],
    settings,
    now: DEC,
    dryRun: false,
    actor: "test",
    emit: (type, payload) => events.push({ type, payload }),
  });
  assert.equal(applied.integrations[0]?.status, "synced");
  const appliedItems = itemsOf(applied);
  assert.deepEqual(
    appliedItems.map((item) => [item.kind, item.action, item.desiredCount, item.addCount]),
    [
      ["new_this_month", "create", 2, 2],
      ["discovery_month", "create", 2, 2],
    ],
  );
  const names = [...server.playlists.values()].map((playlist) => playlist.name).sort();
  assert.deepEqual(names, ["Discovery — December 2026", "New this month"]);
  const rolling = [...server.playlists.values()].find((p) => p.name === "New this month");
  assert.deepEqual(rolling?.entries.map((entry) => entry.itemId), ["t1", "t2"]);

  const rows = core.selectMediaPlaylists("jellyfin-1");
  assert.equal(rows.length, 2);
  assert.equal(rows.every((row) => row.itemCount === 2 && row.ownerUserId === "admin-id"), true);
  assert.equal(events.length, 1);
  assert.equal(events[0]?.type, "media.playlists.synced");
  assert.equal(events[0]?.payload.created, 2);

  server.calls.length = 0;
  const repeat = await core.syncMediaPlaylists({
    integrations: [integrationOf(server.port)],
    settings,
    now: DEC,
    dryRun: false,
    actor: "test",
  });
  assert.deepEqual(
    itemsOf(repeat).map((item) => [item.action, item.addCount, item.removeCount]),
    [
      ["unchanged", 0, 0],
      ["unchanged", 0, 0],
    ],
  );
  assert.equal(server.calls.some((call) => call.startsWith("create:")), false);
  assert.equal(server.calls.some((call) => call.startsWith("add:")), false);
  assert.equal(server.calls.some((call) => call.startsWith("remove:")), false);
});

test("the sync removes stale entries, appends new imports and rolls the month over", async () => {
  seedNitrous();
  const albums: Record<string, FakeAlbum> = { NITROUS: NITROUS_ALBUM() };
  const server = fakePort({ albums });
  const settings = settingsFor();
  await core.syncMediaPlaylists({
    integrations: [integrationOf(server.port)],
    settings,
    now: DEC,
    dryRun: false,
    actor: "test",
  });
  const rolling = [...server.playlists.values()].find((p) => p.name === "New this month");
  assert.ok(rolling !== undefined);
  await server.port.playlists?.addItems(rolling.id, "admin-id", ["stale-track"]);
  server.calls.length = 0;

  const cleaned = await core.syncMediaPlaylists({
    integrations: [integrationOf(server.port)],
    settings,
    now: DEC,
    dryRun: false,
    actor: "test",
  });
  const rollingUpdate = itemsOf(cleaned).find((item) => item.kind === "new_this_month");
  assert.equal(rollingUpdate?.action, "update");
  assert.equal(rollingUpdate?.removeCount, 1);
  assert.equal(rollingUpdate?.addCount, 0);
  assert.deepEqual(rolling.entries.map((entry) => entry.itemId), ["t1", "t2"]);

  albums["Album Two"] = {
    albumId: "album-2",
    name: "Album Two",
    path: "/media/music/Artist Two/Album Two (2026)",
    providerIds: { musicbrainzalbum: "mbid-2" },
    tracks: [{ itemId: "t3", path: "/media/music/Artist Two/Album Two (2026)/01 - X.flac" }],
  };
  seedImport({
    decisionId: 9002,
    subjectId: "deezer:2",
    subjectName: "Artist Two — Album Two",
    files: ["Artist Two/Album Two (2026)/01 - X.flac"],
    recordedAt: "2026-12-17T10:00:00.000Z",
    discovery: true,
    releaseMbid: "mbid-2",
  });
  const appended = await core.syncMediaPlaylists({
    integrations: [integrationOf(server.port)],
    settings,
    now: DEC,
    dryRun: false,
    actor: "test",
  });
  assert.equal(
    itemsOf(appended).every((item) => item.action === "update" && item.addCount === 1),
    true,
  );
  assert.deepEqual(rolling.entries.map((entry) => entry.itemId), ["t1", "t2", "t3"]);

  albums["Album Three"] = {
    albumId: "album-3",
    name: "Album Three",
    path: "/media/music/Artist Three/Album Three (2027)",
    providerIds: {},
    tracks: [{ itemId: "t4", path: "/media/music/Artist Three/Album Three (2027)/01 - Y.flac" }],
  };
  seedImport({
    decisionId: 9003,
    subjectId: "deezer:3",
    subjectName: "Artist Three — Album Three",
    files: ["Artist Three/Album Three (2027)/01 - Y.flac"],
    recordedAt: "2027-01-02T10:00:00.000Z",
    discovery: true,
    releaseMbid: "mbid-3",
  });
  const january = await core.syncMediaPlaylists({
    integrations: [integrationOf(server.port)],
    settings,
    now: "2027-01-02T12:00:00.000Z",
    dryRun: false,
    actor: "test",
  });
  const januaryItems = itemsOf(january);
  const januaryRolling = januaryItems.find((item) => item.kind === "new_this_month");
  assert.equal(januaryRolling?.action, "update");
  assert.equal(januaryRolling?.removeCount, 3);
  assert.equal(januaryRolling?.addCount, 1);
  assert.deepEqual(rolling.entries.map((entry) => entry.itemId), ["t4"]);
  const januaryDiscovery = januaryItems.find((item) => item.kind === "discovery_month");
  assert.equal(januaryDiscovery?.name, "Discovery — January 2027");
  assert.equal(januaryDiscovery?.action, "create");
  assert.equal(januaryDiscovery?.desiredCount, 1);
});

test("retention prunes only tracked discovery playlists older than the kept months", async () => {
  seedNitrous();
  const server = fakePort({ albums: { NITROUS: NITROUS_ALBUM() } });
  const settings = settingsFor();
  await core.syncMediaPlaylists({
    integrations: [integrationOf(server.port)],
    settings,
    now: DEC,
    dryRun: false,
    actor: "test",
  });
  const discovery = [...server.playlists.values()].find((p) => p.name.startsWith("Discovery"));
  assert.ok(discovery !== undefined);
  server.calls.length = 0;

  const february = settingsFor({ retention: 1 });
  const preview = await core.syncMediaPlaylists({
    integrations: [integrationOf(server.port)],
    settings: february,
    now: "2027-02-02T12:00:00.000Z",
    dryRun: true,
    actor: "test",
  });
  const previewDelete = itemsOf(preview).find((item) => item.action === "delete");
  assert.equal(previewDelete?.name, "Discovery — December 2026");
  assert.equal(server.calls.some((call) => call.startsWith("delete:")), false);
  assert.equal(core.selectMediaPlaylists("jellyfin-1").length, 2);

  const applied = await core.syncMediaPlaylists({
    integrations: [integrationOf(server.port)],
    settings: february,
    now: "2027-02-02T12:00:00.000Z",
    dryRun: false,
    actor: "test",
  });
  const deleted = itemsOf(applied).filter((item) => item.action === "delete");
  assert.equal(deleted.length, 1);
  assert.equal(server.playlists.has(discovery.id), false);
  const rows = core.selectMediaPlaylists("jellyfin-1");
  assert.deepEqual(rows.map((row) => row.kind), ["new_this_month"]);
});

test("owner resolution defaults to the administrator, honours the setting and names bad configured accounts", async () => {
  seedNitrous();
  const users: MediaServerUser[] = [
    { id: "admin-id", name: "Admin", isAdministrator: true },
    { id: "other-id", name: "Other" },
  ];
  const server = fakePort({ users, albums: { NITROUS: NITROUS_ALBUM() } });
  const settings = settingsFor();

  const byAdmin = await core.syncMediaPlaylists({
    integrations: [integrationOf(server.port)],
    settings,
    now: DEC,
    dryRun: true,
    actor: "test",
  });
  assert.equal(byAdmin.integrations[0]?.ownerUserId, "admin-id");
  assert.equal(byAdmin.integrations[0]?.ownerSource, "administrator");

  const configured = await core.syncMediaPlaylists({
    integrations: [integrationOf(server.port, { playlistUserId: "other" })],
    settings,
    now: DEC,
    dryRun: true,
    actor: "test",
  });
  assert.equal(configured.integrations[0]?.ownerUserId, "other-id");
  assert.equal(configured.integrations[0]?.ownerName, "Other");
  assert.equal(configured.integrations[0]?.ownerSource, "setting");

  const missing = await core.syncMediaPlaylists({
    integrations: [integrationOf(server.port, { playlistUserId: "nobody" })],
    settings,
    now: DEC,
    dryRun: true,
    actor: "test",
  });
  assert.equal(missing.integrations[0]?.status, "error");
  assert.match(missing.integrations[0]?.message ?? "", /not an account/);

  const noAdmin = fakePort({
    users: [
      { id: "u1", name: "One" },
      { id: "u2", name: "Two" },
    ],
    albums: { NITROUS: NITROUS_ALBUM() },
  });
  const ambiguous = await core.syncMediaPlaylists({
    integrations: [integrationOf(noAdmin.port)],
    settings,
    now: DEC,
    dryRun: true,
    actor: "test",
  });
  assert.equal(ambiguous.integrations[0]?.status, "error");
  assert.match(ambiguous.integrations[0]?.message ?? "", /no administrator/);

  const single = fakePort({
    users: [{ id: "solo", name: "Solo" }],
    albums: { NITROUS: NITROUS_ALBUM() },
  });
  const bySingle = await core.syncMediaPlaylists({
    integrations: [integrationOf(single.port)],
    settings,
    now: DEC,
    dryRun: true,
    actor: "test",
  });
  assert.equal(bySingle.integrations[0]?.ownerUserId, "solo");
  assert.equal(bySingle.integrations[0]?.ownerSource, "single-user");
});

test("albums the server does not hold yet are reported pending and retried on the next sync", async () => {
  seedNitrous();
  const server = fakePort({ albums: {} });
  const preview = await core.syncMediaPlaylists({
    integrations: [integrationOf(server.port)],
    settings: settingsFor(),
    now: DEC,
    dryRun: true,
    actor: "test",
  });
  const items = itemsOf(preview);
  const rolling = items.find((item) => item.kind === "new_this_month");
  assert.equal(rolling?.pendingAlbums, 1);
  assert.equal(rolling?.pendingFiles, 2);
  assert.equal(rolling?.desiredCount, 0);
  const discovery = items.find((item) => item.kind === "discovery_month");
  assert.equal(discovery?.action, "skipped");
  assert.equal(discovery?.pendingAlbums, 1);
});

test("sidecar files recorded beside an import are not playlist tracks", async () => {
  seedImport({
    decisionId: 9300,
    subjectId: "deezer:sidecar",
    subjectName: "Don Toliver — NITROUS",
    files: [
      "Don Toliver/NITROUS (2026)/01 - CENTERSTAGE.flac",
      "Don Toliver/NITROUS (2026)/02 - VOGUE.flac",
      "Don Toliver/NITROUS (2026)/cover.jpg",
      "Don Toliver/NITROUS (2026)/album.nfo",
    ],
    recordedAt: "2026-12-16T20:00:00.000Z",
    discovery: true,
    releaseMbid: "mbid-1",
  });
  const server = fakePort({ albums: { NITROUS: NITROUS_ALBUM() } });
  const preview = await core.syncMediaPlaylists({
    integrations: [integrationOf(server.port)],
    settings: settingsFor(),
    now: DEC,
    dryRun: true,
    actor: "test",
  });
  for (const item of itemsOf(preview)) {
    assert.equal(item.desiredCount, 2);
    assert.equal(item.pendingFiles, 0);
  }
});

test("a changed playlist name recreates the playlist under the new name", async () => {
  seedNitrous();
  const server = fakePort({ albums: { NITROUS: NITROUS_ALBUM() } });
  await core.syncMediaPlaylists({
    integrations: [integrationOf(server.port)],
    settings: settingsFor(),
    now: DEC,
    dryRun: false,
    actor: "test",
  });
  const old = [...server.playlists.values()].find((p) => p.name.startsWith("Discovery"));
  assert.ok(old !== undefined);
  server.calls.length = 0;

  const renamed = await core.syncMediaPlaylists({
    integrations: [integrationOf(server.port)],
    settings: settingsFor({ discoveryTemplate: "Fresh — {month_number} {year}" }),
    now: DEC,
    dryRun: false,
    actor: "test",
  });
  const discovery = itemsOf(renamed).find((item) => item.kind === "discovery_month");
  assert.equal(discovery?.action, "update");
  assert.equal(discovery?.name, "Fresh — 12 2026");
  assert.equal(server.calls.some((call) => call === `delete:${old.id}`), true);
  const current = [...server.playlists.values()].find((p) => p.name === "Fresh — 12 2026");
  assert.deepEqual(current?.entries.map((entry) => entry.itemId), ["t1", "t2"]);
  const row = core.selectMediaPlaylist("jellyfin-1", "discovery_month", "2026-12");
  assert.equal(row?.name, "Fresh — 12 2026");
  assert.notEqual(row?.remotePlaylistId, old.id);
});

test("changing the playlist owner recreates the tracked playlists under the new owner", async () => {
  seedNitrous();
  const server = fakePort({
    users: [
      { id: "admin-id", name: "Admin", isAdministrator: true },
      { id: "other-id", name: "Other" },
    ],
    albums: { NITROUS: NITROUS_ALBUM() },
  });
  const settings = settingsFor();
  await core.syncMediaPlaylists({
    integrations: [integrationOf(server.port)],
    settings,
    now: DEC,
    dryRun: false,
    actor: "test",
  });
  const oldIds = [...server.playlists.keys()];
  server.calls.length = 0;
  const moved = await core.syncMediaPlaylists({
    integrations: [integrationOf(server.port, { playlistUserId: "other-id" })],
    settings,
    now: DEC,
    dryRun: false,
    actor: "test",
  });
  assert.equal(
    itemsOf(moved).every((item) => item.action === "update" && /owner changed/.test(item.message ?? "")),
    true,
  );
  assert.equal(
    server.calls.filter((call) => call === "create:New this month:other-id").length,
    1,
  );
  assert.equal(
    server.calls.filter((call) => call === "create:Discovery — December 2026:other-id").length,
    1,
  );
  for (const oldId of oldIds) {
    assert.equal(server.playlists.has(oldId), false);
  }
  assert.equal(
    core.selectMediaPlaylists("jellyfin-1").every((row) => row.ownerUserId === "other-id"),
    true,
  );
});

test("legacy discovery imports are backfilled into the additions table once", async () => {
  seedImport({
    decisionId: 9100,
    subjectId: "deezer:legacy",
    subjectName: "Legacy — Album",
    files: ["Legacy/Album (2026)/01 - Song.flac"],
    recordedAt: "2026-12-10T10:00:00.000Z",
    discovery: false,
  });
  assert.equal(
    core.backfillMusicDiscoveryAdditions([
      { subjectId: "deezer:legacy", wantedId: "wanted-legacy", runId: "run-old" },
    ]),
    1,
  );
  assert.equal(
    core.backfillMusicDiscoveryAdditions([
      { subjectId: "deezer:legacy", wantedId: "wanted-legacy", runId: "run-old" },
    ]),
    0,
  );
  const row = core.db()
    .prepare("SELECT decision_id, subject_id, discovery_run_id FROM music_discovery_additions")
    .get() as { decision_id: number; subject_id: string; discovery_run_id: string } | undefined;
  assert.deepEqual(
    row === undefined ? null : { ...row },
    { decision_id: 9100, subject_id: "deezer:legacy", discovery_run_id: "run-old" },
  );
});

test("new_this_month includes every import of the month while the discovery playlist only includes discovery imports", async () => {
  seedImport({
    decisionId: 9200,
    subjectId: "manual:1",
    subjectName: "Manual — Album",
    files: ["Manual/Album (2026)/01 - Song.flac"],
    recordedAt: "2026-12-05T10:00:00.000Z",
  });
  const server = fakePort({
    albums: {
      Album: {
        albumId: "album-manual",
        name: "Album",
        path: "/media/music/Manual/Album (2026)",
        providerIds: {},
        tracks: [{ itemId: "m1", path: "/media/music/Manual/Album (2026)/01 - Song.flac" }],
      },
    },
  });
  const preview = await core.syncMediaPlaylists({
    integrations: [integrationOf(server.port)],
    settings: settingsFor(),
    now: DEC,
    dryRun: true,
    actor: "test",
  });
  const rolling = itemsOf(preview).find((item) => item.kind === "new_this_month");
  assert.equal(rolling?.desiredCount, 1);
  const discovery = itemsOf(preview).find((item) => item.kind === "discovery_month");
  assert.equal(discovery?.action, "skipped");
});

test("a disabled playlists switch refuses an apply while still allowing a preview", async () => {
  seedNitrous();
  const server = fakePort({ albums: { NITROUS: NITROUS_ALBUM() } });
  const off = settingsFor({ enabled: false });
  const preview = await core.syncMediaPlaylists({
    integrations: [integrationOf(server.port)],
    settings: off,
    now: DEC,
    dryRun: true,
    actor: "test",
  });
  assert.equal(preview.enabled, false);
  assert.equal(preview.integrations[0]?.status, "preview");
  assert.equal(preview.integrations[0]?.playlists.length, 2);

  const refused = await core.syncMediaPlaylists({
    integrations: [integrationOf(server.port)],
    settings: off,
    now: DEC,
    dryRun: false,
    actor: "test",
  });
  assert.equal(refused.integrations[0]?.status, "skipped");
  assert.equal(server.playlists.size, 0);
  assert.equal(core.selectMediaPlaylists().length, 0);
});

test("a tracked playlist missing from the server is recreated", async () => {
  seedNitrous();
  const server = fakePort({ albums: { NITROUS: NITROUS_ALBUM() } });
  const settings = settingsFor();
  await core.syncMediaPlaylists({
    integrations: [integrationOf(server.port)],
    settings,
    now: DEC,
    dryRun: false,
    actor: "test",
  });
  const rolling = [...server.playlists.values()].find((p) => p.name === "New this month");
  assert.ok(rolling !== undefined);
  server.playlists.delete(rolling.id);
  server.calls.length = 0;

  const report = await core.syncMediaPlaylists({
    integrations: [integrationOf(server.port)],
    settings,
    now: DEC,
    dryRun: false,
    actor: "test",
  });
  const item = itemsOf(report).find((entry) => entry.kind === "new_this_month");
  assert.equal(item?.action, "update");
  assert.match(item?.message ?? "", /recreating/);
  assert.equal(server.playlists.has(rolling.id), false);
  const recreated = [...server.playlists.values()].find((p) => p.name === "New this month");
  assert.deepEqual(recreated?.entries.map((entry) => entry.itemId), ["t1", "t2"]);
});

test("wanted items carry discovery, backfill or manual origin and legacy rows infer it from runId", () => {
  const storeFile = path.join(stateDir, "wanted-origin-test.json");
  const legacyItem = (subjectId: string, runId: string | null) => ({
    id: core.wantedId("music.release", subjectId),
    domainId: "music.release",
    mediaType: "music",
    subjectKind: "release",
    subjectId,
    subjectName: subjectId,
    state: "imported",
    reason: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    runId,
  });
  fs.writeFileSync(
    storeFile,
    JSON.stringify({
      version: 1,
      items: [
        legacyItem("legacy-discovery", "run-abc"),
        legacyItem("legacy-backfill", "backfill-123"),
        legacyItem("legacy-manual", null),
      ],
    }),
  );
  const store = new core.WantedStore({ file: storeFile, clock: () => DEC });
  const items = store.list();
  assert.deepEqual(
    items.map((item) => [item.subjectId, item.origin]).sort(),
    [
      ["legacy-backfill", "backfill"],
      ["legacy-discovery", "discovery"],
      ["legacy-manual", "manual"],
    ],
  );
  const input = (subjectId: string, runId: string | null) => ({
    domainId: "music.release",
    mediaType: "music" as const,
    subjectKind: "release",
    subjectId,
    subjectName: subjectId,
    runId,
  });
  assert.equal(store.add(input("new-discovery", "run-new"), "test").item.origin, "discovery");
  assert.equal(store.add(input("new-backfill", "backfill-y"), "test").item.origin, "backfill");
  assert.equal(store.add(input("new-manual", null), "test").item.origin, "manual");
});
