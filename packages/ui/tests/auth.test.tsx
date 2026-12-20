import { window } from "./dom";

import React from "react";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AccessPanel } from "../components/settings/AccessPanel";
import {
  clearToken,
  getToken,
  onUnauthorized,
  reportUnauthorized,
  setToken,
  tokenGeneration,
} from "../lib/auth";
import { installFetch, json, overviewFixture, type FetchStub } from "./support";

let stub: FetchStub | null = null;

afterEach(() => {
  cleanup();
  clearToken();
  stub?.restore();
  stub = null;
});

test("a refused storage write uses the replacement in memory, never the old saved token", () => {
  assert.equal(setToken("saved-fixture"), "tab");
  const descriptor = Object.getOwnPropertyDescriptor(window, "sessionStorage");
  assert.ok(descriptor);
  Object.defineProperty(window, "sessionStorage", {
    configurable: true,
    value: {
      getItem: () => "saved-fixture",
      setItem: () => { throw new Error("storage write denied"); },
      removeItem: () => { throw new Error("storage removal denied"); },
    },
  });
  try {
    assert.equal(setToken("replacement-fixture"), "memory");
    assert.equal(getToken(), "replacement-fixture");
    assert.equal(clearToken(), false);
    assert.equal(getToken(), null, "a browser refusal must not revive the old credential");
  } finally {
    Object.defineProperty(window, "sessionStorage", descriptor);
  }
});

test("only a refusal for the current credential triggers the sign-in gate", () => {
  setToken("first-fixture");
  const oldGeneration = tokenGeneration();
  let refusals = 0;
  const off = onUnauthorized(() => { refusals += 1; });
  try {
    setToken("second-fixture");
    reportUnauthorized(oldGeneration);
    assert.equal(refusals, 0);
    reportUnauthorized(tokenGeneration());
    assert.equal(refusals, 1);
  } finally {
    off();
  }
});

test("Access refreshes the guard status it displays after toggling it", async () => {
  let enabled = false;
  const updates: unknown[] = [];
  stub = installFetch((call) => {
    if (call.url === "/api/auth/status") {
      return json({
        enabled,
        authenticated: enabled,
        actor: "test operator",
        scope: null,
        scopes: enabled ? ["read", "write"] : [],
        tokens: null,
      });
    }
    if (call.url === "/api/settings" && call.method === "PATCH") {
      updates.push(call.body);
      enabled = true;
      return json({ changed: ["auth.enabled"] });
    }
    if (call.url === "/api/settings") return json({ settings: [] });
    if (call.url === "/api/tokens/scopes") return json({ scopes: [], definitions: [] });
    if (call.url === "/api/tokens") return json({ tokens: [], scope: "all" });
    if (call.url === "/api/overview") return json(overviewFixture());
    if (call.url === "/api/features") return json({ features: [] });
    if (call.url === "/api/media") return json({ enabled: [] });
    throw new Error(`unexpected request: ${call.method} ${call.url}`);
  });

  const confirm = window.confirm;
  window.confirm = () => true;
  try {
    render(<AccessPanel settings={[]} renderSetting={() => null} />);
    fireEvent.click(await screen.findByRole("button", { name: "Require a token" }));
    assert.ok(await screen.findByRole("button", { name: "Stop requiring a token" }));
    assert.ok(screen.getByText("token required"));
    assert.equal(updates.length, 1);
  } finally {
    window.confirm = confirm;
  }
});

function guardOnWith(scopes: string[], settingsReadable: boolean): FetchStub {
  return installFetch((call) => {
    if (call.url === "/api/auth/status") {
      return json({
        enabled: true,
        authenticated: true,
        actor: "token:fixture",
        scope: "read",
        scopes,
        tokens: null,
      });
    }
    if (call.url === "/api/settings") {
      return settingsReadable
        ? json({ settings: [] })
        : json({ error: { message: "settings unavailable" } }, 500);
    }
    if (call.url === "/api/tokens/scopes") return json({ scopes: [], definitions: [] });
    if (call.url === "/api/tokens") return json({ tokens: [], scope: "own" });
    if (call.url === "/api/overview") return json(overviewFixture());
    if (call.url === "/api/features") return json({ features: [] });
    if (call.url === "/api/media") return json({ enabled: [] });
    throw new Error(`unexpected request: ${call.method} ${call.url}`);
  });
}

test("Access offers the switch from the status alone, even when settings cannot be read", async () => {
  stub = guardOnWith(["read", "write"], false);
  render(<AccessPanel settings={[]} renderSetting={() => null} />);
  assert.ok(await screen.findByRole("button", { name: "Stop requiring a token" }));
});

test("Access does not offer the switch to a token that can read settings but not change them", async () => {
  // A `read` token reads /api/settings, so a readable settings list is exactly
  // the case that used to show a button the server refuses on click.
  stub = guardOnWith(["read", "logs"], true);
  render(<AccessPanel settings={[]} renderSetting={() => null} />);
  // The token table is requested after the status, so once it renders a panel
  // that still read settings would already be showing its button.
  await screen.findByText("This tab's token (0)");
  assert.ok(screen.queryByRole("button", { name: "Stop requiring a token" }) === null);
  assert.ok(screen.getByText(/cannot change settings, so the switch is not offered/));
});
