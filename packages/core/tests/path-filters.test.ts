import assert from "node:assert/strict";
import { test } from "node:test";

import {
  HIDDEN_ORIGIN_PREFIXES,
  KEPT_ORIGIN_PREFIXES,
  NOISE_DIRECTORY_NAMES,
  isBrowsableOrigin,
  isNoiseEntry,
  isSystemPath,
} from "../src/setup/path-filters.js";

test("a hidden prefix matches at a segment boundary only", () => {
  assert.equal(isSystemPath("/run"), true);
  assert.equal(isSystemPath("/run/credentials/systemd-journald.service"), true);
  assert.equal(isSystemPath("/runner/media"), false, "/run must not hide /runner");
  assert.equal(isSystemPath("/etc"), true);
  assert.equal(isSystemPath("/etcetera"), false);
  assert.equal(isSystemPath("/mnt/nas/Filmer"), false);
});

test("every listed prefix is absolute, so a relative rule cannot exist by accident", () => {
  for (const prefix of [...HIDDEN_ORIGIN_PREFIXES, ...KEPT_ORIGIN_PREFIXES]) {
    assert.ok(prefix.startsWith("/"), `${prefix} must be absolute`);
    assert.equal(prefix.endsWith("/"), false, `${prefix} must not end in a slash`);
  }
});

test("a kept prefix outranks a hidden one, so a media mount is never hidden", () => {
  // `/mnt` and `/media` are kept; `/data` is hidden, and both are mounts a
  // homelab really has.
  assert.equal(isBrowsableOrigin({ path: "/mnt/nas/Filmer" }), true);
  assert.equal(isBrowsableOrigin({ path: "/media/music" }), true);
  // A NAS volume. Synology numbers these; nothing in the hidden list covers
  // that shape either, so it is browsable with or without the number.
  assert.equal(isBrowsableOrigin({ path: "/volume/video" }), true);
  assert.equal(isBrowsableOrigin({ path: "/data" }), false);
  assert.equal(isBrowsableOrigin({ path: "/boot/efi" }), false);
});

test("the configured value is never hidden, even when it is a system path", () => {
  assert.equal(isBrowsableOrigin({ path: "/data", configured: true }), true);
  assert.equal(isBrowsableOrigin({ path: "/home/user/media", configured: true }), true);
});

test("a share is an origin whatever its path", () => {
  // A CIFS mount under /var would be unusual and still exactly what the picker
  // is for, so the share signal wins over the hidden list.
  assert.equal(isBrowsableOrigin({ path: "/var/media", share: { host: "nas", name: "media" } }), true);
  assert.equal(isBrowsableOrigin({ path: "/var/media" }), false);
});

test("housekeeping names are noise, and a leading dot hides anything", () => {
  for (const name of NOISE_DIRECTORY_NAMES) {
    assert.equal(isNoiseEntry(name), true, `${name} must be noise`);
  }
  assert.equal(isNoiseEntry("$Recycle.bin"), true, "the Windows spelling is case-folded");
  assert.equal(isNoiseEntry(".Trash-1000"), true);
  assert.equal(isNoiseEntry(".git"), true);
  assert.equal(isNoiseEntry(""), true);
  assert.equal(isNoiseEntry("Accountant, The (2016)"), false);
  assert.equal(isNoiseEntry("System Volume Information 2"), false, "an exact list, not a substring rule");
  assert.equal(isNoiseEntry("@eaDir backup"), false);
});
