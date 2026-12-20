import "./dom";

import React from "react";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StorageHints, type StorageHintsProps } from "../components/storage/StorageHints";
import type { StorageRootSuggestion } from "../lib/types";
import { installFetch, json, type FetchStub } from "./support";

let stub: FetchStub | null = null;

afterEach(() => {
  cleanup();
  stub?.restore();
  stub = null;
});

function suggestion(overrides: Partial<StorageRootSuggestion> = {}): StorageRootSuggestion {
  return {
    purpose: "movie",
    path: "/mnt/nas/Filmer",
    source: "//truenas/Filmer",
    share: { protocol: "smb", host: "truenas", name: "Filmer" },
    mountTarget: "/mnt/nas/Filmer",
    writable: true,
    readOnly: false,
    matchedBy: "share-name",
    reason: "The share Filmer on truenas is mounted here and its name reads as movies.",
    ...overrides,
  };
}

function answer(suggestions: StorageRootSuggestion[]): void {
  stub = installFetch((call) => {
    assert.equal(call.method, "GET");
    assert.equal(call.url, "/api/setup/storage/suggestions");
    return json({ suggestions });
  });
}

function renderHints(props: Partial<StorageHintsProps> = {}): void {
  render(
    <StorageHints
      configured={props.configured ?? {}}
      onPick={props.onPick ?? (() => undefined)}
      disabled={props.disabled ?? false}
    />,
  );
}

test("a mounted share offers its path, its reason and a button that fills the folder draft", async () => {
  answer([suggestion()]);
  renderHints();

  const button = await screen.findByRole("button", { name: "Use for Movies" });
  assert.ok(button);
  assert.ok(screen.getByRole("heading", { name: "From your storage", level: 3 }));
  assert.ok(screen.getByText("/mnt/nas/Filmer"));
  assert.ok(screen.getByText("//truenas/Filmer"));
  assert.ok(screen.getByText(/its name reads as movies/));
  assert.equal(screen.queryByText("read-only"), null);
});

test("Use for Movies hands the row's purpose and path to the wizard", async () => {
  answer([suggestion()]);
  const picks: [string, string][] = [];
  renderHints({ onPick: (purpose, path) => picks.push([purpose, path]) });

  fireEvent.click(await screen.findByRole("button", { name: "Use for Movies" }));
  assert.deepEqual(picks, [["movie", "/mnt/nas/Filmer"]]);
});

test("a read-only share is offered, with the badge and what it costs", async () => {
  // Reading is the bar for a library root: a read-only share holds one, and only
  // organise and tag repair need to write. The row says so instead of refusing
  // the root, which is why the button is enabled and the tooltip names the cost.
  answer([suggestion({ readOnly: true, writable: false })]);
  renderHints();

  const button = await screen.findByRole("button", { name: "Use for Movies" });
  assert.equal((button as HTMLButtonElement).disabled, false, "a read-only root is offerable");
  assert.match(button.getAttribute("title") ?? "", /organise and tag repair will refuse/i);
  assert.ok(screen.getByText("read-only"));
});

test("a shared destination offers every suggestion under one folder label", async () => {
  answer([suggestion()]);
  const picks: [string, string][] = [];
  render(
    <StorageHints configured={{}} onPick={(purpose, path) => picks.push([purpose, path])} shared />,
  );

  fireEvent.click(await screen.findByRole("button", { name: "Use this share" }));
  assert.deepEqual(picks, [["movie", "/mnt/nas/Filmer"]]);
  assert.equal(screen.queryByRole("button", { name: "Use for Movies" }), null);
});

test("a purpose already holding the same path says so instead of offering the button", async () => {
  answer([suggestion()]);
  renderHints({ configured: { movie: "/mnt/nas/Filmer" } });

  assert.ok(await screen.findByText(/already set/i));
  assert.equal(screen.queryByRole("button", { name: "Use for Movies" }), null);
});

test("an empty answer points at the network storage tab instead of an empty panel", async () => {
  answer([]);
  renderHints();

  await waitFor(() => {
    assert.equal(stub?.calls.length, 1);
    assert.equal(screen.queryByText(/Looking for mounted shares/), null);
  });
  assert.equal(screen.queryByRole("heading", { name: "From your storage" }), null);
  assert.match(document.body.textContent ?? "", /has its own Network storage tab when the scan has found one/);
});

test("a failed read stays an error note and renders no rows", async () => {
  stub = installFetch(() => json({ error: { message: "the mount table could not be read" } }, 500));
  renderHints();

  const note = await screen.findByRole("alert");
  assert.match(note.textContent ?? "", /the mount table could not be read/);
  assert.equal(screen.queryByRole("heading", { name: "From your storage" }), null);
  assert.equal(screen.queryByRole("button", { name: /^Use for/ }), null);
});
