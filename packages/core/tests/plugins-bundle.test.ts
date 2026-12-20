import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  BUNDLE_LIMITS,
  materialiseBundle,
  PluginBundleError,
  readBoundedPluginFile,
  validateBundle,
  type PluginBundle,
} from "../src/plugins/index.js";

const roots: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), ".tmp-bundle-"));
  roots.push(dir);
  return dir;
}

after(() => {
  for (const dir of roots) fs.rmSync(dir, { recursive: true, force: true });
});

function manifestSource(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    id: "org.example.scorer",
    name: "Example scorer",
    version: "1.0.0",
    coreApi: 1,
    entry: "main.js",
    kinds: ["scorer"],
    mediaTypes: ["movie"],
    components: ["example_component"],
    ...overrides,
  });
}

function bundle(files: Record<string, string>, folder?: string): PluginBundle {
  return { files, ...(folder === undefined ? {} : { folder }) };
}

function baseFiles(): Record<string, string> {
  return { "plugin.json": manifestSource(), "main.js": "export const value = 1;\n" };
}

test("traversal, absolute paths, backslashes and null bytes are refused", () => {
  const cases: Record<string, string>[] = [
    { "plugin.json": manifestSource(), "../evil.js": "" },
    { "plugin.json": manifestSource(), "/etc/passwd": "" },
    { "plugin.json": manifestSource(), "C:/windows/evil.js": "" },
    { "plugin.json": manifestSource(), "lib\\evil.js": "" },
    { "plugin.json": manifestSource(), "lib/\0evil.js": "" },
    { "plugin.json": manifestSource(), "lib/../../evil.js": "" },
    { "plugin.json": manifestSource(), "": "" },
  ];

  for (const files of cases) {
    assert.throws(
      () => validateBundle(bundle(files)),
      (error: unknown) => error instanceof PluginBundleError,
      JSON.stringify(Object.keys(files)),
    );
  }
});

test("an empty bundle and a bundle without plugin.json are refused", () => {
  assert.throws(() => validateBundle(bundle({})), /the bundle is empty/);
  assert.throws(
    () => validateBundle(bundle({ "main.js": "export const x = 1;\n" })),
    /no manifest/,
  );
  assert.throws(
    () => validateBundle(bundle({ "plugin.json": manifestSource() })),
    /does not contain the manifest entry/,
  );
});

test("oversize file, oversize total and too many files are refused", () => {
  const big = "x".repeat(BUNDLE_LIMITS.maxFileBytes + 1);
  assert.throws(
    () => validateBundle(bundle({ ...baseFiles(), "big.js": big })),
    /larger than/,
  );

  const chunk = "y".repeat(BUNDLE_LIMITS.maxFileBytes);
  const many: Record<string, string> = { ...baseFiles() };
  for (let index = 0; index < 5; index += 1) many[`chunk-${index}.js`] = chunk;
  assert.throws(() => validateBundle(bundle(many)), /larger than/);

  const tooMany: Record<string, string> = { ...baseFiles() };
  for (let index = 0; index < BUNDLE_LIMITS.maxFiles; index += 1) {
    tooMany[`file-${index}.js`] = "x";
  }
  assert.throws(() => validateBundle(bundle(tooMany)), /more than/);
});

test("a non-string file body is refused and the folder defaults to the manifest id", () => {
  assert.throws(
    () =>
      validateBundle({
        files: { "plugin.json": manifestSource(), "main.js": 42 as unknown as string },
      }),
    /must be text/,
  );

  const validated = validateBundle(bundle(baseFiles()));
  assert.equal(validated.folder, "org.example.scorer");
  assert.equal(validated.manifest.id, "org.example.scorer");
  assert.equal(validated.manifestHash.length, 64);
});

test("an explicit folder is honoured and unsafe folder names are refused", () => {
  const validated = validateBundle(bundle(baseFiles(), "custom-folder"));
  assert.equal(validated.folder, "custom-folder");

  for (const folder of ["../escape", "..", "has space", "/absolute", ""]) {
    assert.throws(() => validateBundle(bundle(baseFiles(), folder)), PluginBundleError);
  }
});

test("materialise writes the bundle and creates nested folders", () => {
  const dir = tempDir();
  const result = materialiseBundle(
    bundle({
      "plugin.json": manifestSource(),
      "main.js": "export const value = 1;\n",
      "lib/helper.js": "export const helper = true;\n",
    }),
    { dir },
  );

  const target = path.join(dir, "org.example.scorer");
  assert.equal(result.dir, target);
  assert.equal(fs.readFileSync(path.join(target, "main.js"), "utf8"), "export const value = 1;\n");
  assert.ok(fs.existsSync(path.join(target, "lib", "helper.js")));
  assert.equal(fs.readdirSync(dir).some((name) => name.startsWith(".staging-")), false);
});

test("an existing folder is refused unless overwrite is set", () => {
  const dir = tempDir();
  const first = materialiseBundle(bundle(baseFiles()), { dir });
  const target = path.join(dir, "org.example.scorer");

  fs.writeFileSync(path.join(target, "marker.txt"), "keep me", "utf8");
  assert.throws(
    () => materialiseBundle(bundle(baseFiles()), { dir }),
    /already exists/,
  );
  assert.equal(fs.readFileSync(path.join(target, "marker.txt"), "utf8"), "keep me");

  materialiseBundle(
    bundle({
      "plugin.json": manifestSource({ version: "1.0.1" }),
      "main.js": "export const value = 2;\n",
    }),
    { dir, overwrite: true },
  );

  assert.equal(first.folder, "org.example.scorer");
  assert.equal(fs.existsSync(path.join(target, "marker.txt")), false);
  assert.equal(fs.readFileSync(path.join(target, "main.js"), "utf8"), "export const value = 2;\n");
});

test("a plugin folder read is refused over the per-file bound", () => {
  const dir = tempDir();
  const small = path.join(dir, "plugin.json");
  fs.writeFileSync(small, manifestSource(), "utf8");
  assert.equal(readBoundedPluginFile(small).toString("utf8"), manifestSource());

  const big = path.join(dir, "main.js");
  fs.writeFileSync(big, "x".repeat(BUNDLE_LIMITS.maxFileBytes + 1), "utf8");
  assert.throws(
    () => readBoundedPluginFile(big),
    (error: unknown) =>
      error instanceof PluginBundleError &&
      error.path === big &&
      error.message.includes(`larger than ${BUNDLE_LIMITS.maxFileBytes} bytes`),
  );

  const folder = path.join(dir, "folder");
  fs.mkdirSync(folder);
  assert.throws(() => readBoundedPluginFile(folder), PluginBundleError);
});

test("a failed materialise leaves no plugin folder and no staging directory", () => {
  const dir = tempDir();
  // `a` and `a/b` cannot both be written: the first is a file, the second
  // needs a directory. The target folder must never appear.
  const conflicting = bundle({
    "plugin.json": manifestSource(),
    "main.js": "export const value = 1;\n",
    a: "file",
    "a/b.js": "x",
  });

  assert.throws(() => materialiseBundle(conflicting, { dir }));
  assert.equal(fs.existsSync(path.join(dir, "org.example.scorer")), false);
  assert.deepEqual(
    fs.readdirSync(dir).filter((name) => name.startsWith(".staging-")),
    [],
  );

  const valid = materialiseBundle(bundle(baseFiles()), { dir });
  fs.writeFileSync(path.join(valid.dir, "marker.txt"), "keep me", "utf8");

  assert.throws(() =>
    materialiseBundle(
      bundle({
        ...baseFiles(),
        a: "file",
        "a/b.js": "x",
      }),
      { dir, overwrite: true },
    ),
  );
  assert.equal(fs.readFileSync(path.join(valid.dir, "marker.txt"), "utf8"), "keep me");
});
