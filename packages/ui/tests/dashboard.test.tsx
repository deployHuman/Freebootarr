import "./dom";

import React from "react";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import DashboardPage from "../app/dashboard/page";
import {
  assertNoForbiddenText,
  dashboardFixture,
  installFetch,
  json,
  overviewFixture,
  type FetchHandler,
  type FetchStub,
} from "./support";

let stub: FetchStub | null = null;

afterEach(() => {
  cleanup();
  stub?.restore();
  stub = null;
});

function pageHandler(respond: (call: Parameters<FetchHandler>[0]) => Response | null): FetchHandler {
  return (call) => {
    const response = respond(call);
    if (response !== null) return response;
    if (call.url === "/api/overview") return json(overviewFixture());
    if (call.url === "/api/features") return json({ counts: {}, features: [] });
    if (call.url === "/api/media") return json({ enabled: ["music", "movie", "tv"] });
    if (call.url === "/api/setup") return json({ firstRun: false });
    if (call.url.startsWith("/api/dashboard")) return json(dashboardFixture());
    if (call.url.startsWith("/api/events")) return json({ events: [] });
    throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
  };
}

test("the dashboard renders window totals, folders, health and no evaluator", async () => {
  stub = installFetch(
    pageHandler((call) => {
      if (call.url.startsWith("/api/events")) {
        return json({
          events: [
            {
              id: 1,
              at: "2026-12-16T10:30:00.000Z",
              type: "decision.recorded",
              actor: "core:engine",
              mediaType: "music",
              subjectKind: "release",
              subjectId: "rel-1",
              runId: null,
              payload: {},
            },
          ],
        });
      }
      return null;
    }),
  );

  render(<DashboardPage />);

  await screen.findByRole("heading", { name: "Dashboard", level: 1 });
  await screen.findAllByText("Releases evaluated");

  const releases = screen
    .getAllByText("Releases evaluated")
    .map((element) => element.closest(".stat"))
    .find((element) => element !== null);
  assert.match(releases?.textContent ?? "", /12/);
  assert.match(releases?.textContent ?? "", /5 approved · 7 filtered/);

  const musicTile = screen.getByText("Music discovered").closest(".stat");
  assert.match(musicTile?.textContent ?? "", /2/);
  assert.match(musicTile?.textContent ?? "", /8 wanted in total/);

  assert.ok(screen.getByRole("link", { name: "1 log error today" }).getAttribute("href") === "/logs");
  assert.equal(
    screen.getByRole("link", { name: "Open scheduled tasks" }).getAttribute("href"),
    "/settings?scope=shared&category=jobs",
  );
  assert.ok(screen.getByText("/library"), "the mapped folder is listed");
  assert.ok(screen.getByText("core.import"), "the log module breakdown is shown");
  assert.ok(screen.getByText("RSS sync"), "the scheduled tasks are shown");
  assert.ok(screen.getByText("decision.recorded"), "the latest events are shown");
  assert.equal(screen.queryByText("Evaluator"), null, "the decision-writing evaluator is gone");
  assertNoForbiddenText();
});

test("choosing a window refetches the summary and the chart metric switches", async () => {
  stub = installFetch(
    pageHandler((call) => {
      if (call.url === "/api/dashboard?window=7d") {
        const fixture = dashboardFixture();
        fixture.releases = { evaluated: 99, approved: 50, filtered: 49 };
        fixture.window = {
          key: "7d",
          days: 7,
          since: "2026-12-09T23:00:00.000Z",
          until: "2026-12-16T11:00:00.000Z",
          timezone: "Europe/Stockholm",
        };
        return json(fixture);
      }
      return null;
    }),
  );

  render(<DashboardPage />);
  await screen.findAllByText("Releases evaluated");
  assert.ok(screen.getByText("Releases evaluated by media type, per day"));

  fireEvent.click(screen.getByRole("button", { name: "7 days" }));

  await waitFor(() => {
    const stat = screen
      .getAllByText("Releases evaluated")
      .map((element) => element.closest(".stat"))
      .find((element) => element !== null);
    assert.match(stat?.textContent ?? "", /99/);
  });
  assert.ok(
    stub.calls.some((call) => call.url === "/api/dashboard?window=7d"),
    "the window choice is part of the read",
  );
  assert.match(document.body.textContent ?? "", /Totals cover in the last 7 days/);

  fireEvent.click(screen.getByRole("button", { name: "Imported size" }));
  assert.ok(screen.getByText("Bytes placed by committed imports, per day"));
  assert.match(document.body.textContent ?? "", /across 2 committed imports/);
  assertNoForbiddenText();
});

test("a failed overview read is an error note, not a blank page", async () => {
  stub = installFetch(
    pageHandler((call) =>
      call.url.startsWith("/api/dashboard")
        ? json({ error: { message: "the overview could not be read" } }, 500)
        : null,
    ),
  );

  render(<DashboardPage />);
  await screen.findByText(/the overview could not be read/);
  assert.ok(screen.getByRole("heading", { name: "Dashboard", level: 1 }));
});
