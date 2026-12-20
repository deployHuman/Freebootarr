import { window } from "./dom";

import React from "react";
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SettingsExport } from "../components/SettingsExport";
import { installFetch, json, type FetchCall, type FetchStub } from "./support";

let stub: FetchStub | null = null;
const originalCreate = URL.createObjectURL.bind(URL);
const originalRevoke = URL.revokeObjectURL.bind(URL);
const originalClick = (
  window.HTMLAnchorElement.prototype as unknown as {
    click: (this: HTMLElement) => void;
  }
).click;

afterEach(() => {
  cleanup();
  stub?.restore();
  stub = null;
  URL.createObjectURL = originalCreate;
  URL.revokeObjectURL = originalRevoke;
  window.HTMLAnchorElement.prototype.click = originalClick;
});

function stubDownloads(): void {
  URL.createObjectURL = () => "blob:backup-test";
  URL.revokeObjectURL = () => {};
  window.HTMLAnchorElement.prototype.click = function click() {};
}

function report(dryRun: boolean) {
  return {
    dryRun,
    level: "overrides",
    settings: { added: ["logs.level"], changed: [], unchanged: [], applied: dryRun ? [] : ["logs.level"] },
    providers: { added: [], changed: [], unchanged: [], applied: [] },
    integrations: { added: [], changed: [], unchanged: [], applied: [] },
    definitions: { added: [], changed: [], unchanged: [], applied: [] },
    warnings: [],
  };
}

function handler(
  routes: Record<string, (call: FetchCall) => Response>,
): (call: FetchCall) => Response {
  return (call) => {
    const key = `${call.method} ${call.url}`;
    const run = routes[key];
    if (run === undefined) throw new Error(`unexpected fetch: ${key}`);
    return run(call);
  };
}

test("overrides export downloads the portable settings document", async () => {
  stubDownloads();
  stub = installFetch(
    handler({
      "POST /api/backup/export": () =>
        json({
          format: "freebootarr.settings",
          version: 1,
          exportedAt: "2026-12-14T00:00:00.000Z",
          settings: { "logs.level": "debug" },
        }),
    }),
  );
  render(<SettingsExport />);
  fireEvent.click(screen.getByRole("button", { name: "Export settings" }));
  await screen.findByText(/1 overrides exported/);
  assert.equal(stub.calls.length, 1);
  assert.deepEqual(stub.calls[0]?.body, { level: "overrides" });
});

test("encrypted configuration export requires matching passphrases and sends them only in the request", async () => {
  stubDownloads();
  stub = installFetch(
    handler({
      "POST /api/backup/export": (call) => {
        assert.equal(JSON.stringify(call.body).includes("correct horse battery staple"), true);
        return json({
          format: "freebootarr.backup",
          version: 1,
          exportedAt: "2026-12-14T00:00:00.000Z",
          kdf: { name: "scrypt", salt: "c2FsdA==", N: 2, r: 1, p: 1, keyLen: 32 },
          cipher: { name: "aes-256-gcm", iv: "aXY=", tag: "dGFn" },
          ciphertext: "Y2lwaGVydGV4dA==",
        });
      },
    }),
  );
  render(<SettingsExport />);
  fireEvent.change(screen.getByLabelText("Backup level"), { target: { value: "configuration" } });
  const button = screen.getByRole("button", { name: "Export encrypted configuration" });
  assert.equal((button as HTMLButtonElement).disabled, true);
  fireEvent.change(screen.getByLabelText("Export passphrase"), {
    target: { value: "correct horse battery staple" },
  });
  fireEvent.change(screen.getByLabelText("Confirm passphrase"), {
    target: { value: "correct horse battery" },
  });
  assert.equal((button as HTMLButtonElement).disabled, true, "a mismatched confirmation must not export");
  fireEvent.change(screen.getByLabelText("Confirm passphrase"), {
    target: { value: "correct horse battery staple" },
  });
  assert.equal((button as HTMLButtonElement).disabled, false);
  fireEvent.click(button);
  await screen.findByText(/Encrypted configuration backup downloaded/);
  assert.deepEqual(stub.calls[0]?.body, {
    level: "configuration",
    passphrase: "correct horse battery staple",
  });
  assert.equal(document.body.textContent?.includes("correct horse battery staple"), false);
});

test("settings import previews, then applies only after the preview", async () => {
  const file = new File(
    [
      JSON.stringify({
        format: "freebootarr.settings",
        version: 1,
        settings: { "logs.level": "warn" },
      }),
    ],
    "settings.json",
    { type: "application/json" },
  );
  stub = installFetch(
    handler({
      "POST /api/backup/import": (call) => json(report((call.body as { dryRun?: boolean }).dryRun === true)),
    }),
  );
  render(<SettingsExport />);
  const apply = screen.getByRole<HTMLButtonElement>("button", { name: "Apply import" });
  assert.equal(apply.disabled, true);

  const input = screen.getByLabelText<HTMLInputElement>("Backup file");
  fireEvent.change(input, { target: { files: [file] } });
  await screen.findByText(/Sparse settings overrides/);
  await waitFor(() =>
    assert.equal(
      (screen.getByRole<HTMLButtonElement>("button", { name: "Preview import" })).disabled,
      false,
    ),
  );

  fireEvent.click(screen.getByRole("button", { name: "Preview import" }));
  await screen.findByText("Import preview");
  assert.equal((stub.calls[0]?.body as { dryRun: boolean }).dryRun, true);
  assert.match(document.body.textContent ?? "", /Settings: 1 added/);
  assert.equal(screen.getByRole<HTMLButtonElement>("button", { name: "Apply import" }).disabled, false);

  fireEvent.click(screen.getByRole("button", { name: "Apply import" }));
  await screen.findByText("Import applied.");
  assert.equal((stub.calls[1]?.body as { dryRun: boolean }).dryRun, false);
});

test("full state import sends the passphrase in a header and reports staging", async () => {
  const file = new File(
    ['{"format":"freebootarr.state","version":1}\nPAYLOAD'],
    "state.fbbak",
    { type: "application/octet-stream" },
  );
  stub = installFetch(
    handler({
      "POST /api/backup/state/import?dryRun=true": () =>
        json({
          dryRun: true,
          level: "full",
          summary: {
            createdAt: "2026-12-14T00:00:00.000Z",
            schemaVersion: 4,
            files: 2,
            bytes: 2048,
            omitted: ["artwork/ (artwork cache)"],
            environmentNotes: [],
            notes: ["Library media files are not included."],
          },
          staged: false,
          restartRequired: false,
        }),
    }),
  );
  render(<SettingsExport />);
  const input = screen.getByLabelText<HTMLInputElement>("Backup file");
  fireEvent.change(input, { target: { files: [file] } });
  await screen.findByText(/Full state archive/);
  fireEvent.change(screen.getByLabelText("Import passphrase"), {
    target: { value: "correct horse battery staple" },
  });
  await waitFor(() =>
    assert.equal(
      (screen.getByRole<HTMLButtonElement>("button", { name: "Preview import" })).disabled,
      false,
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "Preview import" }));
  await screen.findByText("State archive preview");
  const headers = stub.calls[0]?.init.headers as Record<string, string>;
  assert.equal(
    headers["x-freebootarr-backup-passphrase"],
    Buffer.from("correct horse battery staple", "utf8").toString("base64"),
  );
  assert.match(document.body.textContent ?? "", /2 files/);
  assert.match(document.body.textContent ?? "", /Restart Freebootarr/);
  assert.equal(document.body.textContent?.includes("correct horse battery staple"), false);
});
