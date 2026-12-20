/**
 * GET /metrics: off by default, opt-in through settings, and guarded by the
 * same token authority as the API once authentication is on.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";

import { callJson, postJson, startE2eApp, type E2eApp } from "./e2e-support.js";

let app: E2eApp;
let secret = "";

before(async () => {
  app = await startE2eApp();
});

after(async () => {
  await app.close();
});

async function scrape(headers: Record<string, string> = {}): Promise<{
  status: number;
  text: string;
  contentType: string | null;
}> {
  const response = await fetch(`${app.base}/metrics`, { headers });
  return {
    status: response.status,
    text: await response.text(),
    contentType: response.headers.get("content-type"),
  };
}

async function enable(key: string, value: unknown): Promise<void> {
  const response = await callJson(app, "/api/settings", {
    method: "PATCH",
    headers: {
      "content-type": "application/json",
      ...(secret === "" ? {} : { authorization: `Bearer ${secret}` }),
    },
    body: JSON.stringify({ updates: [{ key, value, note: "e2e-metrics" }] }),
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
}

test("metrics are off until the setting says otherwise", async () => {
  const off = await scrape();
  assert.equal(off.status, 404, off.text);
  assert.match(off.text, /metrics\.enabled/);
});

test("turning the setting on serves the Prometheus text", async () => {
  await enable("metrics.enabled", true);

  const response = await scrape();
  assert.equal(response.status, 200, response.text);
  assert.match(response.contentType ?? "", /^text\/plain; version=0\.0\.4/);
  assert.match(response.text, /^freebootarr_up 1$/m);
  assert.match(response.text, /^# TYPE freebootarr_decisions_total counter$/m);
  assert.match(response.text, /^freebootarr_schema_version \d+$/m);
  assert.match(response.text, /^freebootarr_process_uptime_seconds \d+$/m);
});

test("with authentication on, the scraper must present a token", async () => {
  const minted = await postJson(app, "/api/tokens", { name: "prometheus", scopes: ["read"] });
  assert.equal(minted.status, 201, JSON.stringify(minted.body));
  secret = String(minted.body.secret);

  await enable("auth.enabled", true);

  const refused = await scrape();
  assert.equal(refused.status, 401, refused.text);

  const allowed = await scrape({ authorization: `Bearer ${secret}` });
  assert.equal(allowed.status, 200, allowed.text);
  assert.match(allowed.text, /^freebootarr_up 1$/m);
});
