import "./dom";

import React from "react";

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import LogsPage from "../app/logs/page";
import {
  assertNoForbiddenText,
  installFetch,
  json,
  overviewFixture,
  type FetchCall,
  type FetchStub,
} from "./support";

let stub: FetchStub | null = null;

afterEach(() => {
  cleanup();
  stub?.restore();
  stub = null;
});

function handlerFor(logs: unknown[] = []): (call: FetchCall) => Response {
  return (call) => {
    if (call.url === "/api/overview") return json(overviewFixture());
    if (call.url === "/api/features") {
      return json({ counts: { ready: 0, partial: 0, planned: 0 }, features: [] });
    }
    if (call.url === "/api/media") return json({ media: [], enabled: [], count: 0 });
    if (call.url.startsWith("/api/logs?")) return json({ logs });
    throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
  };
}

const handler = handlerFor();

test("an empty log is not an error, and the level and retention facts stay in a disclosure", async () => {
  stub = installFetch(handler);

  const { container } = render(<LogsPage />);

  await screen.findByText("Nothing has been logged yet");

  const text = (container.querySelector<HTMLElement>(".main")?.textContent ?? "").replace(/\s+/g, " ");

  // An empty log is a state, not a failure; the old register was developer-facing.
  assert.doesNotMatch(text, /diagnostics/i);
  assert.doesNotMatch(text, /rotatable/);
  assert.doesNotMatch(text, /append-only/);
  assert.match(text, /Entries appear here as the server runs/);
  assert.match(text, /Levels, and how long entries are kept/);
  assert.doesNotMatch(text, /\/api\//);

  assertNoForbiddenText();
});

test("expanding one log entry leaves the others closed, even without a row id", async () => {
  const source = { file: "/srv/app/logs.ts", line: 12, method: "info" };
  stub = installFetch(
    handlerFor([
      { at: "2026-12-04T12:00:00.000Z", level: "info", module: "core", message: "first message", source, context: { one: 1 } },
      { at: "2026-12-04T12:00:00.000Z", level: "info", module: "core", message: "first message", source },
      { at: "2026-12-04T11:59:00.000Z", level: "warn", module: "http", message: "second message", source },
    ]),
  );

  const { container } = render(<LogsPage />);
  const buttons = await screen.findAllByRole("button", { name: /^Log entry at / });
  assert.equal(buttons.length, 3);
  assert.ok(buttons.every((button) => button.getAttribute("aria-expanded") === "false"));
  assert.ok(buttons.every((button) => !(button.getAttribute("aria-label") ?? "").includes("undefined")));

  fireEvent.click(buttons[0]);

  assert.equal(buttons[0].getAttribute("aria-expanded"), "true");
  assert.equal(buttons[1].getAttribute("aria-expanded"), "false");
  assert.equal(buttons[2].getAttribute("aria-expanded"), "false");
  const details = container.querySelectorAll("tr[id^='log-entry-']");
  assert.equal(details.length, 1);
  assert.match(details[0].textContent ?? "", /"one": 1/);
});
