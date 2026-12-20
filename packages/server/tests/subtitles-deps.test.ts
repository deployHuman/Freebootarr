import assert from "node:assert/strict";
import { test } from "node:test";

import { defaults } from "@freebootarr/core";
import { subtitleProviderSource } from "../src/subtitles-deps.js";

test("subtitle provider source becomes available without a restart after a key is saved", () => {
  let apiKey = "";
  const source = subtitleProviderSource({
    env: {},
    readSettings: () => {
      const settings = defaults();
      settings.lookups.opensubtitles_api_key = apiKey;
      return settings;
    },
  });
  assert.equal(source.providers.size, 0);
  assert.match(source.unavailable[0]?.reason ?? "", /lookups\.opensubtitles_api_key/);

  apiKey = "test-operator-key";
  assert.equal(source.providers.has("opensubtitles"), true);
  assert.deepEqual(source.unavailable, []);

  apiKey = "";
  assert.equal(source.providers.size, 0);
});
