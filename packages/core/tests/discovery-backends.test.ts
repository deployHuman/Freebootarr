/**
 * The port-state seam: the built-in connect backend, the external naabu
 * adapter, and the same orchestrator over both.
 *
 * No test opens a real socket and no test runs the real binary. The connect
 * primitive is injected; the naabu process is a fake `spawn` with the same
 * stdout/close contract. That is the point of the seam: the sweep's behavior is
 * testable without the network or a 32 MB executable.
 */

import assert from "node:assert/strict";
import type { spawn as nodeSpawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { test } from "node:test";

import { createConnectBackend } from "../src/discovery/backends/connect.js";
import { createNaabuBackend, parseNaabuLine } from "../src/discovery/backends/naabu.js";
import type {
  PortObservation,
  PortScanBackend,
  PortState,
} from "../src/discovery/backends/types.js";
import { PROBE_PORTS } from "../src/discovery/catalogue.js";
import { scanNetwork } from "../src/discovery/scan.js";
import type { ScanOperations } from "../src/discovery/transports.js";
import type { ProbeObservation } from "../src/discovery/types.js";

function answer(body: string): ProbeObservation {
  return { open: true, status: 200, body, headers: {} };
}

/** The two services the built-in and the fake external backend both find. */
function identifyingOperations(): ScanOperations {
  return {
    async probeConnect(host, port): Promise<PortState> {
      if (host === "192.168.1.1" && port === 8080) return "open";
      if (host === "192.168.1.2" && port === 8096) return "open";
      return "closed";
    },
    async probeHttp(url): Promise<ProbeObservation> {
      if (url.startsWith("http://192.168.1.1:8080")) {
        return answer("<html><title>qBittorrent WebUI</title></html>");
      }
      if (url.startsWith("http://192.168.1.2:8096")) {
        return answer(JSON.stringify({ ProductName: "Jellyfin Server", Version: "10.9.1" }));
      }
      return { open: false, failure: "ECONNREFUSED" };
    },
    async probeScgi(): Promise<ProbeObservation> {
      return { open: false, failure: "ECONNREFUSED" };
    },
  };
}

/** A stand-in for naabu: it emits every requested port, open only where told. */
function externalBackend(): PortScanBackend {
  return {
    id: "fake-external",
    async available() {
      return null;
    },
    async *scan(request) {
      for (const host of request.hosts) {
        for (const port of request.ports) {
          const state: PortState =
            host === "192.168.1.1" && port === 8080
              ? "open"
              : host === "192.168.1.2" && port === 8096
                ? "open"
                : "closed";
          yield { host, port, state };
        }
      }
    },
  };
}

test("both backends find the same services through the same orchestrator", async () => {
  const operations = identifyingOperations();
  const builtIn = await scanNetwork(["192.168.1.1", "192.168.1.2"], { operations });
  const external = await scanNetwork(["192.168.1.1", "192.168.1.2"], {
    operations,
    backend: externalBackend(),
  });

  for (const result of [builtIn, external]) {
    assert.deepEqual(
      result.candidates.map((candidate) => `${candidate.host}:${candidate.port}:${candidate.app}`).sort(),
      ["192.168.1.1:8080:qbittorrent", "192.168.1.2:8096:jellyfin"],
    );
    assert.deepEqual(result.liveHosts, ["192.168.1.1", "192.168.1.2"]);
    assert.deepEqual(result.silentHosts, []);
    assert.equal(result.requested, result.reported);
    assert.equal(result.requested, 2 * 16);
  }

  assert.equal(builtIn.backend, "connect");
  assert.equal(external.backend, "fake-external");
});

test("the fast pass leaves silent hosts out and the thorough pass re-checks them", async () => {
  let silentChecks = 0;
  const operations: ScanOperations = {
    async probeConnect(host, port): Promise<PortState> {
      if (host === "192.168.1.3") {
        silentChecks += 1;
        return "unknown";
      }
      return host === "192.168.1.1" && port === 8080 ? "open" : "closed";
    },
    async probeHttp(url): Promise<ProbeObservation> {
      if (url.startsWith("http://192.168.1.1:8080")) {
        return answer("<html><title>qBittorrent WebUI</title></html>");
      }
      return { open: false, failure: "ECONNREFUSED" };
    },
    async probeScgi(): Promise<ProbeObservation> {
      return { open: false, failure: "ECONNREFUSED" };
    },
  };

  const fast = await scanNetwork(["192.168.1.1", "192.168.1.3"], { operations });
  assert.deepEqual(fast.silentHosts, ["192.168.1.3"]);
  assert.equal(fast.requested, 32, "every host is port-scanned, silent or not");
  assert.equal(silentChecks, 16, "the silent host was asked once, on all 16 ports");
  assert.equal(fast.candidates.length, 1);

  silentChecks = 0;
  const thorough = await scanNetwork(["192.168.1.1", "192.168.1.3"], {
    operations,
    thorough: true,
  });
  assert.deepEqual(thorough.silentHosts, ["192.168.1.3"]);
  assert.equal(
    silentChecks,
    32,
    "the thorough pass asks the silent host again with the longer window",
  );
  assert.equal(thorough.requested, 48, "32 fast checks plus 16 long ones");
  assert.equal(thorough.candidates.length, 1);
});

test("a port the fast window lost to a dropped SYN is asked again and identified", async () => {
  // Measured on the owner's NAS: an open 9696 came back `unknown` at 299 ms
  // during a /24 sweep and answered in 4 ms a moment later. Unknown is not
  // closed, so a host that answered something gets one more ask.
  let asks = 0;
  const report = await scanNetwork(["192.168.1.1"], {
    operations: {
      async probeConnect(_host, port): Promise<PortState> {
        if (port === 5000) return "closed";
        if (port !== 9696) return "unknown";
        asks += 1;
        return asks === 1 ? "unknown" : "open";
      },
      async probeHttp(url): Promise<ProbeObservation> {
        if (url.endsWith(":9696/login")) {
          return answer("<html><title>Login - Prowlarr</title></html>");
        }
        if (url.includes(":9696/")) return { open: true, status: 401, body: "", headers: {} };
        return { open: false, failure: "ECONNREFUSED" };
      },
      async probeScgi(): Promise<ProbeObservation> {
        return { open: false, failure: "ECONNREFUSED" };
      },
    },
  });

  assert.equal(asks, 2, "the port was asked once more after it stayed unknown");
  const prowlarr = report.candidates.find((candidate) => candidate.app === "prowlarr");
  assert.equal(prowlarr?.port, 9696);
  assert.equal(prowlarr?.confidence, "confirmed");
});

test("a host nothing answered on is not asked again by the fast pass", async () => {
  // The retry is bounded to hosts that proved they are there. A silent host is
  // the thorough pass's job, and re-knocking here would double its cost.
  let connects = 0;
  const report = await scanNetwork(["192.168.1.9"], {
    operations: {
      async probeConnect(): Promise<PortState> {
        connects += 1;
        return "unknown";
      },
      async probeHttp(): Promise<ProbeObservation> {
        return { open: false, failure: "ECONNREFUSED" };
      },
      async probeScgi(): Promise<ProbeObservation> {
        return { open: false, failure: "ECONNREFUSED" };
      },
    },
  });

  assert.equal(connects, PROBE_PORTS.length, "the port pass asked each port exactly once");
  assert.deepEqual(report.liveHosts, []);
  assert.deepEqual(report.silentHosts, ["192.168.1.9"]);
  assert.equal(report.requested, PROBE_PORTS.length, "no retry for a host that answered nothing");
});

test("a thorough pass retries an unknown port on a live host with the long window", async () => {
  const operations: ScanOperations = {
    async probeConnect(host, port, timeoutMs): Promise<PortState> {
      if (host !== "192.168.1.1") return "unknown";
      if (port === 9) return "closed";
      if (port === 8080) return timeoutMs >= 1_000 ? "open" : "unknown";
      return "closed";
    },
    async probeHttp(url): Promise<ProbeObservation> {
      if (url.startsWith("http://192.168.1.1:8080")) {
        return answer("<html><title>qBittorrent WebUI</title></html>");
      }
      return { open: false, failure: "ECONNREFUSED" };
    },
    async probeScgi(): Promise<ProbeObservation> {
      return { open: false, failure: "ECONNREFUSED" };
    },
  };

  const fast = await scanNetwork(["192.168.1.1"], {
    operations,
    portTimeoutMs: 300,
    timeoutMs: 1_500,
  });
  assert.equal(fast.candidates.length, 0, "the fast window did not see the port");
  assert.equal(fast.unknownPorts, 1);

  const thorough = await scanNetwork(["192.168.1.1"], {
    operations,
    portTimeoutMs: 300,
    timeoutMs: 1_500,
    thorough: true,
  });
  assert.deepEqual(
    thorough.candidates.map((candidate) => candidate.app),
    ["qbittorrent"],
    "the retry with the identification timeout found it",
  );
  assert.equal(thorough.unknownPorts, 0);
});

test("the connect backend keeps the global and per-host bounds", async () => {
  let active = 0;
  let maxActive = 0;
  const onHost = new Map<string, number>();
  let maxOnHost = 0;
  const observations: PortObservation[] = [];
  const backend = createConnectBackend({
    concurrency: 2,
    perHost: 1,
    async connect(host) {
      active += 1;
      maxActive = Math.max(maxActive, active);
      const hostNow = (onHost.get(host) ?? 0) + 1;
      onHost.set(host, hostNow);
      maxOnHost = Math.max(maxOnHost, hostNow);
      await new Promise<void>((resolve) => setTimeout(resolve, 2));
      active -= 1;
      onHost.set(host, (onHost.get(host) ?? 1) - 1);
      return "closed";
    },
  });

  for await (const observation of backend.scan({
    hosts: ["a", "b"],
    ports: [1, 2, 3],
    timeoutMs: 10,
    deadlineMs: 1_000,
  })) {
    observations.push(observation);
  }

  assert.equal(observations.length, 6);
  assert.ok(maxActive <= 2, `global pool reached ${maxActive}`);
  assert.equal(maxOnHost, 1, "one host never had two connects at once");
});

test("naabu JSON lines map to port observations and nothing else", () => {
  assert.deepEqual(parseNaabuLine('{"ip":"192.168.1.1","port":8080}'), {
    host: "192.168.1.1",
    port: 8080,
    state: "open",
  });
  assert.deepEqual(parseNaabuLine('{"ip":"192.168.1.1","port":9,"state":"closed"}'), {
    host: "192.168.1.1",
    port: 9,
    state: "closed",
  });
  assert.equal(parseNaabuLine("not json"), null);
  assert.equal(parseNaabuLine('{"ip":"192.168.1.1"}'), null);
});

test("naabu availability names a missing binary and a wrong version", async () => {
  const missing = createNaabuBackend({
    path: "/no/naabu",
    execFile: async () => {
      const error = new Error("not found") as NodeJS.ErrnoException;
      error.code = "ENOENT";
      throw error;
    },
  });
  assert.match((await missing.available()) ?? "", /not installed/);

  const wrong = createNaabuBackend({
    path: "/bin/naabu",
    execFile: async () => ({ stdout: "Current Version: 2.7.0", stderr: "" }),
  });
  assert.match((await wrong.available()) ?? "", /2\.7\.0/);

  const right = createNaabuBackend({
    path: "/bin/naabu",
    execFile: async () => ({ stdout: "Current Version: 2.8.0", stderr: "" }),
  });
  assert.equal(await right.available(), null);
});

test("naabu refuses SYN when the binary carries no raw capability", async () => {
  if (process.geteuid?.() === 0) return; // root is allowed without a file capability
  const backend = createNaabuBackend({
    path: "/bin/naabu",
    scanType: "syn",
    execFile: async (file) =>
      file === "getcap"
        ? { stdout: "", stderr: "" }
        : { stdout: "Current Version: 2.8.0", stderr: "" },
  });
  assert.match((await backend.available()) ?? "", /CAP_NET_RAW/);
});

class FakeChild extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly kills: Array<NodeJS.Signals | number | undefined> = [];
  kill(signal?: NodeJS.Signals | number): boolean {
    this.kills.push(signal);
    return true;
  }
}

test("the naabu adapter streams JSON lines and never passes forbidden flags", async () => {
  const child = new FakeChild();
  const calls: string[][] = [];
  const spawn = ((command: string, args: readonly string[]) => {
    calls.push([command, ...args]);
    return child;
  }) as unknown as typeof nodeSpawn;
  const backend = createNaabuBackend({
    path: "/usr/bin/naabu",
    spawn,
    execFile: async () => ({ stdout: "Current Version: 2.8.0", stderr: "" }),
    scanType: "connect",
    rate: 500,
    retries: 1,
  });

  const pending = (async () => {
    const out: PortObservation[] = [];
    for await (const observation of backend.scan({
      hosts: ["192.168.1.1"],
      ports: [8080, 9],
      timeoutMs: 300,
      deadlineMs: 60_000,
    })) {
      out.push(observation);
    }
    return out;
  })();

  for (let tick = 0; tick < 100 && calls.length === 0; tick += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 2));
  }
  assert.equal(calls.length, 1, "the adapter spawned once");
  child.stdout.write('{"ip":"192.168.1.1","port":8080}\n');
  child.stdout.write('{"ip":"192.168.1.1","port":9,"state":"closed"}\n');
  child.stdout.end();
  child.emit("close", 0, null);

  assert.deepEqual(await pending, [
    { host: "192.168.1.1", port: 8080, state: "open" },
    { host: "192.168.1.1", port: 9, state: "closed" },
  ]);

  const args = calls[0] ?? [];
  assert.ok(args.includes("-port-state"));
  assert.ok(args.includes("-scan-type"));
  assert.ok(!args.includes("-passive"));
  assert.ok(!args.includes("-nmap-cli"));
  assert.ok(!args.includes("-pd"));
  assert.ok(child.kills.includes("SIGTERM"), "the adapter cleans up the child");
});
