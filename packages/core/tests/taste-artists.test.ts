/**
 * Saved taste artists: the row, the one-list rule and the name cache fill.
 *
 * These cases drive the real store against a migrated database, because the
 * behaviour under test is the decision above the SQL as much as the SQL itself:
 * a name is kept, a role conflict is refused, and a refresh is not an edit.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-taste-artists-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type TasteModule = typeof import("../src/taste/index.js");
type EventsModule = typeof import("../src/events/index.js");
type DbModule = typeof import("../src/db.js");
type MigrationsModule = typeof import("../src/migrations.js");

let listTasteArtists: TasteModule["listTasteArtists"];
let findTasteArtist: TasteModule["findTasteArtist"];
let saveTasteArtist: TasteModule["saveTasteArtist"];
let removeTasteArtist: TasteModule["removeTasteArtist"];
let rememberTasteArtistFacts: TasteModule["rememberTasteArtistFacts"];
let events: EventsModule;
let migrate: MigrationsModule["migrate"];
let closeDb: DbModule["closeDb"];

const SEED = "27617f1f-2a7b-44df-b345-0aedde68d28a";
const BLOCKED = "9acaf734-b380-4c48-954c-a2cf1d7990a9";
const ACTOR = "test:taste-artists";

before(async () => {
  ({ migrate } = await import("../src/migrations.js"));
  migrate();
  ({ listTasteArtists, findTasteArtist, saveTasteArtist, removeTasteArtist, rememberTasteArtistFacts } =
    await import("../src/taste/index.js"));
  events = await import("../src/events/index.js");
  ({ closeDb } = await import("../src/db.js"));
});

after(() => {
  closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

function reset(): void {
  for (const artist of listTasteArtists()) removeTasteArtist(artist.role, artist.mbid, ACTOR);
}

test("a saved artist keeps the name and disambiguation beside the id", () => {
  reset();
  const saved = saveTasteArtist(
    { role: "seed", mbid: SEED.toUpperCase(), name: "  Opeth  ", disambiguation: "Swedish band" },
    ACTOR,
  );
  assert.equal(saved.ok, true);
  if (!saved.ok) return;
  assert.equal(saved.added, true);
  assert.equal(saved.artist.mbid, SEED, "the id is stored canonical");
  assert.equal(saved.artist.name, "Opeth");
  assert.equal(saved.artist.disambiguation, "Swedish band");

  const stored = findTasteArtist(SEED.toUpperCase());
  assert.equal(stored?.name, "Opeth", "a lookup need not match the stored id case");
  assert.deepEqual(
    listTasteArtists().map((artist) => [artist.role, artist.mbid, artist.name]),
    [["seed", SEED, "Opeth"]],
  );

  const added = events.listEvents({ type: "taste.artist_added", limit: 10 });
  assert.equal(added[0]?.subjectId, SEED);
  assert.equal(added[0]?.payload.role, "seed");
});

test("a repeated save refreshes facts without creating a second row or an add event", () => {
  reset();
  saveTasteArtist({ role: "seed", mbid: SEED, name: "Opeth" }, ACTOR);
  const before = events.listEvents({ type: "taste.artist_added", limit: 10 }).length;

  const again = saveTasteArtist(
    { role: "seed", mbid: SEED, name: "Opeth (band)", disambiguation: "renamed" },
    ACTOR,
  );
  assert.equal(again.ok, true);
  if (!again.ok) return;
  assert.equal(again.added, false);
  assert.equal(again.changed, true);
  assert.equal(again.artist.name, "Opeth (band)");
  assert.equal(listTasteArtists().length, 1);
  assert.equal(
    events.listEvents({ type: "taste.artist_added", limit: 10 }).length,
    before,
    "a refresh is not a second add",
  );
  assert.equal(events.listEvents({ type: "taste.artist_updated", limit: 10 })[0]?.subjectId, SEED);

  const unchanged = saveTasteArtist(
    { role: "seed", mbid: SEED, name: "Opeth (band)", disambiguation: "renamed" },
    ACTOR,
  );
  assert.equal(unchanged.ok, true);
  if (unchanged.ok) assert.equal(unchanged.changed, false);
});

test("an id already in the other list is refused rather than moved", () => {
  reset();
  saveTasteArtist({ role: "seed", mbid: SEED, name: "Opeth" }, ACTOR);

  const refused = saveTasteArtist({ role: "blocked", mbid: SEED, name: "Opeth" }, ACTOR);
  assert.equal(refused.ok, false);
  if (refused.ok) return;
  assert.equal(refused.reason, "role-conflict");
  assert.equal(refused.existing.role, "seed");
  assert.equal(findTasteArtist(SEED)?.role, "seed", "the existing row is untouched");
  assert.equal(listTasteArtists().length, 1);
});

test("remove needs the matching role and records the removal", () => {
  reset();
  saveTasteArtist({ role: "blocked", mbid: BLOCKED, name: "Some Artist" }, ACTOR);

  assert.equal(removeTasteArtist("seed", BLOCKED, ACTOR), false);
  assert.equal(findTasteArtist(BLOCKED)?.role, "blocked");
  assert.equal(removeTasteArtist("blocked", BLOCKED.toUpperCase(), ACTOR), true);
  assert.equal(findTasteArtist(BLOCKED), undefined);
  assert.equal(events.listEvents({ type: "taste.artist_removed", limit: 10 })[0]?.subjectId, BLOCKED);
});

test("a nameless row is filled by a provider lookup without an edit event", () => {
  reset();
  const saved = saveTasteArtist({ role: "seed", mbid: SEED }, ACTOR);
  assert.equal(saved.ok, true);
  if (saved.ok) assert.equal(saved.artist.name, null);

  const filled = rememberTasteArtistFacts(SEED, "  Linkin Park ", "American rock band");
  assert.equal(filled, true);
  assert.equal(findTasteArtist(SEED)?.name, "Linkin Park");
  assert.equal(findTasteArtist(SEED)?.disambiguation, "American rock band");
  assert.equal(rememberTasteArtistFacts(SEED, "Linkin Park", "American rock band"), false);
  assert.equal(
    events.listEvents({ type: "taste.artist_updated", limit: 10 }).some(
      (event) => event.payload.name === "Linkin Park",
    ),
    false,
    "a cache fill is not an operator edit",
  );

  // A lookup that knows only a name must not erase the existing disambiguation.
  assert.equal(rememberTasteArtistFacts(SEED, "Linkin Park", null), false);
  assert.equal(findTasteArtist(SEED)?.disambiguation, "American rock band");
});

test("the class refuses an id or role it cannot store", () => {
  assert.throws(
    () => saveTasteArtist({ role: "seed", mbid: "not-an-id" }, ACTOR),
    /canonical MusicBrainz artist id/,
  );
  assert.throws(
    () => saveTasteArtist({ role: "wat" as never, mbid: SEED }, ACTOR),
    /role must be one of/,
  );
  assert.throws(() => saveTasteArtist({ role: "seed", mbid: SEED }, "  "), /actor/);
});
