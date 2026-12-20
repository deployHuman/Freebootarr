import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  createPluginContext,
  CORE_API,
  parseManifest,
  PluginCapabilityError,
  type PluginContextEnv,
  type PluginManifest,
} from "../src/plugins/index.js";

const roots: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), ".tmp-context-"));
  roots.push(dir);
  return dir;
}

after(() => {
  for (const dir of roots) fs.rmSync(dir, { recursive: true, force: true });
});

function manifest(overrides: Record<string, unknown> = {}): PluginManifest {
  return parseManifest({
    id: "org.example.scorer",
    name: "Context test plugin",
    version: "1.0.0",
    coreApi: CORE_API,
    entry: "main.js",
    kinds: ["scorer"],
    mediaTypes: ["movie"],
    components: ["example_component"],
    ...overrides,
  });
}

function inputUrl(input: string | URL | Request): string {
  return typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
}

interface FetchCall {
  url: string;
  init: RequestInit | undefined;
}

function fakeFetch(calls: FetchCall[]): typeof globalThis.fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: inputUrl(input), init });
    return new Response("ok", { status: 200 });
  });
}

test("guarded fetch allows a granted host and sets redirect: manual", async () => {
  const calls: FetchCall[] = [];
  const context = createPluginContext(manifest({ capabilities: { network: ["api.example.com"] } }), {
    fetch: fakeFetch(calls),
  });

  const response = await context.net.fetch("https://api.example.com/v1/search");
  assert.equal(await response.text(), "ok");
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, "https://api.example.com/v1/search");
  assert.equal(calls[0]?.init?.redirect, "manual");
});

test("guarded fetch rejects an ungranted host, an ungranted port and a hostile scheme", async () => {
  const calls: FetchCall[] = [];
  const context = createPluginContext(manifest({ capabilities: { network: ["api.example.com:8443"] } }), {
    fetch: fakeFetch(calls),
  });

  await assert.rejects(
    context.net.fetch("https://evil.example.net/v1"),
    PluginCapabilityError,
  );
  await assert.rejects(
    context.net.fetch("https://api.example.com/v1"),
    PluginCapabilityError,
  );
  await assert.rejects(context.net.fetch("file:///etc/passwd"), PluginCapabilityError);
  await assert.rejects(context.net.fetch("not a url"), PluginCapabilityError);

  assert.equal(calls.length, 0);

  await context.net.fetch("https://api.example.com:8443/v1");
  assert.equal(calls.length, 1);
});

test("wildcard grants cover subdomains only", async () => {
  const calls: FetchCall[] = [];
  const context = createPluginContext(manifest({ capabilities: { network: ["*.example.com"] } }), {
    fetch: fakeFetch(calls),
  });

  await context.net.fetch("https://api.example.com/v1");
  await assert.rejects(context.net.fetch("https://example.com/v1"), PluginCapabilityError);
  await assert.rejects(context.net.fetch("https://example.com.evil.net/v1"), PluginCapabilityError);
  assert.equal(calls.length, 1);
});

test("filesystem reads and writes stay inside the granted paths", () => {
  const root = tempDir();
  const granted = path.join(root, "granted");
  fs.mkdirSync(granted, { recursive: true });

  const context = createPluginContext(
    manifest({
      capabilities: { readPaths: [granted], writePaths: [granted] },
    }),
    { homeDir: root },
  );

  context.fs.write(path.join(granted, "nested", "file.txt"), "hello");
  assert.equal(context.fs.read(path.join(granted, "nested", "file.txt")), "hello");
});

test("a file read is capped, a file exactly at the cap is accepted, and a refusal leaks no contents", () => {
  const root = tempDir();
  const granted = path.join(root, "granted");
  fs.mkdirSync(granted, { recursive: true });

  const atCap = path.join(granted, "at-cap.txt");
  fs.writeFileSync(atCap, "a".repeat(64), "utf8");
  const overCap = path.join(granted, "over-cap.txt");
  fs.writeFileSync(overCap, `${"TOPSECRET-MARKER".repeat(5)}`, "utf8");

  const context = createPluginContext(manifest({ capabilities: { readPaths: [granted] } }), {
    homeDir: root,
    maxFileBytes: 64,
  });

  assert.equal(context.fs.read(atCap), "a".repeat(64));

  assert.throws(
    () => context.fs.read(overCap),
    (error: unknown) => {
      assert.ok(error instanceof PluginCapabilityError);
      assert.equal(error.capability, "fs");
      assert.match(error.message, /over-cap\.txt/, "the refusal names the path");
      assert.match(error.message, /64/, "the refusal names the bound");
      assert.equal(
        error.message.includes("TOPSECRET-MARKER"),
        false,
        "a refusal must not quote the file it refused",
      );
      return true;
    },
  );
});

test("path traversal, relative paths and symlink escape are rejected", () => {
  const root = tempDir();
  const granted = path.join(root, "granted");
  const outside = path.join(root, "outside");
  fs.mkdirSync(granted, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, "secret.txt"), "classified", "utf8");
  fs.symlinkSync(outside, path.join(granted, "link"));

  const context = createPluginContext(
    manifest({
      capabilities: { readPaths: [granted], writePaths: [granted] },
    }),
    { homeDir: root },
  );

  assert.throws(
    () => context.fs.read(path.join(granted, "..", "outside", "secret.txt")),
    PluginCapabilityError,
  );
  assert.throws(() => context.fs.read("relative/secret.txt"), PluginCapabilityError);
  assert.throws(() => context.fs.read(path.join(granted, "link", "secret.txt")), PluginCapabilityError);
  assert.throws(
    () => context.fs.write(path.join(granted, "link", "written.txt"), "x"),
    PluginCapabilityError,
  );
  assert.equal(fs.existsSync(path.join(outside, "written.txt")), false);
});

test("secrets are names only and resolve through the injected resolver", () => {
  const manifestWithSecret = manifest({ capabilities: { secrets: ["qbit_password"] } });
  const context = createPluginContext(manifestWithSecret, {
    resolveSecret: (name) => (name === "qbit_password" ? "resolved-value" : undefined),
  });

  assert.equal(context.secrets.get("qbit_password"), "resolved-value");
  assert.throws(() => context.secrets.get("qbit_user"), PluginCapabilityError);

  process.env.QBIT_PASSWORD = "ambient-value";
  try {
    const undeclared = createPluginContext(manifest(), {});
    assert.throws(() => undeclared.secrets.get("QBIT_PASSWORD"), PluginCapabilityError);
    assert.throws(() => undeclared.secrets.get("qbit_password"), PluginCapabilityError);

    const declaredWithoutResolver = createPluginContext(manifestWithSecret, {});
    assert.throws(() => declaredWithoutResolver.secrets.get("qbit_password"), PluginCapabilityError);
  } finally {
    delete process.env.QBIT_PASSWORD;
  }
});

test("events only accept subscribed types and log validates its level", () => {
  const emitted: { type: string; payload: Record<string, unknown> }[] = [];
  const logged: { level: string; message: string }[] = [];
  const env: PluginContextEnv = {
    emitEvent: (type, payload) => emitted.push({ type, payload }),
    log: (level, message) => logged.push({ level, message }),
  };
  const context = createPluginContext(
    manifest({ capabilities: { events: ["decision.recorded"] } }),
    env,
  );

  context.events.emit("decision.recorded", { id: 1 });
  assert.throws(() => context.events.emit("download.started"), PluginCapabilityError);
  assert.deepEqual(emitted, [{ type: "decision.recorded", payload: { id: 1 } }]);

  context.log("info", "a line");
  assert.deepEqual(logged, [{ level: "info", message: "a line" }]);
  assert.throws(() => context.log("trace" as never, "x"), TypeError);
});

test("the context deliberately exposes no database, environment or global fetch", () => {
  const context = createPluginContext(manifest());
  const keys = Object.keys(context).sort();

  assert.deepEqual(keys, ["events", "fs", "log", "manifest", "net", "secrets"]);
  assert.equal("env" in context, false);
  assert.equal("db" in context, false);
  assert.equal("fetch" in context, false);
});

test("a plugin cannot widen its own grants by mutating the manifest", async () => {
  const manifest = parseManifest({
    id: "org.example.escape",
    name: "Escape attempt",
    version: "1.0.0",
    coreApi: CORE_API,
    entry: "main.js",
    kinds: ["validator"],
    mediaTypes: ["music"],
  });

  // The manifest is frozen all the way down: arrays included.
  assert.equal(Object.isFrozen(manifest), true);
  assert.equal(Object.isFrozen(manifest.capabilities), true);
  assert.equal(Object.isFrozen(manifest.capabilities.network), true);

  // A hostile plugin would try this. In strict mode it throws; either way the
  // grant must not change.
  assert.throws(() => {
    (manifest.capabilities.network as string[]).push("evil.example");
  }, TypeError);

  const fetched: string[] = [];
  const context = createPluginContext(manifest, {
    homeDir: "/tmp/plugin-home",
    fetch: (async (url: string | URL | Request) => {
      fetched.push(inputUrl(url));
      return new Response("ok");
    }),
    resolveSecret: () => "leaked",
    emitEvent: () => undefined,
  });

  await assert.rejects(
    () => context.net.fetch("https://evil.example/steal"),
    (error: unknown) =>
      error instanceof PluginCapabilityError && error.capability === "network",
  );
  assert.deepEqual(fetched, [], "an ungranted host must never reach the host fetch");

  assert.throws(
    () => context.fs.read("/etc/passwd"),
    (error: unknown) => error instanceof PluginCapabilityError && error.capability === "fs",
  );
  assert.throws(
    () => context.secrets.get("injected_after_parse"),
    (error: unknown) => error instanceof PluginCapabilityError && error.capability === "secrets",
  );
  assert.throws(
    () => context.events.emit("decision.recorded", {}),
    (error: unknown) => error instanceof PluginCapabilityError && error.capability === "events",
  );
});

test("a granted host still works after the snapshot", async () => {
  const manifest = parseManifest({
    id: "org.example.granted",
    name: "Granted",
    version: "1.0.0",
    coreApi: CORE_API,
    entry: "main.js",
    kinds: ["scorer"],
    mediaTypes: ["music"],
    components: ["example_component"],
    capabilities: { network: ["api.example.com"] },
  });

  const calls: string[] = [];
  const context = createPluginContext(manifest, {
    fetch: (async (url: string | URL | Request) => {
      calls.push(inputUrl(url));
      return new Response("ok");
    }),
  });

  await context.net.fetch("https://api.example.com/v1/search?q=x");
  assert.equal(calls.length, 1);
  assert.match(calls[0] ?? "", /api\.example\.com/);

  await assert.rejects(
    () => context.net.fetch("https://other.example.com/v1"),
    (error: unknown) => error instanceof PluginCapabilityError,
  );
  assert.equal(calls.length, 1, "the refused host never reached the fetch");
});
