import "./dom";

import React from "react";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { cleanup, render, screen, within } from "@testing-library/react";
import DiagnosticsPage from "../app/diagnostics/page";
import { assertNoForbiddenText, installFetch, json, overviewFixture, type FetchStub } from "./support";

let stub: FetchStub | null = null;

afterEach(() => {
  cleanup();
  stub?.restore();
  stub = null;
});

test("Diagnostics marks a pending migration and reports the SQLite version", async () => {
  const overview = overviewFixture();
  stub = installFetch((call) => {
    if (call.url === "/api/overview") return json(overview);
    if (call.url === "/api/features") return json({ features: [] });
    if (call.url === "/api/media") return json({ enabled: [] });
    if (call.url === "/api/diagnostics") {
      return json({
        system: {
          schema: 2,
          latestSchema: 3,
          migrations: [
            { version: 1, name: "initial schema", applied: true },
            { version: 2, name: "event log", applied: true },
            { version: 3, name: "grab ledger", applied: false },
          ],
          dbPath: "/state/app.db",
          stateDir: "/state",
          pending: true,
          sqliteVersion: "3.50.4",
        },
        decisions: overview.decisions,
        events: overview.events,
        unpack: {
          configured: "auto",
          tool: "/usr/local/bin/7zz",
          version: "7-Zip 24.09",
        },
        fingerprint: {
          configured: "fpcalc",
          enabled: true,
          path: "/usr/bin/fpcalc",
          version: "fpcalc version 1.5.1",
          reason: null,
        },
      });
    }
    throw new Error(`unexpected request: ${call.method} ${call.url}`);
  });

  render(<DiagnosticsPage />);

  assert.ok(await screen.findByText("3.50.4"));
  assert.ok(screen.getByText("2 of 3 applied"));
  assert.ok(screen.getByText("7-Zip 24.09"), "the unpacker version is the one it reported");
  assert.ok(screen.getByText("fpcalc version 1.5.1"), "the fingerprint tool version is reported");
  assert.ok(screen.getByText("/usr/bin/fpcalc"), "the resolved fingerprint path is reported");
  assert.match(screen.getByText("grab ledger").closest("tr")?.textContent ?? "", /pending/);
  assert.match(screen.getByText("event log").closest("tr")?.textContent ?? "", /applied/);
  assertNoForbiddenText();
});

test("Diagnostics names a missing fingerprint tool and why it could not run", async () => {
  const overview = overviewFixture();
  stub = installFetch((call) => {
    if (call.url === "/api/overview") return json(overview);
    if (call.url === "/api/features") return json({ features: [] });
    if (call.url === "/api/media") return json({ enabled: [] });
    if (call.url === "/api/diagnostics") {
      return json({
        system: {
          schema: 2,
          latestSchema: 2,
          migrations: [],
          dbPath: "/state/app.db",
          stateDir: "/state",
          pending: false,
          sqliteVersion: "3.50.4",
        },
        decisions: overview.decisions,
        events: overview.events,
        unpack: { configured: "none", tool: null, version: null },
        fingerprint: {
          configured: "fpcalc",
          enabled: true,
          path: null,
          version: null,
          reason: '`library.fingerprint_command` is "fpcalc", which was not found',
        },
      });
    }
    throw new Error(`unexpected request: ${call.method} ${call.url}`);
  });

  render(<DiagnosticsPage />);

  assert.ok(await screen.findByText(/which was not found/));
  const fingerprintCard = screen.getByRole("heading", { name: "Fingerprint" }).closest("section");
  assert.ok(fingerprintCard);
  assert.ok(within(fingerprintCard).getByText("not found"));
  assertNoForbiddenText();
});

test("Diagnostics reports the persistent metadata payload cache per provider", async () => {
  const overview = overviewFixture();
  stub = installFetch((call) => {
    if (call.url === "/api/overview") return json(overview);
    if (call.url === "/api/features") return json({ features: [] });
    if (call.url === "/api/media") return json({ enabled: [] });
    if (call.url === "/api/diagnostics") {
      return json({
        system: {
          schema: 8,
          latestSchema: 8,
          migrations: [],
          dbPath: "/state/app.db",
          stateDir: "/state",
          pending: false,
          sqliteVersion: "3.50.4",
        },
        decisions: overview.decisions,
        events: overview.events,
        unpack: { configured: "auto", tool: null, version: null },
        metadataCache: [
          {
            provider: "musicbrainz",
            entries: 412,
            bytes: 2_097_152,
            expired: 3,
            oldestFetchedAt: "2026-12-01T10:00:00.000Z",
            newestFetchedAt: "2026-12-16T12:00:00.000Z",
          },
        ],
      });
    }
    throw new Error(`unexpected request: ${call.method} ${call.url}`);
  });

  render(<DiagnosticsPage />);

  assert.ok(await screen.findByText("musicbrainz"));
  const card = screen.getByRole("heading", { name: "Metadata cache" }).closest("section");
  assert.ok(card);
  assert.ok(within(card).getByText("412"));
  assert.ok(within(card).getByText("2.0 MB"));
  assert.ok(within(card).getByText("3"));
  assertNoForbiddenText();
});
