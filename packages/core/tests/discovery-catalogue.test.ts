/**
 * The catalogue's new probes, each against a payload whose shape was read from
 * the app's own source.
 *
 * Every body below is **constructed** from the documented field names — the
 * endpoint and schema sources are cited beside each probe in `catalogue.ts` —
 * and none is a live capture. Where a shape is a guess it says so; where a
 * probe is absent (Jackett) the catalogue's header says why.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { APP_PROBES } from "../src/discovery/catalogue.js";
import { discoverableApps } from "../src/discovery/catalogue.js";
import type { ProbeObservation } from "../src/discovery/types.js";

/** A recorded answer, so every probe is tested without a socket. */
function answer(spec: Partial<ProbeObservation> & { status?: number }): ProbeObservation {
  return {
    open: spec.open ?? true,
    status: spec.status ?? 200,
    body: spec.body ?? "",
    headers: spec.headers ?? {},
  };
}

function probeOf(id: string) {
  const found = APP_PROBES.find((probe) => probe.id === id);
  assert.ok(found, `the catalogue is missing ${id}`);
  return found;
}

test("every probe that names more than one path repeats the first in path", () => {
  for (const probe of APP_PROBES) {
    if (probe.paths === undefined) continue;
    assert.ok(probe.paths.length > 0, `${probe.id} has an empty paths list`);
    const first = probe.paths[0];
    const firstPath = typeof first === "string" ? first : first?.path;
    assert.equal(firstPath, probe.path, `${probe.id} must start at path`);
  }
});

test("the five *arr managers try v3 and v1, and appName alone decides", () => {
  for (const id of ["sonarr", "radarr", "lidarr", "prowlarr", "readarr"]) {
    const probe = probeOf(id);
    assert.deepEqual(
      probe.paths,
      ["/api/v3/system/status", "/api/v1/system/status", "/login"],
      `${id} must try both API versions and the login page title`,
    );
  }

  // Prowlarr, Readarr and Lidarr answer only on v1; Sonarr and Radarr on v3.
  // The probe is the same function for all of them, so the payload decides.
  for (const [id, name] of [
    ["prowlarr", "Prowlarr"],
    ["readarr", "Readarr"],
    ["lidarr", "Lidarr"],
    ["sonarr", "Sonarr"],
    ["radarr", "Radarr"],
  ] as const) {
    const identified = probeOf(id).identify(
      answer({ body: JSON.stringify({ appName: name, version: "1.0.0.0" }) }),
    );
    assert.equal(identified?.app, id, `${id} must accept its own appName`);
  }

  // A Radarr answering where Sonarr was expected is not Sonarr.
  assert.equal(
    probeOf("sonarr").identify(answer({ body: JSON.stringify({ appName: "Radarr" }) })),
    null,
  );
  // Nor is a manager identified by the shape of its version alone.
  assert.equal(probeOf("prowlarr").identify(answer({ body: JSON.stringify({ version: "1.30.2" }) })), null);
});

test("Jellyfin's probe names Emby, and the picker lists Emby once as a media server", () => {
  const jellyfin = probeOf("jellyfin");
  assert.deepEqual(jellyfin.identifies, ["jellyfin", "emby"]);
  assert.equal(
    jellyfin.identify(answer({ body: JSON.stringify({ ProductName: "Emby Server", Version: "4.8.0" }) }))?.app,
    "emby",
  );

  const emby = discoverableApps().filter((app) => app.id === "emby");
  assert.deepEqual(emby, [{ id: "emby", label: "Emby", kind: "media-server" }]);
  assert.equal(
    discoverableApps().filter((app) => app.id === "jellyfin").length,
    1,
    "the primary app is still listed exactly once",
  );
});

test("Plex's identity needs both machineIdentifier and version, in XML or JSON", () => {
  // Constructed from the field list in LukasParke/plex-api-spec's `getIdentity`
  // response: claimed, machineIdentifier, size, version.
  const xml =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<MediaContainer size="0" claimed="1" machineIdentifier="f1e2d3c4b5a6978877665544332211ff" ' +
    'version="1.41.2.9200-c6bbc1b53"></MediaContainer>';
  const plex = probeOf("plex");
  assert.deepEqual(plex.identify(answer({ body: xml })), {
    app: "plex",
    seen: "/identity named Plex 1.41.2.9200-c6bbc1b53",
    strength: "confirm",
  });

  // The same fields as JSON, wrapped the way the spec documents.
  assert.equal(
    plex.identify(
      answer({
        body: JSON.stringify({
          MediaContainer: { claimed: true, machineIdentifier: "abc", size: 1, version: "1.41.2" },
        }),
      }),
    )?.app,
    "plex",
  );

  // A MediaContainer alone is not Plex: both attributes are the identity.
  assert.equal(
    plex.identify(answer({ body: '<MediaContainer size="0"><Video/></MediaContainer>' })),
    null,
  );
  assert.equal(plex.identify(answer({ body: '<MediaContainer version="1.41.2"></MediaContainer>' })), null);
  assert.equal(
    plex.identify(answer({ body: '<MediaContainer machineIdentifier="abc"></MediaContainer>' })),
    null,
  );
});

test("Seerr's family is a field combination, not a name, and a named app is somebody else", () => {
  // Constructed from seerr-team/seerr's `GET /status` schema: version,
  // commitTag, updateAvailable, commitsBehind, restartRequired. The spec says
  // `security: []` and has no appName property.
  const seerr = probeOf("seerr");
  const status = {
    version: "2.1.0",
    commitTag: "local",
    updateAvailable: false,
    commitsBehind: 0,
    restartRequired: false,
  };
  assert.deepEqual(seerr.identify(answer({ body: JSON.stringify(status) })), {
    app: "seerr",
    seen: "/api/v1/status answered version 2.1.0 with a commitTag and no appName",
    strength: "confirm",
  });

  // A bare version is every second JSON API; only the pair is evidence.
  assert.equal(seerr.identify(answer({ body: JSON.stringify({ version: "2.1.0" }) })), null);
  assert.equal(seerr.identify(answer({ body: JSON.stringify({ commitTag: "local" }) })), null);
  // A manager's status names itself, and Seerr never does.
  assert.equal(
    seerr.identify(answer({ body: JSON.stringify({ appName: "Prowlarr", version: "1.30.2", commitTag: "x" }) })),
    null,
  );
  assert.equal(seerr.identify(answer({ body: "not json" })), null);
});

test("rTorrent is proven by a methodResponse carrying a version, never by a fault", () => {
  // Constructed per XML-RPC's response grammar and the rTorrent docs' example
  // (`system.client_version` → '0.9.6'); no live rTorrent was contacted.
  const rtorrent = probeOf("rtorrent");
  const response = (value: string): string =>
    `<?xml version="1.0" encoding="UTF-8"?><methodResponse><params><param><value>${value}</value></param></params></methodResponse>`;

  assert.deepEqual(rtorrent.identify(answer({ body: response("<string>0.9.8</string>") })), {
    app: "rtorrent",
    seen: "system.client_version answered 0.9.8 over SCGI",
    strength: "confirm",
  });
  assert.equal(rtorrent.identify(answer({ body: response("<int>906</int>") }))?.app, "rtorrent");

  const fault =
    "<?xml version=\"1.0\"?><methodResponse><fault><value><struct>" +
    "<member><name>faultString</name><value><string>Unsupported target type</string></value></member>" +
    "</struct></value></fault></methodResponse>";
  assert.equal(rtorrent.identify(answer({ body: fault })), null);
  assert.equal(
    rtorrent.identify(answer({ body: "<methodResponse><params></params></methodResponse>" })),
    null,
  );
  assert.equal(rtorrent.identify(answer({ body: "<html><body>502 Bad Gateway</body></html>" })), null);
  assert.equal(rtorrent.identify(answer({ body: "" })), null);
});

test("Jackett is recognised by its Login page, the only body that needs no key", () => {
  // Transcribed from src/Jackett.Common/Content/login.html (served by the
  // AllowAnonymous UIController.Login when an admin password is configured); not
  // a wire capture. The logo filename's missing "t" is Jackett's own.
  const login =
    "<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n" +
    "    <title>Jackett</title>\n</head>\n<body>\n" +
    "    <div id=\"page\">\n" +
    "        <img id=\"logo\" src=\"../jacket_medium.png\" /><span id=\"header-title\">Jackett</span>\n" +
    "        <h1>Login</h1>\n" +
    "    </div>\n</body>\n</html>";
  const jackett = probeOf("jackett");
  assert.deepEqual(jackett.identify(answer({ body: login })), {
    app: "jackett",
    seen: "the Login page names Jackett",
    strength: "confirm",
  });

  // Either marker alone is not the page.
  assert.equal(jackett.identify(answer({ body: "<title>Jackett</title>" })), null);
  assert.equal(jackett.identify(answer({ body: '<img src="../jacket_medium.png" />' })), null);
  assert.equal(jackett.identify(answer({ body: "<html><title>Login</title></html>" })), null);
  // Without an admin password Jackett redirects instead of serving this body, so
  // the probe identifies nothing there: one hint alone is `possible`, and an
  // open port is not a signal at all.
});
