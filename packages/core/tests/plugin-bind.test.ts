import { test } from "node:test";
import assert from "node:assert/strict";

import {
  bindAdapter,
  bindRater,
  bindScorer,
  bindValidator,
  CORE_API,
  isAdapterKind,
  parseManifest,
  PluginManifestError,
  type PluginManifest,
} from "../src/plugins/index.js";
import type { Rater, Scorer, Validator } from "../src/engine/types.js";

function manifest(overrides: Record<string, unknown> = {}): PluginManifest {
  return parseManifest({
    id: "org.example.qbit",
    name: "Example client",
    version: "1.0.0",
    coreApi: CORE_API,
    entry: "main.js",
    kinds: ["client"],
    mediaTypes: [],
    components: [],
    protocol: "torrent",
    ...overrides,
  });
}

function scorerManifest(overrides: Record<string, unknown> = {}): PluginManifest {
  return manifest({
    id: "org.example.scorer",
    kinds: ["scorer"],
    mediaTypes: ["music"],
    components: ["preferred_edition"],
    protocol: null,
    ...overrides,
  });
}

test("an adapter binds when its id and protocol match the manifest", () => {
  const client = { id: "org.example.qbit", protocol: "torrent" as const };
  assert.equal(bindAdapter(manifest(), "client", client), client);
});

test("an implementation may not choose its own identity", () => {
  const impostor = { id: "org.example.other", protocol: "torrent" as const };

  assert.throws(
    () => bindAdapter(manifest(), "client", impostor),
    (error: unknown) =>
      error instanceof PluginManifestError &&
      error.path === "id" &&
      /identity must match/.test(error.message),
  );
});

test("a kind the manifest did not declare is refused", () => {
  const indexer = { id: "org.example.qbit" };

  assert.throws(
    () => bindAdapter(manifest(), "indexer", indexer),
    /does not declare "indexer"/,
  );
});

test("a client may not claim a protocol the manifest did not declare", () => {
  const client = { id: "org.example.qbit", protocol: "usenet" as const };

  assert.throws(() => bindAdapter(manifest(), "client", client), /implements "usenet"/);
});

test("a manifest for another core API is refused before binding", () => {
  const client = { id: "org.example.qbit", protocol: "torrent" as const };
  assert.throws(
    () => bindAdapter(manifest({ coreApi: CORE_API + 1 }), "client", client),
    /plugin targets core API/,
  );
});

test("a scorer may only produce components the manifest declared", () => {
  const scorer: Scorer<unknown> = {
    id: "org.example.scorer.edition",
    version: 1,
    component: "preferred_edition",
    score: () => 1,
  };
  assert.equal(bindScorer(scorerManifest(), "music", scorer), scorer);

  const undeclared: Scorer<unknown> = { ...scorer, component: "preferred_group" };
  assert.throws(
    () => bindScorer(scorerManifest(), "music", undeclared),
    (error: unknown) =>
      error instanceof PluginManifestError &&
      error.path === "components" &&
      /does not declare/.test(error.message),
  );
});

test("a policy plugin may not register for a media type it did not declare", () => {
  const policies = scorerManifest({ kinds: ["rater", "scorer", "validator"] });
  const rater: Rater<unknown> = {
    id: "org.example.rater",
    version: 1,
    rate: () => ({ rank: 0, label: "x" }),
  };
  const validator: Validator<unknown> = {
    id: "org.example.validator",
    version: 1,
    validate: () => [],
  };

  assert.equal(bindRater(policies, "music", rater), rater);
  assert.equal(bindValidator(policies, "music", validator), validator);

  assert.throws(() => bindRater(policies, "tv", rater), /does not cover tv/);
  assert.throws(() => bindValidator(policies, "movie", validator), /does not cover movie/);
});

test("adapter kinds are exactly the substitutable ones", () => {
  for (const kind of ["client", "indexer", "source", "metadata"] as const) {
    assert.equal(isAdapterKind(kind), true);
  }
  for (const kind of ["rater", "scorer", "validator"] as const) {
    assert.equal(isAdapterKind(kind), false);
  }
});
