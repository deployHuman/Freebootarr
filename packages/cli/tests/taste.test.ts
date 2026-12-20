/**
 * The `taste` commands against a `node:http` fake, driven through the real
 * registry.
 *
 * The route contract lives in `packages/server/src/taste.ts`: a whole-map
 * replacement for genres, a role plus an id for artists, and a lookup that
 * reports an unconfigured provider as an honest 200. These tests pin the wire
 * shape the CLI sends and the rendering that a person and an agent read back.
 */

import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { runCli, type CliIo } from "../src/main.js";
import { COMMANDS } from "../src/registry.js";

const SEED_ID = "11111111-1111-1111-1111-111111111111";
const BLOCKED_ID = "22222222-2222-2222-2222-222222222222";
const API_KEY = "fbk_taste_test_key_do_not_print";

interface CapturedRequest {
  method: string;
  path: string;
  search: URLSearchParams;
  body: unknown;
}

interface FakeResult {
  status?: number;
  body?: unknown;
}

type Handler = (request: CapturedRequest) => FakeResult | Promise<FakeResult>;

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function tastePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    genres: [
      { genre: "melodic", weight: 1, origin: "default" },
      { genre: "power metal", weight: 4.5, origin: "default" },
      { genre: "viking metal", weight: 1, origin: "extra" },
    ],
    seedArtists: [
      { role: "seed", mbid: SEED_ID, name: "Björk", disambiguation: "Icelandic musician" },
    ],
    blockedArtists: [],
    extraGenres: ["viking metal"],
    excludeGenres: ["country"],
    genreTopN: 25,
    catalogue: [
      { id: "metal", label: "Metal", genres: ["power metal", "doom metal"] },
      { id: "folk", label: "Folk", genres: ["viking metal"] },
    ],
    ...overrides,
  };
}

function artistLists(): Record<string, unknown> {
  return {
    seed_artists: [
      { role: "seed", mbid: SEED_ID, name: "Björk", disambiguation: "Icelandic musician" },
    ],
    blocked_artists: [
      { role: "blocked", mbid: BLOCKED_ID, name: "Some Act", disambiguation: null },
    ],
  };
}

const defaultHandler: Handler = (request) => {
  if (request.path === "/api/taste/inbox" && request.method === "GET") {
    return {
      body: {
        candidates: [
          {
            id: 7,
            source: "jellyfin",
            instanceId: "jellyfin-1",
            mediaType: "music",
            subjectKind: "artist",
            provider: "musicbrainz",
            subjectId: SEED_ID,
            mbid: SEED_ID,
            name: "Björk",
            disambiguation: "Icelandic musician",
            status: request.search.get("status") === "all" ? "accepted" : "pending",
            relation: request.search.get("overlap") === "true" ? "accepted" : "new",
            reason: null,
            createdAt: "2026-12-13T00:00:00.000Z",
            updatedAt: "2026-12-13T00:00:00.000Z",
            decidedAt: null,
            decidedBy: null,
            evidence: [
              {
                userId: "user-1",
                itemId: "track-1",
                itemType: "track",
                itemName: "Jóga",
                albumName: "Homogenic",
                observedAt: "2026-12-13T00:00:00.000Z",
              },
            ],
          },
        ],
        counts: { pending: 1, accepted: 0, rejected: 0, ignored: 0 },
        relations: { new: 1, accepted: 0, "in-taste": 0, blocked: 0, rejected: 0, ignored: 0 },
        mediaCounts: { music: 1, movie: 0, tv: 0 },
        page: { limit: 100, offset: 0, total: 1, returned: 1 },
      },
    };
  }

  const decision = /^\/api\/taste\/inbox\/(\d+)\/(accept|reject)$/.exec(request.path);
  if (decision !== null && request.method === "POST") {
    const status = decision[2] === "accept" ? "accepted" : "rejected";
    return {
      body: {
        candidate: {
          id: Number(decision[1]),
          source: "jellyfin",
          instanceId: "jellyfin-1",
          mediaType: "music",
          subjectKind: "artist",
          provider: "musicbrainz",
          subjectId: SEED_ID,
          mbid: SEED_ID,
          name: "Björk",
          disambiguation: "Icelandic musician",
          status,
          relation: status === "accepted" ? "accepted" : "rejected",
          reason: null,
          createdAt: "2026-12-13T00:00:00.000Z",
          updatedAt: "2026-12-13T00:00:00.000Z",
          decidedAt: "2026-12-13T00:01:00.000Z",
          decidedBy: "ui:test",
          evidence: [],
        },
        changed: true,
        counts: { pending: 0, accepted: status === "accepted" ? 1 : 0, rejected: status === "rejected" ? 1 : 0, ignored: 0 },
      },
    };
  }

  if (
    request.path === "/api/integrations/jellyfin-1/favourites/sync" &&
    request.method === "POST"
  ) {
    return {
      body: {
        sync: {
          source: "jellyfin",
          instanceId: "jellyfin-1",
          userId: "user-1",
          dryRun: false,
          considered: 2,
          resolved: 1,
          unresolved: [],
          candidates: 1,
          pending: 1,
          accepted: 0,
          rejected: 0,
          ignored: 0,
          alreadySeed: 0,
          alreadyBlocked: 0,
          evidence: 2,
        },
      },
    };
  }

  if (request.path === "/api/taste" && request.method === "GET") {
    return { body: tastePayload() };
  }
  if (request.path === "/api/taste" && request.method === "PATCH") {
    return { body: { changed: ["genre_top_n"], ...tastePayload({ genreTopN: 30 }) } };
  }
  if (request.path === "/api/taste/genres" && request.method === "PATCH") {
    return { body: { changed: ["preferred_genres"], ...tastePayload() } };
  }
  if (request.path === "/api/taste/artists" && request.method === "GET") {
    return {
      body: {
        provider: "musicbrainz",
        artists: [
          {
            mbid: SEED_ID,
            name: "Björk",
            disambiguation: "Icelandic musician",
            type: "Person",
            country: "IS",
            score: 100,
            provider: "musicbrainz",
          },
        ],
      },
    };
  }
  if (request.path === "/api/taste/artists" && request.method === "POST") {
    const role = asRecord(request.body).role;
    return {
      status: 201,
      body: {
        added: true,
        updated: false,
        artist: {
          role,
          mbid: role === "blocked" ? BLOCKED_ID : SEED_ID,
          name: "Björk",
          disambiguation: "Icelandic musician",
        },
        ...artistLists(),
      },
    };
  }
  if (request.method === "DELETE" && request.path.startsWith("/api/taste/artists/")) {
    return {
      body: { removed: true, ...artistLists() },
    };
  }
  return { status: 404, body: { error: { message: "not found" } } };
};

let server: http.Server;
let base: string;
let handler: Handler = defaultHandler;
let requests: CapturedRequest[] = [];

before(async () => {
  server = http.createServer((request, response) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const text = Buffer.concat(chunks).toString("utf8");
      let body: unknown;
      if (text.length > 0) {
        try {
          body = JSON.parse(text) as unknown;
        } catch {
          body = text;
        }
      }

      const url = new URL(request.url ?? "/", "http://localhost");
      const captured: CapturedRequest = {
        method: request.method ?? "GET",
        path: url.pathname,
        search: url.searchParams,
        body,
      };
      requests.push(captured);

      try {
        const result = await handler(captured);
        const payload = result.body === undefined ? "" : JSON.stringify(result.body);
        response.writeHead(result.status ?? 200, { "content-type": "application/json" });
        response.end(payload);
      } catch {
        response.writeHead(500, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: "fake handler failed" } }));
      }
    })();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("fake server did not bind");
  base = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  handler = defaultHandler;
  requests = [];
});

interface Capture {
  io: CliIo;
  stdout: () => string;
  stderr: () => string;
}

function capture(options: {
  env?: Readonly<Record<string, string | undefined>>;
} = {}): Capture {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: {
      stdout: (text) => out.push(text),
      stderr: (text) => err.push(text),
      env: options.env ?? {},
      readStdin: async () => "",
      color: false,
    },
    stdout: () => out.join(""),
    stderr: () => err.join(""),
  };
}

async function run(
  args: readonly string[],
  options: { env?: Readonly<Record<string, string | undefined>> } = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  const output = capture(options);
  const code = await runCli(args, output.io);
  return { code, stdout: output.stdout(), stderr: output.stderr() };
}

function runApi(
  args: readonly string[],
  options: { env?: Readonly<Record<string, string | undefined>> } = {},
) {
  return run([...args, "--api-url", base], options);
}

interface Envelope {
  ok: boolean;
  data?: Record<string, unknown>;
  error?: { message: string; status: number };
}

function envelope(text: string): Envelope {
  return JSON.parse(text) as Envelope;
}

test("taste show --json returns the whole view and the genres it applies", async () => {
  const result = await runApi(["taste", "show", "--json"]);

  assert.equal(result.code, 0);
  assert.equal(result.stderr, "");
  const data = asRecord(envelope(result.stdout).data);
  assert.deepEqual(data.genres, [
    { genre: "melodic", weight: 1, origin: "default" },
    { genre: "power metal", weight: 4.5, origin: "default" },
    { genre: "viking metal", weight: 1, origin: "extra" },
  ]);
  assert.equal(data.genreTopN, 25);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.method, "GET");
  assert.equal(requests[0]?.path, "/api/taste");
});

test("taste catalogue marks the selected catalogue names and leaves the rest", async () => {
  const result = await runApi(["taste", "catalogue"]);

  assert.equal(result.code, 0);
  assert.match(result.stdout, /Metal\s+\*power metal, doom metal/);
  assert.match(result.stdout, /Folk\s+\*viking metal/);
});

test("taste add-genre defaults the weight to one and replaces only the addition", async () => {
  const result = await runApi(["taste", "add-genre", "power metal", "--json"]);

  assert.equal(result.code, 0);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.method, "PATCH");
  assert.equal(requests[0]?.path, "/api/taste/genres");
  assert.deepEqual(requests[0]?.body, { additions: { "power metal": 1 } });
});

test("taste add-genre keeps a decimal --weight a number", async () => {
  await runApi(["taste", "add-genre", "power metal", "--weight", "4.5", "--json"]);

  const additions = asRecord(asRecord(requests[0]?.body).additions);
  assert.equal(typeof additions["power metal"], "number");
  assert.equal(additions["power metal"], 4.5);
});

test("taste remove-genre sends the removal list", async () => {
  const result = await runApi(["taste", "remove-genre", "country", "--json"]);

  assert.equal(result.code, 0);
  assert.equal(requests[0]?.method, "PATCH");
  assert.equal(requests[0]?.path, "/api/taste/genres");
  assert.deepEqual(requests[0]?.body, { removals: ["country"] });
  assert.equal(requests[0]?.search.has("apikey"), false);
});

test("seed and block post the role with the id; unseed and unblock delete by role", async () => {
  const seeded = await runApi(["taste", "seed", SEED_ID]);
  assert.match(seeded.stdout, /Björk \(/);
  assert.match(seeded.stdout, new RegExp(SEED_ID));
  await runApi(["taste", "block", BLOCKED_ID, "--json"]);

  assert.equal(requests[0]?.method, "POST");
  assert.equal(requests[0]?.path, "/api/taste/artists");
  assert.deepEqual(requests[0]?.body, { role: "seed", mbid: SEED_ID });
  assert.equal(requests[1]?.method, "POST");
  assert.deepEqual(requests[1]?.body, { role: "blocked", mbid: BLOCKED_ID });

  requests = [];
  await runApi(["taste", "unseed", SEED_ID, "--json"]);
  await runApi(["taste", "unblock", BLOCKED_ID, "--json"]);

  assert.equal(requests[0]?.method, "DELETE");
  assert.equal(requests[0]?.path, `/api/taste/artists/seed/${SEED_ID}`);
  assert.equal(requests[1]?.method, "DELETE");
  assert.equal(requests[1]?.path, `/api/taste/artists/blocked/${BLOCKED_ID}`);
});

test("taste lookup renders a resolved candidate with the id beside the name", async () => {
  const result = await runApi(["taste", "lookup", "Björk"]);

  assert.equal(result.code, 0);
  assert.equal(requests[0]?.path, "/api/taste/artists");
  assert.equal(requests[0]?.search.get("q"), "Björk");
  assert.match(result.stdout, /Björk/);
  assert.match(result.stdout, new RegExp(SEED_ID));
  assert.match(result.stdout, /Icelandic musician/);
  assert.match(result.stdout, /Person/);
  assert.match(result.stdout, /IS/);
});

test("taste artist reads an exact identity and returns the richer fields as JSON", async () => {
  const artist = { mbid: SEED_ID, name: "Björk", lifeSpan: { begin: "1965-11-21" }, genres: ["art pop"] };
  handler = () => ({ body: { artist } });
  const result = await runApi(["taste", "artist", SEED_ID, "--json"]);

  assert.equal(result.code, 0);
  assert.equal(requests[0]?.method, "GET");
  assert.equal(requests[0]?.path, "/api/taste/artists");
  assert.equal(requests[0]?.search.get("mbid"), SEED_ID);
  assert.deepEqual(envelope(result.stdout).data, { artist });
});

test("taste lookup prints an unavailable provider as text and still exits 0", async () => {
  const reason = "musicbrainz needs a contact URL";
  handler = () => ({ body: { provider: "musicbrainz", artists: [], unavailable: reason } });

  const text = await runApi(["taste", "lookup", "Björk"]);
  assert.equal(text.code, 0);
  assert.match(text.stdout, new RegExp(reason));

  const json = await runApi(["taste", "lookup", "Björk", "--json"]);
  assert.equal(json.code, 0);
  assert.equal(asRecord(envelope(json.stdout).data).unavailable, reason);
});

test("taste set refuses with no options and sends nothing", async () => {
  const result = await runApi(["taste", "set", "--json"]);

  assert.equal(result.code, 2);
  assert.equal(requests.length, 0);
  const body = envelope(result.stderr);
  assert.equal(body.ok, false);
  assert.equal(body.error?.status, 2);
  assert.match(body.error?.message ?? "", /at least one of/);
});

test("taste set sends only the options it was given, with the lists split", async () => {
  const result = await runApi([
    "taste",
    "set",
    "--extra-genres",
    "viking metal, neo-classical",
    "--exclude-genres",
    "country",
    "--genre-top-n",
    "30",
    "--lookback-days",
    "14",
    "--json",
  ]);

  assert.equal(result.code, 0);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.method, "PATCH");
  assert.equal(requests[0]?.path, "/api/taste");
  assert.deepEqual(requests[0]?.body, {
    extraGenres: ["viking metal", "neo-classical"],
    excludeGenres: ["country"],
    genreTopN: 30,
    lookbackDays: 14,
  });
});

test("taste add-genre --dry-run prints the request and sends nothing", async () => {
  const result = await runApi([
    "taste",
    "add-genre",
    "power metal",
    "--weight",
    "2",
    "--dry-run",
  ]);

  assert.equal(result.code, 0);
  assert.equal(requests.length, 0);
  assert.match(result.stdout, /DRY RUN PATCH \/api\/taste\/genres/);
  assert.match(result.stdout, /"power metal": 2/);
});

test("a 400 shows the server's message and never the key", async () => {
  const message = "additions.power metal must be a number";
  handler = () => ({ status: 400, body: { error: { message } } });

  const result = await runApi(["taste", "add-genre", "power metal", "--json"], {
    env: { FREEBOOTARR_API_KEY: API_KEY },
  });

  assert.equal(result.code, 1);
  assert.equal(requests.length, 1);
  // The key was sent as ?apikey= and must not appear in anything printed.
  assert.equal(requests[0]?.search.get("apikey"), API_KEY);
  assert.match(result.stderr, new RegExp(message));
  assert.ok(!result.stdout.includes(API_KEY));
  assert.ok(!result.stderr.includes(API_KEY));
});

test("taste inbox reads the pending queue and renders the counts and evidence", async () => {
  const result = await runApi(["taste", "inbox"]);

  assert.equal(result.code, 0);
  assert.equal(requests[0]?.method, "GET");
  assert.equal(requests[0]?.path, "/api/taste/inbox");
  assert.match(result.stdout, /Björk/);
  assert.match(result.stdout, new RegExp(SEED_ID));
  assert.match(result.stdout, /pending/);
  assert.match(result.stdout, /musicbrainz/);
});

test("taste inbox forwards the media and overlap filters", async () => {
  const result = await runApi([
    "taste",
    "inbox",
    "--media-type",
    "movie",
    "--overlap",
    "--json",
  ]);

  assert.equal(result.code, 0);
  assert.equal(requests[0]?.path, "/api/taste/inbox");
  assert.equal(requests[0]?.search.get("mediaType"), "movie");
  assert.equal(requests[0]?.search.get("overlap"), "true");
});

test("taste accept and reject post the decision route", async () => {
  const accepted = await runApi(["taste", "accept", "7", "--json"]);
  assert.equal(accepted.code, 0);
  assert.equal(requests[0]?.method, "POST");
  assert.equal(requests[0]?.path, "/api/taste/inbox/7/accept");
  assert.deepEqual(requests[0]?.body, {});
  assert.equal(asRecord(envelope(accepted.stdout).data).changed, true);

  requests = [];
  const rejected = await runApi(["taste", "reject", "7", "--json"]);
  assert.equal(rejected.code, 0);
  assert.equal(requests[0]?.path, "/api/taste/inbox/7/reject");
  assert.equal(
    asRecord(asRecord(envelope(rejected.stdout).data).candidate).status,
    "rejected",
  );
});

test("taste sync-jellyfin sends the instance and user, and --dry-run sends nothing", async () => {
  const result = await runApi([
    "taste",
    "sync-jellyfin",
    "--instance",
    "jellyfin-1",
    "--user",
    "user-1",
    "--json",
  ]);

  assert.equal(result.code, 0);
  assert.equal(requests[0]?.method, "POST");
  assert.equal(requests[0]?.path, "/api/integrations/jellyfin-1/favourites/sync");
  assert.deepEqual(requests[0]?.body, { userId: "user-1" });
  assert.equal(asRecord(asRecord(envelope(result.stdout).data).sync).candidates, 1);

  requests = [];
  const dry = await runApi([
    "taste",
    "sync-jellyfin",
    "--instance",
    "jellyfin-1",
    "--user",
    "user-1",
    "--dry-run",
  ]);
  assert.equal(dry.code, 0);
  assert.equal(requests.length, 0);
  assert.match(dry.stdout, /DRY RUN POST \/api\/integrations\/jellyfin-1\/favourites\/sync/);
  assert.match(dry.stdout, /"userId": "user-1"/);
});

test("every taste command is registered with a route, an example and the right mutates flag", () => {
  const taste = COMMANDS.filter((command) => command.name.startsWith("taste "));

  assert.deepEqual(
    taste.map((command) => command.name),
    [
      "taste show",
      "taste catalogue",
      "taste add-genre",
      "taste remove-genre",
      "taste set",
      "taste lookup",
      "taste artist",
      "taste seed",
      "taste unseed",
      "taste block",
      "taste unblock",
      "taste inbox",
      "taste accept",
      "taste reject",
      "taste sync-jellyfin",
    ],
  );

  for (const command of taste) {
    assert.ok(command.summary.trim().length > 0, `${command.name} has no summary`);
    assert.notEqual(command.endpoint, null, `${command.name} has no endpoint`);
    assert.ok(Array.isArray(command.args), `${command.name} declares no args list`);
    assert.ok(
      command.example.startsWith(`freebootarr ${command.name}`),
      `${command.name} has an example that names another command`,
    );
    assert.notEqual(command.available, false, `${command.name} should be available`);
  }

  const mutating = taste.filter((command) => command.mutates).map((command) => command.name);
  assert.deepEqual(mutating, [
    "taste add-genre",
    "taste remove-genre",
    "taste set",
    "taste seed",
    "taste unseed",
    "taste block",
    "taste unblock",
    "taste accept",
    "taste reject",
    "taste sync-jellyfin",
  ]);
});

test("commands --json lists the taste surface without a server", async () => {
  const result = await run(["commands", "--json"]);

  assert.equal(result.code, 0);
  const listed = asRecord(envelope(result.stdout).data).commands as {
    name: string;
    mutates: boolean;
    endpoint: string | null;
  }[];
  const taste = listed.filter((command) => command.name.startsWith("taste "));

  assert.equal(taste.length, 15);
  assert.equal(taste.find((command) => command.name === "taste show")?.mutates, false);
  assert.equal(taste.find((command) => command.name === "taste artist")?.mutates, false);
  assert.equal(
    taste.find((command) => command.name === "taste add-genre")?.endpoint,
    "PATCH /api/taste/genres",
  );
});
