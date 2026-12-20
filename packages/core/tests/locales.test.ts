import { test } from "node:test";
import assert from "node:assert/strict";

import {
  INVALID_LANGUAGE_MESSAGE,
  INVALID_REGION_MESSAGE,
  LANGUAGE_CODES,
  LANGUAGE_OPTIONS,
  PRIMARY_TRANSLATION_TAGS,
  REGION_CODES,
  REGION_OPTIONS,
  isValidLanguageTag,
  isValidRegion,
  languageName,
  regionName,
} from "../src/locales.js";

test("region validation accepts ISO and TMDB codes and rejects free text", () => {
  assert.equal(isValidRegion("SE"), true);
  assert.equal(isValidRegion("AX"), true, "ISO 3166-1 code TMDB's own list omits");
  assert.equal(isValidRegion("XK"), true, "TMDB historical/user-assigned code");
  assert.equal(isValidRegion("se"), false, "lowercase is not canonical");
  assert.equal(isValidRegion("Sweden"), false);
  assert.equal(isValidRegion("XX"), false);
  assert.equal(isValidRegion(" SE"), false);
  assert.equal(new Set(REGION_OPTIONS.map((option) => option.code)).size, REGION_OPTIONS.length);
  assert.ok(REGION_CODES.has("SE"));
  assert.ok(REGION_OPTIONS.length >= 249);
  assert.match(regionName("SE"), /Sweden/);
  assert.equal(regionName("XX"), "XX");
});

test("language validation accepts canonical TMDB tags and rejects malformed input", () => {
  for (const tag of ["en-US", "sv-SE", "pt-BR", "sv", "cn-CN", "eo-EO", "ch-GU"]) {
    assert.equal(isValidLanguageTag(tag), true, `${tag} should be accepted`);
  }
  for (const tag of ["sv-se", "sv_SE", "Swedish", "en-US ", "eng", "zz-ZZ", "sv-SE-x"]) {
    assert.equal(isValidLanguageTag(tag), false, `${tag} should be refused`);
  }

  const codes = new Set(LANGUAGE_OPTIONS.map((option) => option.code));
  for (const tag of PRIMARY_TRANSLATION_TAGS) {
    assert.equal(codes.has(tag), true, `${tag} must be offered by the picker`);
  }
  assert.ok(LANGUAGE_CODES.has("sv"));
  assert.ok(LANGUAGE_CODES.has("en"));
  assert.match(languageName("sv-SE"), /Swedish/);
});

test("the published locale error messages name canonical examples", () => {
  assert.match(INVALID_REGION_MESSAGE, /SE/);
  assert.match(INVALID_LANGUAGE_MESSAGE, /en-US/);
});
