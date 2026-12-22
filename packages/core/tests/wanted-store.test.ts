import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-wanted-store-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type StoreModule = typeof import("../src/wanted/store.js");
type EventsModule = typeof import("../src/events/index.js");
type DbModule = typeof import("../src/db.js");
type MigrationsModule = typeof import("../src/migrations.js");
type WantedItem = import("../src/wanted/types.js").WantedItem;

let WantedStore: StoreModule["WantedStore"];
let wantedId: StoreModule["wantedId"];
let listEvents: EventsModule["listEvents"];
let closeDb: DbModule["closeDb"];
let migrate: MigrationsModule["migrate"];

before(async () => {
  ({ migrate } = await import("../src/migrations.js"));
  migrate();
  ({ WantedStore, wantedId } = await import("../src/wanted/store.js"));
  ({ listEvents } = await import("../src/events/index.js"));
  ({ closeDb } = await import("../src/db.js"));
});

after(() => {
  closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

function directory(name: string): string {
  return path.join(stateDir, name);
}

function itemInput(subjectId: string, overrides: Record<string, unknown> = {}) {
  return {
    domainId: "music.release",
    mediaType: "music" as const,
    subjectKind: "release",
    subjectId,
    subjectName: `Release ${subjectId}`,
    reason: "manually wanted",
    runId: null,
    at: "2026-12-04T12:00:00.000Z",
    ...overrides,
  };
}

test("the store round-trips, filters, and derives a stable id from domain and subject", () => {
  const dir = directory("roundtrip");
  const store = new WantedStore({ directory: dir, clock: () => "2026-12-04T12:00:00.000Z" });

  const first = store.add(itemInput("rel-1"), "ui:test");
  assert.equal(first.created, true);
  assert.equal(first.item.id, wantedId("music.release", "rel-1"));
  assert.equal(first.item.state, "wanted");

  const duplicate = store.add(itemInput("rel-1", { subjectName: "A different name" }), "ui:test");
  assert.equal(duplicate.created, false);
  assert.equal(duplicate.item.subjectName, "Release rel-1", "the existing item wins");
  assert.equal(store.list().length, 1);

  const second = store.add(
    itemInput("movie-1", {
      domainId: "movie.feature",
      mediaType: "movie",
      subjectKind: "movie",
      subjectName: "A Film",
    }),
    "ui:api",
  );
  assert.equal(second.created, true);

  const reopened = new WantedStore({ directory: dir });
  assert.equal(reopened.list().length, 2);
  assert.deepEqual(
    reopened.list({ domainId: "music.release" }).map((item) => item.subjectId),
    ["rel-1"],
  );
  assert.deepEqual(
    reopened.list({ mediaType: "movie" }).map((item) => item.subjectId),
    ["movie-1"],
  );
  assert.deepEqual(reopened.list({ state: "ignored" }), []);
  assert.equal(reopened.get(first.item.id)?.subjectId, "rel-1");
  assert.equal(reopened.get("wanted-missing"), null);

  assert.deepEqual(
    fs.readdirSync(dir),
    ["items.json"],
    "an atomic write leaves no temporary files behind",
  );
});

test("state transitions are enforced and each change writes an audit event", () => {
  const dir = directory("transitions");
  const store = new WantedStore({ directory: dir, clock: () => "2026-12-04T12:00:00.000Z" });
  const { item } = store.add(itemInput("rel-transition"), "ui:test");

  const found = store.setState(item.id, "found", "search returned a candidate", "ui:test");
  assert.equal(found?.state, "found");
  assert.equal(found?.reason, "search returned a candidate");

  assert.throws(
    () => store.setState(item.id, "imported", null, "ui:test"),
    /cannot move wanted item .* from found to imported/,
  );

  const ignored = store.setState(item.id, "ignored", null, "ui:test");
  assert.equal(ignored?.state, "ignored");
  assert.equal(ignored?.reason, "search returned a candidate", "a null reason keeps the old text");

  const back = store.setState(item.id, "wanted", "changed my mind", "ui:test");
  assert.equal(back?.state, "wanted");

  const same = store.setState(item.id, "wanted", null, "ui:test");
  assert.equal(same?.state, "wanted");

  const events = listEvents({ subjectId: "rel-transition", limit: 100 });
  assert.deepEqual(
    events.map((event) => event.type).reverse(),
    ["wanted.added", "wanted.state.changed", "wanted.state.changed", "wanted.state.changed"],
    "a same-state set is a no-op, not an event",
  );
  const changes = events.filter((event) => event.type === "wanted.state.changed");
  assert.equal(changes[0]?.payload.from, "ignored");
  assert.equal(changes[0]?.payload.to, "wanted");
  assert.equal(changes[0]?.actor, "ui:test");

  assert.equal(store.setState(item.id, "wanted", null, "ui:test")?.state, "wanted");
  assert.equal(store.setState("wanted-missing", "wanted", null, "ui:test"), null);
});

test("a grabbed item returns to the queue after its download fails", () => {
  const dir = directory("requeue");
  const store = new WantedStore({ directory: dir, clock: () => "2026-12-04T12:00:00.000Z" });
  const { item } = store.add(itemInput("rel-requeue"), "ui:test");
  store.setState(item.id, "grabbed", "grabbed by job:wanted-acquire", "job:wanted-acquire");

  const requeued = store.setState(
    item.id,
    "wanted",
    "grab failed (client-failed); back in the queue",
    "job:download-poll",
  );
  assert.equal(requeued?.state, "wanted");
  assert.equal(requeued?.reason, "grab failed (client-failed); back in the queue");

  const changes = listEvents({ subjectId: "rel-requeue", limit: 100 }).filter(
    (event) => event.type === "wanted.state.changed",
  );
  assert.equal(changes[0]?.payload.from, "grabbed");
  assert.equal(changes[0]?.payload.to, "wanted");
  assert.equal(changes[0]?.actor, "job:download-poll");
});

test("a wanted item can ask for the best quality and clearing the override removes the field", () => {
  const dir = directory("quality");
  const store = new WantedStore({ directory: dir, clock: () => "2026-12-04T12:00:00.000Z" });
  const added = store.add(itemInput("rel-best", { quality: "best" }), "ui:test");
  assert.equal(added.item.quality, "best");

  const reopened = new WantedStore({ directory: dir });
  assert.equal(reopened.get(added.item.id)?.quality, "best", "the override survives a reopen");

  const cleared = reopened.setQuality(added.item.id, null, "ui:test");
  assert.equal(cleared?.quality, undefined);
  const stored = JSON.parse(fs.readFileSync(path.join(dir, "items.json"), "utf8")) as {
    items: Record<string, unknown>[];
  };
  assert.equal("quality" in (stored.items[0] ?? {}), false, "cleared means absent in the document");

  const set = reopened.setQuality(added.item.id, "best", "ui:test");
  assert.equal(set?.quality, "best");
  assert.equal(reopened.setQuality("wanted-missing", "best", "ui:test"), null);

  const events = listEvents({ subjectId: "rel-best", limit: 20 });
  assert.deepEqual(
    events
      .filter((event) => event.type === "wanted.quality.changed")
      .map((event) => [event.payload.from, event.payload.to])
      .reverse(),
    [["best", null], [null, "best"]],
    "each change is audited; the same-value set is a no-op",
  );
  assert.throws(
    () => reopened.add(itemInput("rel-bad", { quality: "ultra" }), "ui:test"),
    /quality must be one of best/,
  );
});

test("a wanted item keeps its original title across a reopen and omits it when absent", () => {
  const dir = directory("original-title");
  const store = new WantedStore({ directory: dir, clock: () => "2026-12-04T12:00:00.000Z" });
  const added = store.add(
    itemInput("tmdb:9595", {
      domainId: "movie.feature",
      mediaType: "movie",
      subjectKind: "movie",
      subjectName: "Hot Shots! Höjdarna! (1991)",
      originalTitle: "Hot Shots!",
    }),
    "ui:test",
  );
  assert.equal(added.item.originalTitle, "Hot Shots!");
  assert.equal(new WantedStore({ directory: dir }).get(added.item.id)?.originalTitle, "Hot Shots!");

  const plain = store.add(itemInput("plain-title"), "ui:test");
  assert.equal(plain.item.originalTitle, undefined);
  assert.throws(
    () => store.add(itemInput("bad-original", { originalTitle: 5 }), "ui:test"),
    /originalTitle must be a string/,
  );
});

test("removal deletes the item and records the event", () => {
  const dir = directory("remove");
  const store = new WantedStore({ directory: dir, clock: () => "2026-12-04T12:00:00.000Z" });
  const { item } = store.add(itemInput("rel-remove"), "ui:test");

  assert.equal(store.remove(item.id, "ui:local"), true);
  assert.equal(store.remove(item.id, "ui:local"), false);
  assert.equal(store.get(item.id), null);
  assert.equal(store.list().length, 0);

  const events = listEvents({ subjectId: "rel-remove", limit: 100 });
  assert.equal(events[0]?.type, "wanted.removed");
  assert.equal(events[0]?.actor, "ui:local");
  assert.equal((events[0]?.payload.item as WantedItem | undefined)?.id, item.id);
});

test("a failed rename leaves the cached wanted list and audit unchanged", () => {
  const dir = directory("unwritable-replacement");
  const store = new WantedStore({ directory: dir });
  const { item } = store.add(itemInput("rel-kept-on-failure"), "ui:test");
  const backup = path.join(dir, "items.saved");

  // Replacing a directory with the temp file fails even when the test runs as root.
  fs.renameSync(store.file, backup);
  fs.mkdirSync(store.file);
  try {
    assert.throws(() => store.add(itemInput("rel-add-retry"), "ui:test"));
    assert.throws(() => store.setState(item.id, "found", null, "ui:test"));
    assert.throws(() => store.remove(item.id, "ui:test"));
    assert.deepEqual(store.list(), [item], "failed changes were not published in memory");
    assert.deepEqual(listEvents({ subjectId: "rel-add-retry" }), []);
    assert.deepEqual(listEvents({ subjectId: item.subjectId }).map((event) => event.type), [
      "wanted.added",
    ]);
    assert.deepEqual(fs.readdirSync(dir).sort(), ["items.json", "items.saved"]);
  } finally {
    fs.rmdirSync(store.file);
    fs.renameSync(backup, store.file);
  }

  assert.equal(store.add(itemInput("rel-add-retry"), "ui:test").created, true);
  assert.deepEqual(new WantedStore({ directory: dir }).list(), store.list());
});

test("a corrupt file refuses to start instead of resetting the list", () => {
  const dir = directory("corrupt");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "items.json"), "{not json", "utf8");
  assert.throws(
    () => new WantedStore({ directory: dir }),
    /is corrupt: .*refusing to start rather than silently resetting it/,
  );

  const versioned = directory("corrupt-version");
  fs.mkdirSync(versioned, { recursive: true });
  fs.writeFileSync(
    path.join(versioned, "items.json"),
    JSON.stringify({ version: 99, items: [] }),
    "utf8",
  );
  assert.throws(
    () => new WantedStore({ directory: versioned }),
    /is corrupt: unsupported version 99; refusing to start/,
  );

  const mismatched = directory("corrupt-id");
  fs.mkdirSync(mismatched, { recursive: true });
  fs.writeFileSync(
    path.join(mismatched, "items.json"),
    JSON.stringify({
      version: 1,
      items: [
        {
          id: "wanted-not-the-derived-id",
          domainId: "music.release",
          mediaType: "music",
          subjectKind: "release",
          subjectId: "rel-x",
          subjectName: "X",
          state: "wanted",
          reason: null,
          createdAt: "2026-12-04T12:00:00Z",
          updatedAt: "2026-12-04T12:00:00Z",
          runId: null,
        },
      ],
    }),
    "utf8",
  );
  assert.throws(
    () => new WantedStore({ directory: mismatched }),
    /does not match its domain and subject/,
  );
});

test("a batch is one write, and its events are one per created item", () => {
  const dir = directory("batch");
  const store = new WantedStore({ directory: dir, clock: () => "2026-12-04T12:00:00.000Z" });
  store.add(itemInput("rel-existing"), "ui:test");

  const writes: string[] = [];
  const patched = fs as unknown as { writeFileSync: typeof fs.writeFileSync };
  const original = patched.writeFileSync;
  patched.writeFileSync = ((...args: Parameters<typeof fs.writeFileSync>) => {
    writes.push(String(args[0]));
    return original(...args);
  });

  const result = (() => {
    try {
      return store.addMany(
        [
          itemInput("rel-a"),
          itemInput("rel-b"),
          itemInput("rel-existing", { subjectName: "A different name" }),
          itemInput("rel-a", { subjectName: "A duplicate name" }),
        ],
        "ui:test",
      );
    } finally {
      patched.writeFileSync = original;
    }
  })();

  // One tmp write for the whole batch, however many items it holds: the whole
  // document is rewritten once, not once per promoted subject.
  assert.equal(writes.filter((file) => file.endsWith(".tmp")).length, 1);
  assert.equal(result.created, 2, "the existing id and the in-batch duplicate wrote nothing");
  assert.deepEqual(result.createdIds, [result.items[0]?.id, result.items[1]?.id]);
  assert.deepEqual(
    result.items.map((item) => item.subjectName),
    ["Release rel-a", "Release rel-b", "Release rel-existing", "Release rel-a"],
    "one answer per input, in the input's order, with the stored item winning",
  );
  assert.deepEqual(
    store.list().map((item) => item.subjectId).sort(),
    ["rel-a", "rel-b", "rel-existing"],
  );
  assert.equal(listEvents({ subjectId: "rel-a", limit: 100 }).length, 1, "one event per NEW item");
  assert.equal(listEvents({ subjectId: "rel-existing", limit: 100 }).length, 1, "an add plus a batch");
});

test("a batch validates every item before it writes any of them", () => {
  const dir = directory("batch-invalid");
  const store = new WantedStore({ directory: dir, clock: () => "2026-12-04T12:00:00.000Z" });

  assert.throws(
    () => store.addMany([itemInput("rel-ok"), itemInput("rel-bad", { mediaType: "book" })], "ui:test"),
    /mediaType must be music, movie or tv/,
  );
  assert.deepEqual(store.list(), [], "the valid entry did not land either");
  assert.equal(fs.existsSync(store.file), false, "nothing was written");
});

test("the store pages and filters without copying the whole list", () => {
  const store = new WantedStore({
    directory: directory("paging"),
    clock: () => "2026-12-04T12:00:00.000Z",
  });
  for (const id of ["a", "b", "c"]) {
    store.add(itemInput(`rel-${id}`), "ui:test");
  }

  const all = store.list();
  const page = store.page({}, 2, 1);
  assert.equal(page.total, all.length);
  assert.deepEqual(
    page.items.map((item) => item.id),
    all.slice(1, 3).map((item) => item.id),
    "a page is the same slice the whole-list read would produce",
  );
  assert.deepEqual(store.page({ state: "ignored" }, 2, 0), { items: [], total: 0 });

  assert.deepEqual(
    store.listWhere((item) => item.subjectId === "rel-b").map((item) => item.subjectId),
    ["rel-b"],
    "the predicate filters before anything is copied to the caller",
  );
});

test("bulk state previews by default, reports refusals and applies in one commit", () => {
  const dir = directory("bulk-state");
  const store = new WantedStore({ directory: dir, clock: () => "2026-12-04T12:00:00.000Z" });
  const a = store.add(itemInput("bulk-state-a"), "ui:test").item;
  const b = store.add(itemInput("bulk-state-b"), "ui:test").item;
  const c = store.add(itemInput("bulk-state-c"), "ui:test").item;
  store.setState(b.id, "ignored", "manually paused", "ui:test");
  store.setState(c.id, "found", null, "ui:test");
  store.setState(c.id, "grabbed", null, "ui:test");

  const preview = store.bulkSetState(
    { ids: [a.id, b.id, c.id, "wanted-missing"] },
    "ignored",
    "paused in bulk",
    "ui:test",
  );
  assert.equal(preview.dryRun, true);
  assert.equal(preview.matched, 4);
  assert.equal(preview.changed, 2);
  assert.equal(preview.unchanged, 1);
  assert.equal(preview.refused, 1);
  assert.deepEqual(preview.refusals.map((entry) => entry.code), ["not-found"]);
  assert.equal(store.get(a.id)?.state, "wanted", "a preview writes nothing");
  assert.equal(store.get(c.id)?.state, "grabbed");
  assert.deepEqual(
    listEvents({ subjectId: "bulk-state-a", limit: 100 }).map((event) => event.type),
    ["wanted.added"],
    "a preview records no audit event",
  );

  const applied = store.bulkSetState(
    { ids: [a.id, b.id, c.id, "wanted-missing"] },
    "ignored",
    "paused in bulk",
    "ui:test",
    { dryRun: false },
  );
  assert.equal(applied.dryRun, false);
  assert.equal(applied.changed, 2);
  assert.equal(applied.unchanged, 1);
  assert.equal(applied.refused, 1);
  assert.equal(store.get(a.id)?.state, "ignored");
  assert.equal(store.get(a.id)?.reason, "paused in bulk");
  assert.equal(store.get(b.id)?.reason, "manually paused", "an unchanged item keeps its reason");
  assert.equal(store.get(c.id)?.state, "ignored");
  assert.deepEqual(
    listEvents({ subjectId: "bulk-state-a", limit: 100 }).map((event) => event.type),
    ["wanted.added"],
    "a bulk state change is recorded on the bulk event, not per item",
  );
  const bulkEvent = listEvents({ type: "wanted.bulk.applied", limit: 100 }).find((event) =>
    Array.isArray(event.payload.items) &&
    event.payload.items.some((entry: { id?: string }) => entry.id === a.id),
  );
  assert.ok(bulkEvent);
  assert.equal(bulkEvent.mediaType, "music");
  assert.equal(bulkEvent.payload.action, "state");
  assert.equal(bulkEvent.payload.changed, 2);
  assert.equal(bulkEvent.payload.refused, 1);
  assert.deepEqual(bulkEvent.payload.refusals, preview.refusals);
  assert.deepEqual(bulkEvent.payload.items, [
    {
      id: a.id,
      subjectName: "Release bulk-state-a",
      subjectId: "bulk-state-a",
      domainId: "music.release",
      mediaType: "music",
      fromState: "wanted",
      toState: "ignored",
    },
    {
      id: c.id,
      subjectName: "Release bulk-state-c",
      subjectId: "bulk-state-c",
      domainId: "music.release",
      mediaType: "music",
      fromState: "grabbed",
      toState: "ignored",
    },
  ]);

  const found = store.add(itemInput("bulk-state-d"), "ui:test").item;
  store.setState(found.id, "found", null, "ui:test");
  const invalid = store.bulkSetState(
    { ids: [found.id] },
    "imported",
    null,
    "ui:test",
    { dryRun: false },
  );
  assert.equal(invalid.changed, 0, "found cannot jump straight to imported");
  assert.equal(invalid.refused, 1);
  assert.equal(invalid.refusals[0]?.code, "invalid-transition");
  assert.match(invalid.refusals[0]?.message ?? "", /from found to imported/);
  assert.equal(store.get(found.id)?.state, "found", "the refused transition did not write");
});

test("wanted caps enforce a rolling daily limit, an active total limit and bulk restore", () => {
  const clock = { now: "2026-12-04T12:00:00.000Z" };
  const daily = new WantedStore({
    directory: directory("caps-daily"),
    clock: () => clock.now,
    limitsFor: () => ({ maxPerDay: 2, maxTotal: 10 }),
  });
  daily.add(itemInput("cap-a", { at: clock.now }), "ui:test");
  daily.add(itemInput("cap-b", { at: clock.now }), "ui:test");
  assert.throws(
    () => daily.add(itemInput("cap-c", { at: clock.now }), "ui:test"),
    /wanted daily cap of 2 reached for music/,
  );
  assert.equal(daily.capacity("music").blockedBy, "daily");
  assert.equal(daily.capacity("music").daily.remaining, 0);
  assert.equal(daily.list().length, 2);

  clock.now = "2026-12-05T13:00:00.000Z";
  const nextDay = daily.add(itemInput("cap-c", { at: clock.now }), "ui:test");
  assert.equal(nextDay.created, true, "the rolling window releases after 24 hours");
  assert.equal(daily.capacity("music").daily.used, 1);

  const total = new WantedStore({
    directory: directory("caps-total"),
    clock: () => "2026-12-04T12:00:00.000Z",
    limitsFor: () => ({ maxPerDay: 0, maxTotal: 2 }),
  });
  const a = total.add(itemInput("total-a"), "ui:test").item;
  const b = total.add(itemInput("total-b"), "ui:test").item;
  assert.throws(
    () => total.add(itemInput("total-c"), "ui:test"),
    /wanted total cap of 2 reached for music/,
  );
  assert.equal(total.add(itemInput("total-a"), "ui:test").created, false, "an existing id uses no slot");

  total.setState(a.id, "ignored", null, "ui:test");
  const c = total.add(itemInput("total-c"), "ui:test");
  assert.equal(c.created, true, "ignoring frees an active total slot");
  assert.equal(total.capacity("music").total.used, 2);
  assert.equal(total.capacity("music").total.remaining, 0);

  assert.throws(
    () => total.setState(a.id, "wanted", null, "ui:test"),
    /wanted total cap of 2 reached for music/,
  );
  const restore = total.bulkSetState({ ids: [a.id] }, "wanted", null, "ui:test", { dryRun: false });
  assert.equal(restore.changed, 0);
  assert.equal(restore.refusals[0]?.code, "wanted-cap");
  assert.equal(total.get(a.id)?.state, "ignored");
  assert.equal(total.list().filter((item) => item.state === "wanted").length, 2);
  assert.equal(b.id.length > 0 && c.item.id.length > 0, true);

  const reopened = new WantedStore({
    directory: directory("caps-total"),
    clock: () => "2026-12-04T12:00:00.000Z",
    limitsFor: () => ({ maxPerDay: 0, maxTotal: 2 }),
  });
  assert.equal(reopened.capacity("music").total.used, 2, "the cap reads persisted state");

  const batch = new WantedStore({
    directory: directory("caps-batch"),
    clock: () => "2026-12-04T12:00:00.000Z",
    limitsFor: () => ({ maxPerDay: 1, maxTotal: 10 }),
  });
  const result = batch.addMany([itemInput("batch-a"), itemInput("batch-b")], "ui:test");
  assert.equal(result.created, 1);
  assert.equal(result.items.length, 1);
  assert.equal(result.refused.length, 1);
  assert.equal(result.refused[0]?.reason, "daily");
  assert.equal(batch.list().length, 1);
});

test("bulk delete previews, filters by domain and removes only the matching items", () => {
  const dir = directory("bulk-delete");
  const store = new WantedStore({ directory: dir, clock: () => "2026-12-04T12:00:00.000Z" });
  const musicA = store.add(itemInput("bulk-delete-a"), "ui:test").item;
  const musicB = store.add(itemInput("bulk-delete-b"), "ui:test").item;
  const movie = store.add(
    itemInput("bulk-delete-movie", {
      domainId: "movie.feature",
      mediaType: "movie",
      subjectKind: "movie",
      subjectName: "A Film",
    }),
    "ui:test",
  ).item;

  const preview = store.bulkRemove({ filter: { domainId: "music.release" } }, "ui:test");
  assert.equal(preview.dryRun, true);
  assert.equal(preview.action, "delete");
  assert.equal(preview.matched, 2);
  assert.equal(preview.changed, 2);
  assert.equal(store.list().length, 3, "a preview removes nothing");

  const applied = store.bulkRemove(
    { filter: { domainId: "music.release" } },
    "ui:test",
    { dryRun: false },
  );
  assert.equal(applied.dryRun, false);
  assert.equal(applied.changed, 2);
  assert.deepEqual([...applied.changedIds].sort(), [musicA.id, musicB.id].sort());
  assert.deepEqual(store.list().map((item) => item.id), [movie.id]);
  const bulkEvent = listEvents({ type: "wanted.bulk.applied", limit: 100 }).find((event) =>
    Array.isArray(event.payload.items) &&
    event.payload.items.some((entry: { id?: string }) => entry.id === musicA.id),
  );
  assert.ok(bulkEvent);
  assert.equal(bulkEvent.mediaType, "music");
  assert.equal(bulkEvent.payload.action, "delete");
  assert.equal(bulkEvent.payload.changed, 2);
  const deletedItems = bulkEvent.payload.items as Array<{
    subjectName: string;
    fromState: string | null;
    toState: string | null;
  }>;
  assert.deepEqual(
    deletedItems.map((entry) => ({
      name: entry.subjectName,
      from: entry.fromState,
      to: entry.toState,
    })),
    [
      { name: "Release bulk-delete-a", from: "wanted", to: null },
      { name: "Release bulk-delete-b", from: "wanted", to: null },
    ],
  );
  assert.deepEqual(
    listEvents({ subjectId: "bulk-delete-a", limit: 100 }).map((event) => event.type),
    ["wanted.added"],
    "a bulk delete is recorded on the bulk event, not per item",
  );

  const missing = store.bulkRemove({ ids: [musicA.id] }, "ui:test", { dryRun: false });
  assert.equal(missing.changed, 0);
  assert.equal(missing.refused, 1);
  assert.equal(missing.refusals[0]?.code, "not-found");
});

test("scope separates active (wanted, found, grabbed) from history (imported, ignored)", () => {
  const store = new WantedStore({ directory: directory("scope") });
  for (const [index, state] of (["wanted", "found", "grabbed", "imported", "ignored"] as const).entries()) {
    store.add(itemInput(`rel-scope-${index}`, { state }), "test");
  }
  assert.deepEqual(
    store.list({ scope: "active" }).map((item) => item.state).sort(),
    ["found", "grabbed", "wanted"],
  );
  assert.deepEqual(
    store.list({ scope: "history" }).map((item) => item.state).sort(),
    ["ignored", "imported"],
  );
  assert.equal(store.list({ scope: "all" }).length, 5);
  assert.equal(store.list().length, 5, "no scope keeps the historical unfiltered read");
  assert.deepEqual(
    store.list({ scope: "active", state: "found" }).map((item) => item.subjectId),
    ["rel-scope-1"],
  );
  assert.equal(store.list({ scope: "history", state: "wanted" }).length, 0);
  assert.equal(store.page({ scope: "active" }, 10, 0).total, 3);
});
