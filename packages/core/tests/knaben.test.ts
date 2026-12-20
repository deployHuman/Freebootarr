import { test } from "node:test";
import assert from "node:assert/strict";

import { checkIndexer } from "../src/indexers/check.js";
import { KnabenIndexer } from "../src/indexers/knaben.js";

const HIT = {
  bytes: 78_356_166,
  category: "Movies / HD",
  categoryId: [3_001_000, 3_000_000],
  date: "2011-03-07T11:44:03+00:00",
  details: "https://knaben.example/details/1",
  hash: "54DEC3E7B1169FAD5587D5A9E30FAFA92097EAB7",
  id: "knaben-hit-1",
  link: null,
  magnetUrl:
    "magnet:?xt=urn:btih:54DEC3E7B1169FAD5587D5A9E30FAFA92097EAB7&dn=Big+Buck+Bunny",
  peers: 4,
  seeders: 7,
  title: "Big Buck Bunny (2008) BRRip 720p x264",
};

function fakeKnaben(options: { hits?: unknown[]; get?: (url: string) => Response } = {}) {
  const calls: { method: string; url: string; body: string }[] = [];
  const fake: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method ?? "GET";
    calls.push({
      method,
      url,
      body: typeof init?.body === "string" ? init.body : "",
    });
    if (method === "GET") {
      return options.get?.(url) ?? new Response("", { status: 404 });
    }
    return new Response(JSON.stringify({ hits: options.hits ?? [HIT] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  return { fetch: fake, calls };
}

test("a hit filed only under Knaben's adult family is refused, not returned unclassified", async () => {
  // Family 5 has no canonical root. Returning it with no categories made it look
  // like a release the site had not classified, which every domain accepts.
  const adult = { ...HIT, category: "XXX / HD", categoryId: [5_001_000, 5_000_000] };
  const fake = fakeKnaben({ hits: [adult] });
  const indexer = new KnabenIndexer({ id: "knaben", name: "Knaben", fetch: fake.fetch });

  const releases = await indexer.search({ kind: "text", query: "anything", limit: 5 });
  assert.deepEqual(releases, [], "the row is refused rather than offered unclassified");
});

test("a hit with a refusal and a real family keeps the family it can read", async () => {
  const mixed = { ...HIT, category: "Movies / HD", categoryId: [5_001_000, 3_000_000] };
  const fake = fakeKnaben({ hits: [mixed] });
  const indexer = new KnabenIndexer({ id: "knaben", name: "Knaben", fetch: fake.fetch });

  const releases = await indexer.search({ kind: "text", query: "anything", limit: 5 });
  assert.deepEqual(releases[0]?.categories, [100], "a readable family still classifies the hit");
});

test("Knaben maps a hit into the common release shape", async () => {
  const fake = fakeKnaben();
  const indexer = new KnabenIndexer({ id: "knaben", name: "Knaben", fetch: fake.fetch });

  const releases = await indexer.search({ kind: "text", query: "Big Buck Bunny", limit: 5 });

  assert.equal(releases.length, 1);
  const [release] = releases;
  assert.equal(release?.title, "Big Buck Bunny (2008) BRRip 720p x264");
  assert.equal(release?.sizeBytes, 78_356_166);
  assert.equal(release?.seeders, 7);
  assert.equal(release?.peers, 4);
  assert.equal(release?.infoHash, "54dec3e7b1169fad5587d5a9e30fafa92097eab7");
  assert.equal(release?.magnetUri, HIT.magnetUrl);
  assert.deepEqual(release?.categories, [100], "Knaben's movie family maps to our movie root");
  assert.ok(release?.indexerCategories.includes("3001000"));
  assert.equal(release?.guid, "knaben-hit-1");

  const post = fake.calls.find((call) => call.method === "POST");
  assert.ok(post);
  const body = JSON.parse(post.body) as Record<string, unknown>;
  assert.equal(body["query"], "Big Buck Bunny");
  assert.equal(body["search_field"], "title");
  assert.equal(body["size"], 5);
  assert.equal(body["hide_unsafe"], true);
});

test("Knaben declares the public modes and offset paging", async () => {
  const fake = fakeKnaben();
  const indexer = new KnabenIndexer({ id: "knaben", name: "Knaben", fetch: fake.fetch });
  const capabilities = await indexer.capabilities();

  assert.deepEqual(capabilities.modes, {
    search: true,
    tv: true,
    movie: true,
    music: true,
  });
  assert.deepEqual(capabilities.parameters, ["q"]);
  assert.equal(capabilities.pagination, "offset");
  assert.deepEqual(capabilities.categories, [100, 200, 300, 400, 500, 600, 900]);
});

test("Knaben passes the indexer conformance run", async () => {
  const fake = fakeKnaben();
  const indexer = new KnabenIndexer({ id: "knaben", name: "Knaben", fetch: fake.fetch });

  const violations = await checkIndexer(indexer, {
    request: { kind: "text", query: "Big Buck Bunny" },
  });
  assert.deepEqual(violations, []);
});

test("Knaben refuses a response without a hits array", async () => {
  const fake: typeof globalThis.fetch = async () =>
    new Response(JSON.stringify({ error: "nope" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  const indexer = new KnabenIndexer({ id: "knaben", name: "Knaben", fetch: fake });

  await assert.rejects(
    indexer.search({ kind: "text", query: "x" }),
    (error: unknown) => (error as { kind?: string }).kind === "invalid-response",
  );
});

test("Knaben resolves a magnet and a torrent payload, and classifies a gone link", async () => {
  const torrent = new TextEncoder().encode("d8:announce13:http://tracker");
  const fake = fakeKnaben({
    get: (url) => {
      if (url.endsWith("/404")) return new Response("gone", { status: 404 });
      return new Response(torrent, {
        status: 200,
        headers: { "content-type": "application/x-bittorrent" },
      });
    },
  });
  const indexer = new KnabenIndexer({ id: "knaben", name: "Knaben", fetch: fake.fetch });

  const magnet = await indexer.resolve(HIT.magnetUrl);
  assert.equal(magnet.kind, "magnet");

  const payload = await indexer.resolve("https://knaben.org/download/1.torrent");
  assert.equal(payload.kind, "torrent");
  assert.deepEqual([...payload.bytes], [...torrent]);

  await assert.rejects(
    indexer.resolve("https://knaben.org/404"),
    (error: unknown) => (error as { kind?: string }).kind === "gone",
  );
});
