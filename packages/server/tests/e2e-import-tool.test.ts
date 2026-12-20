/**
 * A packed release the built-in reader cannot open, through the real app.
 *
 * The archive here is a `.rar`, so the in-process ZIP reader refuses it and the
 * import service falls through to the external tool. The tool is a shell script
 * named `7zz` on `PATH`: it answers the same three calls the real one does
 * (`i`, `l`, `x`), which is enough to prove the whole chain — resolution, the
 * technical listing, the guards over it, extraction into the attempt's folder,
 * and the library row that names what landed.
 *
 * A second case proves the listing is the gate: an entry that would leave the
 * destination is refused *before* extraction, and the stub records that it was
 * never asked for one.
 */

import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { resetArchiveToolCache } from "@freebootarr/core";

import { callJson, patchJson, postJson, startE2eApp, type E2eApp } from "./e2e-support.js";

let app: E2eApp;
let bed: string;
let downloadRoot: string;
let libraryRoot: string;
let stubDir: string;

const STUB = `#!/bin/sh
case "$1" in
  i) echo "7-Zip (z) 26.00 (x64) : stub" ; exit 0 ;;
  l) cat "$STUB_LISTING" ; exit 0 ;;
  x)
    printf 'extracted' >> "$STUB_MARK"
    out=""
    for arg in "$@"; do case "$arg" in -o*) out="\${arg#-o}" ;; esac; done
    mkdir -p "$out"
    printf '%s' "$STUB_CONTENT" > "$out/$STUB_NAME"
    exit 0 ;;
esac
exit 2
`;

before(async () => {
  bed = fs.mkdtempSync(path.join(process.cwd(), ".tmp-e2e-tool-bed-"));
  downloadRoot = path.join(bed, "downloads");
  libraryRoot = path.join(bed, "library");
  stubDir = path.join(bed, "bin");
  fs.mkdirSync(downloadRoot, { recursive: true });
  fs.mkdirSync(libraryRoot, { recursive: true });
  fs.mkdirSync(stubDir, { recursive: true });
  fs.writeFileSync(path.join(stubDir, "7zz"), STUB, { mode: 0o755 });

  process.env.PATH = `${stubDir}${path.delimiter}${process.env.PATH ?? ""}`;
  process.env.STUB_MARK = path.join(bed, "extracted.marker");
  process.env.STUB_CONTENT = "hello world";
  process.env.STUB_NAME = "Movie.2020.1080p.mkv";
  resetArchiveToolCache();

  app = await startE2eApp();
});

after(async () => {
  await app.close();
  fs.rmSync(bed, { recursive: true, force: true });
});

function listing(entry: string, size: number, extra = ""): string {
  return `7-Zip (z) 26.00 (x64) : stub\nScanning the drive for archives:\n1 file, 400 bytes (1 KiB)\n\nListing archive: release.rar\n\n--\nPath = release.rar\nType = Rar5\nPhysical Size = 400\n\n----------\nPath = ${entry}\nSize = ${size}\nPacked Size = ${size}\nEncrypted = -${extra}\n\n`;
}

test("a rar is unpacked by the external tool and committed", async () => {
  const archive = path.join(downloadRoot, "Release.2020.rar");
  fs.writeFileSync(archive, "not really a rar; the stub answers for it");
  const listingFile = path.join(bed, "listing-ok.txt");
  fs.writeFileSync(listingFile, listing("Movie.2020.1080p.mkv", 11));
  process.env.STUB_LISTING = listingFile;

  const decision = await postJson(app, "/api/decisions", {
    mediaType: "movie",
    subjectKind: "movie",
    subjectId: "e2e-tool-movie",
    subjectName: "Movie (2020)",
    action: "import",
    outcome: "approved",
    release: { indexerId: "e2e", guid: "e2e-tool-release" },
  });
  assert.equal(decision.status, 201, JSON.stringify(decision.body));

  const applied = await postJson(app, "/api/import", {
    downloadRoot,
    libraryRoot,
    files: [{ relativeName: "Release.2020.rar", sourcePath: archive }],
    decisionId: decision.body.decision.id,
    apply: true,
  });

  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.equal(applied.body.importState, "committed");
  assert.deepEqual(applied.body.refused, []);

  const target = path.join(fs.realpathSync(libraryRoot), "Movie.2020.1080p.mkv");
  assert.equal(fs.existsSync(target), true, "the media inside the rar was placed");
  assert.equal(fs.readFileSync(target, "utf8"), "hello world");

  const library = await callJson(app, "/api/library?q=Movie.2020");
  assert.ok(
    (library.body.entries as { path: string }[]).some((entry) => entry.path === target),
    "a library row names the placed file",
  );
  assert.equal(fs.existsSync(path.join(bed, "extracted.marker")), true, "the tool was asked to extract");
  assert.deepEqual(
    fs.readdirSync(downloadRoot).filter((name) => name.startsWith(".freebootarr-unpack-")),
    [],
    "the temporary extraction was removed",
  );
});

test("an entry that would leave the destination is refused before extraction", async () => {
  const archive = path.join(downloadRoot, "Escape.2020.rar");
  fs.writeFileSync(archive, "the stub answers for this too");
  const listingFile = path.join(bed, "listing-escape.txt");
  fs.writeFileSync(listingFile, listing("../Escape.2020.mkv", 5));
  process.env.STUB_LISTING = listingFile;
  fs.rmSync(path.join(bed, "extracted.marker"), { force: true });

  const refused = await postJson(app, "/api/import", {
    downloadRoot,
    libraryRoot,
    files: [{ relativeName: "Escape.2020.rar", sourcePath: archive }],
    placeOnly: true,
    apply: true,
  });

  assert.equal(refused.status, 409, JSON.stringify(refused.body));
  const codes = (refused.body.refused as { code: string }[]).map((entry) => entry.code);
  assert.ok(codes.includes("archive-entry-unsafe"), JSON.stringify(refused.body));
  assert.equal(
    fs.existsSync(path.join(bed, "extracted.marker")),
    false,
    "the listing was refused, so the tool was never asked to extract",
  );
  assert.equal(fs.existsSync(path.join(bed, "Escape.2020.mkv")), false);
});

test("the unpack log says which tool was resolved and what it listed", async () => {
  // The listing line is a debug record, and the default level is `info`, so the
  // level is raised first — the filter runs before capture, which is the whole
  // point of a `trace` call costing nothing when the level is `info`.
  const raised = await patchJson(app, "/api/settings", {
    updates: [{ key: "logs.level", value: "debug" }],
  });
  assert.equal(raised.status, 200, JSON.stringify(raised.body));

  const archive = path.join(downloadRoot, "Second.2020.rar");
  fs.writeFileSync(archive, "another container the stub answers for");
  const listingFile = path.join(bed, "listing-log.txt");
  fs.writeFileSync(listingFile, listing("Second.2020.mkv", 6));
  process.env.STUB_LISTING = listingFile;
  process.env.STUB_CONTENT = "second";
  process.env.STUB_NAME = "Second.2020.mkv";

  const applied = await postJson(app, "/api/import", {
    downloadRoot,
    libraryRoot,
    files: [{ relativeName: "Second.2020.rar", sourcePath: archive }],
    placeOnly: true,
    apply: true,
  });
  assert.equal(applied.body.placed.length, 1, JSON.stringify(applied.body));

  // The sink batches on a one-second interval, so the reader waits for the
  // flush rather than pretending the line should already be a row.
  let records: { message: string; context: Record<string, unknown> }[] = [];
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const logs = await callJson(app, "/api/logs?module=import.unpack&limit=50");
    assert.equal(logs.status, 200, JSON.stringify(logs.body));
    records = logs.body.logs as { message: string; context: Record<string, unknown> }[];
    if (records.some((record) => record.message === "archive listed")) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  const resolved = records.find((record) => record.message === "unpack tool resolved");
  assert.ok(resolved, "resolution is on the record, not only in the response");
  assert.equal(resolved?.context.tool, "7zz");

  const listed = records.find((record) => record.message === "archive listed");
  assert.ok(listed, "the listing carries its own line");
  assert.equal(listed?.context.tool, "7zz");
  assert.equal(listed?.context.files, 1);
});

test("diagnostics names the tool and its version", async () => {
  const diagnostics = await callJson(app, "/api/diagnostics");
  assert.equal(diagnostics.status, 200, JSON.stringify(diagnostics.body));
  assert.equal(diagnostics.body.unpack.configured, "auto");
  assert.equal(diagnostics.body.unpack.tool, "7zz");
  assert.match(String(diagnostics.body.unpack.version), /7-Zip/);
});
