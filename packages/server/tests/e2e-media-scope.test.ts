/**
 * Media scope through the real app.
 *
 * The claim this file drives is the repository's rule that the switch is a
 * setting and nothing else: the only write is `PATCH /api/settings` with
 * `media.<type>.enabled`, and the effect is read back through `GET /api/media`
 * and `GET /api/settings`. Disabling a type must not change its counts — the
 * switch hides a page, it never deletes a row — and there must be no
 * `PATCH /api/media/:type` to write the same value a second way.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";

import {
  callJson,
  patchJson,
  postJson,
  settingValue,
  startE2eApp,
  type E2eApp,
} from "./e2e-support.js";

interface MediaRow {
  readonly mediaType: string;
  readonly enabled: boolean;
  readonly acquire: boolean;
  readonly quality: {
    readonly profile: string;
    readonly cutoff: string;
    readonly upgradeAllowed: boolean;
  };
  readonly domains: readonly string[];
  readonly library: number;
  readonly wanted: number;
  readonly settings: number;
}

interface MediaBody {
  readonly media: readonly MediaRow[];
  readonly enabled: readonly string[];
  readonly count: number;
}

let app: E2eApp;

before(async () => {
  app = await startE2eApp();
});

after(async () => {
  await app.close();
});

function rowOf(body: MediaBody, type: string): MediaRow {
  const found = body.media.find((candidate) => candidate.mediaType === type);
  assert.ok(found !== undefined, `the report is missing the ${type} row`);
  return found;
}

test("every type starts enabled and music reports its registered domain", async () => {
  const response = await callJson(app, "/api/media");

  assert.equal(response.status, 200);
  const body = response.body as MediaBody;
  assert.equal(body.count, 3);
  assert.deepEqual(
    body.media.map((entry) => entry.mediaType),
    ["music", "movie", "tv"],
  );
  assert.deepEqual(body.enabled, ["music", "movie", "tv"]);
  for (const entry of body.media) assert.equal(entry.enabled, true);
  assert.ok(
    rowOf(body, "music").domains.includes("music.release"),
    "the music row must name the registered music.release domain",
  );
});

test("disabling a type through PATCH /api/settings hides nothing and deletes nothing", async () => {
  const beforeMedia = (await callJson(app, "/api/media")).body as MediaBody;
  const libraryBefore = rowOf(beforeMedia, "movie").library;

  const written = await patchJson(app, "/api/settings", {
    updates: [{ key: "media.movie.enabled", value: false, note: "set from the e2e spec" }],
  });
  assert.equal(written.status, 200, JSON.stringify(written.body));
  assert.deepEqual(written.body.changed, ["media.movie.enabled"]);

  const afterMedia = (await callJson(app, "/api/media")).body as MediaBody;
  const movie = rowOf(afterMedia, "movie");
  assert.equal(movie.enabled, false);
  assert.equal(movie.library, libraryBefore, "a disabled type keeps every row");
  assert.deepEqual(afterMedia.enabled, ["music", "tv"]);
  assert.equal(afterMedia.count, 3, "a disabled type is still one of the three rows");

  const settings = await callJson(app, "/api/settings");
  assert.equal(settings.status, 200);
  assert.equal(settingValue(settings.body, "media.movie.enabled"), false);
  const entry = (
    settings.body.settings as { key: string; value: unknown; isOverride: boolean }[]
  ).find((candidate) => candidate.key === "media.movie.enabled");
  assert.ok(entry !== undefined, "the switch must be a published settings leaf");
  assert.equal(entry.isOverride, true, "the value written above is listed as an override");
});

test("a disabled type refuses new discovery, wanted items and reports its disabled state", async () => {
  const domains = await callJson(app, "/api/wanted/domains");
  assert.equal(domains.status, 200);
  const movie = (domains.body.domains as { id: string; enabled: boolean }[]).find(
    (entry) => entry.id === "movie.feature",
  );
  assert.equal(movie?.enabled, false, "the domain list tells the UI why new work is blocked");

  const run = await postJson(app, "/api/wanted/run", { domainId: "movie.feature" });
  assert.equal(run.status, 403, JSON.stringify(run.body));
  assert.equal(run.body.error.details.code, "media-disabled");

  const add = await postJson(app, "/api/wanted", {
    domainId: "movie.feature",
    subjectId: "tmdb:1",
    subjectName: "A Film",
  });
  assert.equal(add.status, 403, JSON.stringify(add.body));
  assert.equal(add.body.error.details.code, "media-disabled");
});

test("per-media quality, naming and indexer categories are published and validated", async () => {
  const settings = await callJson(app, "/api/settings");
  const entries = settings.body.settings as {
    key: string;
    scope: string;
    group: string;
    kind: string;
    itemKind: string | null;
    values: string[] | null;
  }[];
  for (const type of ["music", "movie", "tv"]) {
    for (const leaf of [
      "quality.profile",
      "quality.ceiling",
      "quality.cutoff",
      "quality.upgrade_allowed",
      "naming.template",
      "naming.folder_template",
      "indexers.categories",
      "indexers.tiers",
    ]) {
      const entry = entries.find((candidate) => candidate.key === `media.${type}.${leaf}`);
      assert.ok(entry !== undefined, `missing media.${type}.${leaf}`);
      assert.equal(entry.scope, type);
      assert.equal(entry.group, "media");
      if (leaf === "indexers.categories") {
        assert.equal(entry.kind, "list");
        assert.equal(entry.itemKind, "category", "categories publish the catalogue picker");
      }
    }
  }
  const musicProfile = entries.find((entry) => entry.key === "media.music.quality.profile");
  assert.ok(musicProfile?.values?.includes("lossless-16"));

  const badCategory = await patchJson(app, "/api/settings", {
    updates: [{ key: "media.movie.indexers.categories", value: [999] }],
  });
  assert.equal(badCategory.status, 400);
});

test("there is no second write path: PATCH /api/media/movie is a 404", async () => {
  const response = await callJson(app, "/api/media/movie", { method: "PATCH" });
  assert.equal(response.status, 404);
});

test("the switch turns back on through the same setting, and the report follows", async () => {
  const written = await patchJson(app, "/api/settings", {
    updates: [{ key: "media.movie.enabled", value: true }],
  });
  assert.equal(written.status, 200, JSON.stringify(written.body));

  const body = (await callJson(app, "/api/media")).body as MediaBody;
  assert.equal(rowOf(body, "movie").enabled, true);
  assert.deepEqual(body.enabled, ["music", "movie", "tv"]);
});

test("the per-media quality profile rejects a candidate below its floor", async () => {
  const tooLow = await patchJson(app, "/api/settings", {
    updates: [{ key: "media.movie.quality.profile", value: "bluray-1080p" }],
  });
  assert.equal(tooLow.status, 200, JSON.stringify(tooLow.body));

  const low = await postJson(app, "/api/evaluate", {
    mediaType: "movie",
    candidate: { title: "A Film", source: "dvd", resolution: "480p" },
  });
  assert.equal(low.status, 200);
  assert.equal(low.body.validation.outcome, "rejected");
  assert.equal(low.body.validation.gate, "quality_not_allowed");

  const good = await postJson(app, "/api/evaluate", {
    mediaType: "movie",
    candidate: { title: "A Film", source: "bluray", resolution: "1080p" },
  });
  assert.equal(good.status, 200);
  assert.equal(good.body.validation.outcome, "approved");

  const reset = await patchJson(app, "/api/settings", {
    updates: [{ key: "media.movie.quality.profile", value: "any" }],
  });
  assert.equal(reset.status, 200);
});

test("the per-media quality ceiling rejects a candidate above it", async () => {
  const set = await patchJson(app, "/api/settings", {
    updates: [{ key: "media.movie.quality.ceiling", value: "web-1080p" }],
  });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  try {
    const high = await postJson(app, "/api/evaluate", {
      mediaType: "movie",
      candidate: { title: "A Film", source: "web", resolution: "2160p" },
    });
    assert.equal(high.status, 200);
    assert.equal(high.body.validation.outcome, "rejected");
    assert.equal(high.body.validation.gate, "quality_not_allowed");
    assert.match(JSON.stringify(high.body.validation.reasons), /above the movie quality ceiling rank/);

    const allowed = await postJson(app, "/api/evaluate", {
      mediaType: "movie",
      candidate: { title: "A Film", source: "web", resolution: "1080p" },
    });
    assert.equal(allowed.status, 200);
    assert.equal(allowed.body.validation.outcome, "approved");
  } finally {
    const reset = await patchJson(app, "/api/settings", {
      updates: [{ key: "media.movie.quality.ceiling", value: "any" }],
    });
    assert.equal(reset.status, 200);
  }
});

test("the media report and wanted domains carry the acquisition switch and quality gate", async () => {
  const written = await patchJson(app, "/api/settings", {
    updates: [
      { key: "media.movie.acquire", value: false },
      { key: "media.movie.quality.profile", value: "bluray-1080p" },
      { key: "media.movie.quality.ceiling", value: "remux-1080p" },
      { key: "media.movie.quality.cutoff", value: "bluray-2160p" },
      { key: "media.movie.quality.upgrade_allowed", value: false },
    ],
  });
  assert.equal(written.status, 200, JSON.stringify(written.body));

  try {
    const media = (await callJson(app, "/api/media")).body as MediaBody;
    const movie = rowOf(media, "movie");
    assert.equal(movie.acquire, false);
    assert.deepEqual(movie.quality, {
      profile: "bluray-1080p",
      ceiling: "remux-1080p",
      cutoff: "bluray-2160p",
      upgradeAllowed: false,
    });

    const domains = await callJson(app, "/api/wanted/domains");
    assert.equal(domains.status, 200);
    const domain = (
      domains.body.domains as {
        id: string;
        acquire: boolean;
        quality: { profile: string; ceiling: string; cutoff: string; upgradeAllowed: boolean };
      }[]
    ).find((entry) => entry.id === "movie.feature");
    assert.equal(domain?.acquire, false);
    assert.equal(domain?.quality.profile, "bluray-1080p");
    assert.equal(domain?.quality.ceiling, "remux-1080p");
    assert.equal(domain?.quality.cutoff, "bluray-2160p");
    assert.equal(domain?.quality.upgradeAllowed, false);
  } finally {
    const reset = await patchJson(app, "/api/settings", {
      updates: [
        { key: "media.movie.acquire", value: true },
        { key: "media.movie.quality.profile", value: "any" },
        { key: "media.movie.quality.ceiling", value: "any" },
        { key: "media.movie.quality.cutoff", value: "none" },
        { key: "media.movie.quality.upgrade_allowed", value: true },
      ],
    });
    assert.equal(reset.status, 200, JSON.stringify(reset.body));
  }
});
