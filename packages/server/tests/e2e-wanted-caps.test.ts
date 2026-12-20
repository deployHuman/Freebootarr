/**
 * Wanted caps over HTTP.
 *
 * The routes share the one process store, whose admission caps read the
 * effective media settings live. These cases prove the settings write reaches
 * the store, the daily and total refusals have stable codes, pausing frees a
 * total slot, and the persisted list matches what the reads report.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";

import { callJson, patchJson, postJson, startE2eApp, type E2eApp } from "./e2e-support.js";

let app: E2eApp;

before(async () => {
  app = await startE2eApp();
});

after(async () => {
  await app.close();
});

async function addMusic(subjectId: string) {
  return postJson(app, "/api/wanted", {
    domainId: "music.release",
    subjectId,
    subjectName: `Album ${subjectId}`,
  });
}

test("music wanted caps apply to additions, restores and persisted state", async () => {
  const initial = await callJson(app, "/api/wanted/domains");
  assert.equal(initial.status, 200);
  const music = (initial.body.domains as any[]).find((domain) => domain.id === "music.release");
  assert.equal(music.limits.daily.limit, 25);
  assert.equal(music.limits.total.limit, 200);
  assert.equal(music.limits.total.used, 0);

  const limits = await patchJson(app, "/api/settings", {
    updates: [
      { key: "media.music.wanted.max_per_day", value: 2 },
      { key: "media.music.wanted.max_total", value: 3 },
    ],
  });
  assert.equal(limits.status, 200, JSON.stringify(limits.body));
  assert.deepEqual(limits.body.changed, [
    "media.music.wanted.max_per_day",
    "media.music.wanted.max_total",
  ]);

  const one = await addMusic("cap-one");
  const two = await addMusic("cap-two");
  assert.equal(one.status, 201);
  assert.equal(two.status, 201);

  const daily = await addMusic("cap-three");
  assert.equal(daily.status, 409, JSON.stringify(daily.body));
  assert.equal(daily.body.error.details.code, "wanted-cap");
  assert.equal(daily.body.error.details.refusals[0].reason, "daily");

  const raiseDaily = await patchJson(app, "/api/settings", {
    updates: [{ key: "media.music.wanted.max_per_day", value: 5 }],
  });
  assert.equal(raiseDaily.status, 200);
  const three = await addMusic("cap-three");
  assert.equal(three.status, 201);

  const total = await addMusic("cap-four");
  assert.equal(total.status, 409, JSON.stringify(total.body));
  assert.equal(total.body.error.details.code, "wanted-cap");
  assert.equal(total.body.error.details.refusals[0].reason, "total");

  const itemOne = one.body.item as { id: string };
  const paused = await postJson(app, `/api/wanted/${encodeURIComponent(itemOne.id)}/state`, {
    state: "ignored",
    reason: "make room",
  });
  assert.equal(paused.status, 200);
  const four = await addMusic("cap-four");
  assert.equal(four.status, 201, "an ignored item releases its active total slot");

  const restore = await postJson(app, `/api/wanted/${encodeURIComponent(itemOne.id)}/state`, {
    state: "wanted",
  });
  assert.equal(restore.status, 409, JSON.stringify(restore.body));
  assert.equal(restore.body.error.details.code, "wanted-cap");

  const listed = await callJson(app, "/api/wanted?mediaType=music&limit=100");
  assert.equal(listed.status, 200);
  assert.equal(listed.body.items.length, 4);
  assert.equal(
    listed.body.items.filter((item: { state: string }) => item.state === "wanted").length,
    3,
  );
  const persisted = new app.core.WantedStore().list();
  assert.equal(persisted.length, 4, "the cap refusals wrote nothing to disk");

  const after = await callJson(app, "/api/wanted/domains");
  const musicAfter = (after.body.domains as any[]).find((domain) => domain.id === "music.release");
  assert.equal(musicAfter.limits.daily.used, 4);
  assert.equal(musicAfter.limits.total.used, 3);
  assert.equal(musicAfter.limits.blockedBy, "total");
});
