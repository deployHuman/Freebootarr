import "./dom";

import React from "react";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { PathBrowser } from "../components/controls/PathBrowser";
import type { FolderListingResponse, FolderListingView, PathEntryView } from "../lib/types";
import { installFetch, json, type FetchCall, type FetchHandler, type FetchStub } from "./support";

let stub: FetchStub | null = null;

afterEach(() => {
  cleanup();
  stub?.restore();
  stub = null;
});

function entry(name: string, path: string, overrides: Partial<PathEntryView> = {}): PathEntryView {
  return { name, path, mount: true, ephemeral: false, writable: true, ...overrides };
}

function answer(overrides: Partial<FolderListingView> = {}): FolderListingResponse {
  return {
    listing: {
      path: "/",
      parent: null,
      origins: true,
      entries: [],
      total: 0,
      truncated: false,
      unreadable: null,
      ...overrides,
    },
  };
}

/** Every request goes to the folders route; the test reads the query it carried. */
function route(
  respond: (params: URLSearchParams, call: FetchCall) => Response,
): FetchHandler {
  return (call) => {
    assert.equal(call.method, "GET");
    assert.ok(
      call.url.startsWith("/api/setup/folders"),
      `unexpected request: ${call.method} ${call.url}`,
    );
    return respond(new URL(call.url, "http://localhost").searchParams, call);
  };
}

function paramsOf(url: string): URLSearchParams {
  return new URL(url, "http://localhost").searchParams;
}

test("suggested locations open folders in order without selecting them", async () => {
  const picks: string[] = [];
  stub = installFetch(
    route((params) => params.has("path")
      ? json(answer({ path: "/mnt", parent: "/", origins: false }))
      : json(
        answer({
          entries: [
            entry("mnt", "/mnt", {
              source: "//truenas/Filmer",
              fstype: "cifs",
              share: { protocol: "smb", host: "truenas", name: "Filmer" },
            }),
            entry("data", "/data"),
          ],
          total: 2,
        }),
      ),
    ),
  );

  render(<PathBrowser value="" onChange={(next) => picks.push(next)} />);

  const contents = within(screen.getByRole("region", { name: "Folder contents" }));
  const mnt = await contents.findByRole("button", { name: "mnt" });
  assert.deepEqual(
    contents.getAllByRole("button", { name: /^(mnt|data)$/ }),
    [mnt, contents.getByRole("button", { name: "data" })],
    "the mount target that matters comes first",
  );
  assert.match(mnt.textContent ?? "", /SMB · \/\/truenas\/Filmer/);
  const use = screen.getByRole<HTMLButtonElement>("button", { name: "Use this folder" });
  assert.ok(use.disabled);

  const filter = screen.getByRole("searchbox", { name: "Filter folders by name" });
  fireEvent.change(filter, { target: { value: "mnt" } });
  assert.equal(contents.queryByRole("button", { name: "data" }), null);
  assert.ok(contents.getByRole("button", { name: "mnt" }));

  mnt.focus();
  fireEvent.click(mnt);
  assert.deepEqual(picks, []);
  assert.equal(document.activeElement, screen.getByRole("navigation", { name: "Folder path" }));
  const places = within(screen.getByRole("region", { name: "Quick access" }));
  assert.ok(places.getByRole("button", { name: "data" }), "shortcuts remain available after opening one");
  await waitFor(() => assert.equal(use.disabled, false));
  fireEvent.click(use);
  assert.deepEqual(picks, ["/mnt"]);
});

test("an empty origin list says nothing is mounted, not that the disk is empty", async () => {
  // The container's own `/` is all system folders, so this is the normal first
  // run of a Docker install: the honest sentence names the mount, the restart
  // and the escape hatch.
  stub = installFetch(route(() => json(answer())));
  render(<PathBrowser value="" onChange={() => {}} />);

  const text = await screen.findByText(/No mounted folder to choose here/);
  assert.match(text.textContent ?? "", /mounted into its container/);
  assert.match(text.textContent ?? "", /restart it/);
  assert.match(text.textContent ?? "", /Show system folders/);
  assert.equal(screen.queryByText(/No folders in this directory/), null);

  // Inside a real directory the old sentence is still the right one.
  stub.restore();
  stub = installFetch(
    route((params) => json(answer({ origins: !params.has("path") }))),
  );
  cleanup();
  render(<PathBrowser value="" onChange={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Filesystem root" }));
  assert.ok(await screen.findByText("No folders in this directory."));
});

test("opening a row, clicking Up, and taking a breadcrumb browse without selecting", async () => {
  const requested: string[] = [];
  const picks: string[] = [];
  stub = installFetch(
    route((params) => {
      const target = params.get("path");
      requested.push(target ?? "(origins)");
      if (target === null) return json(answer({ entries: [entry("mnt", "/mnt")], total: 1 }));
      if (target === "/") return json(answer({ origins: false }));
      if (target === "/mnt") {
        return json(
          answer({
            path: "/mnt",
            parent: "/",
            origins: false,
            entries: [entry("Filmer", "/mnt/Filmer")],
            total: 1,
          }),
        );
      }
      if (target === "/mnt/Filmer") {
        return json(
          answer({
            path: "/mnt/Filmer",
            parent: "/mnt",
            origins: false,
            entries: [entry("Season 1", "/mnt/Filmer/Season 1")],
            total: 1,
          }),
        );
      }
      throw new Error(`unexpected path ${target}`);
    }),
  );

  render(<PathBrowser value="" onChange={(path) => picks.push(path)} />);

  fireEvent.click(await screen.findByRole("button", { name: "mnt" }));
  fireEvent.click(await screen.findByRole("button", { name: "Filmer" }));
  assert.ok(await screen.findByRole("button", { name: "Season 1" }));
  assert.equal(screen.queryByRole("button", { name: "Use", exact: true }), null);
  const breadcrumb = screen.getByRole("navigation", { name: "Folder path" });
  assert.equal(breadcrumb.querySelector('[aria-current="location"]')?.textContent, "Filmer");

  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  assert.ok(await screen.findByRole("button", { name: "Filmer" }));
  fireEvent.click(within(breadcrumb).getByRole("button", { name: "/" }));
  assert.ok(await screen.findByText("No folders in this directory."));
  fireEvent.click(screen.getByRole("button", { name: "Up" }));
  await within(screen.getByRole("region", { name: "Folder contents" })).findByRole("button", { name: "mnt" });
  assert.deepEqual(picks, []);
  assert.deepEqual(requested, ["(origins)", "/mnt", "/mnt/Filmer", "/mnt", "/", "(origins)"]);
});

test("opening the chosen folder does not offer to choose it again", async () => {
  const picks: string[] = [];
  stub = installFetch(
    route((params) => params.has("path")
      ? json(answer({ path: "/mnt", parent: "/", origins: false }))
      : json(answer({ entries: [entry("mnt", "/mnt")], total: 1 })),
    ),
  );

  render(<PathBrowser value="/mnt" onChange={(path) => picks.push(path)} />);
  fireEvent.click(await screen.findByRole("button", { name: "mnt" }));
  const selected = await screen.findByRole("button", { name: "Folder selected" });
  assert.equal(selected.getAttribute("aria-disabled"), "true");
  fireEvent.click(selected);
  assert.deepEqual(picks, []);
});

test("search waits for the debounce, sends query=, and an empty answer says it matches nothing", async () => {
  stub = installFetch(
    route((params) => {
      const target = params.get("path");
      if (target === null) {
        return json(answer({ entries: [entry("mnt", "/mnt")], total: 1 }));
      }
      if (params.get("query") === "alien") {
        return json(answer({ path: "/mnt", parent: "/", origins: false, entries: [], total: 0 }));
      }
      return json(
        answer({
          path: "/mnt",
          parent: "/",
          origins: false,
          entries: [entry("Filmer", "/mnt/Filmer")],
          total: 1,
        }),
      );
    }),
  );

  render(<PathBrowser value="" onChange={() => undefined} />);
  fireEvent.click(await screen.findByRole("button", { name: "mnt" }));
  assert.ok(await screen.findByRole("button", { name: "Filmer" }));

  const before = stub.calls.length;
  fireEvent.change(screen.getByRole("searchbox", { name: "Filter folders by name" }), {
    target: { value: "alien" },
  });
  assert.equal(stub.calls.length, before, "the query waits for the debounce");

  await waitFor(
    () =>
      assert.ok(
        stub.calls
          .slice(before)
          .some((call) => paramsOf(call.url).get("query") === "alien"),
      ),
    { timeout: 2_000 },
  );
  assert.ok(await screen.findByText(/No folder name matches “alien”/));

  fireEvent.click(screen.getByRole("button", { name: "Clear" }));
  assert.ok(await screen.findByRole("button", { name: "Filmer" }));
});

test("a capped answer says how many were hidden", async () => {
  stub = installFetch(
    route(() =>
      json(
        answer({
          entries: [entry("mnt", "/mnt"), entry("media", "/media")],
          total: 340,
          truncated: true,
        }),
      ),
    ),
  );

  render(<PathBrowser value="" onChange={() => undefined} />);

  assert.ok(await screen.findByText(/Showing the first 2 of 340 folders/));
});

test("Show system folders toggles the request parameter", async () => {
  stub = installFetch(
    route(() => json(answer({ entries: [entry("mnt", "/mnt")], total: 1 }))),
  );

  render(<PathBrowser value="" onChange={() => undefined} />);
  await screen.findByRole("button", { name: "mnt" });

  fireEvent.click(screen.getByRole("button", { name: "Folder options" }));
  const toggle = screen.getByRole<HTMLInputElement>("checkbox", { name: "Show system folders" });
  const before = stub.calls.length;
  fireEvent.click(toggle);
  await waitFor(() => assert.ok(stub.calls.length > before));
  assert.equal(paramsOf(stub.calls[stub.calls.length - 1]?.url ?? "").get("showSystem"), "true");

  await waitFor(() => assert.equal(toggle.disabled, false));
  const shown = stub.calls.length;
  fireEvent.click(toggle);
  await waitFor(() => assert.ok(stub.calls.length > shown));
  assert.equal(paramsOf(stub.calls[stub.calls.length - 1]?.url ?? "").get("showSystem"), null);
});

test("an unreadable answer renders the server's sentence and no rows", async () => {
  const sentence = "/mnt/nas could not be read (EACCES): permission denied";
  stub = installFetch(
    route(() =>
      json(
        answer({
          path: "/mnt/nas",
          parent: "/mnt",
          origins: false,
          unreadable: sentence,
        }),
      ),
    ),
  );

  render(<PathBrowser value="" onChange={() => undefined} />);

  const note = await screen.findByRole("alert");
  assert.match(note.textContent ?? "", /permission denied/);
  assert.equal(
    within(screen.getByRole("region", { name: "Folder contents" })).queryByRole("list"),
    null,
    "an unreadable folder renders no folder rows",
  );
  const before = stub.calls.length;
  fireEvent.click(within(note).getByRole("button", { name: "Try again" }));
  await waitFor(() => assert.ok(stub.calls.length > before));
});

test("editing the address never selects on blur, Escape cancels, and Go opens without selecting", async () => {
  const picks: string[] = [];
  stub = installFetch(
    route((params) => {
      if (params.get("path") === "/mnt/nas/filmer") {
        return json(
          answer({
            path: "/mnt/nas/filmer",
            parent: "/mnt/nas",
            origins: false,
            entries: [entry("filmer", "/mnt/nas/filmer", { mount: false })],
            total: 1,
          }),
        );
      }
      return json(answer({ entries: [entry("mnt", "/mnt")], total: 1 }));
    }),
  );

  render(<PathBrowser value="" onChange={(path) => picks.push(path)} />);
  const edit = screen.getByRole("button", { name: "Edit folder path" });
  fireEvent.click(edit);

  let field = screen.getByRole<HTMLInputElement>("textbox", { name: "Folder path" });
  assert.equal(document.activeElement, field);
  assert.equal(field.value, "", "seeded with the chosen value, which is empty here");
  fireEvent.change(field, { target: { value: "/mnt/nas/filmer" } });
  fireEvent.blur(field);
  assert.deepEqual(picks, []);
  assert.equal(stub.calls.some((call) => paramsOf(call.url).has("path")), false);
  fireEvent.keyDown(field, { key: "Escape" });
  assert.equal(screen.queryByRole("textbox", { name: "Folder path" }), null);
  assert.equal(document.activeElement, edit);

  fireEvent.click(edit);
  field = screen.getByRole<HTMLInputElement>("textbox", { name: "Folder path" });
  fireEvent.change(field, { target: { value: "relative/path" } });
  fireEvent.click(screen.getByRole("button", { name: "Go" }));
  assert.match(screen.getByRole("alert").textContent ?? "", /absolute server path/);
  fireEvent.change(field, { target: { value: "/mnt/nas/filmer/" } });
  fireEvent.click(screen.getByRole("button", { name: "Go" }));
  const use = screen.getByRole<HTMLButtonElement>("button", { name: "Use this folder" });
  await waitFor(() => assert.equal(use.disabled, false));
  assert.deepEqual(picks, []);
  assert.equal(paramsOf(stub.calls.at(-1)?.url ?? "").get("path"), "/mnt/nas/filmer");
  fireEvent.click(use);
  assert.deepEqual(picks, ["/mnt/nas/filmer"]);
});

test("an unlisted typed path is selectable only after an explicit warning and confirmation", async () => {
  const picks: string[] = [];
  stub = installFetch(route((params) => {
    const path = params.get("path");
    return json(path === null ? answer() : answer({ path, origins: false, unreadable: "Folder not found" }));
  }));
  render(<PathBrowser value="" onChange={(path) => picks.push(path)} />);
  fireEvent.click(screen.getByRole("button", { name: "Edit folder path" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Folder path" }), { target: { value: "/mnt/new" } });
  fireEvent.click(screen.getByRole("button", { name: "Go" }));
  const use = await screen.findByRole("button", { name: "Use typed path" });
  assert.match(screen.getByRole("alert").textContent ?? "", /Folder not found/);
  assert.ok(screen.getByText(/This path was not verified/));
  assert.deepEqual(picks, []);
  fireEvent.click(use);
  assert.deepEqual(picks, ["/mnt/new"]);
});
