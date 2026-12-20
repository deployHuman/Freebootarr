import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  CORE_API,
  MAX_MESSAGE_BYTES,
  PluginHost,
  PluginHostError,
  PluginRequestError,
  PluginWireError,
  PluginWireReader,
  parseMessage,
  parseMessageLine,
  sha256Hex,
  type HostTimers,
  type PluginChildProcess,
  type PluginHostAudit,
  type PluginHostLogEntry,
  type PluginLaunch,
  type PluginRequestTarget,
  type PluginStateEntry,
} from "../src/plugins/index.js";

const roots: string[] = [];

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

after(() => {
  for (const dir of roots) fs.rmSync(dir, { recursive: true, force: true });
});

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

function manifestSource(id: string, overrides: Record<string, unknown> = {}): string {
  return JSON.stringify(
    {
      id,
      name: "Host test plugin",
      version: "1.0.0",
      coreApi: CORE_API,
      entry: "main.mjs",
      kinds: ["scorer"],
      mediaTypes: ["movie"],
      components: ["host_component"],
      capabilities: { events: ["decision.recorded"] },
      ...overrides,
    },
    null,
    2,
  );
}

class FakeClock implements HostTimers {
  private time = Date.parse("2026-12-04T00:00:00.000Z");
  private readonly timers = new Map<number, { at: number; run: () => void }>();
  private next = 1;

  setTimeout(handler: () => void, ms: number): unknown {
    const id = this.next++;
    this.timers.set(id, { at: this.time + ms, run: handler });
    return id;
  }

  clearTimeout(handle: unknown): void {
    this.timers.delete(handle as number);
  }

  now(): number {
    return this.time;
  }

  advance(ms: number): void {
    this.time += ms;
    for (const [id, timer] of [...this.timers]) {
      if (timer.at > this.time) continue;
      this.timers.delete(id);
      timer.run();
    }
  }

  get pending(): number {
    return this.timers.size;
  }
}

/**
 * A timer set that runs a handler before `setTimeout` returns, for delays at or
 * below `maxMs`.
 *
 * `HostTimers` is injectable, so "the callback cannot run before the next
 * statement" is an assumption the port does not promise. Bounding it by delay
 * keeps the handshake timer (10 s by default) dormant so a plugin can still reach
 * `ready`, while the request timeout fires instantly.
 */
class ImmediateTimers implements HostTimers {
  private next = 1;
  private readonly maxMs: number;

  constructor(maxMs: number) {
    this.maxMs = maxMs;
  }

  setTimeout(handler: () => void, ms: number): unknown {
    const id = this.next++;
    if (ms <= this.maxMs) handler();
    return id;
  }

  clearTimeout(): void {
    // Nothing to clear: nothing is scheduled.
  }

  now(): number {
    return Date.now();
  }
}

class FakeStore {
  readonly directory: string;
  readonly entries = new Map<string, PluginStateEntry>();
  readonly deactivated: string[] = [];

  constructor(directory: string) {
    this.directory = directory;
  }

  get(id: string): PluginStateEntry | null {
    return this.entries.get(id) ?? null;
  }

  deactivate(id: string): PluginStateEntry {
    this.deactivated.push(id);
    const entry = this.entries.get(id);
    if (entry === undefined) throw new Error(`no entry for ${id}`);
    const next = { ...entry, enabled: false, activatedAt: null, activatedBy: null };
    this.entries.set(id, next);
    return next;
  }
}

type Listener = (...args: unknown[]) => void;

class FakeChild implements PluginChildProcess {
  readonly written: string[] = [];
  readonly kills: (NodeJS.Signals | number | undefined)[] = [];
  ended = false;
  exited = false;

  private readonly listeners = new Map<string, Listener[]>();

  readonly stdin: { write(chunk: string): unknown; end(): unknown };
  readonly stdout: { on(event: "data", listener: (chunk: Buffer | string) => void): unknown };
  readonly stderr: { on(event: "data", listener: (chunk: Buffer | string) => void): unknown };
  private readonly exitOnEnd: boolean;

  constructor(exitOnEnd = true) {
    this.exitOnEnd = exitOnEnd;
    this.stdin = {
      write: (chunk: string): boolean => {
        this.written.push(chunk);
        return true;
      },
      end: (): boolean => {
        this.ended = true;
        if (this.exitOnEnd) this.exit(0, null);
        return true;
      },
    };
    this.stdout = {
      on: (_event, listener): unknown => {
        this.add("stdout", listener as Listener);
        return this.stdout;
      },
    };
    this.stderr = {
      on: (_event, listener): unknown => {
        this.add("stderr", listener as Listener);
        return this.stderr;
      },
    };
  }

  get pid(): number {
    return 424_242;
  }

  on(event: "exit" | "error", listener: (...args: any[]) => void): unknown {
    this.add(event, listener as Listener);
    return this;
  }

  kill(signal?: NodeJS.Signals | number): boolean {
    this.kills.push(signal);
    return !this.exited;
  }

  emitRaw(event: "stdout" | "exit" | "error" | "stderr", ...args: unknown[]): void {
    for (const listener of [...(this.listeners.get(event) ?? [])]) listener(...args);
  }

  receive(message: unknown): void {
    this.emitRaw("stdout", `${JSON.stringify(message)}\n`);
  }

  exit(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.exited) return;
    this.exited = true;
    this.emitRaw("exit", code, signal);
  }

  messages(): Array<Record<string, any>> {
    return this.written
      .join("")
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as Record<string, any>);
  }

  private add(event: string, listener: Listener): void {
    const existing = this.listeners.get(event);
    if (existing === undefined) this.listeners.set(event, [listener]);
    else existing.push(listener);
  }
}

interface SetupOptions {
  readonly id?: string;
  readonly manifest?: Record<string, unknown>;
  readonly enabled?: boolean;
  readonly hash?: string;
  readonly exitOnEnd?: boolean;
  readonly env?: Record<string, string>;
  readonly readyTimeoutMs?: number;
  readonly requestTimeoutMs?: number;
  /** Replaces the fake clock; the ready timer must survive, so see `ImmediateTimers`. */
  readonly timers?: HostTimers;
  readonly maxInFlight?: number;
  readonly restartWindowMs?: number;
  readonly stopGraceMs?: number;
}

interface Harness {
  readonly id: string;
  readonly store: FakeStore;
  readonly clock: FakeClock;
  readonly host: PluginHost;
  readonly launches: PluginLaunch[];
  readonly children: FakeChild[];
  readonly audits: PluginHostAudit[];
  readonly logs: PluginHostLogEntry[];
}

function addPlugin(
  store: FakeStore,
  id: string,
  source: string,
  options: { enabled?: boolean; hash?: string } = {},
): void {
  const folder = path.join(store.directory, id);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "plugin.json"), source, "utf8");
  fs.writeFileSync(path.join(folder, "main.mjs"), "// hosted by tests\n", "utf8");

  const enabled = options.enabled ?? true;
  store.entries.set(id, {
    id,
    folder: id,
    enabled,
    installedAt: "2026-12-04T00:00:00.000Z",
    installedBy: "test:install",
    activatedAt: enabled ? "2026-12-04T00:00:00.000Z" : null,
    activatedBy: enabled ? "test:activate" : null,
    manifestHash: options.hash ?? sha256Hex(source),
    modified: false,
  });
}

function setup(options: SetupOptions = {}): Harness {
  const id = options.id ?? "org.example.host";
  const store = new FakeStore(tempDir(".tmp-host-"));
  const clock = new FakeClock();
  const timers = options.timers ?? clock;
  const launches: PluginLaunch[] = [];
  const children: FakeChild[] = [];
  const audits: PluginHostAudit[] = [];
  const logs: PluginHostLogEntry[] = [];

  addPlugin(store, id, manifestSource(id, options.manifest), {
    ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
    ...(options.hash === undefined ? {} : { hash: options.hash }),
  });

  const host = new PluginHost({
    state: store,
    timers,
    env: options.env ?? { HOST_TEST_TOKEN: "granted" },
    actor: "test:host",
    audit: (entry) => audits.push(entry),
    log: (entry) => logs.push(entry),
    spawn: (launch) => {
      launches.push(launch);
      const child = new FakeChild(options.exitOnEnd ?? true);
      children.push(child);
      return child;
    },
    readyTimeoutMs: options.readyTimeoutMs ?? 10_000,
    requestTimeoutMs: options.requestTimeoutMs ?? 5_000,
    maxInFlight: options.maxInFlight ?? 8,
    restartWindowMs: options.restartWindowMs ?? 60_000,
    restartDelayMs: 1,
    stopGraceMs: options.stopGraceMs ?? 2_000,
  });

  return { id, store, clock, host, launches, children, audits, logs };
}

function registration(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "reg-1",
    type: "register",
    contributions: [
      {
        kind: "scorer",
        id,
        version: 1,
        mediaType: "movie",
        component: "host_component",
        ...overrides,
      },
    ],
  };
}

async function ready(harness: Harness): Promise<FakeChild> {
  const starting = harness.host.start(harness.id);
  const child = harness.children.at(-1);
  assert.ok(child !== undefined, "the host did not spawn a child");

  child.receive({ id: "ready-1", type: "ready" });
  child.receive(registration(harness.id));
  await starting;
  return child;
}

function target(harness: Harness, component = "host_component"): PluginRequestTarget {
  return { pluginId: harness.id, mediaType: "movie", component };
}

test("handshake: minimal environment, hello, ready and register", async () => {
  const harness = setup();
  const starting = harness.host.start(harness.id);
  const child = harness.children[0];
  assert.ok(child !== undefined);

  const hello = child.messages()[0];
  assert.equal(hello?.type, "hello");
  assert.equal(hello?.manifestId, harness.id);
  assert.equal(hello?.coreApi, CORE_API);
  assert.deepEqual(hello?.grants, {
    network: [],
    readPaths: [],
    writePaths: [],
    secrets: [],
    events: ["decision.recorded"],
  });

  const launch = harness.launches[0];
  assert.ok(launch !== undefined);
  assert.deepEqual(launch.env, { HOST_TEST_TOKEN: "granted" });
  assert.equal(launch.cwd, path.join(harness.store.directory, harness.id));
  assert.equal(launch.args[0], path.join(harness.store.directory, harness.id, "main.mjs"));

  child.receive({ id: "ready-1", type: "ready" });
  assert.equal(harness.host.status(harness.id).state, "starting");

  child.receive(registration(harness.id));
  const status = await starting;

  assert.equal(status.state, "ready");
  assert.equal(status.registrations.length, 1);
  assert.equal(status.registrations[0]?.kind, "scorer");
  assert.deepEqual(harness.audits.map((entry) => entry.type), ["plugin.ready"]);
  await harness.host.stop(harness.id);
});

test("refuses a plugin that never answers hello", async () => {
  const harness = setup({ readyTimeoutMs: 1_000 });
  const starting = harness.host.start(harness.id);

  harness.clock.advance(1_000);
  await assert.rejects(
    starting,
    (error: unknown) => error instanceof PluginHostError && error.code === "ready-timeout",
  );

  const status = harness.host.status(harness.id);
  assert.equal(status.state, "refused");
  assert.equal(status.code, "ready-timeout");
  assert.match(status.reason ?? "", /did not answer hello/);
  assert.deepEqual(harness.children[0]?.kills, ["SIGKILL"]);
  assert.deepEqual(harness.audits.map((entry) => entry.type), ["plugin.start_refused"]);
});

test("correlates responses across interleaved request ids", async () => {
  const harness = setup({ maxInFlight: 4 });
  const child = await ready(harness);

  const first = harness.host.score(target(harness), { release: "first" });
  const second = harness.host.score(target(harness), { release: "second" });

  const requests = child.messages().filter((message) => message.type === "request");
  assert.equal(requests.length, 2);
  const [one, two] = requests;
  assert.ok(one !== undefined && two !== undefined);
  assert.notEqual(one.id, two.id);

  child.receive({ id: "late-2", type: "response", replyTo: two.id, ok: true, result: 0.25 });
  child.receive({ id: "late-1", type: "response", replyTo: one.id, ok: true, result: 0.75 });

  assert.deepEqual(await Promise.all([first, second]), [0.75, 0.25]);
  await harness.host.stop(harness.id);
});

test("times out one request without taking the plugin down", async () => {
  const harness = setup({ requestTimeoutMs: 500 });
  const child = await ready(harness);

  const pending = harness.host.score(target(harness), {});
  harness.clock.advance(500);
  await assert.rejects(
    pending,
    (error: unknown) => error instanceof PluginRequestError && error.code === "timeout",
  );

  assert.equal(harness.host.status(harness.id).state, "ready");

  const request = child.messages().filter((message) => message.type === "request").at(-1);
  assert.ok(request !== undefined);
  child.receive({ id: "late", type: "response", replyTo: request.id, ok: true, result: 0.5 });

  assert.equal(harness.host.status(harness.id).state, "ready");
  assert.ok(harness.logs.some((entry) => /expired request/.test(entry.message)));
  await harness.host.stop(harness.id);
});

test("a request timer that fires synchronously rejects instead of hanging", async () => {
  // The bookkeeping used to be written *after* `setTimeout` returned, so a timer
  // that fired immediately ran the timeout callback before `pending` knew about
  // the call, returned early, and left a promise that never settled. The failure
  // mode is a request that hangs for the life of the process, which is worse than
  // any timeout.
  const harness = setup({ requestTimeoutMs: 500, timers: new ImmediateTimers(500) });
  await ready(harness);

  const outcome = await Promise.race([
    harness.host.score(target(harness), {}).then(
      () => "resolved",
      (error: unknown) => (error instanceof PluginRequestError ? error.code : "other-error"),
    ),
    new Promise<string>((resolve) => setTimeout(() => resolve("hung"), 2_000)),
  ]);

  assert.equal(outcome, "timeout", "the request settled as a timeout, not as a hang");
  // The entry is gone, so a late answer is an expired request rather than the
  // settlement of something that was still waiting.
  assert.equal(harness.host.status(harness.id).state, "ready");
  await harness.host.stop(harness.id);
});

test("refuses more than the bounded number of in-flight requests", async () => {
  const harness = setup({ maxInFlight: 1 });
  const child = await ready(harness);

  const first = harness.host.score(target(harness), { release: "one" });
  await assert.rejects(
    harness.host.score(target(harness), { release: "two" }),
    (error: unknown) => error instanceof PluginRequestError && error.code === "busy",
  );

  const request = child.messages().find((message) => message.type === "request");
  assert.ok(request !== undefined);
  child.receive({ id: "only", type: "response", replyTo: request.id, ok: true, result: 0.5 });
  assert.equal(await first, 0.5);
  await harness.host.stop(harness.id);
});

test("rejects an out-of-range score instead of coercing it", async () => {
  const harness = setup();
  const child = await ready(harness);

  const pending = harness.host.score(target(harness), {});
  const request = child.messages().find((message) => message.type === "request");
  assert.ok(request !== undefined);
  child.receive({ id: "bad", type: "response", replyTo: request.id, ok: true, result: 2 });

  await assert.rejects(
    pending,
    (error: unknown) => error instanceof PluginRequestError && error.code === "invalid-result",
  );
  await harness.host.stop(harness.id);
});

test("records an unexpected exit as a reason and schedules one restart", async () => {
  const harness = setup({ restartWindowMs: 10_000 });
  const child = await ready(harness);

  child.exit(3, null);

  const status = harness.host.status(harness.id);
  assert.equal(status.state, "crashed");
  assert.equal(status.code, "exit");
  assert.match(status.reason ?? "", /code 3/);
  assert.ok(harness.audits.some((entry) => entry.type === "plugin.crashed" && entry.code === "exit"));

  harness.clock.advance(1);
  assert.equal(harness.children.length, 2);
  assert.equal(harness.host.status(harness.id).state, "starting");
  assert.equal(harness.host.status(harness.id).restarts, 1);
  await harness.host.stop(harness.id);
});

test("disables permanently on a second crash inside the window", async () => {
  const harness = setup({ restartWindowMs: 10_000 });
  const first = await ready(harness);

  first.exit(1, null);
  harness.clock.advance(1);

  const second = harness.children[1];
  assert.ok(second !== undefined);
  second.receive({ id: "ready-2", type: "ready" });
  second.receive(registration(harness.id));
  await tick();

  second.exit(9, null);

  const status = harness.host.status(harness.id);
  assert.equal(status.state, "disabled");
  assert.equal(status.code, "crash-loop");
  assert.match(status.reason ?? "", /code 9/);
  assert.deepEqual(harness.store.deactivated, [harness.id]);
  assert.equal(harness.store.get(harness.id)?.enabled, false);
  assert.ok(harness.audits.some((entry) => entry.type === "plugin.disabled"));
  assert.equal(harness.children.length, 2);
});

test("refuses a message over 256 KiB before parsing it", async () => {
  const harness = setup();
  const child = await ready(harness);

  child.emitRaw("stdout", "x".repeat(MAX_MESSAGE_BYTES + 1));

  const status = harness.host.status(harness.id);
  assert.equal(status.state, "disabled");
  assert.equal(status.code, "protocol");
  assert.match(status.reason ?? "", /exceeds .* bytes/);
  assert.ok(child.kills.includes("SIGKILL"));
  assert.deepEqual(harness.store.deactivated, [harness.id]);
});

test("delivers only the event types the manifest subscribed to", async () => {
  const harness = setup();
  const child = await ready(harness);

  assert.equal(harness.host.sendEvent(harness.id, "release.found", { id: "r1" }), false);
  assert.equal(harness.host.sendEvent(harness.id, "decision.recorded", { id: "d1" }), true);

  const events = child.messages().filter((message) => message.type === "event");
  assert.equal(events.length, 1);
  assert.equal(events[0]?.event, "decision.recorded");
  assert.deepEqual(events[0]?.payload, { id: "d1" });

  assert.equal(harness.host.sendEvent("org.example.other", "decision.recorded"), false);
  await harness.host.stop(harness.id);
});

test("stop closes stdin, kills, and is idempotent", async () => {
  const harness = setup({ stopGraceMs: 50, exitOnEnd: false });
  const child = await ready(harness);

  const stopping = harness.host.stop(harness.id);
  harness.clock.advance(50);
  const status = await stopping;

  assert.equal(status.state, "stopped");
  assert.equal(child.ended, true);
  assert.ok(child.kills.includes("SIGKILL"));

  const again = await harness.host.stop(harness.id);
  assert.equal(again.state, "stopped");
  assert.equal(child.kills.filter((signal) => signal === "SIGKILL").length, 1);
});

test("refuses to start an unknown, inactive or edited plugin", async () => {
  const unknown = setup();
  await assert.rejects(
    unknown.host.start("org.example.absent"),
    (error: unknown) => error instanceof PluginHostError && error.code === "not-installed",
  );

  const inactive = setup({ enabled: false });
  await assert.rejects(
    inactive.host.start(inactive.id),
    (error: unknown) => error instanceof PluginHostError && error.code === "not-active",
  );
  assert.equal(inactive.children.length, 0);

  const edited = setup({ hash: "0".repeat(64) });
  await assert.rejects(
    edited.host.start(edited.id),
    (error: unknown) => error instanceof PluginHostError && error.code === "modified",
  );
  assert.equal(edited.children.length, 0);
});

test("refuses an adapter kind the host cannot launch", async () => {
  const harness = setup({
    manifest: { kinds: ["client"], protocol: "torrent", components: [], mediaTypes: [] },
  });

  await assert.rejects(
    harness.host.start(harness.id),
    (error: unknown) => error instanceof PluginHostError && error.code === "unsupported-kind",
  );
  assert.match(harness.host.status(harness.id).reason ?? "", /rater, scorer and validator/);
  assert.equal(harness.children.length, 0);
});

test("refuses a registration that leaves a declared component unregistered", async () => {
  const harness = setup({
    manifest: { components: ["host_component", "second_component"] },
  });
  const starting = harness.host.start(harness.id);
  const child = harness.children[0];
  assert.ok(child !== undefined);

  child.receive({ id: "ready-1", type: "ready" });
  child.receive(registration(harness.id));

  await assert.rejects(
    starting,
    (error: unknown) => error instanceof PluginHostError && error.code === "protocol",
  );
  const status = harness.host.status(harness.id);
  assert.equal(status.state, "refused");
  assert.match(status.reason ?? "", /second_component/);
});

test("wire: unknown types and missing fields are refused with a path", () => {
  assert.throws(
    () => parseMessage({ id: "m1", type: "shout" }),
    (error: unknown) => error instanceof PluginWireError && error.path === "message.type",
  );

  assert.throws(
    () => parseMessage({ id: "m1", type: "response", replyTo: "m0", ok: true }),
    (error: unknown) => error instanceof PluginWireError && error.path === "message.result",
  );

  assert.throws(
    () => parseMessage({ id: "m1", type: "register", contributions: [] }),
    (error: unknown) => error instanceof PluginWireError && /at least one contribution/.test(error.message),
  );

  assert.throws(
    () =>
      parseMessage({
        id: "m1",
        type: "register",
        contributions: [
          { kind: "rater", id: "org.example.x", version: 1, mediaType: "movie", ladder: ["a", "a"] },
        ],
      }),
    (error: unknown) => error instanceof PluginWireError && /must not repeat/.test(error.message),
  );
});

test("wire: the byte cap is applied before JSON.parse", () => {
  const padded = `{"id":"m1","type":"ready","pad":"${"a".repeat(MAX_MESSAGE_BYTES)}"}`;
  assert.ok(Buffer.byteLength(padded) > MAX_MESSAGE_BYTES);

  assert.throws(
    () => parseMessageLine(padded),
    (error: unknown) => error instanceof PluginWireError && error.path === "message",
  );
});

test("wire: the reader splits frames and keeps a partial line", () => {
  const reader = new PluginWireReader();
  const first = reader.push(
    '{"id":"m1","type":"ready"}\n{"id":"m2","type":"lo',
  );
  assert.equal(first.length, 1);
  assert.equal(first[0]?.type, "ready");
  assert.ok(reader.pendingBytes > 0);

  const second = reader.push('g","level":"info","message":"hello"}\n');
  assert.equal(second.length, 1);
  assert.equal(second[0]?.type, "log");
  assert.equal(reader.pendingBytes, 0);
});

const REAL_SCRIPT = `import { createInterface } from "node:readline";

const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });

lines.on("line", (line) => {
  if (line.trim() === "") return;
  const message = JSON.parse(line);

  if (message.type === "hello") {
    send({ id: "ready-1", type: "ready" });
    send({
      id: "register-1",
      type: "register",
      contributions: [
        {
          kind: "scorer",
          id: message.manifestId,
          version: 1,
          mediaType: "movie",
          component: "host_component",
        },
      ],
    });
  }

  if (message.type === "request") {
    send({ id: "response-1", type: "response", replyTo: message.id, ok: true, result: 0.9 });
  }
});

lines.on("close", () => {
  process.exit(0);
});
`;

function processesMatching(marker: string): string[] {
  try {
    const output = execFileSync("ps", ["-eo", "pid=,args="], { encoding: "utf8" });
    return output
      .split("\n")
      .filter((line) => line.includes(marker) && !line.includes("ps -eo"));
  } catch {
    return [];
  }
}

test("real process: starts, answers a request, and leaves no child behind", { timeout: 20_000 }, async () => {
  const pluginRoot = tempDir(".tmp-host-real-");
  const marker = path.basename(pluginRoot);
  const id = "org.example.real";
  const folder = path.join(pluginRoot, id);
  fs.mkdirSync(folder, { recursive: true });

  const source = manifestSource(id);
  fs.writeFileSync(path.join(folder, "plugin.json"), source, "utf8");
  fs.writeFileSync(path.join(folder, "main.mjs"), REAL_SCRIPT, "utf8");

  const store = new FakeStore(pluginRoot);
  store.entries.set(id, {
    id,
    folder: id,
    enabled: true,
    installedAt: "2026-12-04T00:00:00.000Z",
    installedBy: "test:install",
    activatedAt: "2026-12-04T00:00:00.000Z",
    activatedBy: "test:activate",
    manifestHash: sha256Hex(source),
    modified: false,
  });

  const host = new PluginHost({
    state: store,
    audit: () => {},
    log: () => {},
    requestTimeoutMs: 5_000,
    readyTimeoutMs: 5_000,
  });

  try {
    const status = await host.start(id);
    assert.equal(status.state, "ready");

    const value = await host.score(
      { pluginId: id, mediaType: "movie", component: "host_component" },
      { release: "real" },
    );
    assert.equal(value, 0.9);

    const stopped = await host.stop(id);
    assert.equal(stopped.state, "stopped");
  } finally {
    await host.stop(id);
  }

  const survivors = processesMatching(marker);
  assert.deepEqual(survivors, [], `a plugin process survived stop(): ${survivors.join("; ")}`);
});
