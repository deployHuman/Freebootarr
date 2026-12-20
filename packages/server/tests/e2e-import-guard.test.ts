/**
 * The import guard and the client↔importer path contract, through the real app.
 *
 * Three things are proven here that a unit test cannot: that a provider's
 * `pathMappings` written through `PATCH /api/providers/:id` are what the import
 * route reads, that an unmappable client path becomes a refusal instead of a
 * missing-file error, and that a sample beside the feature is refused with the
 * sources left byte-identical and in place. Everything is read back over HTTP
 * and on disk — the library route, the refusal list and the bytes — never from
 * the handler's return value alone.
 */

import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  callJson,
  patchJson,
  postJson,
  startE2eApp,
  type E2eApp,
} from "./e2e-support.js";

const CLIENT_ROOT = "/client/downloads";
const QBT_BASE_URL = "http://qbt.example.test:8080";

let app: E2eApp;
let bed: string;
let downloadRoot: string;
let libraryRoot: string;

before(async () => {
  bed = fs.mkdtempSync(path.join(process.cwd(), ".tmp-e2e-import-guard-"));
  downloadRoot = path.join(bed, "downloads");
  libraryRoot = path.join(bed, "library");
  fs.mkdirSync(downloadRoot, { recursive: true });
  fs.mkdirSync(libraryRoot, { recursive: true });
  app = await startE2eApp();
});

after(async () => {
  await app.close();
  fs.rmSync(bed, { recursive: true, force: true });
});

function put(relativeName: string, content: string): string {
  const source = path.join(downloadRoot, relativeName);
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.writeFileSync(source, content);
  return source;
}

async function recordDecision(subjectName: string): Promise<number> {
  const response = await postJson(app, "/api/decisions", {
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: `e2e-guard-${subjectName.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
    subjectName,
    action: "import",
    outcome: "approved",
    release: { indexerId: "e2e-indexer", guid: `${subjectName}-release` },
  });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body.decision.id as number;
}

function refusalCodes(body: {
  refused?: { code: string }[];
  plan?: { refusals?: { code: string }[] };
}): string[] {
  return (body.refused ?? body.plan?.refusals ?? []).map((refusal) => refusal.code);
}

test("a client path with no mapping is refused and the source is untouched", async () => {
  const created = await postJson(app, "/api/providers", {
    id: "e2e-qbt",
    kind: "download-client",
    implementation: "qbittorrent",
    name: "qBittorrent",
    settings: {
      baseUrl: QBT_BASE_URL,
      // A mapping for a namespace this file is not in: the honest answer is
      // "no-match", not an identity mapping.
      pathMappings: ["/other/downloads=/mnt/other"],
    },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.deepEqual(created.body.provider.settings.pathMappings, [
    "/other/downloads=/mnt/other",
  ]);

  const source = put("Show/Unmapped.2021.1080p.mkv", "the bytes a client can see");
  const before = fs.readFileSync(source);
  const clientPath = `${CLIENT_ROOT}/Show/Unmapped.2021.1080p.mkv`;

  const refused = await postJson(app, "/api/import", {
    downloadRoot,
    libraryRoot,
    files: [{ relativeName: "Show/Unmapped.2021.1080p.mkv", sourcePath: clientPath }],
    clientId: "e2e-qbt",
    placeOnly: true,
    apply: true,
  });

  assert.equal(refused.status, 409, JSON.stringify(refused.body));
  assert.ok(
    refusalCodes(refused.body).includes("unmapped-client-path"),
    JSON.stringify(refused.body),
  );
  assert.match(JSON.stringify(refused.body), /no mapping matches/);

  // Nothing was placed and the source still holds exactly its bytes.
  assert.equal(fs.existsSync(path.join(fs.realpathSync(libraryRoot), "Show")), false);
  assert.deepEqual(fs.readFileSync(source), before);
});

test("a mapped client path plans and places, read back through /api/library", async () => {
  const updated = await patchJson(app, "/api/providers/e2e-qbt", {
    settings: {
      baseUrl: QBT_BASE_URL,
      pathMappings: [`${CLIENT_ROOT}=${downloadRoot}`],
    },
  });
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  assert.deepEqual(updated.body.provider.settings.pathMappings, [
    `${CLIENT_ROOT}=${downloadRoot}`,
  ]);

  const decisionId = await recordDecision("Film (2020)");
  const bytes = "the feature, in full";
  const source = put("Show/Film.2020.1080p.mkv", bytes);
  const clientPath = `${CLIENT_ROOT}/Show/Film.2020.1080p.mkv`;

  const applied = await postJson(app, "/api/import", {
    downloadRoot,
    libraryRoot,
    files: [{ relativeName: "Show/Film.2020.1080p.mkv", sourcePath: clientPath }],
    clientId: "e2e-qbt",
    decisionId,
    apply: true,
  });

  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.equal(applied.body.applied, true);
  assert.equal(applied.body.importState, "committed");
  assert.deepEqual(refusalCodes(applied.body), []);

  const target = path.join(fs.realpathSync(libraryRoot), "Show", "Film.2020.1080p.mkv");
  assert.equal(fs.existsSync(target), true, "the mapped local path was placed");
  assert.equal(fs.readFileSync(target, "utf8"), bytes);
  assert.equal(fs.existsSync(source), true, "a link keeps the seeding copy in place");
  assert.equal(fs.readFileSync(source, "utf8"), bytes);

  const library = await callJson(app, "/api/library?q=Film.2020.1080p");
  assert.equal(library.status, 200);
  const entry = (library.body.entries as { path: string; decisionId: number }[]).find(
    (candidate) => candidate.path === target,
  );
  assert.ok(entry, "the library row names the placed path");
  assert.equal(entry.decisionId, decisionId);
});

test("a sample beside the feature is refused and both sources stay as they were", async () => {
  const decisionId = await recordDecision("Unrelated Subject");
  const featureBytes = "f".repeat(2 * 1024 * 1024);
  const sampleBytes = "a short sample";
  const feature = put("Movie/Film.2020.1080p.mkv", featureBytes);
  const sample = put("Movie/Film.2020.sample.mkv", sampleBytes);

  const refused = await postJson(app, "/api/import", {
    downloadRoot,
    libraryRoot,
    files: [
      // The sample is listed first so the batch's reported code is its own.
      { relativeName: "Movie/Film.2020.sample.mkv" },
      { relativeName: "Movie/Film.2020.1080p.mkv" },
    ],
    decisionId,
    apply: true,
  });

  assert.equal(refused.status, 409, JSON.stringify(refused.body));
  assert.ok(refusalCodes(refused.body).includes("sample-file"), JSON.stringify(refused.body));
  assert.deepEqual(refused.body.placed, []);

  // Every source is byte-identical and still where the client put it.
  assert.equal(fs.readFileSync(sample, "utf8"), sampleBytes);
  assert.equal(fs.readFileSync(feature, "utf8"), featureBytes);
  assert.equal(fs.existsSync(path.join(fs.realpathSync(libraryRoot), "Movie")), false);

  const library = await callJson(app, "/api/library?q=Film.2020");
  assert.equal(library.status, 200);
  const movieTarget = path.join(
    fs.realpathSync(libraryRoot),
    "Movie",
    "Film.2020.1080p.mkv",
  );
  const movieRows = (library.body.entries as { path: string }[]).filter(
    (entry) => entry.path === movieTarget,
  );
  assert.deepEqual(movieRows, [], "a refusal writes no library row");
});
