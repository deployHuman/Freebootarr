/**
 * The Wanted view's active/history split over HTTP.
 *
 * "Wanted" is work still in progress: wanted, found and grabbed. Imported and
 * ignored (paused) rows are history. The list route's scope, the bulk filter
 * and the media row's wanted count must agree, or the tab badge and the
 * "Select all matching" action describe different sets.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { callJson, postJson, startE2eApp } from "./e2e-support.js";
import { resetWantedStore } from "../src/wanted.js";

test("scope splits in-progress from history, counts only active and filters bulk selections", async (t) => {
  resetWantedStore();
  const app = await startE2eApp();
  t.after(async () => {
    resetWantedStore();
    await app.close();
  });

  const add = async (subjectId: string, states: readonly string[]): Promise<string> => {
    const created = await postJson(app, "/api/wanted", {
      domainId: "movie.feature",
      subjectId,
      subjectName: `Film ${subjectId}`,
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const id = created.body.item.id as string;
    for (const state of states) {
      const changed = await postJson(app, `/api/wanted/${id}/state`, { state });
      assert.equal(changed.status, 200, JSON.stringify(changed.body));
    }
    return id;
  };

  const wantedId = await add("tmdb:101", []);
  const grabbedId = await add("tmdb:102", ["grabbed"]);
  const ignoredId = await add("tmdb:103", ["ignored"]);
  const importedId = await add("tmdb:104", ["grabbed", "imported"]);

  const active = await callJson(app, "/api/wanted?domainId=movie.feature&scope=active");
  assert.equal(active.status, 200, JSON.stringify(active.body));
  assert.deepEqual(
    active.body.items.map((item: { id: string }) => item.id).sort(),
    [wantedId, grabbedId].sort(),
  );
  assert.equal(active.body.page.total, 2);

  const history = await callJson(app, "/api/wanted?domainId=movie.feature&scope=history");
  assert.equal(history.status, 200, JSON.stringify(history.body));
  assert.deepEqual(
    history.body.items.map((item: { id: string }) => item.id).sort(),
    [ignoredId, importedId].sort(),
  );
  assert.equal(history.body.page.total, 2);

  const all = await callJson(app, "/api/wanted?domainId=movie.feature&scope=all");
  assert.equal(all.body.items.length, 4);
  assert.equal((await callJson(app, "/api/wanted?domainId=movie.feature")).body.items.length, 4);

  const imported = await callJson(app, "/api/wanted?domainId=movie.feature&state=imported");
  assert.deepEqual(imported.body.items.map((item: { id: string }) => item.id), [importedId]);
  assert.equal((await callJson(app, "/api/wanted?scope=recent")).status, 400);

  const media = await callJson(app, "/api/media");
  const movie = media.body.media.find((row: { mediaType: string }) => row.mediaType === "movie");
  assert.equal(movie.wanted, 2, "the Wanted tab count is active work only");

  const bulkPreview = await postJson(app, "/api/wanted/bulk", {
    action: "delete",
    filter: { domainId: "movie.feature", scope: "history" },
    dryRun: true,
  });
  assert.equal(bulkPreview.status, 200, JSON.stringify(bulkPreview.body));
  assert.equal(bulkPreview.body.report.matched, 2);
  assert.equal(bulkPreview.body.report.changed, 2);

  const invalidBulk = await postJson(app, "/api/wanted/bulk", {
    action: "delete",
    filter: { domainId: "movie.feature", scope: "recent" },
    dryRun: true,
  });
  assert.equal(invalidBulk.status, 400);
});
