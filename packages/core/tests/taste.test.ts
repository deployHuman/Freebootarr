import { test } from "node:test";
import assert from "node:assert/strict";

import { defaults, validate, type Settings } from "../src/settings.js";
import {
  CATALOGUE_GENRES,
  GENRE_CATALOGUE,
  GENRE_FAMILY_CONFIDENCE,
  TasteArtist,
  activeGenres,
  genreMatchFor,
  genreWeightFor,
  isMbid,
  mergeGenreMap,
  normaliseGenre,
  normaliseMbid,
  tasteView,
} from "../src/taste/index.js";

const MBID = "b10bbbfc-cf9e-42e0-be17-e2c3e1d2600d";

test("the catalogue is a curated, canonical, de-duplicated chip list", () => {
  assert.ok(GENRE_CATALOGUE.length >= 8, "at least eight chip groups");

  const ids = new Set<string>();
  for (const group of GENRE_CATALOGUE) {
    assert.ok(group.id.length > 0, "every group needs a stable id");
    assert.ok(group.label.length > 0, `${group.id} needs a display label`);
    assert.ok(!ids.has(group.id), `duplicate group id ${group.id}`);
    ids.add(group.id);
    assert.ok(group.genres.length > 0, `${group.id} has no genres`);
    for (const genre of group.genres) {
      assert.equal(normaliseGenre(genre), genre, `${genre} is not in canonical form`);
    }
  }

  const flat = GENRE_CATALOGUE.flatMap((group) => group.genres);
  assert.equal(new Set(flat).size, flat.length, "a genre appears in two groups");
  assert.ok(flat.length >= 60, `expected roughly sixty genres, got ${flat.length}`);
  assert.deepEqual([...CATALOGUE_GENRES], flat, "the flat list must mirror the groups");
});

test("every chip can be stored as an extra genre", () => {
  // A chip that the validator refuses is a page that cannot save.
  const result = validate({ ...defaults(), extra_genres: [...CATALOGUE_GENRES] });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
});

test("a genre name normalises to one canonical form", () => {
  assert.equal(normaliseGenre("  Progressive   Metal "), "progressive metal");
  assert.equal(normaliseGenre("Drum\tand\nBass"), "drum and bass");
  assert.equal(normaliseGenre(" "), "");
  assert.equal(normaliseGenre(""), "");
  assert.equal(normaliseGenre(42), "");
  assert.equal(normaliseGenre(null), "");
});

test("the active taste keeps map order, then extras, and drops exclusions", () => {
  const active = activeGenres(
    { melodic: 6.0, gothic: 5.0 },
    ["ambient", "melodic", " Ambient "],
    ["gothic"],
  );

  assert.deepEqual(active, [
    { genre: "melodic", weight: 6.0, origin: "default" },
    { genre: "ambient", weight: 1.0, origin: "extra" },
  ]);

  assert.deepEqual(activeGenres({ " Melodic  Rock ": 4 }, [], []), [
    { genre: "melodic rock", weight: 4, origin: "default" },
  ]);
});

test("activeGenres never mutates its inputs", () => {
  const preferred = Object.freeze({ melodic: 6.0, gothic: 5.0 });
  const extra = Object.freeze(["ambient"]);
  const exclude = Object.freeze(["gothic"]);
  const snapshot = structuredClone({ preferred, extra, exclude });

  activeGenres(preferred, extra, exclude);

  assert.deepEqual({ preferred, extra, exclude }, snapshot);
});

test("mergeGenreMap replaces the whole map without touching the source", () => {
  const current = Object.freeze({ " Melodic Rock ": 4, gothic: 5 });
  const additions = Object.freeze({ ambient: 2, gothic: 7 });
  const removals = Object.freeze(["melodic rock"]);

  const merged = mergeGenreMap(current, additions, removals);
  assert.equal(merged.ok, true);
  if (!merged.ok) return;

  assert.deepEqual(merged.genres, { gothic: 7, ambient: 2 });
  assert.deepEqual(current, { " Melodic Rock ": 4, gothic: 5 }, "the source map was mutated");
});

test("a genre cannot be added and removed in one merge", () => {
  const merged = mergeGenreMap({}, { ambient: 2 }, [" ambient "]);
  assert.equal(merged.ok, false);
  if (merged.ok) return;
  assert.equal(merged.errors[0]?.path, "preferred_genres.ambient");
  assert.match(merged.errors[0]?.message ?? "", /added and removed/);
});

test("a blank genre and a poison weight are refused", () => {
  assert.equal(mergeGenreMap({}, { "  ": 1 }, []).ok, false, "blank addition");
  assert.equal(mergeGenreMap({}, {}, [""]).ok, false, "blank removal");
  assert.equal(mergeGenreMap({ " ": 1 }, {}, []).ok, false, "blank key in the current map");

  const notANumber = mergeGenreMap({}, { ambient: Number.NaN }, []);
  assert.equal(notANumber.ok, false);
  if (!notANumber.ok) {
    assert.equal(notANumber.errors[0]?.path, "preferred_genres.ambient");
  }

  assert.equal(mergeGenreMap({}, { ambient: -1 }, []).ok, false, "negative weight");
});

test("a tag matches a specific gain as a damped family when it names the family", () => {
  // Precise: the tag contains the preferred key (the Overture stem rule).
  assert.deepEqual(genreMatchFor("Symphonic Metal", { metal: 4 }), {
    weight: 4,
    key: "metal",
    family: false,
  });
  assert.deepEqual(genreMatchFor("Power Metal", { "power metal": 3, metal: 1 }), {
    weight: 3,
    key: "power metal",
    family: false,
  });

  // Family: a coarse chart label names the family of the specific gain at half weight.
  assert.deepEqual(
    genreMatchFor("Metal", { "power metal": 4, "heavy metal": 2, metal: 1 }),
    { weight: 2, key: "power metal", family: true },
  );
  assert.equal(genreWeightFor("Metal", { "power metal": 4 }), 4 * GENRE_FAMILY_CONFIDENCE);

  // A catalogue group label or a known alias covers every member key.
  assert.deepEqual(genreMatchFor("Electro", { trance: 3, techno: 0 }), {
    weight: 1.5,
    key: "trance",
    family: true,
  });
  assert.deepEqual(genreMatchFor("Rap", { "conscious hip hop": 2 }), {
    weight: 1,
    key: "conscious hip hop",
    family: true,
  });
  assert.deepEqual(genreMatchFor("Alternative", { "alternative rock": 3 }), {
    weight: 1.5,
    key: "alternative rock",
    family: true,
  });

  // A whole-word check stops a family tag matching inside another word, and
  // a tag that names one subgenre does not earn its sibling's gain.
  assert.equal(genreMatchFor("rock", { rockabilly: 4 }), null);
  assert.equal(genreMatchFor("power metal", { "symphonic metal": 5 }), null);

  // A precise match wins a tie against a family match of the same weight.
  assert.deepEqual(genreMatchFor("Metal", { "power metal": 8, metal: 4 }), {
    weight: 4,
    key: "metal",
    family: false,
  });
});

test("isMbid accepts only the canonical 8-4-4-4-12 hex form", () => {
  assert.equal(isMbid(MBID), true);
  assert.equal(isMbid(MBID.toUpperCase()), true, "case is not identity");
  assert.equal(normaliseMbid(MBID.toUpperCase()), MBID);

  // The strict check refuses the paste as typed; the normaliser is what tidies
  // surrounding whitespace before a caller stores it.
  assert.equal(isMbid(`${MBID} `), false);
  assert.equal(normaliseMbid(`${MBID} `), MBID);

  for (const value of [
    "",
    " not an id ",
    "b10bbbfc-cf9e-42e0-be17-e2c3e1d2600",
    "b10bbbfc-cf9e-42e0-be17-e2c3e1d2600dd",
    "b10bbbfc-cf9e-42e0-be17-e2c3e1d2600g",
    "b10bbbfccf9e42e0be17e2c3e1d2600d",
    "{b10bbbfc-cf9e-42e0-be17-e2c3e1d2600d}",
    `urn:uuid:${MBID}`,
    42,
    null,
    undefined,
  ]) {
    assert.equal(isMbid(value), false, `${String(value)} must be refused`);
    assert.equal(normaliseMbid(value), "");
  }
});

test("a TasteArtist owns the id shape and keeps display facts beside it", () => {
  const artist = new TasteArtist({
    role: "seed",
    mbid: MBID.toUpperCase(),
    name: "  Opeth  ",
    disambiguation: "   ",
  });
  assert.equal(artist.mbid, MBID, "the id is stored canonical");
  assert.equal(artist.name, "Opeth", "the name is trimmed display text");
  assert.equal(artist.disambiguation, null, "a blank disambiguation is no fact");
  assert.equal(artist.displayName, "Opeth");
  assert.equal(
    new TasteArtist({ role: "blocked", mbid: MBID }).displayName,
    MBID,
    "an unnamed id reads as the id, never a guess",
  );

  assert.throws(() => new TasteArtist({ role: "seed", mbid: "not-an-id" }), /canonical/);
  assert.throws(
    () => new TasteArtist({ role: "other" as never, mbid: MBID }),
    /role must be one of/,
  );

  const refreshed = artist.withFacts(null, "new note");
  assert.equal(refreshed.name, "Opeth", "a blank fact never erases a stored name");
  assert.equal(refreshed.disambiguation, "new note");
  assert.equal(refreshed.mbid, artist.mbid);
  assert.equal(refreshed.role, "seed");
});

test("tasteView reports the effective taste and builds artist views from saved rows", () => {
  const settings: Settings = {
    ...defaults(),
    preferred_genres: { melodic: 6.0, "gothic metal": 5.0 },
    extra_genres: ["ambient"],
    exclude_genres: ["gothic metal"],
    genre_top_n: 12,
  };
  const seed = new TasteArtist({
    role: "seed",
    mbid: MBID,
    name: "Opeth",
    disambiguation: "Swedish progressive metal",
  });
  const blocked = new TasteArtist({
    role: "blocked",
    mbid: "6f2c1c9e-8a81-4a5f-a1b0-7f3a2d4c5e6f",
    name: null,
  });
  const artists = Object.freeze([seed, blocked]);

  const view = tasteView(settings, artists);
  assert.deepEqual(view.genres, [
    { genre: "melodic", weight: 6.0, origin: "default" },
    { genre: "ambient", weight: 1.0, origin: "extra" },
  ]);
  assert.deepEqual(view.seedArtists, [
    {
      role: "seed",
      mbid: MBID,
      name: "Opeth",
      disambiguation: "Swedish progressive metal",
    },
  ]);
  assert.deepEqual(view.blockedArtists, [
    {
      role: "blocked",
      mbid: "6f2c1c9e-8a81-4a5f-a1b0-7f3a2d4c5e6f",
      name: null,
      disambiguation: null,
    },
  ]);
  assert.deepEqual(view.extraGenres, ["ambient"]);
  assert.deepEqual(view.excludeGenres, ["gothic metal"]);
  assert.equal(view.genreTopN, 12);
  assert.equal(artists.length, 2, "the view must not mutate the saved rows");

  view.seedArtists.push({ role: "seed", mbid: MBID, name: "mutated", disambiguation: null });
  assert.equal(artists[0]?.name, "Opeth");

  const fresh = tasteView(defaults(), []);
  assert.deepEqual(
    fresh.genres.map((genre) => genre.genre),
    ["melodic", "symphonic", "gothic"],
  );
  assert.deepEqual(fresh.seedArtists, []);
  assert.equal(fresh.genreTopN, 40);
});
