import "./dom";

import React from "react";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AccessPanel } from "../components/settings/AccessPanel";
import {
  assertNoForbiddenText,
  installFetch,
  json,
  type FetchCall,
  type FetchStub,
} from "./support";

let stub: FetchStub | null = null;

afterEach(() => {
  cleanup();
  stub?.restore();
  stub = null;
});

const OWN_TOKEN = {
  id: "tok-laptop",
  name: "laptop",
  prefix: "fba_lapt",
  scopes: ["read", "logs"],
  createdAt: "2026-12-04T10:00:00.000Z",
  expiresAt: null,
  revokedAt: null,
  lastUsedAt: null,
};

function panel(call: FetchCall): Response | null {
  if (call.url === "/api/auth/status") {
    return json({
      enabled: false,
      authenticated: false,
      actor: "ui:local",
      scope: null,
      scopes: [],
      tokens: null,
    });
  }
  if (call.url === "/api/features") return json({ features: [] });
  return null;
}

test("a list filtered to the caller says so instead of an unqualified count", async () => {
  stub = installFetch((call) => {
    const answered = panel(call);
    if (answered !== null) return answered;
    if (call.url === "/api/tokens") return json({ tokens: [OWN_TOKEN], scope: "own" });
    if (call.url === "/api/tokens/scopes") return json({ scopes: ["read", "write"], definitions: [] });
    throw new Error(`unexpected request: ${call.method} ${call.url}`);
  });

  render(<AccessPanel settings={[]} renderSetting={() => null} />);

  assert.ok(await screen.findByText("This tab's token (1)"));
  assert.ok(screen.queryByText("Tokens (1)") === null, "the unqualified title is not shown");
  assertNoForbiddenText();
});

test("a failed scope list still mints with the blanket scopes, and Retry restores the rest", async () => {
  let scopesUp = false;
  const minted: unknown[] = [];
  stub = installFetch((call) => {
    const answered = panel(call);
    if (answered !== null) return answered;
    if (call.url === "/api/tokens/scopes") {
      return scopesUp
        ? json({ scopes: ["read", "write", "logs"], definitions: [] })
        : json({ error: { message: "scopes unavailable" } }, 500);
    }
    if (call.url === "/api/tokens" && call.method === "POST") {
      minted.push(call.body);
      return json({ token: { ...OWN_TOKEN, name: "script" }, secret: "fixture-secret", shownOnce: true }, 201);
    }
    if (call.url === "/api/tokens") return json({ tokens: [], scope: "all" });
    throw new Error(`unexpected request: ${call.method} ${call.url}`);
  });

  render(<AccessPanel settings={[]} renderSetting={() => null} />);

  await screen.findByText(/The full list could not be read/);
  fireEvent.change(screen.getByPlaceholderText("laptop"), { target: { value: "script" } });
  const create = screen.getByRole("button", { name: "Create token" });
  assert.equal(create.hasAttribute("disabled"), false, "a failed vocabulary read must not block the mint");
  const offered = Array.from(document.querySelectorAll("label .mono")).map((node) => node.textContent);
  assert.deepEqual(offered, ["read", "write"]);
  assert.ok(screen.getByText(/The full list could not be read/));

  fireEvent.click(create);
  assert.ok(await screen.findByText("fixture-secret"));
  assert.deepEqual(minted, [{ name: "script", scopes: ["read"] }]);

  scopesUp = true;
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  assert.ok(await screen.findByRole("checkbox", { name: "logs" }));
  assert.ok(screen.queryByText(/The full list could not be read/) === null);
  assertNoForbiddenText();
});
