import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const stateDir = fs.mkdtempSync(path.join(process.cwd(), ".tmp-wanted-routes-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type Core = typeof import("@freebootarr/core");

let core: Core;
let server: http.Server;
let base: string;

before(async () => {
  core = await import("@freebootarr/core");
  core.migrate();

  const { createApp } = await import("../src/app.js");
  const app = createApp({ uiDir: null });
  server = http.createServer((request, response) => {
    void app(request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  const address = server.address() as { port: number };
  base = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  core.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

interface Reply {
  status: number;
  data: any;
}

async function call(route: string, init?: RequestInit): Promise<Reply> {
  const response = await fetch(`${base}${route}`, init);
  const data = (await response.json());
  return { status: response.status, data };
}

function post(route: string, body: unknown): Promise<Reply> {
  return call(route, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function addItem(
  subjectId: string,
  domainId = "movie.feature",
  subjectName = `Subject ${subjectId}`,
): Promise<any> {
  const added = await post("/api/wanted", { domainId, subjectId, subjectName });
  assert.ok(added.status === 201 || added.status === 200, JSON.stringify(added.data));
  return added.data.item;
}

test("the three domains are listed with a source count and an honest note", async () => {
  const { status, data } = await call("/api/wanted/domains");

  assert.equal(status, 200);
  assert.deepEqual(data.states, core.WANTED_STATES);

  const ids = data.domains.map((domain: any) => domain.id).sort();
  assert.deepEqual(ids, ["movie.feature", "music.release", "tv.episode"]);

  for (const domain of data.domains) {
    if (domain.id === "music.release") {
      // The deployed discovery sources are wired now: fresh releases plus one
      // Deezer album chart per configured genre.
      assert.ok(domain.sourceCount > 0, "music should have its discovery sources");
      assert.equal(domain.hasSources, true);
      assert.ok(domain.sources.some((source: any) => source.id === "listenbrainz-fresh"));
      assert.ok(domain.sources.some((source: any) => String(source.id).startsWith("deezer-")));
    } else {
      assert.equal(domain.sourceCount, 0, `${domain.id} should have no sources`);
      assert.equal(domain.hasSources, false);
      assert.equal(domain.note, "no sources configured");
      assert.deepEqual(domain.sources, []);
    }
    assert.equal(typeof domain.counts.total, "number");
    assert.equal(domain.acquire, true, "acquisition defaults on for every domain");
    assert.deepEqual(domain.quality, {
      profile: "any",
      ceiling: "any",
      cutoff: "none",
      upgradeAllowed: true,
    });
  }

  assert.deepEqual(data.transitions.wanted, ["found", "grabbed", "ignored"]);
});

test("POST /api/wanted adds an item and is idempotent for the same domain and subject", async () => {
  const first = await post("/api/wanted", {
    domainId: "tv.episode",
    subjectId: "idempotent-1",
    subjectName: "Show S01E01",
    reason: "pilot",
  });
  assert.equal(first.status, 201);
  assert.equal(first.data.created, true);
  assert.equal(first.data.item.state, "wanted");
  assert.equal(first.data.item.domainId, "tv.episode");
  assert.equal(first.data.item.mediaType, "tv");
  assert.equal(first.data.item.subjectKind, "episode");

  const second = await post("/api/wanted", {
    domainId: "tv.episode",
    subjectId: "idempotent-1",
    subjectName: "Show S01E01",
  });
  assert.equal(second.status, 200);
  assert.equal(second.data.created, false);
  assert.equal(second.data.item.id, first.data.item.id);

  const listed = await call("/api/wanted");
  const matches = listed.data.items.filter(
    (item: any) => item.subjectId === "idempotent-1",
  );
  assert.equal(matches.length, 1);
});

test("GET /api/wanted filters by domain, state and media type", async () => {
  await addItem("filter-movie", "movie.feature");
  const music = await addItem("filter-music", "music.release");

  const moved = await post(`/api/wanted/${encodeURIComponent(music.id)}/state`, {
    state: "found",
  });
  assert.equal(moved.status, 200);

  const byDomain = await call("/api/wanted?domainId=movie.feature");
  assert.equal(byDomain.status, 200);
  assert.ok(byDomain.data.items.length > 0);
  assert.ok(byDomain.data.items.every((item: any) => item.domainId === "movie.feature"));
  assert.ok(byDomain.data.items.some((item: any) => item.subjectId === "filter-movie"));
  assert.ok(!byDomain.data.items.some((item: any) => item.subjectId === "filter-music"));

  const byMediaType = await call("/api/wanted?mediaType=music");
  assert.equal(byMediaType.status, 200);
  assert.ok(byMediaType.data.items.length > 0);
  assert.ok(byMediaType.data.items.every((item: any) => item.mediaType === "music"));
  assert.ok(byMediaType.data.items.some((item: any) => item.subjectId === "filter-music"));

  const byState = await call("/api/wanted?state=found");
  assert.equal(byState.status, 200);
  assert.ok(byState.data.items.length > 0);
  assert.ok(byState.data.items.every((item: any) => item.state === "found"));
  assert.ok(byState.data.items.some((item: any) => item.subjectId === "filter-music"));
  assert.ok(!byState.data.items.some((item: any) => item.subjectId === "filter-movie"));

  const badState = await call("/api/wanted?state=never");
  assert.equal(badState.status, 400);
  assert.match(badState.data.error.message, /state must be one of/);
});

test("a state transition is accepted only when the table allows it and names both states otherwise", async () => {
  const item = await addItem("transition-1");

  const allowed = await post(`/api/wanted/${encodeURIComponent(item.id)}/state`, {
    state: "found",
    reason: "located",
  });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.data.item.state, "found");
  assert.equal(allowed.data.item.reason, "located");

  const illegal = await post(`/api/wanted/${encodeURIComponent(item.id)}/state`, {
    state: "imported",
  });
  assert.equal(illegal.status, 400);
  assert.equal(typeof illegal.data.error.message, "string");
  assert.match(illegal.data.error.message, /from found to imported/);

  const unchanged = await call("/api/wanted?domainId=movie.feature");
  const stored = unchanged.data.items.find((entry: any) => entry.id === item.id);
  assert.equal(stored.state, "found", "a refused transition must not write");

  const unknown = await post(`/api/wanted/${encodeURIComponent(item.id)}/state`, {
    state: "wanted",
  });
  assert.equal(unknown.status, 200);
  assert.equal(unknown.data.item.state, "wanted");
});

test("DELETE removes an item once and is a 404 the second time", async () => {
  const item = await addItem("delete-1");

  const removed = await call(`/api/wanted/${encodeURIComponent(item.id)}`, {
    method: "DELETE",
  });
  assert.equal(removed.status, 200);
  assert.equal(removed.data.removed, true);
  assert.equal(removed.data.id, item.id);

  const again = await call(`/api/wanted/${encodeURIComponent(item.id)}`, {
    method: "DELETE",
  });
  assert.equal(again.status, 404);
  assert.match(again.data.error.message, /not found/);

  const listed = await call("/api/wanted");
  assert.ok(!listed.data.items.some((entry: any) => entry.id === item.id));
});

test("a run on a domain with no sources reports why and writes no decisions", async () => {
  const before = await call("/api/decisions?limit=1000");
  assert.equal(before.status, 200);

  const run = await post("/api/wanted/run", { domainId: "movie.feature" });
  assert.equal(run.status, 200);
  assert.equal(run.data.report.domainId, "movie.feature");
  assert.match(run.data.report.note, /no sources configured/i);
  assert.deepEqual(run.data.report.sources, []);
  assert.deepEqual(run.data.report.errors, []);
  assert.equal(run.data.report.promoted, 0);

  const after = await call("/api/decisions?limit=1000");
  assert.equal(
    after.data.decisions.length,
    before.data.decisions.length,
    "a source-less run must not record decisions",
  );
});

test("a run on an unknown domain is a 404", async () => {
  const { status, data } = await post("/api/wanted/run", { domainId: "unknown.domain" });

  assert.equal(status, 404);
  assert.match(data.error.message, /unknown\.domain is not registered/);
});

test("an unknown domain on POST /api/wanted is a 404 and a missing subject is a 400", async () => {
  const unknown = await post("/api/wanted", {
    domainId: "unknown.domain",
    subjectId: "x",
    subjectName: "x",
  });
  assert.equal(unknown.status, 404);

  const missingSubject = await post("/api/wanted", {
    domainId: "movie.feature",
    subjectName: "x",
  });
  assert.equal(missingSubject.status, 400);
  assert.match(missingSubject.data.error.message, /subjectId/);
});

test("the wanted list pages, and the page says how much is behind it", async () => {
  await addItem("page-a");
  await addItem("page-b");
  await addItem("page-c");

  const all = await call("/api/wanted");
  assert.equal(all.status, 200);
  assert.equal(all.data.page.limit, core.CONFIG.list.defaultLimit.default);
  assert.equal(all.data.page.offset, 0);
  assert.equal(all.data.items.length, Math.min(all.data.page.total, all.data.page.limit));

  const paged = await call("/api/wanted?limit=2&offset=1");
  assert.equal(paged.status, 200);
  assert.equal(paged.data.page.limit, 2);
  assert.equal(paged.data.page.offset, 1);
  assert.equal(paged.data.page.total, all.data.page.total);
  assert.deepEqual(
    paged.data.items.map((item: any) => item.id),
    all.data.items.slice(1, 3).map((item: any) => item.id),
    "offset paging keeps the store's order",
  );

  const capped = await call(`/api/wanted?limit=${String(core.CONFIG.list.maxLimit.default + 1)}`);
  assert.equal(capped.data.page.limit, core.CONFIG.list.maxLimit.default);
  assert.equal((await call("/api/wanted?offset=-1")).status, 400);
});

test("bulk wanted state previews by default, applies explicitly and reports refusals", async () => {
  const a = await addItem("bulk-state-a", "movie.feature", "Bulk A");
  const b = await addItem("bulk-state-b", "movie.feature", "Bulk B");
  await post(`/api/wanted/${encodeURIComponent(b.id)}/state`, { state: "found" });
  await post(`/api/wanted/${encodeURIComponent(b.id)}/state`, { state: "grabbed" });

  const preview = await post("/api/wanted/bulk", {
    action: "state",
    state: "ignored",
    ids: [a.id, b.id, "wanted-missing"],
  });
  assert.equal(preview.status, 200, JSON.stringify(preview.data));
  assert.equal(preview.data.report.dryRun, true);
  assert.equal(preview.data.report.matched, 3);
  assert.equal(preview.data.report.changed, 2);
  assert.equal(preview.data.report.refused, 1);
  assert.equal(preview.data.report.refusals[0].code, "not-found");

  const before = await call("/api/wanted?domainId=movie.feature");
  assert.equal(before.data.items.find((item: any) => item.id === a.id).state, "wanted");
  assert.equal(before.data.items.find((item: any) => item.id === b.id).state, "grabbed");

  const applied = await post("/api/wanted/bulk", {
    action: "state",
    state: "ignored",
    reason: "paused in bulk",
    ids: [a.id, b.id, "wanted-missing"],
    dryRun: false,
  });
  assert.equal(applied.status, 200);
  assert.equal(applied.data.report.dryRun, false);
  assert.equal(applied.data.report.changed, 2);
  const after = await call("/api/wanted?domainId=movie.feature");
  const storedA = after.data.items.find((item: any) => item.id === a.id);
  const storedB = after.data.items.find((item: any) => item.id === b.id);
  assert.equal(storedA.state, "ignored");
  assert.equal(storedA.reason, "paused in bulk");
  assert.equal(storedB.state, "ignored");

  const found = await addItem("bulk-state-c", "movie.feature", "Bulk C");
  await post(`/api/wanted/${encodeURIComponent(found.id)}/state`, { state: "found" });
  const refused = await post("/api/wanted/bulk", {
    action: "state",
    state: "imported",
    ids: [found.id],
    dryRun: false,
  });
  assert.equal(refused.status, 200);
  assert.equal(refused.data.report.changed, 0);
  assert.equal(refused.data.report.refused, 1);
  assert.equal(refused.data.report.refusals[0].code, "invalid-transition");
  const still = await call("/api/wanted?domainId=movie.feature");
  assert.equal(still.data.items.find((item: any) => item.id === found.id).state, "found");
});

test("bulk wanted delete can target every item matching a filter", async () => {
  const tvA = await addItem("bulk-tv-a", "tv.episode", "Bulk TV A");
  const tvB = await addItem("bulk-tv-b", "tv.episode", "Bulk TV B");
  const before = await call("/api/wanted?domainId=tv.episode&state=wanted");
  const wantedCount = before.data.page.total as number;
  assert.ok(wantedCount >= 2);

  const preview = await post("/api/wanted/bulk", {
    action: "delete",
    filter: { domainId: "tv.episode", state: "wanted" },
  });
  assert.equal(preview.status, 200, JSON.stringify(preview.data));
  assert.equal(preview.data.report.dryRun, true);
  assert.equal(preview.data.report.action, "delete");
  assert.equal(preview.data.report.matched, wantedCount);
  assert.equal(preview.data.report.changed, wantedCount);
  assert.ok(preview.data.report.changedIds.includes(tvA.id));
  assert.ok(preview.data.report.changedIds.includes(tvB.id));
  assert.equal(
    (await call("/api/wanted?domainId=tv.episode&state=wanted")).data.page.total,
    wantedCount,
  );

  const applied = await post("/api/wanted/bulk", {
    action: "delete",
    filter: { domainId: "tv.episode", state: "wanted" },
    dryRun: false,
  });
  assert.equal(applied.status, 200);
  assert.equal(applied.data.report.changed, wantedCount);
  assert.equal(
    (await call("/api/wanted?domainId=tv.episode&state=wanted")).data.page.total,
    0,
  );
  const bulkEvent = core
    .listEvents({ type: "wanted.bulk.applied", limit: 20 })
    .find(
      (event) =>
        Array.isArray(event.payload.items) &&
        event.payload.items.some((entry: { id?: string }) => entry.id === tvA.id),
    );
  assert.ok(bulkEvent);
  assert.equal(bulkEvent.mediaType, "tv");
  const bulkItems = bulkEvent.payload.items as Array<{ subjectName: string }>;
  const bulkNames = bulkItems.map((entry) => entry.subjectName);
  assert.ok(bulkNames.includes("Bulk TV A"));
  assert.ok(bulkNames.includes("Bulk TV B"));
  assert.deepEqual(
    core.listEvents({ subjectId: "bulk-tv-a", limit: 50 }).map((event) => event.type),
    ["wanted.added"],
    "bulk delete emits one event, not one per removed item",
  );
});

test("bulk wanted validates its action, selection, filter and dryRun", async () => {
  const both = await post("/api/wanted/bulk", {
    action: "delete",
    ids: ["wanted-1"],
    filter: {},
  });
  assert.equal(both.status, 400);
  assert.match(both.data.error.message, /exactly one of ids or filter/);

  const unknownField = await post("/api/wanted/bulk", {
    action: "delete",
    filter: { nope: "x" },
  });
  assert.equal(unknownField.status, 400);
  assert.match(unknownField.data.error.message, /filter\.nope/);

  const badDryRun = await post("/api/wanted/bulk", {
    action: "delete",
    filter: {},
    dryRun: "yes",
  });
  assert.equal(badDryRun.status, 400);
  assert.match(badDryRun.data.error.message, /dryRun must be a boolean/);

  const stateWithDelete = await post("/api/wanted/bulk", {
    action: "delete",
    state: "ignored",
    filter: {},
  });
  assert.equal(stateWithDelete.status, 400);
  assert.match(stateWithDelete.data.error.message, /state cannot be used with delete/);

  const badAction = await post("/api/wanted/bulk", { action: "nudge", filter: {} });
  assert.equal(badAction.status, 400);
  assert.match(badAction.data.error.message, /action must be/);

  const getBulk = await call("/api/wanted/bulk");
  assert.equal(getBulk.status, 405);
});
