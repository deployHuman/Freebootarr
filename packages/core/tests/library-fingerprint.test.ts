/**
 * The fingerprint rung: an injected binary and AcoustID, a real cache.
 *
 * Nothing here runs `fpcalc` or reaches AcoustID. The test proves the ladder's
 * rules — two tracks agreeing confirm an album, one track is possible, a tie is
 * named — and that an unchanged file is never fingerprinted or looked up twice.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-fingerprint-"));
process.env.OVERTURE_STATE_DIR = stateDir;
delete process.env.OVERTURE_DB;
delete process.env.FREEBOOTARR_DB;
delete process.env.OVERTURE_SKIP_MIGRATIONS;
delete process.env.FREEBOOTARR_SKIP_MIGRATIONS;

type Core = typeof import("../src/index.js");

let core: Core;

before(async () => {
  core = await import("../src/index.js");
  core.migrate();
});

after(() => {
  core?.closeDb();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

interface Harness {
  readonly provider: ReturnType<typeof core.createFingerprintProvider>;
  readonly calls: { command: number; lookup: number };
  readonly files: readonly string[];
}

function recordingOf(fingerprint: string): string {
  return fingerprint.includes("second") ? "recording-b" : "recording-a";
}

function harness(options: {
  readonly label: string;
  readonly tracks: number;
  readonly apiKey?: string | null;
  readonly resolver?: boolean;
  readonly releases?: (recordingId: string) => readonly { id: string; title: string }[];
}): Harness {
  const root = path.join(stateDir, options.label);
  fs.mkdirSync(root, { recursive: true });
  const files = Array.from({ length: options.tracks }, (_, index) => {
    const name = index === 0 ? "first.flac" : "second.flac";
    const file = path.join(root, name);
    fs.writeFileSync(file, `bytes-${index}`);
    return file;
  });
  const calls = { command: 0, lookup: 0 };
  const provider = core.createFingerprintProvider({
    command: "fpcalc",
    apiKey: options.apiKey === undefined ? "test-acoustid-key" : options.apiKey,
    timeoutMs: 5_000,
    maxPerGroup: 50,
    minScore: 0.8,
    intervalMs: 0,
    cacheDays: 30,
    clock: () => new Date("2026-12-11T12:00:00.000Z"),
    sleep: async () => undefined,
    runCommand: async (_command, args) => {
      calls.command += 1;
      if (args[0] === "-version") return "fpcalc 1.5";
      const file = args.at(-1) ?? "first.flac";
      return JSON.stringify({
        duration: 120,
        fingerprint: path.basename(file, ".flac") === "first" ? "FP-first" : "FP-second",
      });
    },
    fetch: async (input) => {
      calls.lookup += 1;
      const url = new URL(input);
      const fingerprint = url.searchParams.get("fingerprint") ?? "FP-first";
      return new Response(
        JSON.stringify({
          status: "ok",
          results: [
            {
              score: 0.95,
              recordings: [
                {
                  id: recordingOf(fingerprint),
                  title: "Track",
                  artists: [{ name: "Artist" }],
                  releasegroups: [{ id: "group-1", title: "Album" }],
                },
              ],
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
    ...(options.resolver === false
      ? {}
      : {
          recordingReleases: async (recordingId: string) =>
            options.releases?.(recordingId) ?? [{ id: "release-1", title: "Album" }],
        }),
  });
  return { provider, calls, files };
}

test("two tracks agreeing on a release confirm an album and are cached", async () => {
  const { provider, calls, files } = harness({ label: "confirm", tracks: 2 });
  const first = await provider.identify(files);
  assert.equal(first.confidence, "confirmed");
  assert.equal(first.rung, 5);
  assert.deepEqual(first.subject, { kind: "release", id: "release-1", name: "Album" });
  assert.equal(calls.command, 3, "one version probe and two fingerprints");
  assert.equal(calls.lookup, 2);

  const second = await provider.identify(files);
  assert.equal(second.confidence, "confirmed");
  assert.equal(calls.command, 3, "the cache served both files");
  assert.equal(calls.lookup, 2);
});

test("one track is possible, never confirmed", async () => {
  const { provider, files } = harness({ label: "single", tracks: 1 });
  const result = await provider.identify(files);
  assert.equal(result.confidence, "possible");
  assert.equal(result.rung, 5);
  assert.equal(result.subject?.id, "release-1");
});

test("two tracks naming different releases is ambiguous", async () => {
  const { provider, files } = harness({
    label: "ambiguous",
    tracks: 2,
    releases: (recordingId) =>
      recordingId === "recording-a"
        ? [{ id: "release-a", title: "A" }]
        : [{ id: "release-b", title: "B" }],
  });
  const result = await provider.identify(files);
  assert.equal(result.confidence, "unmatched");
  assert.equal(result.reason, "fingerprint-ambiguous");
});

test("a missing key or resolver names the rung unavailable", async () => {
  const withoutKey = harness({ label: "no-key", tracks: 1, apiKey: null });
  const keyResult = await withoutKey.provider.identify(withoutKey.files);
  assert.equal(keyResult.confidence, "unmatched");
  assert.match(keyResult.reason ?? "", /^fingerprint-unavailable: /);
  assert.match(keyResult.reason ?? "", /lookups\.acoustid_api_key/);
  assert.match(keyResult.reason ?? "", /FREEBOOTARR_ACOUSTID_API_KEY/);

  const withoutResolver = harness({ label: "no-resolver", tracks: 1, resolver: false });
  const resolverResult = await withoutResolver.provider.identify(withoutResolver.files);
  assert.equal(resolverResult.confidence, "unmatched");
  assert.match(resolverResult.reason ?? "", /^fingerprint-unavailable: /);
});

test("a missing fpcalc names the command setting", async () => {
  const root = path.join(stateDir, "no-fpcalc");
  fs.mkdirSync(root, { recursive: true });
  const file = path.join(root, "first.flac");
  fs.writeFileSync(file, "bytes");
  const provider = core.createFingerprintProvider({
    command: "fpcalc-missing",
    apiKey: "test-acoustid-key",
    timeoutMs: 5_000,
    maxPerGroup: 50,
    minScore: 0.8,
    intervalMs: 0,
    cacheDays: 30,
    runCommand: async () => {
      throw Object.assign(new Error("spawn fpcalc-missing ENOENT"), { code: "ENOENT" });
    },
    recordingReleases: async () => [],
  });
  const result = await provider.identify([file]);
  assert.equal(result.confidence, "unmatched");
  assert.match(result.reason ?? "", /^fingerprint-unavailable: /);
  assert.match(result.reason ?? "", /library\.fingerprint_command/);
  assert.match(result.reason ?? "", /fpcalc-missing/);
});

test("describeFingerprintTool reports the configured command and its version", async () => {
  const bin = path.join(stateDir, "bin");
  fs.mkdirSync(bin, { recursive: true });
  const binary = path.join(bin, "fpcalc");
  fs.writeFileSync(binary, "#!/bin/sh\necho 'fpcalc version 1.5.1'\n");
  fs.chmodSync(binary, 0o755);
  const previousPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${previousPath ?? ""}`;
  try {
    const report = await core.describeFingerprintTool({
      command: "fpcalc",
      enabled: true,
      timeoutMs: 5_000,
      runCommand: async () => "\nfpcalc version 1.5.1\n",
    });
    assert.equal(report.configured, "fpcalc");
    assert.equal(report.enabled, true);
    assert.equal(report.path, binary);
    assert.equal(report.version, "fpcalc version 1.5.1");
    assert.equal(report.reason, null);
  } finally {
    process.env.PATH = previousPath;
  }
});

test("describeFingerprintTool names an absent binary", async () => {
  const report = await core.describeFingerprintTool({
    command: "freebootarr-fpcalc-absent",
    enabled: false,
    timeoutMs: 5_000,
    runCommand: async () => {
      throw Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" });
    },
  });
  assert.equal(report.configured, "freebootarr-fpcalc-absent");
  assert.equal(report.enabled, false);
  assert.equal(report.path, null);
  assert.equal(report.version, null);
  assert.match(report.reason ?? "", /library\.fingerprint_command/);
  assert.match(report.reason ?? "", /freebootarr-fpcalc-absent/);
});

test("an AcoustID answer below the score floor is no match", async () => {
  const root = path.join(stateDir, "low-score");
  fs.mkdirSync(root, { recursive: true });
  const file = path.join(root, "first.flac");
  fs.writeFileSync(file, "bytes");
  const provider = core.createFingerprintProvider({
    command: "fpcalc",
    apiKey: "test-acoustid-key",
    timeoutMs: 5_000,
    maxPerGroup: 50,
    minScore: 0.9,
    intervalMs: 0,
    cacheDays: 30,
    runCommand: async (_command, args) =>
      args[0] === "-version"
        ? "fpcalc 1.5"
        : JSON.stringify({ duration: 120, fingerprint: "FP-low-score" }),
    fetch: async () =>
      new Response(
        JSON.stringify({
          status: "ok",
          results: [
            { score: 0.5, recordings: [{ id: "recording-a", title: "Track" }] },
          ],
        }),
        { status: 200 },
      ),
    recordingReleases: async () => [{ id: "release-1", title: "Album" }],
  });
  const result = await provider.identify([file]);
  assert.equal(result.confidence, "unmatched");
  assert.equal(result.reason, "fingerprint-no-match");
});
