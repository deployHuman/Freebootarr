import { test } from "node:test";
import assert from "node:assert/strict";

import { tryParseJson, tryParseJsonObject } from "../src/json.js";

test("tryParseJson returns the parsed value for valid JSON", () => {
  assert.deepEqual(tryParseJson('{"a":1}'), { ok: true, value: { a: 1 } });
  assert.deepEqual(tryParseJson("[1,2]"), { ok: true, value: [1, 2] });
  assert.deepEqual(tryParseJson("42"), { ok: true, value: 42 });
  assert.deepEqual(tryParseJson("null"), { ok: true, value: null });
});

test("tryParseJson refuses invalid JSON without throwing", () => {
  assert.deepEqual(tryParseJson("{broken"), { ok: false });
  assert.deepEqual(tryParseJson(""), { ok: false });
  assert.deepEqual(tryParseJson("undefined"), { ok: false });
  assert.deepEqual(tryParseJson('{"a":1} trailing'), { ok: false });
});

test("tryParseJsonObject accepts objects and refuses everything else", () => {
  assert.deepEqual(tryParseJsonObject('{"a":1}'), { ok: true, value: { a: 1 } });
  assert.deepEqual(tryParseJsonObject("{}"), { ok: true, value: {} });
  assert.deepEqual(tryParseJsonObject("[]"), { ok: false });
  assert.deepEqual(tryParseJsonObject("null"), { ok: false });
  assert.deepEqual(tryParseJsonObject("42"), { ok: false });
  assert.deepEqual(tryParseJsonObject("{broken"), { ok: false });
});
