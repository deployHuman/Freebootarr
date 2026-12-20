import { test, afterEach } from "node:test";
import assert from "node:assert/strict";

import { ApiError, api, apiJson, apiNdjson, errorText } from "../lib/api";
import { installFetch, json, text, type FetchStub } from "./support";

let stub: FetchStub | null = null;

afterEach(() => {
  stub?.restore();
  stub = null;
});

function headersOf(call: FetchStub["calls"][number]): Headers {
  return new Headers(call.init.headers);
}

test("api returns the parsed JSON body and asks for JSON", async () => {
  stub = installFetch(() => json({ ok: true, nested: { value: 2 } }));

  const value = await api<{ ok: boolean; nested: { value: number } }>("/api/thing");

  assert.deepEqual(value, { ok: true, nested: { value: 2 } });
  assert.equal(stub.calls.length, 1);
  assert.equal(stub.calls[0].url, "/api/thing");
  assert.equal(stub.calls[0].method, "GET");
  assert.equal(headersOf(stub.calls[0]).get("accept"), "application/json");
  assert.equal(headersOf(stub.calls[0]).get("content-type"), null);
});

test("an empty success body is null rather than a parse failure", async () => {
  stub = installFetch(() => json(null, 204));

  assert.equal(await api("/api/nothing"), null);
});

test("a failure extracts error.message and keeps the status", async () => {
  stub = installFetch(() =>
    json({ error: { message: "min_score is out of range" } }, 422, "Unprocessable Content"),
  );

  await assert.rejects(api("/api/settings"), (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.name, "ApiError");
    assert.equal(error.status, 422);
    assert.equal(error.message, "min_score is out of range");
    return true;
  });
});

test("a failure without an error.message falls back to the status line", async () => {
  stub = installFetch(() => json({ message: "not the shape" }, 500, "Server Blew Up"));

  await assert.rejects(api("/api/broken"), (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.message, "500 Server Blew Up");
    return true;
  });
});

test("an empty failure body also falls back to the status line", async () => {
  stub = installFetch(() => json(null, 503, "Service Unavailable"));

  await assert.rejects(api("/api/down"), (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, 503);
    assert.equal(error.message, "503 Service Unavailable");
    return true;
  });
});

test("a non-JSON failure body becomes an ApiError with the status line", async () => {
  stub = installFetch(() => text("<html>bad gateway</html>", 502, "Bad Gateway"));

  await assert.rejects(api("/api/settings"), (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, 502);
    assert.equal(error.message, "502 Bad Gateway");
    assert.equal(error.body, null);
    return true;
  });
});

test("a non-JSON success body rejects with a controlled message", async () => {
  stub = installFetch(() => text("<html>not json</html>", 200, "OK"));

  await assert.rejects(api("/api/settings"), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error instanceof ApiError, false);
    assert.equal(error.name, "Error");
    assert.equal(error.message, "the server returned a non-JSON response");
    assert.equal(/html|not json/i.test(error.message), false);
    return true;
  });
});

test("details pass through untouched on the ApiError", async () => {
  const details = [
    { path: "min_score", message: "must be at most 100" },
    { path: "weights.quality", message: "must be a number" },
  ];
  stub = installFetch(() =>
    json({ error: { message: "invalid settings", details } }, 400, "Bad Request"),
  );

  await assert.rejects(api("/api/settings"), (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.deepEqual(error.details, details);
    return true;
  });
});

test("a downloader's credential refusal is not a dashboard sign-in failure", async () => {
  stub = installFetch(() => json({
    error: { message: "The download client refused its configured credentials", details: { kind: "auth" } },
  }, 401));
  await assert.rejects(api("/api/qbit/fixture/queue"), (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, 401);
    assert.equal(error.unauthorized, false);
    return true;
  });
});

test("apiJson sets the method, the content type and the serialized body", async () => {
  stub = installFetch(() => json({ changed: ["min_score"] }));

  const result = await apiJson<{ changed: string[] }>("/api/settings", "PATCH", {
    updates: [{ key: "min_score", value: 7 }],
  });

  assert.deepEqual(result, { changed: ["min_score"] });
  const [call] = stub.calls;
  assert.equal(call.method, "PATCH");
  assert.equal(headersOf(call).get("content-type"), "application/json");
  assert.equal(headersOf(call).get("accept"), "application/json");
  assert.deepEqual(call.body, { updates: [{ key: "min_score", value: 7 }] });
  assert.equal(call.init.body, JSON.stringify({ updates: [{ key: "min_score", value: 7 }] }));
});

test("caller headers of every HeadersInit shape survive the defaults", async () => {
  stub = installFetch(() => json({ ok: true }));

  await api("/api/thing", { headers: { "x-trace": "record", accept: "text/plain" } });
  assert.equal(headersOf(stub.calls[0]).get("x-trace"), "record");
  assert.equal(headersOf(stub.calls[0]).get("accept"), "text/plain");

  await api("/api/thing", { headers: [["x-trace", "pairs"]] });
  assert.equal(headersOf(stub.calls[1]).get("x-trace"), "pairs");
  assert.equal(headersOf(stub.calls[1]).get("accept"), "application/json");

  await api("/api/thing", { headers: new Headers({ "x-trace": "instance", authorization: "Bearer custom" }) });
  assert.equal(headersOf(stub.calls[2]).get("x-trace"), "instance");
  assert.equal(headersOf(stub.calls[2]).get("authorization"), "Bearer custom");
});

test("a malformed NDJSON frame rejects with a controlled error", async () => {
  stub = installFetch(
    () =>
      new Response('{"type":"report"}\nnot json\n', {
        status: 200,
        headers: { "content-type": "application/x-ndjson" },
      }),
  );
  const frames: unknown[] = [];

  await assert.rejects(
    apiNdjson("/api/scan/stream", {}, (line) => {
      frames.push(line);
    }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.name, "Error");
      assert.equal(error.message, "the server sent an invalid stream frame");
      return true;
    },
  );
  assert.deepEqual(frames, [{ type: "report" }]);
});

test("errorText prefers an Error's message and stringifies everything else", () => {
  assert.equal(errorText(new Error("boom")), "boom");
  assert.equal(errorText("plain failure"), "plain failure");
  assert.equal(errorText(42), "42");
  assert.equal(errorText({ code: "E_OBJECT" }), "[object Object]");
  assert.equal(
    errorText({
      toString() {
        throw new Error("cannot stringify");
      },
    }),
    "unknown error",
  );
});
