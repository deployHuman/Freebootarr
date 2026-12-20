import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

import {
  SERVICES,
  serviceHomepage,
  serviceIconSrc,
  serviceInfo,
  serviceKeyPageUrl,
  serviceName,
} from "../lib/services";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");
const files = (path: string): string[] => readdirSync(new URL(path, import.meta.url));

test("every icon shipped in public/icons/services belongs to exactly one service", () => {
  const shipped = files("../public/icons/services").filter((file) => /\.(svg|png)$/i.test(file));
  const claimed = SERVICES.flatMap((service) => (service.icon === null ? [] : [service.icon]));

  assert.deepEqual(
    [...claimed].sort(),
    [...shipped].sort(),
    "an icon with no service, or a service with no file, is a broken row",
  );
  assert.equal(new Set(claimed).size, claimed.length, "two services cannot share one icon file");
});

test("every service names itself and points at an official https page, and every bundled icon exists", () => {
  for (const service of SERVICES) {
    assert.match(service.id, /^[a-z0-9]+$/, `${service.id} is not a catalogue id`);
    assert.ok(service.name.length > 0, `${service.id} has no name`);
    assert.match(service.homepage, /^https:\/\//, `${service.id} has no official https homepage`);
    if (service.icon !== null) {
      const src = serviceIconSrc(service.id);
      assert.equal(src, `/icons/services/${service.icon}`);
      assert.ok(files("../public/icons/services").includes(service.icon), service.icon);
    }
  }
});

test("the registry covers every app the core catalogue can report", () => {
  const catalogue = read("../../core/src/discovery/catalogue.ts");
  const ids = new Set<string>();
  for (const match of catalogue.matchAll(/^\s+id: "([a-z0-9-]+)",/gm)) ids.add(match[1] ?? "");
  for (const match of catalogue.matchAll(/arrManager\("([a-z0-9-]+)"/g)) ids.add(match[1] ?? "");
  // A probe may name a product it does not own an entry for (Jellyfin names Emby).
  for (const match of catalogue.matchAll(/identifies: \[([^\]]+)\]/g)) {
    for (const id of (match[1] ?? "").matchAll(/"([a-z0-9-]+)"/g)) ids.add(id[1] ?? "");
  }

  assert.ok(ids.size > 10, "the catalogue ids were not found; the guard read nothing");
  const missing = [...ids].filter((id) => serviceInfo(id) === null);
  assert.deepEqual(missing, [], "a scan can name an app the UI has no name or icon for");
});

test("a known key page is built from the service address in the form", () => {
  assert.equal(
    serviceKeyPageUrl("jellyfin", "http://192.168.1.50:8096"),
    "http://192.168.1.50:8096/web/#/dashboard/keys",
  );
  assert.equal(
    serviceKeyPageUrl("jellyfin", "https://192.168.77.7"),
    "https://192.168.77.7/web/#/dashboard/keys",
  );
  assert.equal(
    serviceKeyPageUrl("jellyfin", "https://media.example/jellyfin/"),
    "https://media.example/jellyfin/web/#/dashboard/keys",
    "a reverse-proxy path stays in front of the product's route",
  );
  assert.equal(serviceKeyPageUrl("jellyfin", ""), null, "no address means no link");
  assert.equal(serviceKeyPageUrl("jellyfin", "not a url"), null);
  assert.equal(
    serviceKeyPageUrl("plex", "http://192.168.1.50:32400"),
    null,
    "an unknown key page is not guessed",
  );
});

test("the helper falls back to what the caller has for an id it does not know", () => {
  assert.equal(serviceName("jellyfin"), "Jellyfin");
  assert.equal(serviceName("seerr"), "Seerr");
  assert.equal(serviceName("qbittorrent", "qbittorrent"), "qBittorrent");
  assert.equal(serviceName("someone-elses-app", "Someone's App"), "Someone's App");
  assert.equal(serviceIconSrc("aria2"), null, "aria2 ships no icon, so the favicon is tried");
  for (const id of ["jellyfin", "emby", "plex", "kodi", "deluge", "jackett"]) {
    assert.equal(serviceIconSrc(id), null, `${id} has no compatible bundled icon, so the favicon is tried`);
  }
  assert.equal(serviceIconSrc("someone-elses-app"), null);
  assert.equal(serviceHomepage("jellyfin"), "https://jellyfin.org");
  assert.equal(serviceHomepage("someone-elses-app"), null);
});
