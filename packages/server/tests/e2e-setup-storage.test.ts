/**
 * Which mounted share looks like which library, through the real app.
 *
 * The route is a join between two facts this process already has: the mounts it
 * can see and the roots a person configured. The mount table is injected — a
 * route test must never read the host's `/proc` — while the roots go in through
 * the real `PATCH /api/settings`, because "an explicit root is a decision" is
 * only true when the value is read from where the wizard writes it.
 *
 * One app for the whole file: the harness opens a process-wide database handle,
 * so a second state directory in the same process would still share it.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";

import type { FsRootCandidate, MountEntry } from "@freebootarr/core";

import {
  callJson,
  patchJson,
  settingValue,
  startE2eApp,
  type E2eApp,
} from "./e2e-support.js";

const FILMER: FsRootCandidate = {
  path: "/mnt/nas/Filmer",
  mount: true,
  ephemeral: false,
  writable: true,
  source: "//192.168.77.71/Filmer",
  fstype: "cifs",
  share: { protocol: "smb", host: "192.168.77.71", name: "Filmer" },
  children: [],
};

/** A second share whose name says download; it proves a blank root is absent, not configured. */
const DUMP: FsRootCandidate = {
  path: "/mnt/nas/Dump",
  mount: true,
  ephemeral: false,
  writable: true,
  source: "//192.168.77.71/Dump",
  fstype: "cifs",
  share: { protocol: "smb", host: "192.168.77.71", name: "Dump" },
  children: [],
};

/** A durable local disk named like a library: the name matches, the identity does not. */
const LOCAL: FsRootCandidate = {
  path: "/mnt/disk/Filmer",
  mount: true,
  ephemeral: false,
  writable: true,
  fstype: "ext4",
  children: [],
};

/** The container's own writable layer, which a recreate takes with it. */
const OVERLAY: FsRootCandidate = {
  path: "/",
  mount: false,
  ephemeral: true,
  writable: true,
  fstype: "overlay",
  children: [],
};

/** A real share, but written somewhere no restart guarantee covers. */
const EPHEMERAL: FsRootCandidate = {
  ...FILMER,
  path: "/library/Filmer",
  mount: false,
  ephemeral: true,
};

interface StorageSuggestion {
  readonly purpose: string;
  readonly path: string;
  readonly source: string;
  readonly share: { readonly protocol: string; readonly host: string; readonly name: string };
  readonly mountTarget: string;
  readonly writable: boolean;
  readonly readOnly: boolean;
  readonly matchedBy: string;
  readonly reason: string;
}

interface StorageSuggestionsBody {
  readonly suggestions: readonly StorageSuggestion[];
}

interface SettingsBody {
  readonly settings: readonly { readonly key: string; readonly value: unknown }[];
}

let app: E2eApp;
/** What the injected listing answers; each test sets the mounts it is about. */
let mounted: readonly FsRootCandidate[] = [];
let mountEntries: readonly MountEntry[] = [];

before(async () => {
  app = await startE2eApp({
    app: { storage: { mountTable: async () => mountEntries } },
    setup: () => ({ setup: { storageRoots: async () => mounted } }),
  });
});

after(async () => {
  await app.close();
});

async function suggestions(): Promise<StorageSuggestionsBody> {
  const response = await callJson(app, "/api/setup/storage/suggestions");
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body as StorageSuggestionsBody;
}

test("a mounted CIFS share named after a library is suggested with its reason", async () => {
  mounted = [FILMER];

  const body = await suggestions();
  assert.equal(body.suggestions.length, 1);
  const suggestion = body.suggestions[0];
  assert.ok(suggestion !== undefined);
  assert.equal(suggestion.purpose, "movie");
  assert.equal(suggestion.path, "/mnt/nas/Filmer");
  assert.equal(suggestion.mountTarget, "/mnt/nas/Filmer");
  assert.equal(suggestion.matchedBy, "share-name");
  assert.deepEqual(suggestion.share, {
    protocol: "smb",
    host: "192.168.77.71",
    name: "Filmer",
  });
  assert.equal(suggestion.source, "//192.168.77.71/Filmer");
  assert.equal(suggestion.writable, true);
  assert.equal(suggestion.readOnly, false);
  assert.equal(
    suggestion.reason,
    "Filmer on 192.168.77.71 is mounted at /mnt/nas/Filmer and looks like your Movies folder.",
  );
});

test("a local filesystem and an ephemeral volume are not suggested, even when a name matches", async () => {
  mounted = [LOCAL, OVERLAY, EPHEMERAL];

  assert.deepEqual((await suggestions()).suggestions, []);
});

test("a blank download root is absent, so a download share is still suggested", async () => {
  mounted = [DUMP];

  const found = (await suggestions()).suggestions;
  assert.deepEqual(
    found.map(({ purpose, path }) => ({ purpose, path })),
    [{ purpose: "download", path: "/mnt/nas/Dump" }],
  );
});

test("reading the suggestions twice changes neither the answer nor a setting", async () => {
  mounted = [FILMER];
  const before = (await callJson(app, "/api/settings")).body as SettingsBody;
  assert.equal(
    ((await suggestions()).suggestions[0])?.path,
    FILMER.path,
    "the route is exercised on a suggestion it can offer",
  );

  const first = await callJson(app, "/api/setup/storage/suggestions");
  const second = await callJson(app, "/api/setup/storage/suggestions");
  assert.equal(first.status, 200);
  assert.deepEqual(second.body, first.body, "a read has no state to change between calls");

  const after = (await callJson(app, "/api/settings")).body as SettingsBody;
  assert.deepEqual(after.settings, before.settings, "the route wrote no setting");
});

test("the shared library root is a default, so it does not suppress a suggestion", async () => {
  mounted = [FILMER];
  const written = await patchJson(app, "/api/settings", {
    updates: [{ key: "import.library_root", value: FILMER.path }],
  });
  assert.equal(written.status, 200, JSON.stringify(written.body));
  assert.equal(
    settingValue((await callJson(app, "/api/settings")).body, "import.library_root"),
    FILMER.path,
  );

  assert.deepEqual((await suggestions()).suggestions.map(({ path }) => path), [FILMER.path]);
});

test("an explicit per-media root is a decision and suppresses the suggestion", async () => {
  mounted = [FILMER];
  const written = await patchJson(app, "/api/settings", {
    updates: [
      { key: "import.library_root", value: "/library" },
      { key: "media.movie.library_root", value: FILMER.path },
    ],
  });
  assert.equal(written.status, 200, JSON.stringify(written.body));
  assert.equal(
    settingValue((await callJson(app, "/api/settings")).body, "media.movie.library_root"),
    FILMER.path,
  );

  assert.deepEqual((await suggestions()).suggestions, []);
});

test("saving a suggested mount as the music root turns it from suggested to used", async () => {
  mountEntries = [{ source: "//192.168.77.71/musik", target: "/music", fstype: "cifs", options: ["rw"] }];
  const clear = await patchJson(app, "/api/settings", {
    updates: [
      { key: "import.download_root", value: "" },
      { key: "import.library_root", value: "" },
      { key: "media.music.library_root", value: "" },
      { key: "media.movie.library_root", value: "" },
      { key: "media.tv.library_root", value: "" },
    ],
  });
  assert.equal(clear.status, 200, JSON.stringify(clear.body));

  try {
    const before = await callJson(app, "/api/storage/mounts/visible");
    assert.equal(before.status, 200);
    const beforeMount = (before.body.mounts as {
      path: string;
      usedBy: string[];
      suggestedPurpose?: string;
    }[]).find((mount) => mount.path === "/music");
    assert.deepEqual(beforeMount?.usedBy, []);
    assert.equal(beforeMount?.suggestedPurpose, "music");

    const written = await patchJson(app, "/api/settings", {
      updates: [{
        key: "media.music.library_root",
        value: "/music",
        note: "set from /storage",
      }],
    });
    assert.equal(written.status, 200, JSON.stringify(written.body));
    assert.equal(
      settingValue((await callJson(app, "/api/settings")).body, "media.music.library_root"),
      "/music",
    );

    const after = await callJson(app, "/api/storage/mounts/visible");
    const afterMount = (after.body.mounts as {
      path: string;
      usedBy: string[];
      suggestedPurpose?: string;
    }[]).find((mount) => mount.path === "/music");
    assert.deepEqual(afterMount?.usedBy, ["music"]);
    assert.equal(afterMount?.suggestedPurpose, undefined);
  } finally {
    mountEntries = [];
    assert.equal((await patchJson(app, "/api/settings", {
      updates: [{ key: "media.music.library_root", value: "" }],
    })).status, 200);
  }
});

test("a POST on the suggestion route is a method refusal", async () => {
  const response = await callJson(app, "/api/setup/storage/suggestions", { method: "POST" });

  assert.equal(response.status, 405);
  assert.equal(response.headers.get("allow"), "GET");
});
