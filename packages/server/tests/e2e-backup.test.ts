/**
 * Backup over HTTP: the three export levels, encrypted configuration import
 * with a no-write preview, and full-state staging for the next restart.
 */

import { test, before, after } from "node:test";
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

function definitionDocument(): Record<string, unknown> {
  return {
    version: 1,
    id: "backup-stub",
    name: "Backup Stub",
    protocol: "torrent",
    privacy: "public",
    baseUrl: "https://backup.example.test",
    capabilities: {
      modes: { search: true, movie: true },
      defaultLimit: 10,
      maxLimit: 50,
      categories: [2000],
    },
    request: { path: "/search?q={query}&limit={limit}&cat={categories}" },
    categories: [{ canonical: 2000, site: "movies" }],
    rows: {
      at: "data.results",
      fields: {
        title: { path: "name" },
        downloadUrl: { path: "link" },
        size: { path: "size", transform: "size" },
      },
    },
  };
}

const PASS = "correct horse battery staple";
const TMDB = "e2e-backup-tmdb-secret";
const DELUGE = "e2e-backup-deluge-secret";
const QBIT = "e2e-backup-qbit-secret";
const PASSPHRASE_HEADER = "x-freebootarr-backup-passphrase";

let app: E2eApp;

before(async () => {
  app = await startE2eApp();
});

after(async () => {
  await app.close();
});

function encodePassphrase(value: string): string {
  return Buffer.from(value, "utf8").toString("base64");
}

async function rawPost(
  route: string,
  body: Buffer | Uint8Array,
  headers: Record<string, string>,
): Promise<{ status: number; body: any; bytes: Buffer; headers: Headers }> {
  const response = await fetch(`${app.base}${route}`, {
    method: "POST",
    headers: { "content-type": "application/octet-stream", ...headers },
    body: Buffer.from(body),
  });
  const bytes = Buffer.from(await response.arrayBuffer());
  let parsed: unknown = null;
  if ((response.headers.get("content-type") ?? "").includes("application/json")) {
    parsed = JSON.parse(bytes.toString("utf8"));
  }
  return { status: response.status, body: parsed, bytes, headers: response.headers };
}

test("overrides export stays the sparse settings document", async () => {
  const response = await postJson(app, "/api/backup/export", { level: "overrides" });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.format, "freebootarr.settings");
  assert.equal(response.body.version, 1);
});

test("encrypted configuration export and import round-trip credentials and preview writes nothing", async () => {
  const patched = await patchJson(app, "/api/settings", {
    updates: [
      { key: "lookups.tmdb_api_key", value: TMDB },
      { key: "logs.level", value: "warn" },
    ],
  });
  assert.equal(patched.status, 200, JSON.stringify(patched.body));

  const provider = await postJson(app, "/api/providers", {
    id: "deluge-main",
    kind: "download-client",
    implementation: "deluge",
    name: "Deluge",
    settings: { baseUrl: "http://127.0.0.1:8112" },
    secrets: { password: DELUGE },
  });
  assert.equal(provider.status, 201, JSON.stringify(provider.body));

  const integration = await postJson(app, "/api/integrations", {
    kind: "jellyfin",
    name: "Home Jellyfin",
    baseUrl: "http://127.0.0.1:8096",
    apiKey: QBIT,
  });
  assert.equal(integration.status, 201, JSON.stringify(integration.body));
  const integrationId = integration.body.instance.id as string;

  const saved = await callJson(app, "/api/definitions", {
    method: "POST",
    body: JSON.stringify(definitionDocument()),
  });
  assert.equal(saved.status, 201, JSON.stringify(saved.body));
  const definitionId = "backup-stub";

  const exported = await postJson(app, "/api/backup/export", {
    level: "configuration",
    passphrase: PASS,
  });
  assert.equal(exported.status, 200, JSON.stringify(exported.body));
  assert.equal(exported.body.format, "freebootarr.backup");
  const exportedText = JSON.stringify(exported.body);
  for (const secret of [TMDB, DELUGE, QBIT]) {
    assert.equal(exportedText.includes(secret), false, "the export leaked a plaintext credential");
  }

  const short = await postJson(app, "/api/backup/export", {
    level: "configuration",
    passphrase: "short",
  });
  assert.equal(short.status, 400, JSON.stringify(short.body));

  // Change every item after exporting.
  await patchJson(app, "/api/settings", {
    updates: [{ key: "lookups.tmdb_api_key", value: "changed-tmdb" }],
  });
  const providerUpdate = await callJson(app, "/api/providers/deluge-main", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Changed deluge", secrets: { password: "changed-deluge" } }),
  });
  assert.equal(providerUpdate.status, 200, JSON.stringify(providerUpdate.body));
  const integrationUpdate = await postJson(app, "/api/integrations", {
    id: integrationId,
    name: "Changed Jellyfin",
    apiKey: "changed-qbit",
  });
  assert.equal(integrationUpdate.status, 200, JSON.stringify(integrationUpdate.body));
  const removedDefinition = await callJson(app, `/api/definitions/${definitionId}`, {
    method: "DELETE",
  });
  assert.equal(removedDefinition.status, 200, JSON.stringify(removedDefinition.body));

  const wrong = await postJson(app, "/api/backup/import", {
    document: exported.body,
    passphrase: "wrong passphrase here",
    dryRun: true,
  });
  assert.equal(wrong.status, 400, JSON.stringify(wrong.body));
  assert.equal(wrong.body.error.details.code, "wrong-passphrase");

  const preview = await postJson(app, "/api/backup/import", {
    document: exported.body,
    passphrase: PASS,
    dryRun: true,
  });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.equal(preview.body.dryRun, true);
  assert.equal(preview.body.level, "configuration");
  assert.ok(preview.body.settings.changed.includes("lookups.tmdb_api_key"));
  assert.ok(preview.body.providers.changed.includes("deluge-main"));
  assert.ok(preview.body.integrations.changed.includes(integrationId));
  assert.ok(preview.body.definitions.added.includes(definitionId));
  assert.deepEqual(preview.body.providers.applied, []);
  assert.equal(app.core.effectiveSettings().lookups.tmdb_api_key, "changed-tmdb", "preview wrote");

  const applied = await postJson(app, "/api/backup/import", {
    document: exported.body,
    passphrase: PASS,
    dryRun: false,
  });
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.equal(applied.body.dryRun, false);
  assert.ok(applied.body.settings.applied.includes("lookups.tmdb_api_key"));
  assert.ok(applied.body.providers.applied.includes("deluge-main"));
  assert.ok(applied.body.integrations.applied.includes(integrationId));
  assert.ok(applied.body.definitions.applied.includes(definitionId));
  assert.equal(app.core.effectiveSettings().lookups.tmdb_api_key, TMDB);
  assert.equal((await callJson(app, `/api/definitions/${definitionId}`)).status, 200);

  const providers = await callJson(app, "/api/providers/deluge-main");
  assert.equal(providers.status, 200, JSON.stringify(providers.body));
  assert.equal(providers.body.provider.name, "Deluge");
  assert.equal(providers.body.provider.hasSecrets, true);

  const integrations = await callJson(app, "/api/integrations");
  const restoredIntegration = (integrations.body.instances as { id: string; name: string }[]).find(
    (entry) => entry.id === integrationId,
  );
  assert.equal(restoredIntegration?.name, "Home Jellyfin");

});

test("configuration import refuses a settings document missing from a known shape", async () => {
  const response = await postJson(app, "/api/backup/import", {
    document: { format: "not-a-backup" },
    dryRun: true,
  });
  assert.equal(response.status, 400, JSON.stringify(response.body));
});

test("full state export streams an encrypted archive and import stages a restore", async () => {
  fs.writeFileSync(path.join(app.stateDir, "logs.jsonl"), '{"marker":"e2e-state-log"}\n');
  fs.mkdirSync(path.join(app.stateDir, "artwork"), { recursive: true });
  fs.writeFileSync(path.join(app.stateDir, "artwork", "poster.jpg"), Buffer.from([9, 8, 7]));

  const exported = await rawPost(
    "/api/backup/export",
    Buffer.from(JSON.stringify({ level: "full", passphrase: PASS }), "utf8"),
    { "content-type": "application/json" },
  );
  assert.equal(exported.status, 200, exported.bytes.toString("utf8").slice(0, 300));
  assert.equal(exported.headers.get("content-type"), "application/octet-stream");
  assert.match(exported.headers.get("content-disposition") ?? "", /freebootarr-state-\d{4}-\d{2}-\d{2}\.fbbak/);
  assert.ok(exported.headers.get("x-freebootarr-backup-files") !== null);
  assert.equal(exported.bytes.includes(Buffer.from("e2e-state-log")), false);
  const newline = exported.bytes.indexOf(0x0a);
  const header = JSON.parse(exported.bytes.subarray(0, newline).toString("utf8")) as { format: string };
  assert.equal(header.format, "freebootarr.state");

  const missingHeader = await rawPost("/api/backup/state/import?dryRun=true", exported.bytes, {});
  assert.equal(missingHeader.status, 400, JSON.stringify(missingHeader.body));

  const wrong = await rawPost("/api/backup/state/import?dryRun=true", exported.bytes, {
    [PASSPHRASE_HEADER]: encodePassphrase("wrong passphrase here"),
  });
  assert.equal(wrong.status, 400, JSON.stringify(wrong.body));
  assert.equal(
    fs.readdirSync(app.stateDir).some((entry) => entry.startsWith(".freebootarr-")),
    false,
  );

  const preview = await rawPost("/api/backup/state/import?dryRun=true", exported.bytes, {
    [PASSPHRASE_HEADER]: encodePassphrase(PASS),
  });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.equal(preview.body.dryRun, true);
  assert.equal(preview.body.level, "full");
  assert.equal(preview.body.staged, false);
  assert.ok(preview.body.summary.files >= 2);
  assert.ok(
    preview.body.summary.omitted.some((entry: string) => entry.includes("artwork")),
    "artwork cache is excluded and reported",
  );
  assert.equal(fs.existsSync(path.join(app.stateDir, ".freebootarr-restore-pending")), false);

  const staged = await rawPost("/api/backup/state/import?dryRun=false", exported.bytes, {
    [PASSPHRASE_HEADER]: encodePassphrase(PASS),
  });
  assert.equal(staged.status, 200, JSON.stringify(staged.body));
  assert.equal(staged.body.staged, true);
  assert.equal(staged.body.restartRequired, true);
  assert.equal(fs.existsSync(path.join(app.stateDir, ".freebootarr-restore-pending", "payload", "app.db")), true);
  assert.equal(fs.readFileSync(path.join(app.stateDir, "logs.jsonl"), "utf8"), '{"marker":"e2e-state-log"}\n');

  const conflict = await rawPost("/api/backup/state/import?dryRun=false", exported.bytes, {
    [PASSPHRASE_HEADER]: encodePassphrase(PASS),
  });
  assert.equal(conflict.status, 409, JSON.stringify(conflict.body));
});
