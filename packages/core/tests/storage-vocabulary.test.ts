import assert from "node:assert/strict";
import { test } from "node:test";

import { purposeMatchOf, purposeOfName, STORAGE_NAME_TOKENS } from "../src/storage/hints.js";
import { type StoragePurpose } from "../src/storage/types.js";
import { MEDIA_TOKENS } from "../src/storage/vocabulary.js";

const PURPOSES = ["music", "movie", "tv", "download"] as const satisfies readonly StoragePurpose[];

/**
 * One music, one movie and one tv folder per language, written out rather than
 * derived from the table: a wrong entry fails with the language's name, and a
 * block nobody checked cannot pass by agreeing with itself.
 */
const SAMPLES: readonly (readonly [language: string, name: string, purpose: StoragePurpose])[] = [
  ["ar", "موسيقى", "music"],
  ["ar", "أفلام", "movie"],
  ["ar", "مسلسلات", "tv"],
  ["cs", "Hudba", "music"],
  ["cs", "Filmy", "movie"],
  ["cs", "Seriály", "tv"],
  ["da", "Musik", "music"],
  ["da", "Film", "movie"],
  ["da", "Serier", "tv"],
  ["de", "Musik", "music"],
  ["de", "Filme", "movie"],
  ["de", "Serien", "tv"],
  ["el", "Μουσική", "music"],
  ["el", "Ταινίες", "movie"],
  ["el", "Σειρές", "tv"],
  ["en", "Music", "music"],
  ["en", "Movies", "movie"],
  ["en", "TV Shows", "tv"],
  ["es", "Música", "music"],
  ["es", "Películas", "movie"],
  ["es", "Series", "tv"],
  ["fi", "Musiikki", "music"],
  ["fi", "Elokuvat", "movie"],
  ["fi", "Sarjat", "tv"],
  ["fr", "Musique", "music"],
  ["fr", "Films", "movie"],
  ["fr", "Séries", "tv"],
  ["he", "מוזיקה", "music"],
  ["he", "סרטים", "movie"],
  ["he", "סדרות", "tv"],
  ["hi", "संगीत", "music"],
  ["hi", "फ़िल्में", "movie"],
  ["hi", "सीरीज़", "tv"],
  ["hu", "Zene", "music"],
  ["hu", "Filmek", "movie"],
  ["hu", "Sorozatok", "tv"],
  ["it", "Musica", "music"],
  ["it", "Film", "movie"],
  ["it", "Serie", "tv"],
  ["ja", "音楽", "music"],
  ["ja", "映画", "movie"],
  ["ja", "ドラマ", "tv"],
  ["ko", "음악", "music"],
  ["ko", "영화", "movie"],
  ["ko", "드라마", "tv"],
  ["nl", "Muziek", "music"],
  ["nl", "Films", "movie"],
  ["nl", "Series", "tv"],
  ["no", "Musikk", "music"],
  ["no", "Filmer", "movie"],
  ["no", "Serier", "tv"],
  ["pl", "Muzyka", "music"],
  ["pl", "Filmy", "movie"],
  ["pl", "Seriale", "tv"],
  ["pt", "Música", "music"],
  ["pt", "Filmes", "movie"],
  ["pt", "Séries", "tv"],
  ["ro", "Muzică", "music"],
  ["ro", "Filme", "movie"],
  ["ro", "Seriale", "tv"],
  ["ru", "Музыка", "music"],
  ["ru", "Фильмы", "movie"],
  ["ru", "Сериалы", "tv"],
  ["sk", "Hudba", "music"],
  ["sk", "Filmy", "movie"],
  ["sk", "Seriály", "tv"],
  ["sv", "Musik", "music"],
  ["sv", "Filmer", "movie"],
  ["sv", "Serier", "tv"],
  ["th", "เพลง", "music"],
  ["th", "ภาพยนตร์", "movie"],
  ["th", "ซีรีส์", "tv"],
  ["tr", "Müzik", "music"],
  ["tr", "Filmler", "movie"],
  ["tr", "Diziler", "tv"],
  ["uk", "Музика", "music"],
  ["uk", "Фільми", "movie"],
  ["uk", "Серіали", "tv"],
  ["zh", "音乐", "music"],
  ["zh", "电影", "movie"],
  ["zh", "电视剧", "tv"],
];

test("every language names a music, a movie and a tv folder the way its speakers do", () => {
  for (const [language, name, purpose] of SAMPLES) {
    assert.equal(purposeOfName(name), purpose, `${language}: ${name}`);
  }
  assert.deepEqual(
    [...new Set(SAMPLES.map(([language]) => language))].sort(),
    Object.keys(MEDIA_TOKENS).sort(),
    "a language block without a sample is a block nobody checked",
  );
});

test("a name that carries a year, a plural or a shared spelling still resolves", () => {
  assert.equal(purposeOfName("Filmer 2024"), "movie", "the unknown word is a year");
  assert.equal(purposeOfName("filme"), "movie", "German, Portuguese and Romanian disagree on the plural, not the purpose");
  assert.equal(purposeOfName("películas"), "movie");
  assert.equal(purposeOfName("сериалы"), "tv");
  assert.equal(purposeOfName("映画"), "movie");
  assert.equal(purposeOfName("ドラマ"), "tv");
  assert.equal(purposeOfName("电视剧"), "tv");
  assert.equal(purposeOfName("영화"), "movie");
  assert.equal(purposeOfName("أفلام"), "movie");
  assert.equal(purposeOfName("סדרות"), "tv");
  assert.equal(purposeOfName("ภาพยนตร์"), "movie");
});

test("a name that names two purposes, or none, stays silent", () => {
  assert.equal(purposeOfName("music videos"), null, "music and movie in one name");
  assert.equal(purposeOfName("Family Photos"), null, "photos are not a purpose this table knows");
  assert.equal(purposeOfName("Downloads Music Videos"), null, "three purposes in one name");
});

test("a diacritic is folded away on both sides, never a different word", () => {
  assert.equal(purposeOfName("Música"), "music");
  assert.equal(purposeOfName("Musica"), "music");
  assert.equal(purposeOfName("Müzik"), "music");
  assert.equal(purposeOfName("Muzik"), "music");
  // A share named in capitals folds exactly like the same name in lower case:
  // `Æ` is not in the fold table, `æ` is, and the fold runs first.
  assert.equal(purposeOfName("FÆRDIG"), "download");
  assert.equal(purposeOfName("færdig"), "download");
});

test("a match carries the tier and the language that decided it", () => {
  const exact = purposeMatchOf("Filmer");
  assert.ok(exact);
  assert.equal(exact.purpose, "movie");
  assert.equal(exact.tier, "exact");
  assert.equal(exact.language, "sv");
  assert.equal(exact.token, "filmer");

  const allWords = purposeMatchOf("TV Shows");
  assert.ok(allWords);
  assert.equal(allWords.purpose, "tv");
  assert.equal(allWords.tier, "all-words");

  const relaxed = purposeMatchOf("Filmer backup");
  assert.ok(relaxed);
  assert.equal(relaxed.purpose, "movie");
  assert.equal(relaxed.tier, "one-purpose");

  // A script without spaces needs the token found inside the name; a Latin
  // token never does, which is why "filming" is not a film.
  const inside = purposeMatchOf("我的电影收藏");
  assert.ok(inside);
  assert.equal(inside.purpose, "movie");
  assert.equal(inside.tier, "substring");
  assert.equal(purposeOfName("filming"), null);
});

test("no word names two purposes in the same language, and no purpose lists it twice", () => {
  for (const [language, block] of Object.entries(MEDIA_TOKENS)) {
    const seen = new Map<string, StoragePurpose>();
    for (const purpose of PURPOSES) {
      const tokens = block[purpose];
      assert.equal(
        new Set(tokens).size,
        tokens.length,
        `${language}/${purpose} lists a token twice`,
      );
      for (const token of tokens) {
        const other = seen.get(token);
        assert.equal(
          other,
          undefined,
          `${language}: "${token}" is listed as ${String(other)} and as ${purpose}`,
        );
        seen.set(token, purpose);
      }
    }
  }
});

test("every purpose is a folder in at least six languages", () => {
  for (const purpose of PURPOSES) {
    const languages = Object.values(MEDIA_TOKENS).filter((block) => block[purpose].length > 0);
    assert.ok(languages.length >= 6, `${purpose} is spelled in only ${languages.length} languages`);
  }
});

test("the table is sorted and lower-case, so a reviewer can trust the order", () => {
  const languages = Object.keys(MEDIA_TOKENS);
  assert.deepEqual(languages, [...languages].sort(), "language keys are sorted");
  for (const [language, block] of Object.entries(MEDIA_TOKENS)) {
    for (const purpose of PURPOSES) {
      const tokens = block[purpose];
      assert.deepEqual(tokens, [...tokens].sort(), `${language}/${purpose} is not sorted`);
      // A token with a space could never match: names are split on spaces first.
      for (const token of tokens) {
        assert.equal(token, token.toLowerCase(), `${language}/${purpose}: "${token}" is not lower case`);
        assert.ok(token.length > 0, `${language}/${purpose}: an empty token`);
        assert.ok(!/\s/u.test(token), `${language}/${purpose}: "${token}" is two words`);
      }
    }
  }
});

test("the flat token map is the deduplicated union of the language blocks", () => {
  for (const purpose of PURPOSES) {
    const union = new Set<string>();
    for (const block of Object.values(MEDIA_TOKENS)) {
      for (const token of block[purpose]) union.add(token);
    }
    assert.deepEqual(STORAGE_NAME_TOKENS[purpose], [...union].sort(), purpose);
  }
});
