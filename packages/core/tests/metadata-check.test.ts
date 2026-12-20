import { test } from "node:test";
import assert from "node:assert/strict";

import {
  checkProvider,
  ProviderError,
  type MetadataProvider,
  type ProviderCandidate,
} from "../src/metadata/index.js";

function candidate(overrides: Partial<ProviderCandidate> = {}): ProviderCandidate {
  return {
    provider: "fake",
    providerId: "candidate-1",
    kind: "artist",
    name: "An Artist",
    sortName: null,
    disambiguation: null,
    score: 90,
    confidence: 0.9,
    artist: null,
    date: null,
    primaryType: null,
    secondaryTypes: [],
    matchedAlias: null,
    country: null,
    area: null,
    beginArea: null,
    lifeSpan: null,
    gender: null,
    tags: [],
    ...overrides,
  };
}

function provider(overrides: Partial<MetadataProvider> = {}): MetadataProvider {
  return {
    id: "fake",
    async lookup() {
      throw new ProviderError("missing", "no such entity");
    },
    async search() {
      return [candidate()];
    },
    async aliases() {
      return [];
    },
    ...overrides,
  };
}

test("a provider that reports absence as missing passes", async () => {
  assert.deepEqual(await checkProvider(provider()), []);
});

test("a provider that invents an entity for an absent id is caught", async () => {
  const invented = provider({
    async lookup(subject) {
      return {
        provider: "fake",
        id: subject.providerId,
        kind: subject.kind,
        name: "Invented",
        sortName: null,
        disambiguation: null,
        providerIds: {},
        fetchedAt: new Date().toISOString(),
        score: null,
        confidence: null,
        raw: {},
      } as never;
    },
  });

  const violations = await checkProvider(invented, { kinds: ["artist"] });
  assert.ok(
    violations.some((v) => v.check === "missing-artist" && /instead of ProviderError/.test(v.message)),
  );
});

test("an untyped failure on a missing id is reported as a violation", async () => {
  const crash = provider({
    async lookup() {
      throw new Error("boom");
    },
  });

  const violations = await checkProvider(crash, { kinds: ["release"] });
  assert.ok(violations.some((v) => v.check === "missing-release" && /ProviderError/.test(v.message)));
});

test("a not-found that is not typed missing is distinguished from a crash", async () => {
  const wrongKind = provider({
    async lookup() {
      throw new ProviderError("unavailable", "upstream down");
    },
  });

  const violations = await checkProvider(wrongKind, { kinds: ["artist"] });
  assert.ok(
    violations.some((v) => v.check === "missing-artist" && /got "unavailable"/.test(v.message)),
  );
});

test("search results must be identifiable and scored within range", async () => {
  const broken = provider({
    async search() {
      return [candidate({ providerId: "", name: "", confidence: 2 })];
    },
  });

  const violations = await checkProvider(broken, { kinds: ["artist"] });
  const checks = violations.map((v) => v.check);

  assert.ok(checks.includes("search[0]"));
  const message = violations.find((v) => v.check === "search[0]")?.message ?? "";
  assert.match(message, /providerId/);
});

test("a lookup-only provider can skip the search probe", async () => {
  const lookupOnly = provider({
    async search() {
      throw new Error("search is not supported");
    },
  });

  assert.notDeepEqual(await checkProvider(lookupOnly), []);
  assert.deepEqual(await checkProvider(lookupOnly, { readOnly: true }), []);
});
