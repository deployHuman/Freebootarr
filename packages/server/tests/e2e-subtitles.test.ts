import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  callJson,
  patchJson,
  postJson,
  startE2eApp,
} from "./e2e-support.js";

test("subtitle routes preview, apply and undo a sidecar through the provider port", async () => {
  const libraryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-subtitles-e2e-"));
  const movieDir = path.join(libraryRoot, "Example (2020)");
  fs.mkdirSync(movieDir, { recursive: true });
  const mediaPath = path.join(movieDir, "Example (2020).mkv");
  fs.writeFileSync(mediaPath, Buffer.alloc(2048, 3));

  let downloads = 0;
  const fakeProvider = {
    id: "fake",
    label: "Fake Subtitles",
    async search() {
      return [
        {
          provider: "fake",
          providerSubtitleId: "1",
          providerFileId: "101",
          providerLanguage: "en",
          language: "en",
          forced: false,
          hearingImpaired: false,
          machineTranslated: false,
          aiTranslated: false,
          releaseName: "Example.2020.1080p",
          fileName: "Example.2020.en.srt",
          hashMatch: true,
          downloadCount: 100,
          ratings: 5,
          fromTrusted: true,
          score: 0,
          reasons: [],
        },
      ];
    },
    async download() {
      downloads += 1;
      return {
        files: [
          {
            name: "Example.2020.en.srt",
            bytes: new TextEncoder().encode("1\n00:00:01,000 --> 00:00:02,000\nHello\n"),
            format: "srt" as const,
          },
        ],
        remaining: 99,
        resetAt: null,
      };
    },
    async probe() {
      return { status: 200, reason: null };
    },
  };

  const app = await startE2eApp({
    setup: () => ({
      subtitles: {
        providers: new Map([["fake", fakeProvider as never]]),
        unavailable: [],
        providerOrder: ["fake"],
        probeKey: async () => ({ status: 200, reason: null }),
      },
    }),
  });
  try {
    const catalogKey = app.core.catalogKeyOf("movie", "feature", "tmdb:603");
    app.core.insertAdoptedLibraryRows([
      {
        recordedAt: "2026-12-17T20:00:00.000Z",
        decidedAt: null,
        decisionId: null,
        origin: "adopted",
        mediaType: "movie",
        subjectKind: "feature",
        subjectId: "tmdb:603",
        subjectName: "Example",
        path: mediaPath,
        sizeBytes: 2048,
        placedHow: "adopted",
        qualityJson: null,
        componentsJson: null,
        revisionJson: null,
        updatedAt: null,
      },
    ]);
    const saved = await patchJson(app, "/api/settings", {
      updates: [
        { key: "import.library_root", value: libraryRoot },
        { key: "subtitles.languages", value: ["en"] },
        { key: "subtitles.write", value: true },
      ],
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));

    const providers = await callJson(app, "/api/subtitles/providers");
    assert.equal(providers.status, 200);
    assert.equal(providers.body.providers.some((entry: any) => entry.id === "fake" && entry.available), true);

    const probe = await postJson(app, "/api/subtitles/providers/fake/probe", { key: "typed-key" });
    assert.equal(probe.status, 200);
    assert.equal(probe.body.ok, true);
    assert.equal(JSON.stringify(probe.body).includes("typed-key"), false);

    const lookup = await callJson(
      app,
      `/api/subtitles/lookup?mediaPath=${encodeURIComponent(mediaPath)}&language=en`,
    );
    assert.equal(lookup.status, 200);
    assert.equal(lookup.body.candidates.length, 1);

    const preview = await postJson(app, "/api/subtitles/fetch", {
      catalogKeys: [catalogKey],
      mediaPaths: [mediaPath],
      dryRun: true,
    });
    assert.equal(preview.status, 200);
    assert.equal(preview.body.planned, 1);
    assert.equal(preview.body.written, 0);
    assert.equal(downloads, 0);
    const sidecar = path.join(movieDir, "Example (2020).en.srt");
    assert.equal(fs.existsSync(sidecar), false);

    const unconfirmed = await postJson(app, "/api/subtitles/fetch", {
      catalogKeys: [catalogKey],
      mediaPaths: [mediaPath],
      dryRun: false,
    });
    assert.equal(unconfirmed.status, 400);

    const applied = await postJson(app, "/api/subtitles/fetch", {
      catalogKeys: [catalogKey],
      mediaPaths: [mediaPath],
      dryRun: false,
      confirm: true,
    });
    assert.equal(applied.status, 200, JSON.stringify(applied.body));
    assert.equal(applied.body.written, 1);
    assert.equal(downloads, 1);
    assert.ok(fs.existsSync(sidecar));

    const runs = await callJson(app, "/api/subtitles/runs");
    assert.equal(runs.status, 200);
    assert.equal(runs.body.runs.length, 1);
    const runId = runs.body.runs[0].id as string;
    const run = await callJson(app, `/api/subtitles/runs/${encodeURIComponent(runId)}`);
    assert.equal(run.status, 200);
    assert.equal(run.body.writes[0].outcome, "written");

    const undo = await postJson(app, `/api/subtitles/runs/${encodeURIComponent(runId)}/undo`, {
      dryRun: false,
      confirm: true,
    });
    assert.equal(undo.status, 200, JSON.stringify(undo.body));
    assert.equal(undo.body.undone, 1);
    assert.equal(fs.existsSync(sidecar), false);
  } finally {
    await app.close();
    fs.rmSync(libraryRoot, { recursive: true, force: true });
  }
});
