import assert from "node:assert/strict";
import { test } from "node:test";

import { APP_PROBES, PROBE_PORTS, probesForPort } from "../src/discovery/catalogue.js";
import { runScan, scanHost, type ScanProbe, type ScanProgress } from "../src/discovery/scan.js";
import { expandHosts, isPrivateAddress } from "../src/discovery/target.js";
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

test("the catalogue has a probe for every client the manual fallback offers", () => {
  const ids = APP_PROBES.map((probe) => probe.id).sort();
  assert.deepEqual(ids, [
    "aria2", "deluge", "jackett", "jellyfin", "kodi", "lidarr", "plex",
    "prowlarr", "qbittorrent", "radarr", "readarr", "rtorrent", "sabnzbd",
    "seerr", "sonarr", "transmission",
  ]);
  // 8080 is deliberately shared: qBittorrent, SABnzbd and Kodi all default there.
  assert.deepEqual(probesForPort(8080).map((probe) => probe.id).sort(), ["kodi", "qbittorrent", "sabnzbd"]);
  assert.ok(PROBE_PORTS.length < 20, "the sweep is a bounded port list, not a nmap run");
});

test("Jellyfin is named only when the product is named", () => {
  const jellyfin = probeOf("jellyfin");
  assert.deepEqual(
    jellyfin.identify(answer({ body: JSON.stringify({ ProductName: "Jellyfin Server", Version: "10.9.1" }) })),
    { app: "jellyfin", seen: "/System/Info/Public named Jellyfin 10.9.1", strength: "confirm" },
  );
  // Emby answers the same endpoint; the product name decides, not the port.
  assert.equal(
    jellyfin.identify(answer({ body: JSON.stringify({ ProductName: "Emby Server" }) }))?.app,
    "emby",
  );
  // A media server that did not name itself is still Jellyfin-or-Emby, which the
  // probe reports as Jellyfin with the uncertainty in the sentence.
  assert.match(
    jellyfin.identify(answer({ body: JSON.stringify({ Id: "abc", ServerName: "lounge" }) }))?.seen ?? "",
    /without a product name/,
  );
  assert.equal(jellyfin.identify(answer({ body: "not json" })), null);
});

test("Transmission is recognised by its 409 and session id, which nothing else sends", () => {
  const transmission = probeOf("transmission");
  assert.ok(
    transmission.identify(
      answer({ status: 409, headers: { "X-Transmission-Session-Id": "abc123" } }),
    ),
  );
  // The same status without the header is somebody else's 409.
  assert.equal(transmission.identify(answer({ status: 409 })), null);
  // A 401 with a generic challenge is not Transmission.
  assert.equal(transmission.identify(answer({ status: 401, headers: { "www-authenticate": "Basic" } })), null);

  // A default install refuses a LAN address before the RPC is reached, and a
  // password-protected one answers 401 — both still name it.
  assert.equal(
    transmission.identify(answer({ status: 403, headers: { Server: "Transmission/4.0.6" } }))?.app,
    "transmission",
  );
  assert.equal(
    transmission.identify(
      answer({ status: 401, headers: { "www-authenticate": 'Basic realm="Transmission"' } }),
    )?.app,
    "transmission",
  );
});

test("SABnzbd's version is a string on 5.x and an array on older builds", () => {
  const sab = probeOf("sabnzbd");
  assert.equal(
    sab.identify(answer({ body: JSON.stringify({ version: ["4.3.2"] }) }))?.app,
    "sabnzbd",
  );
  assert.equal(
    sab.identify(answer({ body: JSON.stringify({ version: "5.1.3" }) }))?.app,
    "sabnzbd",
  );
  // A version that is not a number is somebody else's API.
  assert.equal(sab.identify(answer({ body: JSON.stringify({ version: "ok" }) })), null);
  assert.equal(sab.identify(answer({ body: JSON.stringify({ status: false }) })), null);
});

test("the three *arr managers are told apart by appName, not by port", () => {
  const sonarr = probeOf("sonarr");
  assert.equal(
    sonarr.identify(answer({ body: JSON.stringify({ appName: "Sonarr", version: "4.0" }) }))?.app,
    "sonarr",
  );
  // A Radarr answering on Sonarr's port must not be reported as Sonarr.
  assert.equal(
    sonarr.identify(answer({ body: JSON.stringify({ appName: "Radarr" }) })),
    null,
  );
});

test("each *arr login page names its own product", () => {
  const family = [
    ["sonarr", "Sonarr"],
    ["radarr", "Radarr"],
    ["lidarr", "Lidarr"],
    ["prowlarr", "Prowlarr"],
    ["readarr", "Readarr"],
  ] as const;
  for (const [id, label] of family) {
    const probe = probeOf(id);
    const evidence = probe.identify(
      answer({ body: `<html><head><title>Login - ${label}</title></head></html>` }),
    );
    assert.equal(evidence?.app, id, `${label}'s login page names ${label}`);
    assert.equal(evidence?.strength, "confirm");
    // Another product's login page is not this one.
    const other = label === "Sonarr" ? "Radarr" : "Sonarr";
    assert.equal(
      probe.identify(answer({ body: `<html><title>Login - ${other}</title></html>` })),
      null,
      `${id} must not claim ${other}`,
    );
  }
});

test("a probe never throws on a hostile body", () => {
  for (const probe of APP_PROBES) {
    for (const body of ["", "{}", "[1,2,3]", "{\"appName\":42}", "\u0000\u0001", "{".repeat(500)]) {
      assert.doesNotThrow(() => probe.identify(answer({ body })), `${probe.id} threw on ${body.slice(0, 8)}`);
    }
  }
});

test("only private addresses are scanned, and never a wide range", () => {
  assert.equal(isPrivateAddress("192.168.1.10"), true);
  assert.equal(isPrivateAddress("10.0.0.5"), true);
  assert.equal(isPrivateAddress("172.20.0.4"), true);
  assert.equal(isPrivateAddress("172.32.0.4"), false, "172.32 is outside /12");
  assert.equal(isPrivateAddress("8.8.8.8"), false);
  assert.equal(isPrivateAddress("not-an-ip"), false);

  assert.deepEqual(expandHosts("192.168.1.10"), ["192.168.1.10"]);
  assert.equal(expandHosts("192.168.1.0/24").length, 254);
  assert.equal(expandHosts("192.168.1.0/25").length, 126);
  assert.equal(expandHosts("192.168.1.128/25")[0], "192.168.1.129");
  assert.deepEqual(expandHosts("192.168.1.0/30"), ["192.168.1.1", "192.168.1.2"]);
  assert.deepEqual(expandHosts("192.168.1.0/31"), ["192.168.1.0", "192.168.1.1"]);
  assert.deepEqual(expandHosts("192.168.1.130/32"), ["192.168.1.130"]);
  assert.throws(() => expandHosts("8.8.8.0/24"), /not a private address/);
  // The refusal names the private shapes: `192.165` is the typo this catches.
  assert.throws(
    () => expandHosts("192.165.150.1"),
    /private networks such as 192\.168\.x\.x, 10\.x\.x\.x and 172\.16-31\.x\.x/,
  );
  assert.throws(() => expandHosts("10.0.0.0/16"), /\/24 or smaller/);
  assert.throws(() => expandHosts("192.168.1.0/23"), /\/24 or smaller/);
});

test("a product must be identified: an open port is an answer, not a candidate", async () => {
  const found = await scanHost("192.168.1.50", {
    ports: [8096, 8080, 9091],
    operations: {
      async probeHttp(url) {
        if (url.includes(":8096/System/Info/Public")) {
          return answer({ body: JSON.stringify({ ProductName: "Jellyfin Server", Version: "10.9.1" }) });
        }
        if (url.includes(":8080/")) {
          // An open port with nothing identifying. It is one observation, and it
          // names no app — this used to produce a candidate per probe on 8080.
          return answer({ body: "<html>hello</html>" });
        }
        return { open: false, failure: "ECONNREFUSED" };
      },
    },
  });

  const jellyfin = found.candidates.find((candidate) => candidate.app === "jellyfin");
  assert.ok(jellyfin);
  assert.equal(jellyfin.confidence, "confirmed");
  assert.equal(jellyfin.evidence.length, 1, "the product name is the evidence; the port is not");
  assert.equal(jellyfin.evidence[0]?.strength, "confirm");

  assert.deepEqual(
    found.candidates.map((candidate) => candidate.app),
    ["jellyfin"],
    "8080 answered nothing that named a product",
  );
  assert.deepEqual(found.answers, [
    { host: "192.168.1.50", port: 8080, status: 200 },
  ]);
});

test("a router's error page on 8080 is one answer, never three services", async () => {
  // Recorded from a live router: Tomcat's error page, no product string, no
  // `Server` header. The scan sends three different probe requests here.
  const found = await scanHost("192.168.77.1", {
    ports: [8080],
    operations: {
      async probeHttp(url) {
        const notFound = url.includes("/jsonrpc");
        return answer({
          status: notFound ? 404 : 400,
          body:
            "<!doctype html><html><head><title>HTTP Status " +
            (notFound ? "404 – Not Found" : "400 – Bad Request") +
            "</title></head><body><h1>HTTP Status</h1></body></html>",
          headers: { "content-type": "text/html;charset=utf-8" },
        });
      },
    },
  });

  assert.deepEqual(found.candidates, [], "nothing named a product, so nothing is proposed");
  assert.deepEqual(found.answers, [{ host: "192.168.77.1", port: 8080, status: 400 }]);
});

test("a lone hint stays possible; a page that names the product confirms", async () => {
  const hintOnly = await scanHost("192.168.1.50", {
    ports: [8080],
    operations: {
      async probeHttp(url) {
        // qBittorrent's API refuses without a session, and nothing else answers:
        // one hint is not a verdict.
        if (url.includes("/api/v2/app/webapiVersion")) {
          return answer({ status: 403, body: "Forbidden" });
        }
        return { open: false, failure: "ECONNREFUSED" };
      },
    },
  });
  const qbittorrent = hintOnly.candidates.find((candidate) => candidate.app === "qbittorrent");
  assert.equal(qbittorrent?.confidence, "possible", "a bare 403 alone is not a verdict");

  const named = await scanHost("192.168.1.50", {
    ports: [8080],
    operations: {
      async probeHttp(url) {
        if (url.includes("/api/v2/app/webapiVersion")) {
          return answer({ status: 403, body: "Forbidden" });
        }
        return answer({ body: "<html><title>qBittorrent WebUI</title></html>" });
      },
    },
  });
  const confirmed = named.candidates.find((candidate) => candidate.app === "qbittorrent");
  assert.equal(confirmed?.confidence, "confirmed", "its own login page names it");
});

test("qBittorrent and Deluge need the product's title, not the word in the page", () => {
  // A catch-all page that echoes the requested path contains the app's name;
  // the word alone used to confirm. A redirect body is exactly that echo.
  assert.equal(
    probeOf("qbittorrent").identify(
      answer({ status: 307, body: "/login?callbackUrl=/qbittorrent" }),
    ),
    null,
  );
  assert.equal(
    probeOf("qbittorrent").identify(
      answer({ body: "<html><body>welcome to the qbittorrent shelf</body></html>" }),
    ),
    null,
  );
  assert.equal(
    probeOf("deluge").identify(answer({ body: "<html><body>the deluge lobby</body></html>" })),
    null,
  );
  assert.equal(
    probeOf("deluge").identify(answer({ body: "<html><title>Deluge WebUI</title></html>" }))?.app,
    "deluge",
  );
});

test("a scan names the port a worker is probing, then each finished host", async () => {
  const ticks: ScanProgress[] = [];
  const probes: ScanProbe[] = [];
  const report = await runScan("192.168.1.0/24", {
    hosts: ["192.168.1.1", "192.168.1.2", "192.168.1.3"],
    operations: {
      async probeConnect() {
        return "closed";
      },
      async probeHttp() {
        return { open: false, failure: "ECONNREFUSED" };
      },
      async probeScgi() {
        return { open: false, failure: "ECONNREFUSED" };
      },
    },
    now: () => 1_000,
    onProgress: (tick) => ticks.push(tick),
    onProbe: (probe) => probes.push(probe),
  });

  assert.equal(ticks.length, 3, "one tick per host, not one per probe");
  assert.equal(probes.length, 3 * PROBE_PORTS.length, "one probe event per host and port");
  assert.ok(probes.every((probe) => probe.hostsTotal === 3));
  assert.ok(probes.some((probe) => probe.host === "192.168.1.1" && probe.port === PROBE_PORTS[0]));
  assert.deepEqual(
    ticks.map((tick) => tick.hostsDone).sort((left, right) => left - right),
    [1, 2, 3],
  );
  assert.ok(ticks.every((tick) => tick.hostsTotal === 3));
  assert.equal(ticks.at(-1)?.hostsDone, 3);
  assert.equal(report.hosts.length, 3);
  assert.deepEqual(report.answers, [], "a silent range answers nothing");
});

test("a host that filters the generic sentinels is still found on its service port", async () => {
  // The reported bug: a host dropping ports 9 and 8080 was called absent, so
  // Jellyfin on 8096 was never asked. Every port the sweep would scan is now a
  // liveness sentinel, so the gate cannot skip the service it exists to find.
  const report = await runScan("192.168.1.50", {
    operations: {
      async probeConnect(_host, port) {
        return port === 8096 ? "open" : "unknown";
      },
      async probeHttp(url) {
        if (url.endsWith(":8096/System/Info/Public")) {
          return answer({ body: JSON.stringify({ ProductName: "Jellyfin Server", Version: "12.4.0" }) });
        }
        return { open: false, failure: "ECONNREFUSED" };
      },
      async probeScgi() {
        return { open: false, failure: "ECONNREFUSED" };
      },
    },
    now: () => 1_000,
  });

  assert.deepEqual(report.liveHosts, ["192.168.1.50"]);
  assert.deepEqual(report.silentHosts, []);
  assert.equal(report.candidates[0]?.app, "jellyfin");
  assert.equal(report.candidates[0]?.confidence, "confirmed");
});

test("a thorough scan re-checks a silent host with the longer window", async () => {
  // The fast window is 300 ms; a host that only answers after it is what the
  // thorough pass is for. Its open port is remembered, so identification does
  // not depend on the fast port check seeing it too.
  const operations = {
    async probeConnect(_host: string, port: number, timeoutMs: number) {
      if (timeoutMs < 1_000) return "unknown" as const;
      return port === 8096 ? ("open" as const) : ("unknown" as const);
    },
    async probeHttp(url: string) {
      if (url.endsWith(":8096/System/Info/Public")) {
        return answer({ body: JSON.stringify({ ProductName: "Jellyfin Server", Version: "12.4.0" }) });
      }
      return { open: false, failure: "ECONNREFUSED" };
    },
    async probeScgi() {
      return { open: false, failure: "ECONNREFUSED" };
    },
  };

  const fast = await runScan("192.168.1.50", { operations, now: () => 1_000 });
  assert.deepEqual(fast.silentHosts, ["192.168.1.50"]);
  assert.deepEqual(fast.candidates, [], "the fast pass does not pretend to know");

  const thorough = await runScan("192.168.1.50", {
    operations,
    now: () => 1_000,
    thorough: true,
  });
  assert.deepEqual(thorough.silentHosts, []);
  assert.deepEqual(thorough.liveHosts, ["192.168.1.50"]);
  assert.equal(thorough.candidates[0]?.app, "jellyfin");
});

test("a scan reports what it touched, not only what it found", async () => {
  const report = await runScan("192.168.1.50", {
    operations: {
      async probeConnect() {
        return "closed";
      },
      async probeHttp() {
        return { open: false, failure: "ECONNREFUSED" };
      },
      // The rTorrent probe runs on 5000; keep this file off the real network.
      async probeScgi() {
        return { open: false, failure: "ECONNREFUSED" };
      },
    },
    now: () => 1_000,
  });

  assert.deepEqual(report.hosts, ["192.168.1.50"]);
  assert.equal(report.candidates.length, 0, "nothing answered, and the report says so");
  assert.equal(report.probes, report.hosts.length * report.ports.length);
  assert.deepEqual(report.ports, PROBE_PORTS);
});

test("several targets become one host list, deduped and still capped", async () => {
  const report = await runScan(["192.168.1.0/30", "192.168.1.1"], {
    operations: {
      async probeConnect() {
        return "closed";
      },
      async probeHttp() {
        return { open: false, failure: "ECONNREFUSED" };
      },
      async probeScgi() {
        return { open: false, failure: "ECONNREFUSED" };
      },
    },
    now: () => 1_000,
  });

  assert.deepEqual(report.targets, ["192.168.1.0/30", "192.168.1.1"]);
  assert.deepEqual(
    report.hosts,
    ["192.168.1.1", "192.168.1.2"],
    "a host named twice is scanned once",
  );
  assert.equal(report.probes, 2 * PROBE_PORTS.length);
});
