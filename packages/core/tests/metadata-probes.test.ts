import { test } from "node:test";
import assert from "node:assert/strict";

import { OmdbRatings } from "../src/metadata/omdb.js";
import { probeAcoustIdKey } from "../src/library/fingerprint.js";

const KEY = "probe-secret-key";
const ACOUSTID_KEY = "acoustid-secret-key";

function fakeFetch(
  status: number,
  payload: unknown,
  calls: { url: string; headers: Headers }[],
): typeof fetch {
  return async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, headers: new Headers(init?.headers) });
    return new Response(JSON.stringify(payload), {
      status,
      headers: { "content-type": "application/json" },
    });
  };
}

test("an OMDb probe tests the key with one fixed title and reports a refusal without the key", async () => {
  const acceptedCalls: { url: string; headers: Headers }[] = [];
  const accepted = await new OmdbRatings(
    KEY,
    fakeFetch(
      200,
      {
        Response: "True",
        imdbID: "tt0133093",
        Ratings: [{ Source: "Internet Movie Database", Value: "8.7/10" }],
        imdbRating: "8.7",
      },
      acceptedCalls,
    ),
  ).probe();
  assert.deepEqual(accepted, { status: 200, reason: null });
  assert.equal(new URL(acceptedCalls[0]?.url ?? "http://x").searchParams.get("i"), "tt0133093");

  const refusedCalls: { url: string; headers: Headers }[] = [];
  const refused = await new OmdbRatings(
    KEY,
    fakeFetch(401, { Response: "False", Error: "Invalid API key!" }, refusedCalls),
  ).probe();
  assert.equal(refused.status, 401);
  assert.match(refused.reason ?? "", /OMDb rejected the configured key/);
  assert.equal(JSON.stringify(refused).includes(KEY), false, "the key never leaves");

  const bodyRefused = await new OmdbRatings(
    KEY,
    fakeFetch(200, { Response: "False", Error: "Invalid API key!" }, []),
  ).probe();
  assert.equal(bodyRefused.status, null);
  assert.match(bodyRefused.reason ?? "", /OMDb rejected the configured key/);
});

test("an AcoustID probe sends the key in the header, accepts ok and reports a rejected key", async () => {
  const acceptedCalls: { url: string; headers: Headers }[] = [];
  const accepted = await probeAcoustIdKey(ACOUSTID_KEY, {
    fetch: fakeFetch(200, { status: "ok", results: [] }, acceptedCalls),
  });
  assert.deepEqual(accepted, { status: 200, reason: null });
  assert.equal(new URL(acceptedCalls[0]?.url ?? "http://x").searchParams.has("client"), false);
  assert.equal(acceptedCalls[0]?.headers.get("acoustid-app-key"), ACOUSTID_KEY);

  const refusedCalls: { url: string; headers: Headers }[] = [];
  const refused = await probeAcoustIdKey(ACOUSTID_KEY, {
    fetch: fakeFetch(400, { error: { code: 4, message: "invalid API key" } }, refusedCalls),
  });
  assert.equal(refused.status, 400);
  assert.match(refused.reason ?? "", /AcoustID rejected the configured application key/);
  assert.equal(JSON.stringify(refused).includes(ACOUSTID_KEY), false, "the key never leaves");
  assert.equal(new URL(refusedCalls[0]?.url ?? "http://x").pathname, "/v2/lookup");
});
