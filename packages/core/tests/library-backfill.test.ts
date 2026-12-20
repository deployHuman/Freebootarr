import { test } from "node:test";
import assert from "node:assert/strict";

import { runLibraryBackfill, type LibraryBackfillDeps } from "../src/library/backfill.js";
import type { SubjectPolicyRecord } from "../src/library/catalog.js";
import { wantedId, type WantedItem, type WantedItemInput, type WantedAddManyResult } from "../src/wanted/index.js";

const AT = "2026-12-14T12:00:00.000Z";

function policy(overrides: Partial<SubjectPolicyRecord> & Pick<SubjectPolicyRecord, "catalogKey">): SubjectPolicyRecord {
  const parts = overrides.catalogKey.split(":");
  const mediaType = (parts[0] ?? "movie") as SubjectPolicyRecord["mediaType"];
  const subjectKind = parts[1] ?? "movie";
  const subjectId = parts.slice(2).join(":");
  const { catalogKey, ...rest } = overrides;
  return {
    mediaType,
    subjectKind,
    subjectId,
    tracking: "all",
    favourite: false,
    priority: 0,
    origin: "manual",
    reason: null,
    createdAt: AT,
    updatedAt: AT,
    updatedBy: "test",
    ...rest,
    catalogKey,
  };
}

function wantedItem(input: WantedItemInput): WantedItem {
  const at = input.at ?? AT;
  return {
    id: wantedId(input.domainId, input.subjectId),
    domainId: input.domainId,
    mediaType: input.mediaType,
    subjectKind: input.subjectKind,
    subjectId: input.subjectId,
    subjectName: input.subjectName,
    state: input.state ?? "wanted",
    reason: input.reason ?? null,
    createdAt: at,
    updatedAt: at,
    runId: input.runId ?? null,
    origin: input.origin ?? (input.runId == null ? "manual" : input.runId.startsWith("backfill-") ? "backfill" : "discovery"),
  };
}

function makeDeps(overrides: Partial<LibraryBackfillDeps> = {}): {
  deps: LibraryBackfillDeps;
  added: WantedItemInput[];
} {
  const added: WantedItemInput[] = [];
  const items: WantedItem[] = [];
  const deps: LibraryBackfillDeps = {
    policies: () => [],
    wanted: () => items,
    owned: () => false,
    subjectName: (entry) => `Name ${entry.subjectId}`,
    acquisitionEnabled: () => true,
    addWanted: (inputs, _actor): WantedAddManyResult => {
      const createdIds: string[] = [];
      const result = inputs.map((input) => {
        const item = wantedItem(input);
        if (!items.some((entry) => entry.id === item.id)) {
          items.push(item);
          added.push(input);
          createdIds.push(item.id);
        }
        return item;
      });
      return { items: result, created: createdIds.length, createdIds, refused: [] };
    },
    ...overrides,
  };
  return { deps, added };
}

test("a dry-run backfill reports would-be wanted items and writes nothing", () => {
  const existing = wantedItem({
    domainId: "movie.feature",
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "tmdb:604",
    subjectName: "Existing",
  });
  const policies = [
    policy({ catalogKey: "movie:movie:tmdb:603" }),
    policy({ catalogKey: "movie:movie:tmdb:604" }),
    policy({ catalogKey: "movie:movie:tmdb:605" }),
    policy({ catalogKey: "music:release:rel-1" }),
    policy({ catalogKey: "tv:series:show-1" }),
    policy({ catalogKey: "movie:movie:tmdb:606", tracking: "future" }),
  ];
  const { deps, added } = makeDeps({
    policies: () => policies,
    wanted: () => [existing],
    owned: (catalogKey) => catalogKey === "movie:movie:tmdb:605",
    subjectName: (entry) => (entry.catalogKey === "music:release:rel-1" ? "Album" : "Film"),
  });

  const report = runLibraryBackfill(deps, { dryRun: true, limit: 100, actor: "tester" });

  assert.equal(report.dryRun, true);
  assert.equal(report.matched, 5, "future is not a backfill candidate");
  assert.equal(report.scanned, 5);
  assert.equal(report.wouldCreate, 2);
  assert.equal(report.created, 0);
  assert.equal(report.skipped, 3);
  assert.equal(report.complete, true);
  assert.equal(added.length, 0, "a dry run adds nothing");
  assert.deepEqual(
    report.items.map((item) => [item.catalogKey, item.action, item.reason]),
    [
      ["movie:movie:tmdb:603", "would-create", null],
      ["movie:movie:tmdb:604", "exists", "wanted"],
      ["movie:movie:tmdb:605", "skipped", "already-owned"],
      ["music:release:rel-1", "would-create", null],
      ["tv:series:show-1", "skipped", "episode-inventory-required"],
    ],
  );
});

test("an applied backfill creates one bounded page, records the run, and is idempotent", () => {
  const policies = [
    policy({ catalogKey: "movie:movie:tmdb:603" }),
    policy({ catalogKey: "movie:movie:tmdb:604" }),
  ];
  const { deps, added } = makeDeps({
    policies: () => policies,
    subjectName: (entry) => (entry.subjectId === "tmdb:603" ? "The Matrix" : "Reloaded"),
  });

  const first = runLibraryBackfill(deps, {
    dryRun: false,
    limit: 1,
    actor: "tester",
    runId: "run-1",
  });
  assert.equal(first.created, 1);
  assert.equal(first.complete, false);
  assert.equal(first.nextOffset, 1);
  assert.equal(first.items[0]?.action, "created");
  assert.equal(first.items[0]?.wantedId, wantedId("movie.feature", "tmdb:603"));
  assert.equal(added[0]?.runId, "run-1");
  assert.equal(added[0]?.reason, "backfill");

  const second = runLibraryBackfill(deps, {
    dryRun: false,
    limit: 10,
    offset: 1,
    actor: "tester",
  });
  assert.equal(second.created, 1);
  assert.equal(second.complete, true);
  assert.equal(second.nextOffset, null);
  assert.equal(added.length, 2);

  const again = runLibraryBackfill(deps, { dryRun: false, limit: 10, actor: "tester" });
  assert.equal(again.created, 0);
  assert.equal(again.skipped, 2);
  assert.deepEqual(again.items.map((item) => [item.action, item.reason]), [
    ["exists", "wanted"],
    ["exists", "wanted"],
  ]);
});

test("acquisition-disabled media types and catalog key filters are respected", () => {
  const policies = [
    policy({ catalogKey: "movie:movie:tmdb:603" }),
    policy({ catalogKey: "movie:movie:tmdb:604" }),
  ];
  const { deps, added } = makeDeps({
    policies: () => policies,
    acquisitionEnabled: () => false,
  });
  const disabled = runLibraryBackfill(deps, { dryRun: false, limit: 10, actor: "tester" });
  assert.equal(disabled.created, 0);
  assert.deepEqual(disabled.items.map((item) => item.reason), [
    "media-acquisition-disabled",
    "media-acquisition-disabled",
  ]);

  const filtered = runLibraryBackfill(
    makeDeps({ policies: () => policies }).deps,
    {
      dryRun: true,
      limit: 10,
      actor: "tester",
      catalogKeys: ["movie:movie:tmdb:604"],
    },
  );
  assert.equal(filtered.matched, 1);
  assert.equal(filtered.items[0]?.catalogKey, "movie:movie:tmdb:604");
  assert.equal(added.length, 0);
});
