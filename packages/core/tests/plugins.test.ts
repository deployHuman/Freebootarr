import { test } from "node:test";
import assert from "node:assert/strict";

import {
  assertCompatible,
  CORE_API,
  parseManifest,
  parseManifestJson,
  PluginManifestError,
  type PluginManifest,
} from "../src/plugins/index.js";

function manifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "org.example.scorer",
    name: "Example scorer",
    version: "1.2.3",
    coreApi: CORE_API,
    entry: "main.js",
    kinds: ["scorer"],
    mediaTypes: ["music"],
    components: ["example_component"],
    ...overrides,
  };
}

test("a valid policy manifest parses with default-deny capabilities", () => {
  const parsed = parseManifest(manifest());

  assert.equal(parsed.id, "org.example.scorer");
  assert.deepEqual(parsed.kinds, ["scorer"]);
  assert.deepEqual(parsed.mediaTypes, ["music"]);
  assert.deepEqual(parsed.components, ["example_component"]);
  assert.equal(parsed.protocol, null);
  assert.deepEqual(parsed.capabilities, {
    network: [],
    readPaths: [],
    writePaths: [],
    secrets: [],
    events: [],
  });
});

test("a client manifest must declare a protocol and may omit media types", () => {
  const parsed = parseManifest(
    manifest({
      id: "org.example.qbit",
      kinds: ["client"],
      mediaTypes: [],
      components: [],
      protocol: "torrent",
    }),
  );
  assert.equal(parsed.protocol, "torrent");

  assert.throws(
    () =>
      parseManifest(
        manifest({ kinds: ["client"], mediaTypes: [], components: [], protocol: undefined }),
      ),
    /a client plugin must declare torrent or usenet/,
  );
  assert.throws(
    () => parseManifest(manifest({ kinds: ["client"], mediaTypes: [], components: [] })),
    /a client plugin must declare torrent or usenet/,
  );
});

test("a policy manifest must name at least one media type", () => {
  assert.throws(
    () => parseManifest(manifest({ mediaTypes: [] })),
    /must name at least one media type/,
  );
});

test("ids are namespaced, versions are strict and the entry stays inside the folder", () => {
  assert.throws(() => parseManifest(manifest({ id: "scorer" })), /namespaced lowercase id/);
  assert.throws(() => parseManifest(manifest({ id: "Org.Example" })), /namespaced lowercase id/);
  assert.throws(() => parseManifest(manifest({ version: "1.2" })), /version like 1\.2\.3/);
  assert.throws(() => parseManifest(manifest({ entry: "/usr/local/bin/plugin" })), /relative path/);
  assert.throws(() => parseManifest(manifest({ entry: "../outside.js" })), /relative path/);
  assert.throws(() => parseManifest(manifest({ entry: "bin/../../outside.js" })), /relative path/);
});

test("unknown fields and misspelled capabilities are refused, not ignored", () => {
  assert.throws(() => parseManifest(manifest({ capabilites: {} })), /unknown field/);
  assert.throws(
    () => parseManifest(manifest({ capabilities: { networkHosts: ["example.com"] } })),
    /unknown field/,
  );
});

test("capabilities are validated as grants and deduplicated", () => {
  const parsed = parseManifest(
    manifest({
      capabilities: {
        network: ["api.example.com", "*.tracker.example:8443"],
        readPaths: ["/mnt/library", "~/downloads"],
        writePaths: ["/mnt/library"],
        secrets: ["qbit_user", "qbit_password"],
        events: ["decision.recorded", "download.finished"],
      },
    }),
  );

  assert.deepEqual(parsed.capabilities.network, [
    "api.example.com",
    "*.tracker.example:8443",
  ]);
  assert.deepEqual(parsed.capabilities.secrets, ["qbit_user", "qbit_password"]);

  assert.throws(
    () => parseManifest(manifest({ capabilities: { network: ["https://example.com"] } })),
    /without a scheme/,
  );
  assert.throws(
    () => parseManifest(manifest({ capabilities: { readPaths: ["relative/path"] } })),
    /must be absolute/,
  );
  assert.throws(
    () => parseManifest(manifest({ capabilities: { writePaths: ["/mnt/../etc"] } })),
    /must not contain \.\./,
  );
  assert.throws(
    () => parseManifest(manifest({ capabilities: { secrets: ["a value with spaces"] } })),
    /secret name/,
  );
  assert.throws(
    () => parseManifest(manifest({ capabilities: { events: ["recorded"] } })),
    /namespaced event type/,
  );
  assert.throws(
    () => parseManifest(manifest({ capabilities: { network: ["example.com", "example.com"] } })),
    /duplicate entry/,
  );
});

test("kinds are known, unique and non-empty", () => {
  assert.throws(() => parseManifest(manifest({ kinds: [] })), /at least one kind/);
  assert.throws(() => parseManifest(manifest({ kinds: ["scorer", "scorer"] })), /duplicate entry/);
  assert.throws(() => parseManifest(manifest({ kinds: ["magnet"] })), /must be one of/);
  assert.throws(
    () => parseManifest(manifest({ kinds: ["scorer"], components: [] })),
    /must declare the components it owns/,
  );
  assert.throws(
    () => parseManifest(manifest({ kinds: ["validator"], components: ["preferred_edition"] })),
    /only a scorer may declare components/,
  );
  assert.throws(
    () => parseManifest(manifest({ components: ["Preferred Edition"] })),
    /lowercase component name/,
  );
  assert.throws(
    () => parseManifest(manifest({ components: ["one", "one"] })),
    /duplicate entry/,
  );
});

test("a manifest for another core API is refused before anything runs", () => {
  const parsed = parseManifest(manifest());
  assert.doesNotThrow(() => assertCompatible(parsed));
  assert.throws(
    () => assertCompatible(parsed, CORE_API + 1),
    /plugin targets core API 1; this core speaks 2/,
  );

  assert.throws(() => parseManifest(manifest({ coreApi: 0 })), /positive integer/);
  assert.throws(() => parseManifest(manifest({ coreApi: "1" })), /positive integer/);
});

test("JSON input reports syntax errors as a manifest error with a path", () => {
  assert.throws(
    () => parseManifestJson("{ not json"),
    (error: unknown) => error instanceof PluginManifestError && error.path === "manifest",
  );

  const parsed: PluginManifest = parseManifestJson(JSON.stringify(manifest()));
  assert.equal(parsed.name, "Example scorer");
});

test("the manifest carries no executable content", () => {
  const parsed = parseManifest(
    manifest({
      kinds: ["rater", "scorer", "validator"],
      mediaTypes: ["music", "movie", "tv"],
      components: ["example_component"],
    }),
  );

  // Everything a manifest can express is data: ids, names, versions, paths and
  // grant names. There is no field a parser could execute.
  for (const value of Object.values(parsed)) {
    assert.notEqual(typeof value, "function");
  }
});
