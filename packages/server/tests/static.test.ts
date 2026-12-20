import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-ui-"));
const plugins = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-plugins-"));

process.env.OVERTURE_STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-static-state-"));
process.env.FREEBOOTARR_PLUGINS_DIR = plugins;

type Core = typeof import("@freebootarr/core");

let core: Core;
let server: http.Server;
let base: string;

function write(relative: string, body: string): void {
  const target = path.join(root, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, body);
}

before(async () => {
  write("index.html", "<!doctype html><title>shell</title>");
  write("404.html", "<!doctype html><title>missing</title>");
  write("events/index.html", "<!doctype html><title>events</title>");
  write("_next/static/chunk.js", "console.log(1)");
  write("favicon.ico", "icon");

  fs.mkdirSync(path.join(plugins, "org.example.broken"), { recursive: true });
  fs.writeFileSync(
    path.join(plugins, "org.example.broken", "plugin.json"),
    JSON.stringify({ id: "not-namespaced" }),
  );

  fs.mkdirSync(path.join(plugins, "org.example.scorer"), { recursive: true });
  fs.writeFileSync(
    path.join(plugins, "org.example.scorer", "plugin.json"),
    JSON.stringify({
      id: "org.example.scorer",
      name: "Example scorer",
      version: "1.0.0",
      coreApi: 1,
      entry: "main.js",
      kinds: ["scorer"],
      mediaTypes: ["music"],
      components: ["example_component"],
    }),
  );

  fs.mkdirSync(path.join(plugins, "org.example.future"), { recursive: true });
  fs.writeFileSync(
    path.join(plugins, "org.example.future", "plugin.json"),
    JSON.stringify({
      id: "org.example.future",
      name: "Future plugin",
      version: "1.0.0",
      coreApi: 99,
      entry: "main.js",
      kinds: ["validator"],
      mediaTypes: ["tv"],
    }),
  );

  core = await import("@freebootarr/core");
  core.migrate();

  const { createApp } = await import("../src/app.js");
  const app = createApp({ uiDir: root });
  server = http.createServer((request, response) => {
    void app(request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  core.closeDb();
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(plugins, { recursive: true, force: true });
});

async function get(
  route: string,
  init?: RequestInit,
): Promise<{ status: number; text: string; type: string; cache: string }> {
  const response = await fetch(`${base}${route}`, init);
  return {
    status: response.status,
    text: await response.text(),
    type: response.headers.get("content-type") ?? "",
    cache: response.headers.get("cache-control") ?? "",
  };
}

test("the UI shell is served at the root", async () => {
  const { status, text, type } = await get("/");
  assert.equal(status, 200);
  assert.match(type, /text\/html/);
  assert.match(text, /<title>shell<\/title>/);
});

test("a trailing-slash route resolves to its own index", async () => {
  const { status, text } = await get("/events/");
  assert.equal(status, 200);
  assert.match(text, /<title>events<\/title>/);
});

test("a route without a slash resolves to the exported page, not the shell", async () => {
  const { status, text } = await get("/events");
  assert.equal(status, 200);
  assert.match(text, /<title>events<\/title>/);
});

test("hashed assets are immutable, html is not cached", async () => {
  const asset = await get("/_next/static/chunk.js");
  assert.equal(asset.status, 200);
  assert.match(asset.type, /javascript/);
  assert.match(asset.cache, /immutable/);

  const page = await get("/");
  assert.match(page.cache, /no-store/);
});

test("an unknown path answers 404 with the exported not-found page", async () => {
  const { status, text } = await get("/some/deep/route");
  assert.equal(status, 404);
  assert.match(text, /<title>missing<\/title>/);
  assert.doesNotMatch(text, /<title>shell<\/title>/);
});

test("removed dashboard pages are not served or redirected", async () => {
  for (const route of [
    "/wanted",
    "/wanted/?domain=music.release",
    "/decisions",
    "/decisions/?outcome=rejected",
    "/lookup",
    "/lookup/?from=bookmark",
    "/auth",
    "/auth/?tab=tokens",
    "/tokens",
    "/tokens/?from=bookmark",
    "/clients",
    "/clients/?from=bookmark",
    "/sites",
    "/sites/?q=album",
    "/integrations",
    "/integrations/?from=bookmark",
    "/taste/inbox",
    "/taste/inbox/?status=all",
    "/import",
    "/import/?decision=42",
    "/activity/import",
    "/activity/import/?decision=42",
    "/jobs",
    "/jobs/?state=failed",
    "/tags",
    "/tags/?q=album",
  ]) {
    const response = await fetch(`${base}${route}`, { redirect: "manual" });
    assert.equal(response.status, 404);
    assert.equal(response.headers.get("location"), null);
  }
});

test("path traversal never escapes the static root", async () => {
  const { status, text } = await get("/../../etc/passwd");
  assert.equal(status, 404);
  assert.doesNotMatch(text, /root:x:/);

  const encoded = await get("/..%2f..%2fetc%2fpasswd");
  assert.equal(encoded.status, 404);
  assert.doesNotMatch(encoded.text, /root:x:/);
});

test("the API keeps working when the UI is mounted", async () => {
  const health = await get("/health");
  assert.equal(health.status, 200);
  assert.match(health.text, /"ok":true/);

  const missing = await get("/api/definitely-not-a-route");
  assert.equal(missing.status, 404);
  assert.match(missing.text, /not found/);
});

test("a folder without a manifest is ignored, and every problem is reported", async () => {
  fs.mkdirSync(path.join(plugins, "no-manifest-here"), { recursive: true });

  const response = await get("/api/plugins");
  const data = JSON.parse(response.text) as {
    dir: string;
    plugins: { folder: string; status: string; error: string | null; manifest: unknown }[];
  };

  assert.equal(data.dir, plugins);
  assert.deepEqual(
    data.plugins.map((plugin) => plugin.folder),
    ["org.example.broken", "org.example.future", "org.example.scorer"],
  );

  const byFolder = new Map(data.plugins.map((plugin) => [plugin.folder, plugin]));
  assert.equal(byFolder.get("org.example.scorer")?.status, "valid");
  assert.equal(byFolder.get("org.example.broken")?.status, "invalid");
  assert.match(byFolder.get("org.example.broken")?.error ?? "", /namespaced/);
  assert.equal(byFolder.get("org.example.future")?.status, "incompatible");
  assert.match(byFolder.get("org.example.future")?.error ?? "", /core API 99/);
});

test("router payloads get the component content type, other text stays plain", async () => {
  write("events/__next.events.__PAGE__.txt", "0:[]");
  write("robots.txt", "User-agent: *");

  const payload = await get("/events/__next.events.__PAGE__.txt");
  assert.equal(payload.status, 200);
  assert.match(payload.type, /text\/x-component/);

  const robots = await get("/robots.txt");
  assert.equal(robots.status, 200);
  assert.match(robots.type, /text\/plain/);
});

test("a text asset is compressed when the client accepts it, and identical when decoded", async () => {
  write("_next/static/big.js", `console.log(${JSON.stringify("x".repeat(4000))})`);
  const response = await fetch(`${base}/_next/static/big.js`, {
    headers: { "accept-encoding": "gzip" },
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-encoding"), "gzip");
  assert.match(response.headers.get("vary") ?? "", /accept-encoding/);
  const text = await response.text();
  assert.match(text, /console\.log/);
  assert.ok(text.length > 4000, "the decoded body is the file, not a fragment");
});

test("an already-compressed asset is sent as-is", async () => {
  // A PNG is a payload, not code: spending CPU to wrap it in gzip would grow it.
  write("_next/static/logo.png", "not-really-a-png-but-binary-shaped");
  const response = await fetch(`${base}/_next/static/logo.png`, {
    headers: { "accept-encoding": "gzip, br" },
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-encoding"), null);
});

test("a client that refuses compression gets the raw body", async () => {
  const response = await fetch(`${base}/_next/static/big.js`, {
    headers: { "accept-encoding": "identity" },
  });
  assert.equal(response.headers.get("content-encoding"), null);
  assert.equal(Number(response.headers.get("content-length")), (await response.text()).length);
});
