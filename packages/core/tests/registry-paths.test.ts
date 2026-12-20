import { test } from "node:test";
import assert from "node:assert/strict";

import {
  proposePathMapping,
  reportedClientPaths,
  resolveClientPath,
} from "../src/registry/paths.js";

test("a prefix mapping appends the untouched tail", () => {
  const resolved = resolveClientPath(["/downloads=/mnt/downloads"], "/downloads/Show/ep.mkv");
  assert.deepEqual(resolved, {
    ok: true,
    path: "/mnt/downloads/Show/ep.mkv",
    mapping: "/downloads=/mnt/downloads",
  });
});

test("prefix matching is segment-wise, so a half a component never matches", () => {
  const resolved = resolveClientPath(["/download=/mnt/downloads"], "/downloads/x.mkv");
  assert.equal(resolved.ok, false);
  if (resolved.ok) return;
  assert.equal(resolved.reason, "no-match");
});

test("the longest prefix wins whatever order the entries are in", () => {
  const mappings = ["/downloads=/mnt/all", "/downloads/tv=/mnt/tv"];
  assert.equal(
    (resolveClientPath(mappings, "/downloads/tv/Show/ep.mkv") as { path: string }).path,
    "/mnt/tv/Show/ep.mkv",
  );
  assert.equal(
    (resolveClientPath(mappings, "/downloads/movies/film.mkv") as { path: string }).path,
    "/mnt/all/movies/film.mkv",
  );
});

test("the path a client never named is a no-match, not a silent identity", () => {
  const resolved = resolveClientPath(["/downloads=/mnt/downloads"], "/elsewhere/x.mkv");
  assert.equal(resolved.ok, false);
  if (resolved.ok) return;
  assert.equal(resolved.reason, "no-match");

  const empty = resolveClientPath([], "/downloads/x.mkv");
  assert.equal(empty.ok, false);
  if (empty.ok) return;
  assert.equal(empty.reason, "no-match");
  assert.match(empty.detail, /no path mapping/);
});

test("a malformed entry is a refusal, never a skipped line", () => {
  for (const entry of ["/downloads", "/downloads=", "= /mnt", "/downloads=relative/path"]) {
    const resolved = resolveClientPath([entry], "/downloads/x.mkv");
    assert.equal(resolved.ok, false, entry);
    if (resolved.ok) continue;
    assert.equal(resolved.reason, "malformed", entry);
  }
});

test("a tail that walks above the local root escapes and is refused", () => {
  const resolved = resolveClientPath(["/downloads=/mnt/downloads"], "/downloads/../etc/passwd");
  assert.equal(resolved.ok, false);
  if (resolved.ok) return;
  assert.equal(resolved.reason, "escapes-root");
});

test("a tail with its own parent segment that stays inside resolves", () => {
  const resolved = resolveClientPath(
    ["/downloads=/mnt/downloads"],
    "/downloads/Show/../Show/ep.mkv",
  );
  assert.equal(resolved.ok, true);
  if (!resolved.ok) return;
  assert.equal(resolved.path, "/mnt/downloads/Show/ep.mkv");
});

test("a Windows mapping handles drives and both separators", () => {
  const resolved = resolveClientPath(
    ["D:\\Downloads=C:\\Downloads"],
    "D:\\Downloads\\Show\\ep.mkv",
  );
  assert.deepEqual(resolved, {
    ok: true,
    path: "C:\\Downloads\\Show\\ep.mkv",
    mapping: "D:\\Downloads=C:\\Downloads",
  });

  // The client may report forward slashes; the namespace is the same one.
  const mixed = resolveClientPath(
    ["D:\\Downloads=C:\\Downloads"],
    "D:/Downloads/Show/ep.mkv",
  );
  assert.equal(mixed.ok, true);
  if (!mixed.ok) return;
  assert.equal(mixed.path, "C:\\Downloads\\Show\\ep.mkv");
});

test("a Windows prefix compares case-insensitively, a POSIX one does not", () => {
  const windows = resolveClientPath(["D:\\Downloads=C:\\Downloads"], "d:\\downloads\\ep.mkv");
  assert.equal(windows.ok, true);

  const posix = resolveClientPath(["/Download=/mnt/download"], "/download/ep.mkv");
  assert.equal(posix.ok, false);
});

test("a client namespace may map onto the other platform's paths", () => {
  const toPosix = resolveClientPath(["D:\\Downloads=/downloads"], "D:\\Downloads\\ep.mkv");
  assert.equal(toPosix.ok, true);
  if (!toPosix.ok) return;
  assert.equal(toPosix.path, "/downloads/ep.mkv");

  const toWindows = resolveClientPath(["/downloads=C:\\Downloads"], "/downloads/ep.mkv");
  assert.equal(toWindows.ok, true);
  if (!toWindows.ok) return;
  assert.equal(toWindows.path, "C:\\Downloads\\ep.mkv");
});

test("a relative client path is not resolvable", () => {
  const resolved = resolveClientPath(["/downloads=/mnt/downloads"], "downloads/ep.mkv");
  assert.equal(resolved.ok, false);
  if (resolved.ok) return;
  assert.equal(resolved.reason, "no-match");
});

test("proposePathMapping puts a client's save path at the download root", () => {
  const proposal = proposePathMapping("/downloads/complete", "/data/downloads");
  assert.deepEqual(proposal, {
    ok: true,
    mapping: "/downloads/complete=/data/downloads",
    resolved: "/data/downloads",
  });
});

test("proposePathMapping refuses a client path that normalises above its own root", () => {
  const proposal = proposePathMapping("/downloads/../../etc", "/data/downloads");
  assert.equal(proposal.ok, false);
  if (proposal.ok) return;
  // Not `escapes-root`: the path never resolves at all, because a `..` that pops
  // past the filesystem root leaves no absolute path to map from.
  assert.equal(proposal.reason, "malformed");
});

test("proposePathMapping refuses a blank side rather than writing a mapping that means nothing", () => {
  for (const [client, root] of [["", "/data"], ["/downloads", " "]] as const) {
    const proposal = proposePathMapping(client, root);
    assert.equal(proposal.ok, false);
    if (proposal.ok) continue;
    assert.equal(proposal.reason, "malformed");
  }
});

test("reportedClientPaths collapses a listing nested under one folder", () => {
  assert.deepEqual(
    reportedClientPaths([
      { savePath: "/downloads/complete/Album" },
      { savePath: "/downloads/complete/Film" },
      { savePath: "/downloads/complete" },
    ]),
    ["/downloads/complete"],
  );
});

test("the collapse is segment-wise, so /download does not absorb /downloads/x", () => {
  assert.deepEqual(
    reportedClientPaths([
      { savePath: "/download" },
      { savePath: "/downloads/x" },
    ]),
    ["/download", "/downloads/x"],
  );
});

test("reportedClientPaths keeps first-seen order and drops duplicates and blanks", () => {
  assert.deepEqual(
    reportedClientPaths([
      { savePath: "/srv/b/Film" },
      { savePath: null },
      { savePath: "   " },
      { savePath: "/srv/a/Show" },
      { savePath: "/srv/b/Film/" },
    ]),
    ["/srv/b/Film", "/srv/a/Show"],
  );
});

test("a trailing separator is decoration, except on a drive root", () => {
  assert.deepEqual(
    reportedClientPaths([
      { savePath: "/downloads/complete/" },
      { savePath: "/downloads/complete//" },
      { savePath: "D:\\Downloads\\" },
    ]),
    ["/downloads/complete", "D:\\Downloads"],
  );
});

test("a reported drive root covers the paths under it and keeps its separator", () => {
  assert.deepEqual(
    reportedClientPaths([
      { savePath: "D:\\Downloads\\Album" },
      { savePath: "D:\\" },
    ]),
    ["D:\\"],
  );
});

test("a Windows listing collapses case-insensitively and keeps the first spelling", () => {
  assert.deepEqual(
    reportedClientPaths([
      { savePath: "D:\\Downloads\\Album" },
      { savePath: "d:\\downloads\\album\\" },
      { savePath: "d:\\downloads\\Film" },
    ]),
    ["D:\\Downloads\\Album", "d:\\downloads\\Film"],
  );
});

test("a parent reported after its child still covers it", () => {
  assert.deepEqual(
    reportedClientPaths([
      { savePath: "/downloads/complete/Album" },
      { savePath: "/downloads/complete" },
    ]),
    ["/downloads/complete"],
  );
});

test("a malformed reported path is kept so the proposal can refuse it", () => {
  assert.deepEqual(
    reportedClientPaths([
      { savePath: "/downloads/../x" },
      { savePath: "downloads/relative" },
      { savePath: "/downloads" },
    ]),
    ["/downloads/../x", "downloads/relative", "/downloads"],
  );
});
