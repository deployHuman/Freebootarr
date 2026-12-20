import { test } from "node:test";
import assert from "node:assert/strict";

import { SearchService } from "../src/registry/search.js";
import type { ProviderService } from "../src/registry/service.js";
import type { ProviderView } from "../src/registry/types.js";

function row(overrides: Partial<ProviderView>): ProviderView {
  return {
    id: "site-a",
    kind: "site",
    implementation: "torznab",
    name: "Site A",
    enabled: true,
    archived: false,
    settings: { baseUrl: "https://site.example/api" },
    available: true,
    unavailableReason: null,
    secrets: {},
    hasSecrets: true,
    ...overrides,
  } as ProviderView;
}

function serviceOf(rows: readonly ProviderView[]): ProviderService {
  return {
    list: () => [...rows],
    store: {
      withSecrets: () => null,
    },
  } as unknown as ProviderService;
}

test("the source skips a disabled row and names an unavailable one", () => {
  const service = new SearchService({
    service: serviceOf([
      row({ id: "broken", available: false, unavailableReason: "definition-required" }),
      row({ id: "disabled", enabled: false }),
      row({ id: "enabled", enabled: true }),
    ]),
  });

  const source = service.source();

  assert.deepEqual(source.indexers, [], "withSecrets is null in this stub, so no adapter is built");
  assert.deepEqual(source.unavailable, [
    { providerId: "broken", reason: "definition-required" },
    { providerId: "enabled", reason: "the provider row disappeared" },
  ]);
});

test("indexer() asks for one row only", () => {
  const service = new SearchService({
    service: serviceOf([
      row({ id: "first" }),
      row({ id: "second" }),
    ]),
  });

  assert.equal(service.indexer("second"), null);
  assert.equal(service.indexer("missing"), null);
});

test("an empty scope returns an honest empty answer and refuses a nameless site", async () => {
  const service = new SearchService({ service: serviceOf([]) });

  const answer = await service.search({ kind: "text", query: "anything" });
  assert.deepEqual(answer.candidates, []);
  assert.deepEqual(answer.outcomes, []);
  assert.equal(answer.deadlineExceeded, false);
  assert.deepEqual(answer.unavailable, []);
  assert.deepEqual(answer.scope, { kind: "all" });

  await assert.rejects(
    service.search({ kind: "text", query: "anything" }, { kind: "site" }),
    /a site scope needs an id/,
  );
});
