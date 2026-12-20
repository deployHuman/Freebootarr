import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { describeFsPath, listFsRoots, mountOf } from "../src/fs/roots.js";

test("a path's mount is the deepest target above it, and a shared name prefix is not one", () => {
  const targets = ["/", "/media", "/media/music"];
  assert.equal(mountOf("/media/music/Artist/track.flac", targets), "/media/music");
  assert.equal(mountOf("/media/music2/track.flac", targets), "/media");
  assert.equal(mountOf("/media/downloads/../music", targets), "/media/music");
  assert.equal(mountOf("/srv/elsewhere", targets), "/");
});

test("the root is reported as ephemeral, because its writes are the container's", async () => {
  const roots = await listFsRoots({ maxChildren: 5 });
  const root = roots.find((candidate) => candidate.path === "/");
  assert.ok(root, "the root is always a candidate");
  assert.equal(root.ephemeral, true, "a write under / is in the writable layer");
  assert.equal(root.mount, false, "`mount` is reserved for a volume somebody added");
});

test("a mount target lists one level of child directories, and files are not offered", async () => {
  const volume = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-roots-"));
  const parent = path.join(volume, "downloads");
  fs.mkdirSync(parent);
  fs.writeFileSync(path.join(volume, "not-a-directory.txt"), "");
  fs.mkdirSync(path.join(parent, "complete"));
  fs.mkdirSync(path.join(parent, "incomplete"));
  fs.writeFileSync(path.join(parent, "not-a-directory.txt"), "");

  try {
    const roots = await listFsRoots({ mountTargets: ["/", volume] });

    // The discovery set is "mount targets, plus their immediate children", so a
    // temporary directory is a candidate but is not itself walked further: the
    // wizard does not need a whole tree.
    const found = roots.find((candidate) => candidate.path === parent);
    assert.ok(found, "a directory one level under a mount target is listed");
    assert.deepEqual(found.children, [], "only a mount target lists children");

    // The root is always a mount target here, so it lists its own children, and
    // a plain file is never one of them.
    const root = roots.find((candidate) => candidate.path === volume);
    assert.ok(root);
    assert.ok(root.children.length > 0, "the root lists directories");
    assert.equal(
      root.children.some((child) => child.endsWith(".txt")),
      false,
      "a file is not a candidate root",
    );
  } finally {
    fs.rmSync(volume, { recursive: true, force: true });
  }
});

test("a path that does not exist is absent, and never invented", async () => {
  const absent = await describeFsPath("/definitely-not-here-freebootarr");
  assert.equal(absent.exists, false);
  assert.equal(absent.directory, false);

  // A relative path is refused for the same reason the importer refuses one: it
  // is not something containment can be checked against.
  const relative = await describeFsPath("downloads");
  assert.equal(relative.exists, false);
});

test("a real directory is described with its writability and durability", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-describe-"));
  try {
    const described = await describeFsPath(directory);
    assert.equal(described.exists, true);
    assert.equal(described.directory, true);
    assert.equal(described.writable, true);
    // /tmp is not a mounted volume in most container images, so a write there is
    // in the writable layer — the fact the wizard warns about.
    assert.equal(typeof described.ephemeral, "boolean");
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("a description carries the two identities a permission refusal has to name", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-identity-"));
  try {
    fs.chmodSync(directory, 0o750);
    const described = await describeFsPath(directory);
    assert.equal(described.readable, true);
    assert.equal(described.writable, true);
    assert.equal(described.mode, "0750", "the bits as stat prints them");
    assert.equal(typeof described.ownerUid, "number");
    assert.equal(typeof described.ownerGid, "number");
    assert.equal(
      described.serverUid,
      typeof process.getuid === "function" ? process.getuid() : null,
    );
    assert.equal(
      described.serverGid,
      typeof process.getgid === "function" ? process.getgid() : null,
    );
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("a readable folder that cannot be written reports the difference", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-readonly-"));
  try {
    fs.chmodSync(directory, 0o555);
    const described = await describeFsPath(directory, { probe: true });
    assert.equal(described.readable, true, "read is what a library root needs");
    assert.equal(described.writable, false);
    assert.equal(described.probe, undefined, "a write probe is pointless on a read-only folder");
    assert.equal(described.mode, "0555");
  } finally {
    fs.chmodSync(directory, 0o755);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
