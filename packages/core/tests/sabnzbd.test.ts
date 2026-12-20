import { test } from "node:test";
import assert from "node:assert/strict";

import { ClientError, checkClient } from "../src/clients/index.js";
import {
  SabnzbdClient,
  SLOTS_MAX_PAGES,
  SLOTS_PAGE_SIZE,
  mapSabnzbdState,
  type SabPhase,
} from "../src/clients/sabnzbd.js";
import {
  createHttpClient,
  HttpError,
  type HttpClient,
  type HttpRequest,
  type HttpResponse,
} from "../src/http/index.js";
import type { Logger } from "../src/logs/logger.js";

const KEY = "sab_test_0000";
const BASE = "http://127.0.0.1:8080";

type Slot = Record<string, unknown>;

function jsonResponse(body: unknown, status = 200): HttpResponse {
  const text = JSON.stringify(body);
  const bytes = new TextEncoder().encode(text);
  return {
    status,
    headers: new Headers({ "content-type": "application/json" }),
    bytes,
    text: () => text,
    json: () => body,
  };
}

function textResponse(status: number, text: string): HttpResponse {
  const bytes = new TextEncoder().encode(text);
  return {
    status,
    headers: new Headers({ "content-type": "text/plain" }),
    bytes,
    text: () => text,
    json: () => JSON.parse(text) as unknown,
  };
}

interface AddCall {
  readonly mode: string;
  readonly params: URLSearchParams;
  readonly body: Uint8Array | null;
  readonly contentType: string | null;
}

function multipartFields(body: Uint8Array, contentType: string | null): Map<string, string> {
  const fields = new Map<string, string>();
  const boundary = /boundary=([^;]+)/.exec(contentType ?? "")?.[1];
  if (boundary === undefined) return fields;
  const parts = Buffer.from(body).toString("latin1").split(`--${boundary}`);
  for (const part of parts) {
    const separator = part.indexOf("\r\n\r\n");
    if (separator < 0) continue;
    const head = part.slice(0, separator);
    if (head.includes("filename=")) continue;
    const name = /name="([^"]+)"/.exec(head)?.[1];
    if (name === undefined) continue;
    fields.set(name, part.slice(separator + 4).replace(/\r\n$/, ""));
  }
  return fields;
}

/**
 * A SABnzbd-shaped fake that speaks the shared transport's interface, not a
 * socket: a test proves the adapter's behaviour and its key handling without a
 * server, and the fake rejects the key the way the shared client would (with a
 * transport error) or the way an old SABnzbd does (with a plain-text body).
 */
class FakeSab implements HttpClient {
  readonly apiKey = KEY;
  readonly calls: { mode: string; params: URLSearchParams }[] = [];
  readonly queue = new Map<string, Slot>();
  readonly history = new Map<string, Slot>();
  readonly filesById = new Map<string, readonly Slot[]>();

  /** The next add rejects with this instead of answering. */
  failAddWith: Error | null = null;
  /** The next add answers 200 with this refusal. */
  refuseAddWith: string | null = null;
  /** Reads answer 403 plain text, as an unauthenticated SABnzbd does. */
  plainTextAuth = false;
  /** The shared transport rejects every read as auth, as an HTTP 403 would. */
  transportAuth = false;
  /** Reads reject as an unreachable host. */
  unreachable = false;
  /** Replays page one for every page, as a client that ignores `start` does. */
  ignoreStart = false;

  lastAdd: AddCall | null = null;
  addCalls = 0;

  private sequence = 0;

  nextId(): string {
    this.sequence += 1;
    return `SABnzbd_nzo_${this.sequence.toString(36).padStart(6, "0")}`;
  }

  enqueue(slot: Slot): string {
    const rawId = slot["nzo_id"];
    const id = typeof rawId === "string" ? rawId : this.nextId();
    this.queue.set(id, { ...slot, nzo_id: id });
    return id;
  }

  finish(slot: Slot): string {
    const rawId = slot["nzo_id"];
    const id = typeof rawId === "string" ? rawId : this.nextId();
    this.history.set(id, { ...slot, nzo_id: id });
    return id;
  }

  async request(spec: HttpRequest): Promise<HttpResponse> {
    const url = new URL(spec.url, BASE);
    assert.equal(url.pathname, "/api");

    // `plainTextAuth` models an unauthenticated SABnzbd, which answers a plain
    // text error instead of the JSON envelope.
    if (this.transportAuth) throw new HttpError("auth", "GET /api answered 403", { status: 403 });
    if (this.plainTextAuth) return textResponse(403, "error: API Key Incorrect");
    if (url.searchParams.get("apikey") !== this.apiKey) {
      throw new HttpError("auth", "GET /api answered 403", { status: 403 });
    }
    if (this.unreachable) {
      throw new HttpError("unreachable", "GET /api failed", { status: null });
    }

    const mode = url.searchParams.get("mode") ?? "";
    this.calls.push({ mode, params: url.searchParams });

    switch (mode) {
      case "version":
        return jsonResponse({ version: "4.3.2" });
      case "queue":
        return this.queueMode(url.searchParams);
      case "history":
        return this.historyMode(url.searchParams);
      case "addurl":
        return this.add(url.searchParams, null, null);
      case "addfile":
        return this.add(
          url.searchParams,
          typeof spec.body === "string" ? Buffer.from(spec.body) : spec.body ?? null,
          spec.headers?.["content-type"] ?? null,
        );
      case "get_files": {
        const files = this.filesById.get(url.searchParams.get("value") ?? "");
        if (files === undefined) return jsonResponse({ status: false, error: "No such job" });
        return jsonResponse({ files });
      }
      default:
        return jsonResponse({ status: false, error: `unsupported mode ${mode}` });
    }
  }

  async getJson(url: string, init?: Omit<HttpRequest, "url">): Promise<unknown> {
    return (await this.request({ ...init, url })).json();
  }

  async getText(url: string, init?: Omit<HttpRequest, "url">): Promise<string> {
    return (await this.request({ ...init, url })).text();
  }

  private queueMode(params: URLSearchParams): HttpResponse {
    if (params.get("name") === "delete") {
      const value = params.get("value") ?? "";
      this.queue.delete(value);
      return jsonResponse({ status: true, nzo_ids: value.length > 0 ? [value] : [] });
    }
    const matched = [...this.queue.values()].filter((slot) => matches(slot, params, "filename"));
    return jsonResponse({
      queue: { status: "Downloading", noofslots: matched.length, slots: this.page(matched, params) },
    });
  }

  private historyMode(params: URLSearchParams): HttpResponse {
    if (params.get("name") === "delete") {
      const value = params.get("value") ?? "";
      this.history.delete(value);
      return jsonResponse({ status: true, nzo_ids: value.length > 0 ? [value] : [] });
    }
    const matched = [...this.history.values()].filter((slot) => matches(slot, params, "name"));
    return jsonResponse({
      history: { noofslots: matched.length, slots: this.page(matched, params) },
    });
  }

  /** SABnzbd's own `start`/`limit` window; `noofslots` stays the matched total. */
  private page(slots: readonly Slot[], params: URLSearchParams): Slot[] {
    const rawStart = Number(params.get("start") ?? "0");
    const start = this.ignoreStart ? 0 : Number.isFinite(rawStart) && rawStart > 0 ? rawStart : 0;
    const rawLimit = Number(params.get("limit") ?? "0");
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : slots.length;
    return slots.slice(start, start + limit);
  }

  private add(
    params: URLSearchParams,
    body: Uint8Array | null,
    contentType: string | null,
  ): HttpResponse {
    this.addCalls += 1;
    if (this.failAddWith !== null) throw this.failAddWith;
    if (this.refuseAddWith !== null) {
      return jsonResponse({ status: false, error: this.refuseAddWith });
    }

    this.lastAdd = { mode: params.get("mode") ?? "", params, body, contentType };
    const fields = body === null ? new Map<string, string>() : multipartFields(body, contentType);
    const name = params.get("nzbname") ?? fields.get("nzbname") ?? "Added.Job";

    const id = this.nextId();
    this.queue.set(id, {
      nzo_id: id,
      filename: name,
      status: "Queued",
      percentage: "0",
      mb: "1000.00",
      mbleft: "1000.00",
      cat: params.get("cat") ?? fields.get("cat") ?? "*",
      priority: params.get("priority") ?? fields.get("priority") ?? "-100",
    });
    return jsonResponse({ status: true, nzo_ids: [id] });
  }
}

function matches(slot: Slot, params: URLSearchParams, nameKey: string): boolean {
  const ids = params.get("nzo_ids");
  if (ids !== null && ids.length > 0) {
    const wanted = ids.split(",").map((id) => id.trim());
    const slotId = slot["nzo_id"];
    if (typeof slotId !== "string" || !wanted.includes(slotId)) return false;
  }
  const search = params.get("search");
  if (search !== null && search.length > 0) {
    const rawName = slot[nameKey];
    const name = (typeof rawName === "string" ? rawName : "").toLowerCase();
    if (!name.includes(search.toLowerCase())) return false;
  }
  return true;
}

interface Collected {
  readonly logger: Logger;
  readonly lines: string[];
}

function collect(): Collected {
  const lines: string[] = [];
  const write = (message: string, context?: Record<string, unknown>): void => {
    lines.push(context === undefined ? message : `${message} ${JSON.stringify(context)}`);
  };
  const logger: Logger = {
    module: "test.sabnzbd",
    trace: write,
    debug: write,
    info: write,
    warn: write,
    error: write,
    fatal: write,
    child: () => logger,
    logError: (error, message, context) => {
      write(`${message} ${String(error)}`, context);
    },
  };
  return { logger, lines };
}

function clientFor(fake: FakeSab, logger: Logger = collect().logger): SabnzbdClient {
  return new SabnzbdClient({ baseUrl: BASE, apiKey: KEY, http: fake, logger });
}

test("passes the conformance kit with zero violations", async () => {
  const fake = new FakeSab();
  const client = clientFor(fake);

  const violations = await checkClient(client, {
    link: "https://indexer.test/get/abc123.nzb",
    missingId: "SABnzbd_nzo_missing",
  });

  assert.deepEqual(violations, []);
});

test("add sends the NZB URL, the job name and the category, and reports the client's id", async () => {
  const fake = new FakeSab();
  const client = clientFor(fake);

  const result = await client.add({
    link: "https://indexer.test/get/abc123.nzb",
    name: "Fixture.Show.S01E01.1080p",
    category: "tv",
  });

  assert.equal(result.duplicate, false);
  assert.match(result.id, /^SABnzbd_nzo_/);
  assert.equal(fake.lastAdd?.mode, "addurl");
  assert.equal(fake.lastAdd?.params.get("name"), "https://indexer.test/get/abc123.nzb");
  assert.equal(fake.lastAdd?.params.get("nzbname"), "Fixture.Show.S01E01.1080p");
  assert.equal(fake.lastAdd?.params.get("cat"), "tv");
});

test("a paused add uses SABnzbd's Paused priority instead of its category default", async () => {
  const fake = new FakeSab();
  const client = clientFor(fake);

  await client.add({ link: "https://indexer.test/get/abc123.nzb", paused: true });

  assert.equal(fake.lastAdd?.params.get("priority"), "-2");
});

test("a second add of the same link adopts the first job and sends nothing", async () => {
  const fake = new FakeSab();
  const client = clientFor(fake);
  const link = "https://indexer.test/get/abc123.nzb";

  const first = await client.add({ link });
  const second = await client.add({ link });

  assert.equal(second.id, first.id);
  assert.equal(second.duplicate, true);
  assert.equal(fake.addCalls, 1);
});

test("the client's own duplicate refusal is adopted, not failed over", async () => {
  const fake = new FakeSab();
  const first = await clientFor(fake).add({
    link: "https://indexer.test/get/abc123.nzb",
    name: "Fixture.Show.S01E01",
  });

  // A fresh adapter has no memory of the first add, as after a restart; the
  // client still holds the job and its own detection answers "Duplicate NZB".
  const restarted = clientFor(fake);
  fake.refuseAddWith = "Duplicate NZB";
  const adopted = await restarted.add({
    link: "https://indexer.test/get/elsewhere.nzb",
    name: "Fixture.Show.S01E01",
  });

  assert.equal(adopted.id, first.id);
  assert.equal(adopted.duplicate, true);
});

test("a duplicate refusal with no name to look up is an unknown outcome, not a refusal", async () => {
  const fake = new FakeSab();
  const client = clientFor(fake);
  fake.refuseAddWith = "Duplicate NZB";

  await assert.rejects(
    client.add({ link: "https://indexer.test/get/abc123.nzb" }),
    (error: unknown) => {
      assert.ok(ClientError.is(error));
      assert.equal(error.kind, "unavailable");
      assert.equal(error.mayHaveLanded, true);
      return true;
    },
  );
});

test("an add result with no reason is an unknown outcome, never a failover", async () => {
  const fake = new FakeSab();
  const client = clientFor(fake);
  // SABnzbd's ERROR result is "duplicate or could not process" with no text.
  fake.refuseAddWith = "";

  await assert.rejects(
    client.add({ link: "https://indexer.test/get/abc123.nzb" }),
    (error: unknown) => {
      assert.ok(ClientError.is(error));
      assert.equal(error.kind, "unavailable");
      assert.equal(error.mayHaveLanded, true);
      return true;
    },
  );
});

test("an unexplained add result still adopts a job with the name we sent", async () => {
  const fake = new FakeSab();
  const first = await clientFor(fake).add({
    link: "https://indexer.test/get/abc123.nzb",
    name: "Fixture.Show.S01E01",
  });
  const restarted = clientFor(fake);
  fake.refuseAddWith = "";

  const adopted = await restarted.add({
    link: "https://indexer.test/get/elsewhere.nzb",
    name: "Fixture.Show.S01E01",
  });

  assert.equal(adopted.id, first.id);
  assert.equal(adopted.duplicate, true);
});

test("an add that times out reports mayHaveLanded so the manager reconciles instead of resending", async () => {
  const fake = new FakeSab();
  const client = clientFor(fake);
  fake.failAddWith = new HttpError("unreachable", "POST /api timed out after 30000 ms", {
    // A cause that quotes the key proves the adapter does not forward it.
    cause: new Error(`POST ${BASE}/api?apikey=${KEY} timed out`),
    mayHaveLanded: true,
  });

  await assert.rejects(
    client.add({ link: "https://indexer.test/get/abc123.nzb" }),
    (error: unknown) => {
      assert.ok(ClientError.is(error));
      assert.equal(error.kind, "unavailable");
      assert.equal(error.mayHaveLanded, true);
      assert.equal(error.message.includes(KEY), false);
      assert.equal(error.cause, undefined);
      return true;
    },
  );
});

test("a refusal is a definite failure: rejected, and nothing may have landed", async () => {
  const fake = new FakeSab();
  const client = clientFor(fake);
  fake.refuseAddWith = "Cannot add this NZB";

  await assert.rejects(
    client.add({ link: "https://indexer.test/get/abc123.nzb" }),
    (error: unknown) => {
      assert.ok(ClientError.is(error));
      assert.equal(error.kind, "rejected");
      assert.equal(error.mayHaveLanded, false);
      assert.match(error.message, /Cannot add this NZB/);
      return true;
    },
  );

  fake.refuseAddWith = "Category TV is not defined";
  await assert.rejects(
    client.add({ link: "https://indexer.test/get/abc123.nzb", category: "TV" }),
    (error: unknown) => {
      assert.ok(ClientError.is(error));
      assert.equal(error.kind, "no-category");
      assert.equal(error.mayHaveLanded, false);
      return true;
    },
  );
});

const MAPPED: readonly (readonly [SabPhase, string, string])[] = [
  ["queue", "Queued", "queued"],
  ["queue", "Grabbing", "queued"],
  ["queue", "Propagating", "queued"],
  ["queue", "Downloading", "downloading"],
  ["queue", "Fetching", "downloading"],
  ["queue", "Paused", "paused"],
  ["history", "Completed", "finished"],
  ["history", "Failed", "failed"],
  ["history", "Queued", "downloading"],
  ["history", "QuickCheck", "downloading"],
  ["history", "Verifying", "downloading"],
  ["history", "Repairing", "downloading"],
  ["history", "Fetching", "downloading"],
  ["history", "Extracting", "downloading"],
  ["history", "Moving", "downloading"],
  ["history", "Running", "downloading"],
];

test("every documented SABnzbd state maps to the canonical word this adapter chose", () => {
  for (const [phase, word, expected] of MAPPED) {
    assert.equal(mapSabnzbdState(word, phase), expected, `${phase}: ${word}`);
  }
});

test("list translates a queue slot and a history slot into valid items", async () => {
  const fake = new FakeSab();
  fake.enqueue({
    nzo_id: "SABnzbd_nzo_q1",
    filename: "Fixture.Show.S01E01",
    status: "Downloading",
    percentage: "42",
    mb: "1000.00",
    mbleft: "580.00",
    cat: "tv",
  });
  fake.finish({
    nzo_id: "SABnzbd_nzo_h1",
    name: "Fixture.Show.S01E02",
    nzb_name: "Fixture.Show.S01E02.nzb",
    status: "Completed",
    bytes: 2_000,
    downloaded: 2_000,
    storage: "/downloads/Fixture.Show.S01E02",
    path: "/incomplete/Fixture.Show.S01E02",
    category: "tv",
  });
  const client = clientFor(fake);

  const items = await client.list();
  const byId = new Map(items.map((item) => [item.id, item]));

  const queued = byId.get("SABnzbd_nzo_q1");
  assert.equal(queued?.state, "downloading");
  assert.equal(queued?.detail, "Downloading");
  assert.equal(queued?.progress, 0.42);
  assert.equal(queued?.sizeBytes, 1000 * 1024 * 1024);
  assert.equal(queued?.bytesLeft, 580 * 1024 * 1024);
  assert.equal(queued?.category, "tv", "the queue's cat is the category");

  const finished = byId.get("SABnzbd_nzo_h1");
  assert.equal(finished?.state, "finished");
  assert.equal(finished?.progress, 1);
  assert.equal(finished?.bytesLeft, 0);
  assert.equal(finished?.sizeBytes, 2_000);
  assert.equal(finished?.savePath, "/incomplete/Fixture.Show.S01E02");
  assert.equal(finished?.contentPath, "/downloads/Fixture.Show.S01E02");
  assert.equal(finished?.category, "tv", "the history's category is the same fact");
});

test("SABnzbd's Default category is reported as absent, not as a folder", async () => {
  const fake = new FakeSab();
  fake.enqueue({ nzo_id: "SABnzbd_nzo_qd", filename: "Job.D", status: "Queued", cat: "*" });
  const [item] = await clientFor(fake).list();
  assert.equal(item?.category, null);
});

test("usenet has no seeding, so seeds, peers and ratio are null rather than zero", async () => {
  const fake = new FakeSab();
  fake.enqueue({ nzo_id: "SABnzbd_nzo_q1", filename: "Job.A", status: "Queued" });
  fake.finish({ nzo_id: "SABnzbd_nzo_h1", name: "Job.B", status: "Completed", bytes: 10 });
  const client = clientFor(fake);

  for (const item of await client.list()) {
    assert.equal(item.seeds, null);
    assert.equal(item.peers, null);
    assert.equal(item.ratio, null);
  }
});

test("a failed history job keeps the client's diagnosis and its byte counts", async () => {
  const fake = new FakeSab();
  fake.finish({
    nzo_id: "SABnzbd_nzo_hf",
    name: "Fixture.Show.S01E03",
    status: "Failed",
    fail_message: "Unpack failed",
    bytes: 1_000,
    downloaded: 250,
    storage: "/downloads/Fixture.Show.S01E03",
    path: "/incomplete/Fixture.Show.S01E03",
  });
  const client = clientFor(fake);

  const item = await client.get("SABnzbd_nzo_hf");

  assert.equal(item?.state, "failed");
  assert.equal(item?.detail, "Failed: Unpack failed");
  assert.equal(item?.progress, 0.25);
  assert.equal(item?.bytesLeft, 750);
});

test("an unrecognised state is unknown, never completed", async () => {
  const fake = new FakeSab();
  fake.finish({
    nzo_id: "SABnzbd_nzo_hx",
    name: "Future.Job",
    status: "Hyperspacing",
    bytes: 100,
    downloaded: 50,
  });
  const client = clientFor(fake);

  assert.equal(mapSabnzbdState("Hyperspacing", "history"), "unknown");
  assert.equal(mapSabnzbdState("Hyperspacing", "queue"), "unknown");

  const item = await client.get("SABnzbd_nzo_hx");
  assert.equal(item?.detail, "Hyperspacing");
  assert.notEqual(item?.state, "finished");
  // The port has five states; unknown lands on the one that asks for a decision.
  assert.equal(item?.state, "failed");
});

test("a missing job is an absence, not an error, and removing it resolves", async () => {
  const fake = new FakeSab();
  const client = clientFor(fake);

  assert.equal(await client.get("SABnzbd_nzo_absent"), null);
  await assert.doesNotReject(client.remove("SABnzbd_nzo_absent"));
  assert.equal(await client.get("SABnzbd_nzo_absent"), null);
});

test("remove clears both tables, passes del_files only when asked, and is idempotent", async () => {
  const fake = new FakeSab();
  const client = clientFor(fake);
  const added = await client.add({ link: "https://indexer.test/get/abc123.nzb" });
  fake.calls.length = 0;

  await client.remove(added.id, { deleteFiles: true });

  assert.deepEqual(
    fake.calls.map((call) => call.mode),
    ["queue", "history"],
  );
  const [queueCall, historyCall] = fake.calls;
  assert.equal(queueCall?.params.get("name"), "delete");
  assert.equal(queueCall?.params.get("value"), added.id);
  assert.equal(queueCall?.params.get("del_files"), "1");
  assert.equal(historyCall?.params.get("archive"), "0");
  assert.equal(historyCall?.params.get("del_files"), "1");

  assert.equal(await client.get(added.id), null);
  await assert.doesNotReject(client.remove(added.id));
});

test("remove never forwards a value that could name more than one job", async () => {
  const fake = new FakeSab();
  const client = clientFor(fake);
  fake.calls.length = 0;

  for (const value of ["all", "failed", "completed", "id-1,id-2", ""]) {
    await client.remove(value);
  }

  assert.deepEqual(fake.calls, []);
});

test("a rejected key is a typed auth failure, never a retryable outage", async () => {
  const plain = new FakeSab();
  plain.plainTextAuth = true;
  await assert.rejects(clientFor(plain).test(), (error: unknown) => {
    assert.ok(ClientError.is(error));
    assert.equal(error.kind, "auth");
    assert.equal(error.message.includes(KEY), false);
    return true;
  });

  // The same rejection arrives as an HTTP 403 through the shared transport.
  const transport = new FakeSab();
  transport.transportAuth = true;
  await assert.rejects(clientFor(transport).test(), (error: unknown) => {
    assert.ok(ClientError.is(error));
    assert.equal(error.kind, "auth");
    return true;
  });

  const body = new FakeSab();
  body.refuseAddWith = "API Key Incorrect";
  await assert.rejects(
    clientFor(body).add({ link: "https://indexer.test/get/abc123.nzb" }),
    (error: unknown) => {
      assert.ok(ClientError.is(error));
      assert.equal(error.kind, "auth");
      return true;
    },
  );
});

test("an unreachable host is unavailable, and a read cannot have landed", async () => {
  const fake = new FakeSab();
  const client = clientFor(fake);
  fake.unreachable = true;

  await assert.rejects(client.list(), (error: unknown) => {
    assert.ok(ClientError.is(error));
    assert.equal(error.kind, "unavailable");
    assert.equal(error.mayHaveLanded, false);
    return true;
  });
});

test("addNzb uploads the bytes as a multipart part and never a file path", async () => {
  const fake = new FakeSab();
  const client = clientFor(fake);
  const nzb = Buffer.from(
    '<?xml version="1.0" encoding="UTF-8"?>\n<nzb xmlns="http://www.newzbin.com/DTD/2003/nzb"><file/></nzb>',
    "utf8",
  );

  const result = await client.addNzb(
    { bytes: new Uint8Array(nzb), name: "Fixture.Show.S01E01" },
    { category: "tv" },
  );

  assert.equal(result.duplicate, false);
  assert.match(result.id, /^SABnzbd_nzo_/);
  assert.equal(fake.lastAdd?.mode, "addfile");
  assert.match(fake.lastAdd?.contentType ?? "", /^multipart\/form-data; boundary=/);
  const body = Buffer.from(fake.lastAdd?.body ?? new Uint8Array());
  assert.ok(body.includes(nzb), "the NZB bytes are part of the request body");
  const text = body.toString("latin1");
  assert.ok(text.includes('filename="Fixture.Show.S01E01.nzb"'));
  assert.ok(text.includes('name="nzbname"'));
  assert.ok(text.includes('name="cat"'));

  const again = await client.addNzb({ bytes: new Uint8Array(nzb), name: "Fixture.Show.S01E01" });
  assert.equal(again.id, result.id);
  assert.equal(again.duplicate, true);
  assert.equal(fake.addCalls, 1);
});

test("the addfile boundary strips path separators and quotes from a release name", async () => {
  const fake = new FakeSab();
  const client = clientFor(fake);

  await client.addNzb({
    bytes: new Uint8Array(Buffer.from("<nzb/>", "utf8")),
    name: '../../etc/"passwd',
  });

  const text = Buffer.from(fake.lastAdd?.body ?? new Uint8Array()).toString("latin1");
  const filename = /filename="([^"]*)"/.exec(text)?.[1];
  assert.equal(filename, "etc_passwd.nzb");
  assert.equal(filename?.includes(".."), false);
  assert.equal(filename?.includes("/"), false);
  assert.equal(filename?.includes('"'), false);
});

test("add refuses a payload it cannot honour instead of pretending", async () => {
  const fake = new FakeSab();
  const client = clientFor(fake);

  await assert.rejects(client.add({ link: "magnet:?xt=urn:btih:0" }), (error: unknown) => {
    assert.ok(ClientError.is(error));
    assert.equal(error.kind, "unsupported");
    return true;
  });

  await assert.rejects(
    client.add({ link: "https://indexer.test/get/a.nzb", savePath: "/elsewhere" }),
    (error: unknown) => {
      assert.ok(ClientError.is(error));
      assert.equal(error.kind, "unsupported");
      return true;
    },
  );

  await assert.rejects(client.addNzb({ bytes: new Uint8Array(0) }), (error: unknown) => {
    assert.ok(ClientError.is(error));
    assert.equal(error.kind, "rejected");
    return true;
  });
});

test("files maps the article states SABnzbd reports for a queued job", async () => {
  const fake = new FakeSab();
  fake.filesById.set("SABnzbd_nzo_q1", [
    { filename: "a.rar", status: "finished", mb: "10.00", mbleft: "0.00" },
    { filename: "b.rar", status: "active", mb: "10.00", mbleft: "2.50" },
    { filename: "c.par2", status: "queued", mb: "1.00", mbleft: "1.00" },
  ]);
  const client = clientFor(fake);

  const files = await client.files("SABnzbd_nzo_q1");

  assert.deepEqual(
    files.map((file) => file.progress),
    [1, 0.75, 0],
  );
  assert.equal(files[0]?.sizeBytes, 10 * 1024 * 1024);
  assert.deepEqual(await client.files("SABnzbd_nzo_absent"), []);
});

test("the API key never appears in a message or a log line, even when the client echoes it", async () => {
  const fake = new FakeSab();
  const collected = collect();
  const client = clientFor(fake, collected.logger);
  const link = "https://indexer.test/get/abc123.nzb";
  const messages: string[] = [];

  const failure = async (run: () => Promise<unknown>): Promise<void> => {
    try {
      await run();
    } catch (error) {
      if (error instanceof Error) {
        messages.push(error.message);
        if (error.cause instanceof Error) messages.push(error.cause.message);
        else messages.push(String(error.cause));
      }
    }
  };

  await client.add({ link });
  fake.failAddWith = new HttpError("unreachable", "POST /api timed out", { mayHaveLanded: true });
  await failure(() => client.add({ link: "https://indexer.test/get/second.nzb" }));
  fake.failAddWith = null;

  // A proxy that mirrors the request back is the one way client text can carry
  // the key; the adapter must scrub it before repeating it.
  fake.refuseAddWith = `bad request: ${BASE}/api?apikey=${KEY}`;
  await failure(() => client.add({ link: "https://indexer.test/get/third.nzb" }));

  fake.unreachable = true;
  await failure(() => client.list());
  fake.unreachable = false;

  fake.finish({
    nzo_id: "SABnzbd_nzo_hk",
    name: "Leaky.Job",
    status: "Failed",
    fail_message: `server said apikey=${KEY}`,
    bytes: 10,
  });
  const leaky = await client.get("SABnzbd_nzo_hk");
  messages.push(leaky?.detail ?? "");

  // The key really was in the request, so its absence above is the adapter's
  // doing and not a fixture that never used it.
  assert.equal(fake.lastAdd?.params.get("apikey"), KEY);
  assert.ok(messages.length > 0);
  for (const text of [...messages, ...collected.lines]) {
    assert.equal(text.includes(KEY), false, `the key leaked in: ${text}`);
  }
});

test("a path-prefixed baseUrl is kept, and the key travels only in the query", async () => {
  const seen: string[] = [];
  const fetchImpl = async (input: string): Promise<Response> => {
    seen.push(input);
    return new Response(JSON.stringify({ version: "4.3.2" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const base = `${BASE}/sabnzbd`;
  const client = new SabnzbdClient({
    baseUrl: base,
    apiKey: KEY,
    http: createHttpClient({ baseUrl: base, fetch: fetchImpl }),
    logger: collect().logger,
  });

  await client.test();

  assert.equal(seen.length, 2);
  for (const url of seen.map((value) => new URL(value))) {
    assert.equal(url.pathname, "/sabnzbd/api");
    assert.equal(url.searchParams.get("apikey"), KEY);
    assert.equal(url.searchParams.get("output"), "json");
  }
});

test("a large listing is paged, and two full pages plus a short one arrive once in order", async () => {
  const fake = new FakeSab();
  const total = SLOTS_PAGE_SIZE * 2 + 7;
  for (let index = 0; index < total; index += 1) {
    fake.finish({
      nzo_id: `SABnzbd_nzo_h${index}`,
      name: `Job ${index}`,
      status: "Completed",
      bytes: 1,
    });
  }
  const items = await clientFor(fake).list();

  assert.equal(items.length, total);
  assert.deepEqual(
    items.map((item) => item.id),
    Array.from({ length: total }, (_, index) => `SABnzbd_nzo_h${index}`),
    "paging preserves the client's order and yields each slot once",
  );

  const history = fake.calls.filter((call) => call.mode === "history");
  assert.equal(history.length, 3, "two full pages and one short page");
  assert.equal(history[0]?.params.get("start"), "0");
  assert.equal(history[0]?.params.get("limit"), String(SLOTS_PAGE_SIZE));
  assert.equal(history[1]?.params.get("start"), String(SLOTS_PAGE_SIZE));
  assert.equal(history[2]?.params.get("start"), String(SLOTS_PAGE_SIZE * 2));
  assert.equal(
    fake.calls.filter((call) => call.mode === "queue").length,
    1,
    "an empty queue is one short page, not the page cap",
  );
});

test("a client that ignores start repeats page one, so the adapter dedupes and stops at the page cap", async () => {
  const fake = new FakeSab();
  fake.ignoreStart = true;
  const total = SLOTS_MAX_PAGES * SLOTS_PAGE_SIZE + 25;
  for (let index = 0; index < total; index += 1) {
    fake.finish({
      nzo_id: `SABnzbd_nzo_h${index}`,
      name: `Job ${index}`,
      status: "Completed",
      bytes: 1,
    });
  }
  const items = await clientFor(fake).list();

  const history = fake.calls.filter((call) => call.mode === "history");
  assert.equal(history.length, SLOTS_MAX_PAGES, "the page cap ends a client that never advances");
  assert.equal(items.length, SLOTS_PAGE_SIZE, "only page one is real; the replays add nothing");
  assert.equal(new Set(items.map((item) => item.id)).size, items.length);
  assert.deepEqual(
    items.map((item) => item.id),
    Array.from({ length: SLOTS_PAGE_SIZE }, (_, index) => `SABnzbd_nzo_h${index}`),
  );
});

test("add uploads an NZB payload through addfile instead of addurl", async () => {
  const fake = new FakeSab();
  const client = clientFor(fake);
  const bytes = Buffer.from("<?xml version=\"1.0\"?><nzb></nzb>");

  const added = await client.add({
    link: "https://private.example.test/get/1.nzb",
    payload: {
      bytes,
      filename: "Fixture.nzb",
      contentType: "application/x-nzb",
    },
    name: "Fixture.Show",
    category: "tv",
  });

  assert.equal(added.duplicate, false);
  assert.equal(fake.lastAdd?.mode, "addfile");
  assert.ok(fake.lastAdd?.body !== null);
  const fields = multipartFields(fake.lastAdd?.body ?? new Uint8Array(), fake.lastAdd?.contentType ?? null);
  assert.equal(fields.get("nzbname"), "Fixture.Show");
  assert.equal(fields.get("cat"), "tv");
  assert.ok(Buffer.from(fake.lastAdd?.body ?? []).toString("latin1").includes("<nzb></nzb>"));
});
