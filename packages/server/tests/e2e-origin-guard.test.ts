/**
 * The same-origin guard over the real app.
 *
 * With a token required, a cross-site write is already dead: a browser form
 * cannot set `Authorization`, and a fetch that tries pays a preflight this
 * server never grants. The window this closes is the one where auth is off —
 * a loopback port is still reachable from a page in the same browser. The
 * checks are asserted individually so a future simplification cannot quietly
 * drop one.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";

import { startE2eApp, type E2eApp } from "./e2e-support.js";

let app: E2eApp;

before(async () => {
  app = await startE2eApp();
});

after(async () => {
  await app.close();
});

interface Reply {
  readonly status: number;
  readonly body: any;
}

async function send(
  body: string,
  headers: Record<string, string>,
): Promise<Reply> {
  const response = await fetch(`${app.base}/api/decisions`, {
    method: "POST",
    headers,
    body,
  });
  const text = await response.text();
  return { status: response.status, body: text.length === 0 ? null : JSON.parse(text) };
}

const BODY = JSON.stringify({
  mediaType: "movie",
  subjectKind: "movie",
  subjectId: "origin-guard",
  subjectName: "Origin Guard",
  action: "grab",
  outcome: "approved",
});
const JSON_HEADERS = { "content-type": "application/json" };

test("a same-origin JSON write from the dashboard is allowed", async () => {
  const origin = app.base;
  const reply = await send(BODY, { ...JSON_HEADERS, origin });
  assert.equal(reply.status, 201, JSON.stringify(reply.body));
});

test("a foreign Origin is refused and recorded", async () => {
  const reply = await send(BODY, {
    ...JSON_HEADERS,
    origin: "https://evil.example.test",
  });
  assert.equal(reply.status, 403, JSON.stringify(reply.body));
  assert.equal(reply.body.error.details.code, "foreign-origin");

  const listed = (await fetch(`${app.base}/api/events?type=auth.origin_refused`).then(
    (response) => response.json(),
  )) as { events: { payload: { origin: string } }[] };
  assert.ok(
    listed.events.some(
      (event) => event.payload.origin === "https://evil.example.test",
    ),
    "the refusal is on the record, not only in the response",
  );
});

test("Sec-Fetch-Site: cross-site is refused even with no Origin", async () => {
  const reply = await send(BODY, { ...JSON_HEADERS, "sec-fetch-site": "cross-site" });
  assert.equal(reply.status, 403, JSON.stringify(reply.body));
  assert.equal(reply.body.error.details.code, "cross-site");
});

test("a form post is refused: a POST body must declare application/json", async () => {
  const form = await send("not=json", {
    "content-type": "application/x-www-form-urlencoded",
  });
  assert.equal(form.status, 403, JSON.stringify(form.body));
  assert.equal(form.body.error.details.code, "not-json");

  // The classic bypass: a text/plain body that happens to be valid JSON.
  const plain = await send(BODY, { "content-type": "text/plain" });
  assert.equal(plain.status, 403, JSON.stringify(plain.body));
  assert.equal(plain.body.error.details.code, "not-json");

  // `fetch` labels a string body text/plain when the caller sets no header, so a
  // script that forgets the header is refused too. That is the contract: the
  // CLI, the dashboard and every spec send the type, and there is no way to tell
  // such a body from the form post this check exists to stop.
  const unlabelled = await send(BODY, {});
  assert.equal(unlabelled.status, 403, JSON.stringify(unlabelled.body));
  assert.equal(unlabelled.body.error.details.code, "not-json");
});

test("application/octet-stream is refused outside the binary backup route", async () => {
  const response = await fetch(`${app.base}/api/decisions`, {
    method: "POST",
    headers: { "content-type": "application/octet-stream" },
    body: Buffer.from("{}"),
  });
  const body = (await response.json()) as { error?: { details?: { code?: string } } };
  assert.equal(response.status, 403);
  assert.equal(body.error?.details?.code, "not-json");
});

test("a request with no Origin and no body is still allowed, which is what the CLI is", async () => {
  // `POST /api/events/ticket` takes no body. A script with no browser headers
  // must keep working: the guard targets browser shapes, not terminals.
  const response = await fetch(`${app.base}/api/events/ticket`, { method: "POST" });
  assert.equal(response.status, 201, await response.text());
});

test("reads are not restricted by origin", async () => {
  const response = await fetch(`${app.base}/api/features`, {
    headers: { origin: "https://evil.example.test", "sec-fetch-site": "cross-site" },
  });
  assert.equal(response.status, 200);
});
