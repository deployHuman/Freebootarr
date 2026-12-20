import { window } from "./dom";

import React from "react";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AuthGate } from "../components/AuthGate";
import { clearToken, getToken, reportUnauthorized, setToken, tokenGeneration } from "../lib/auth";
import { deferred, installFetch, json, type FetchStub } from "./support";

let stub: FetchStub | null = null;

afterEach(() => {
  cleanup();
  clearToken();
  stub?.restore();
  stub = null;
});

function renderSignIn(): void {
  render(<AuthGate><p>Dashboard content</p></AuthGate>);
  act(() => reportUnauthorized(tokenGeneration()));
}

test("a candidate must be accepted before the dashboard switches to it", async () => {
  setToken("previous-fixture");
  const check = deferred<Response>();
  stub = installFetch((call) => {
    assert.equal(call.url, "/api/auth/status");
    const authorization = new Headers(call.init.headers).get("authorization");
    if (authorization === "Bearer rejected-fixture") {
      return json({ enabled: true, authenticated: false });
    }
    assert.equal(authorization, "Bearer accepted-fixture");
    return check.promise;
  });
  renderSignIn();

  const input = screen.getByLabelText(/API token/);
  fireEvent.change(input, { target: { value: "rejected-fixture" } });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  await screen.findByText(/that token was not accepted/i);
  assert.equal(getToken(), "previous-fixture");
  assert.equal(screen.queryByText("Dashboard content"), null);

  fireEvent.change(input, { target: { value: "accepted-fixture" } });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  assert.equal(getToken(), "previous-fixture", "a pending check does not replace the credential");
  assert.equal(screen.queryByText("Dashboard content"), null);
  check.resolve(json({ enabled: true, authenticated: true }));
  await screen.findByText("Dashboard content");
  assert.equal(getToken(), "accepted-fixture");
  assert.equal(document.body.innerHTML.includes("accepted-fixture"), false);
});

test("if storage is unavailable after first mint, recovery remains usable without exposing the secret", async () => {
  const secret = "first-mint-fixture";
  const storage = Object.getOwnPropertyDescriptor(window, "sessionStorage");
  const clipboard = Object.getOwnPropertyDescriptor(window.navigator, "clipboard");
  assert.ok(storage);
  let copied: string | null = null;

  Object.defineProperty(window, "sessionStorage", {
    configurable: true,
    get() { throw new Error("browser storage unavailable"); },
  });
  Object.defineProperty(window.navigator, "clipboard", {
    configurable: true,
    value: {
      writeText(value: string): Promise<void> {
        copied = value;
        return Promise.resolve();
      },
    },
  });
  try {
    stub = installFetch((call) => {
      assert.equal(call.url, "/api/tokens");
      assert.equal(call.method, "POST");
      assert.equal(new Headers(call.init.headers).has("authorization"), false);
      return json({ secret }, 201);
    });
    renderSignIn();

    fireEvent.click(screen.getByRole("button", { name: /mint the first token/i }));
    await screen.findByText("Save your first token");
    assert.equal(getToken(), secret);
    assert.equal(document.body.innerHTML.includes(secret), false);
    assert.equal(screen.queryByText("Dashboard content"), null);
    fireEvent.click(screen.getByRole("button", { name: "Copy recovery token" }));
    await screen.findByText(/token copied/i);
    assert.equal(copied, secret);
    fireEvent.click(screen.getByRole("button", { name: "Continue on this page" }));
    assert.ok(screen.getByText("Dashboard content"));
    assert.ok(screen.getByText("Signed in until reload"));
    assert.equal(stub.calls.length, 1, "no second mint after the one-shot response");
  } finally {
    Object.defineProperty(window, "sessionStorage", storage);
    if (clipboard === undefined) Reflect.deleteProperty(window.navigator, "clipboard");
    else Object.defineProperty(window.navigator, "clipboard", clipboard);
  }
});
