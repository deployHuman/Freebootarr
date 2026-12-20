import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { listFsRoots } from "../src/fs/roots.js";
import { purposeOfName } from "../src/storage/hints.js";
import { decodeMountField, parseMountLine, parseShareSource } from "../src/storage/mounts.js";
import { suggestStorageRoots } from "../src/storage/suggestions.js";
import { type MountEntry, type MountRoot } from "../src/storage/types.js";

test("a mount line splits into source, target, type and options, with octal escapes decoded", () => {
  const cifs = parseMountLine(
    String.raw`//192.168.77.71/My\040Films /mnt/nas/My\040Films cifs rw,relatime,vers=3.1.1,uid=1000 0 0`,
  );
  assert.ok(cifs);
  assert.equal(cifs.source, "//192.168.77.71/My Films");
  assert.equal(cifs.target, "/mnt/nas/My Films");
  assert.equal(cifs.fstype, "cifs");
  assert.deepEqual(cifs.options, ["rw", "relatime", "vers=3.1.1", "uid=1000"]);

  const nfs = parseMountLine("192.168.77.71:/mnt/storage/Filmer /mnt/nas/Filmer nfs4 rw,vers=4.2 0 0");
  assert.ok(nfs);
  assert.deepEqual(nfs, {
    source: "192.168.77.71:/mnt/storage/Filmer",
    target: "/mnt/nas/Filmer",
    fstype: "nfs4",
    options: ["rw", "vers=4.2"],
  });

  const overlay = parseMountLine("overlay / overlay rw,lowerdir=/lower,upperdir=/upper 0 0");
  assert.ok(overlay);
  assert.equal(overlay.target, "/");
  assert.equal(overlay.fstype, "overlay");
  assert.deepEqual(overlay.options, ["rw", "lowerdir=/lower", "upperdir=/upper"]);

  // A curated fstab line may be tab-separated: the split is whitespace, not one space.
  assert.equal(parseMountLine("//h/Share\t/mnt/Share\tcifs\trw\t0\t0")?.target, "/mnt/Share");

  // Truncated, empty and non-absolute lines are lost, not guessed at.
  assert.equal(parseMountLine("/dev/sda1 /mnt ext4"), null);
  assert.equal(parseMountLine(""), null);
  assert.equal(parseMountLine("//h/Share relative cifs rw 0 0"), null);

  // Only a three-digit octal escape is decoded; anything else stays as it is.
  assert.equal(decodeMountField(String.raw`a\011b\134c`), "a\tb\\c");
  assert.equal(decodeMountField(String.raw`\04`), String.raw`\04`);
});

test("a mount source names a share only when it is one", () => {
  assert.deepEqual(parseShareSource("//192.168.77.71/Filmer", "cifs"), {
    protocol: "smb",
    host: "192.168.77.71",
    name: "Filmer",
  });
  // Windows spells the same UNC path with backslashes, and the kernel may pass it through.
  assert.deepEqual(parseShareSource(String.raw`\\192.168.77.71\Filmer`, "cifs"), {
    protocol: "smb",
    host: "192.168.77.71",
    name: "Filmer",
  });
  // A mount of a directory inside a share still names the share itself.
  assert.equal(parseShareSource("//h/Filmer/sub/dir", "cifs")?.name, "Filmer");
  assert.equal(parseShareSource("//h", "cifs"), null, "a host without a share is not a share");

  assert.deepEqual(parseShareSource("192.168.77.71:/mnt/storage/Filmer", "nfs4"), {
    protocol: "nfs",
    host: "192.168.77.71",
    name: "/mnt/storage/Filmer",
  });
  assert.equal(parseShareSource("h:/mnt/storage/Filmer/", "nfs4")?.name, "/mnt/storage/Filmer");
  assert.equal(parseShareSource("h:/", "nfs4")?.name, "/");

  assert.equal(parseShareSource("overlay", "overlay"), null);
  assert.equal(parseShareSource("h:/mnt/storage/Filmer", "cifs"), null, "cifs is a UNC path, not host:export");
  assert.equal(parseShareSource("192.168.77.71:/mnt/storage/Filmer", "ext4"), null);
});

test("a name suggests a purpose when its words agree, and a known word outvotes an unknown one", () => {
  assert.equal(purposeOfName("Filmer"), "movie");
  assert.equal(purposeOfName("Musik"), "music");
  assert.equal(purposeOfName("Serier"), "tv");
  assert.equal(purposeOfName("downloads"), "download");

  assert.equal(purposeOfName("Shared"), null);
  assert.equal(purposeOfName("Media"), null);
  // Camel case is one word and is not a token; "music videos" names two
  // purposes, and a name that names two purposes decides neither.
  assert.equal(purposeOfName("MovieClips"), null);
  assert.equal(purposeOfName("music videos"), null);
  assert.equal(
    purposeOfName("Filmer backup"),
    "movie",
    "an unknown word does not outvote the one purpose the known words name",
  );

  // An ambiguous name yields nothing, and the first name that does yield wins.
  assert.equal(purposeOfName("Shared", "Filmer"), "movie");
  assert.equal(purposeOfName(null, undefined, "Musik"), "music");
  assert.equal(purposeOfName("Musik", "Filmer"), "music");
});

const FILMER: MountRoot = {
  path: "/mnt/nas/Filmer",
  mount: true,
  ephemeral: false,
  writable: true,
  source: "//192.168.77.71/Filmer",
  fstype: "cifs",
  share: { protocol: "smb", host: "192.168.77.71", name: "Filmer" },
};

/** A mount named after nothing in the token table, so only its path can speak. */
function pathNamed(target: string, writable = true): MountRoot {
  return {
    path: target,
    mount: true,
    ephemeral: false,
    writable,
    share: { protocol: "smb", host: "nas", name: "Shared" },
  };
}

test("a mounted share named after a library is suggested, with the sentence that says why", () => {
  const suggestions = suggestStorageRoots([
    FILMER,
    {
      path: "/mnt/nas/Musik",
      mount: false,
      ephemeral: false,
      writable: true,
      source: "192.168.77.71:/mnt/storage/Musik",
      fstype: "nfs4",
      share: { protocol: "nfs", host: "192.168.77.71", name: "/mnt/storage/Musik" },
    },
  ]);

  assert.deepEqual(
    suggestions.map((suggestion) => [suggestion.purpose, suggestion.path, suggestion.matchedBy]),
    [
      ["music", "/mnt/nas/Musik", "share-name"],
      ["movie", "/mnt/nas/Filmer", "share-name"],
    ],
  );

  const [music, movie] = suggestions;
  assert.ok(music);
  assert.equal(music.source, "192.168.77.71:/mnt/storage/Musik");
  assert.deepEqual(music.share, {
    protocol: "nfs",
    host: "192.168.77.71",
    name: "/mnt/storage/Musik",
  });

  assert.ok(movie);
  assert.equal(movie.source, "//192.168.77.71/Filmer");
  assert.equal(movie.mountTarget, "/mnt/nas/Filmer");
  assert.equal(movie.writable, true);
  assert.equal(movie.readOnly, false);
  assert.equal(
    movie.reason,
    "Filmer on 192.168.77.71 is mounted at /mnt/nas/Filmer and looks like your Movies folder.",
  );
});

test("a read-only mount is offered with the writes it will refuse", () => {
  const [suggestion] = suggestStorageRoots([{ ...FILMER, writable: false, source: undefined }]);
  assert.ok(suggestion);
  assert.equal(suggestion.readOnly, true);
  assert.equal(suggestion.writable, false);
  assert.equal(
    suggestion.reason,
    "Filmer on 192.168.77.71 is mounted at /mnt/nas/Filmer and looks like your Movies folder. " +
      "It is mounted read-only, so scanning and adopting work and organise and tag repair " +
      "will refuse until it can write.",
  );
  // A candidate without the kernel's spelling still gets the canonical source.
  assert.equal(suggestion.source, "//192.168.77.71/Filmer");
});

test("a suggestion never replaces a configured root", () => {
  assert.deepEqual(suggestStorageRoots([FILMER], { configured: { movie: "/library/movies" } }), []);
  // The same path already configured is not a conflict, and blank is absent.
  assert.equal(suggestStorageRoots([FILMER], { configured: { movie: "/mnt/nas/Filmer" } }).length, 1);
  assert.equal(suggestStorageRoots([FILMER], { configured: { movie: "   " } }).length, 1);
  // Another purpose's setting says nothing about this one.
  assert.equal(suggestStorageRoots([FILMER], { configured: { music: "/library/music" } }).length, 1);
});

test("an ephemeral volume and a local filesystem are not suggested", () => {
  const ephemeral: MountRoot = { ...FILMER, path: "/library/Filmer", mount: false, ephemeral: true };
  const local: MountRoot = { path: "/mnt/disk/Filmer", mount: true, ephemeral: false, writable: true };
  assert.deepEqual(suggestStorageRoots([ephemeral, local]), []);
});

test("a writable share-name match beats a read-only path-name match for the same purpose", () => {
  const [suggestion] = suggestStorageRoots([pathNamed("/mnt/nas/movies", false), FILMER]);
  assert.ok(suggestion);
  assert.equal(suggestion.purpose, "movie");
  assert.equal(suggestion.path, "/mnt/nas/Filmer");
  assert.equal(suggestion.matchedBy, "share-name");
});

test("equal-scoring suggestions are decided by the shorter path, then lexicographically", () => {
  const shorter = suggestStorageRoots([pathNamed("/longer/path/tv"), pathNamed("/a/tv")]);
  assert.equal(shorter[0]?.path, "/a/tv");

  const lexical = suggestStorageRoots([pathNamed("/bb/tv"), pathNamed("/aa/tv")]);
  assert.equal(lexical[0]?.path, "/aa/tv", "input order must not decide the winner");
});

test("suggestions come out in the folders step's order, whatever the mount table's order", () => {
  const suggestions = suggestStorageRoots([
    pathNamed("/m/downloads"),
    pathNamed("/m/Serier"),
    pathNamed("/m/Filmer"),
    pathNamed("/m/Musik"),
  ]);
  assert.deepEqual(
    suggestions.map((suggestion) => suggestion.purpose),
    ["music", "movie", "tv", "download"],
  );
});

test("the mount target is the deepest mount in the candidate set, not merely the parent directory", () => {
  // The child is not itself a mount: the volume is mounted one level above it.
  const [suggestion] = suggestStorageRoots([pathNamed("/mnt/nas"), { ...FILMER, mount: false }]);
  assert.ok(suggestion);
  assert.equal(suggestion.path, "/mnt/nas/Filmer");
  assert.equal(suggestion.mountTarget, "/mnt/nas");
});

test("a candidate carries its mount's source and share, and a child inherits them", async () => {
  const volume = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-storage-root-"));
  const child = path.join(volume, "Filmer");
  fs.mkdirSync(child);
  const mounts: MountEntry[] = [
    {
      source: "//192.168.77.71/Filmer",
      target: volume,
      fstype: "cifs",
      options: ["rw", "vers=3.1.1"],
    },
  ];
  try {
    const roots = await listFsRoots({ mounts, maxChildren: 5 });

    const target = roots.find((candidate) => candidate.path === volume);
    assert.ok(target);
    assert.equal(target.mount, true);
    assert.equal(target.ephemeral, false);
    assert.equal(target.source, "//192.168.77.71/Filmer");
    assert.equal(target.fstype, "cifs");
    assert.deepEqual(target.share, { protocol: "smb", host: "192.168.77.71", name: "Filmer" });

    const inherited = roots.find((candidate) => candidate.path === child);
    assert.ok(inherited, "the child is listed");
    assert.equal(inherited.mount, false, "a child is not a mount");
    assert.equal(inherited.source, target.source);
    assert.equal(inherited.fstype, target.fstype);
    assert.deepEqual(inherited.share, target.share);
  } finally {
    fs.rmSync(volume, { recursive: true, force: true });
  }
});

test("a local mount carries its type but no share", async () => {
  const volume = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-storage-local-"));
  const mounts: MountEntry[] = [
    { source: "overlay", target: volume, fstype: "overlay", options: ["rw"] },
  ];
  try {
    const roots = await listFsRoots({ mounts, maxChildren: 1 });
    const found = roots.find((candidate) => candidate.path === volume);
    assert.ok(found);
    assert.equal(found.fstype, "overlay");
    assert.equal(found.share, undefined);
  } finally {
    fs.rmSync(volume, { recursive: true, force: true });
  }
});
