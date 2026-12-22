import "./dom";

import React from "react";
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import SettingsPage from "../app/settings/page";
import type { SettingsDescription } from "../lib/types";
import {
  assertNoForbiddenText,
  installFetch,
  json,
  overviewFixture,
  setupFixture,
  type FetchCall,
  type FetchStub,
} from "./support";

let stub: FetchStub | null = null;

afterEach(() => {
  cleanup();
  stub?.restore();
  stub = null;
});

function setting(
  overrides: Partial<SettingsDescription> & { key: string },
): SettingsDescription {
  return {
    value: null,
    default: null,
    isOverride: false,
    note: null,
    help: null,
    updatedAt: null,
    updatedBy: null,
    kind: "text",
    values: null,
    min: null,
    max: null,
    itemKind: null,
    opaque: false,
    group: "jobs",
    scope: "shared",
    unit: null,
    allowEmpty: false,
    minItems: null,
    ...overrides,
  };
}

function enabledSetting(key: string, value = true): SettingsDescription {
  return setting({ key, value, default: true, kind: "boolean" });
}

function intervalSetting(key: string, value = 900): SettingsDescription {
  return setting({
    key,
    value,
    default: 900,
    kind: "number",
    unit: "seconds",
    min: 60,
    max: 86_400,
  });
}

function settingsResponse(rows: SettingsDescription[]): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  const defaults: Record<string, unknown> = {};
  for (const entry of rows) {
    values[entry.key] = entry.value;
    defaults[entry.key] = entry.default;
  }
  return {
    settings: rows,
    values,
    defaults,
    leafKeys: rows.map((entry) => entry.key),
    actor: "test",
  };
}

interface State {
  jobs: unknown[];
  runs: unknown[];
  running: boolean;
  stoppedAt: string | null;
  settings: SettingsDescription[];
}

function baseHandler(state: State): (call: FetchCall) => Response {
  return (call) => {
    if (call.url === "/api/overview") return json(overviewFixture());
    if (call.url === "/api/setup") return json(setupFixture());
    if (call.url === "/api/features") {
      return json({ counts: { ready: 0, partial: 0, planned: 0 }, features: [] });
    }
    if (call.url === "/api/media") return json({ media: [], enabled: [], count: 0 });
    if (call.url === "/api/settings/history?limit=15") return json({ changes: [] });
    if (call.method === "GET" && call.url === "/api/settings") {
      return json(settingsResponse(state.settings));
    }
    if (call.url === "/api/jobs") {
      return json({ running: state.running, stoppedAt: state.stoppedAt, jobs: state.jobs });
    }
    if (call.url.startsWith("/api/jobs/runs")) {
      const url = new URL(call.url, "http://localhost");
      const jobId = url.searchParams.get("jobId");
      const limit = Number(url.searchParams.get("limit") ?? "50");
      const rows = state.runs.filter(
        (run) =>
          jobId === null ||
          (typeof run === "object" &&
            run !== null &&
            (run as { jobId?: unknown }).jobId === jobId),
      );
      return json({ runs: rows.slice(0, Number.isFinite(limit) ? limit : 50) });
    }
    throw new Error(`unexpected fetch: ${call.method} ${call.url}`);
  };
}

/** Jobs live under Downloads & import → Schedule; open it from the rail. */
async function openSchedule(): Promise<void> {
  const nav = await screen.findByRole("navigation", { name: "Settings categories" });
  fireEvent.click(within(nav).getByRole("button", { name: /^Downloads & import/ }));
}

function rssJob(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "rss-sync",
    label: "RSS sync",
    description: "Search every indexer.",
    schedule: { kind: "interval", everyMs: 900_000, cron: null },
    enabled: true,
    settings: {
      enabled: "jobs.rss_sync_enabled",
      intervalSeconds: "jobs.rss_sync_interval_seconds",
    },
    timeoutMs: null,
    nextDue: null,
    running: false,
    lastRun: null,
    ...overrides,
  };
}

test("an empty schedule names the fix instead of explaining the composition", async () => {
  const state: State = {
    jobs: [],
    runs: [],
    running: false,
    stoppedAt: null,
    settings: [
      enabledSetting("jobs.rss_sync_enabled"),
      intervalSetting("jobs.rss_sync_interval_seconds"),
    ],
  };
  stub = installFetch(baseHandler(state));

  const { container } = render(<SettingsPage />);
  await openSchedule();

  await screen.findByText("No jobs are registered");

  const text = (container.querySelector<HTMLElement>(".main")?.textContent ?? "").replace(/\s+/g, " ");

  assert.doesNotMatch(text, /cron secret/);
  assert.doesNotMatch(text, /none were wired/);
  assert.match(text, /Restart the server/);
  assert.doesNotMatch(text, /\/api\//);

  assertNoForbiddenText();
});

test("a scheduled job shows its cadence, and the cron language stays in a disclosure", async () => {
  const state: State = {
    jobs: [
      {
        id: "download-poll",
        label: "Download poll",
        description: "Poll the download client.",
        schedule: { kind: "cron", everyMs: null, cron: "*/15 * * * *" },
        enabled: true,
        settings: { enabled: "jobs.download_poll_enabled", intervalSeconds: null },
        timeoutMs: null,
        nextDue: "2026-12-04T12:15:00.000Z",
        running: false,
        lastRun: null,
      },
    ],
    runs: [],
    running: false,
    stoppedAt: null,
    settings: [enabledSetting("jobs.download_poll_enabled")],
  };
  stub = installFetch(baseHandler(state));

  const { container } = render(<SettingsPage />);
  await openSchedule();

  await screen.findByText("Download poll");

  const text = (container.querySelector<HTMLElement>(".main")?.textContent ?? "").replace(/\s+/g, " ");

  assert.match(text, /\*\/15 \* \* \* \*/);
  assert.match(text, /Reading a cadence/);
  assert.match(text, /times are UTC/);
  assert.doesNotMatch(text, /\/api\//);

  assertNoForbiddenText();
});

test("a disabled job is marked, and its next slot is absent", async () => {
  const state: State = {
    jobs: [rssJob({ enabled: false, nextDue: null })],
    runs: [],
    running: false,
    stoppedAt: null,
    settings: [
      enabledSetting("jobs.rss_sync_enabled", false),
      intervalSetting("jobs.rss_sync_interval_seconds"),
    ],
  };
  stub = installFetch(baseHandler(state));

  const { container } = render(<SettingsPage />);
  await openSchedule();

  const card = await screen.findByRole("region", { name: "RSS sync" });
  const toggle = within(card).getByRole("switch", { name: "RSS sync enabled" });
  assert.equal(toggle.getAttribute("aria-checked"), "false");
  assert.equal(toggle.textContent, "Disabled");
  fireEvent.click(within(card).getByRole("button", { name: "Show RSS sync details" }));
  assert.ok(within(card).getByRole("button", { name: "Run now" }));
  const text = (container.querySelector<HTMLElement>(".main")?.textContent ?? "").replace(/\s+/g, " ");
  assert.match(text, /Disabled/);
  assert.match(text, /1 disabled/);
  assertNoForbiddenText();
});

test("a job whose slot is a no-op says no handler is wired", async () => {
  const state: State = {
    jobs: [
      {
        id: "cleanup",
        label: "Cleanup",
        description: "Prune expired state.",
        schedule: { kind: "interval", everyMs: 3_600_000, cron: null },
        enabled: true,
        settings: {
          enabled: "jobs.cleanup_enabled",
          intervalSeconds: "jobs.cleanup_interval_seconds",
        },
        timeoutMs: null,
        nextDue: "2026-12-13T04:00:00.000Z",
        running: false,
        lastRun: {
          id: "run-cleanup",
          jobId: "cleanup",
          status: "ok",
          startedAt: "2026-12-13T03:00:00.000Z",
          finishedAt: "2026-12-13T03:00:00.050Z",
          durationMs: 50,
          error: null,
          summary: { wired: false },
        },
      },
    ],
    runs: [],
    running: false,
    stoppedAt: null,
    settings: [
      enabledSetting("jobs.cleanup_enabled"),
      intervalSetting("jobs.cleanup_interval_seconds", 3600),
    ],
  };
  stub = installFetch(baseHandler(state));

  const { container } = render(<SettingsPage />);
  await openSchedule();

  await screen.findByText("Cleanup");
  const text = (container.querySelector<HTMLElement>(".main")?.textContent ?? "").replace(/\s+/g, " ");
  assert.match(text, /no handler wired/);
  assertNoForbiddenText();
});

test("a job's recent runs open inside its own row", async () => {
  const state: State = {
    jobs: [rssJob()],
    runs: [
      {
        id: "run-rss",
        jobId: "rss-sync",
        status: "ok",
        startedAt: "2026-12-13T03:00:00.000Z",
        finishedAt: "2026-12-13T03:00:00.050Z",
        durationMs: 50,
        error: null,
        summary: { scanned: 4 },
      },
      {
        id: "run-other",
        jobId: "cleanup",
        status: "failed",
        startedAt: "2026-12-13T02:00:00.000Z",
        finishedAt: "2026-12-13T02:00:00.050Z",
        durationMs: 50,
        error: "other job failed",
        summary: null,
      },
    ],
    running: false,
    stoppedAt: null,
    settings: [
      enabledSetting("jobs.rss_sync_enabled"),
      intervalSetting("jobs.rss_sync_interval_seconds"),
    ],
  };
  stub = installFetch(baseHandler(state));

  render(<SettingsPage />);
  await openSchedule();

  const card = await screen.findByRole("region", { name: "RSS sync" });
  assert.equal(screen.queryByRole("heading", { name: "Run history" }), null);
  assert.equal(within(card).queryByText("Recent runs"), null);

  fireEvent.click(within(card).getByRole("button", { name: "Show RSS sync details" }));
  const runs = await within(card).findByRole("region", { name: "Recent runs for RSS sync" });
  assert.ok(within(runs).getByText("ok"));
  assert.equal(within(runs).queryByText("failed"), null);
  assert.ok(within(runs).getByText("1 value"));
  assert.ok(
    stub.calls.some(
      (call) => call.url === "/api/jobs/runs?jobId=rss-sync&limit=10",
    ),
  );
  assertNoForbiddenText();
});

test("starting the scheduler and running a job use the jobs routes", async () => {
  const state: State = {
    jobs: [rssJob()],
    runs: [],
    running: false,
    stoppedAt: null,
    settings: [
      enabledSetting("jobs.rss_sync_enabled"),
      intervalSetting("jobs.rss_sync_interval_seconds"),
    ],
  };
  stub = installFetch((call) => {
    if (call.method === "POST" && call.url === "/api/jobs/start") {
      state.running = true;
      return json({ running: true, stoppedAt: null, jobs: state.jobs });
    }
    if (call.method === "POST" && call.url === "/api/jobs/rss-sync/run") {
      return json({
        run: {
          id: "run-1",
          jobId: "rss-sync",
          status: "ok",
          startedAt: "2026-12-13T03:00:00.000Z",
          finishedAt: "2026-12-13T03:00:00.050Z",
          durationMs: 50,
          error: null,
          summary: null,
        },
      });
    }
    return baseHandler(state)(call);
  });

  render(<SettingsPage />);
  await openSchedule();

  const card = await screen.findByRole("region", { name: "RSS sync" });
  fireEvent.click(screen.getByRole("button", { name: "Start scheduler" }));
  await waitFor(() => {
    assert.ok(stub?.calls.some((call) => call.method === "POST" && call.url === "/api/jobs/start"));
  });
  await screen.findByRole("button", { name: "Stop scheduler" });

  fireEvent.click(within(card).getByRole("button", { name: "Show RSS sync details" }));
  fireEvent.click(within(card).getByRole("button", { name: "Run now" }));
  await waitFor(() => {
    assert.ok(
      stub?.calls.some((call) => call.method === "POST" && call.url === "/api/jobs/rss-sync/run"),
    );
  });
  assertNoForbiddenText();
});

test("a job switch saves through the Settings Save button", async () => {
  let sent: unknown = null;
  const state: State = {
    jobs: [rssJob()],
    runs: [],
    running: false,
    stoppedAt: null,
    settings: [
      enabledSetting("jobs.rss_sync_enabled"),
      intervalSetting("jobs.rss_sync_interval_seconds"),
    ],
  };
  stub = installFetch((call) => {
    if (call.method === "PATCH" && call.url === "/api/settings") {
      sent = (call.body as { updates: unknown }).updates;
      return json({
        changed: ["jobs.rss_sync_enabled"],
        settings: settingsResponse([
          enabledSetting("jobs.rss_sync_enabled", false),
          intervalSetting("jobs.rss_sync_interval_seconds"),
        ]).settings,
      });
    }
    return baseHandler(state)(call);
  });

  render(<SettingsPage />);
  await openSchedule();

  const toggle = await screen.findByRole("switch", { name: "RSS sync enabled" });
  fireEvent.click(toggle);
  const save = screen.getByRole("button", { name: /^Save/ });
  await waitFor(() => assert.equal(save.hasAttribute("disabled"), false));
  fireEvent.click(save);

  await waitFor(() =>
    assert.deepEqual(sent, [{ key: "jobs.rss_sync_enabled", value: false }]),
  );
  assertNoForbiddenText();
});

test("a job interval is picked as a day and saved in seconds", async () => {
  let sent: unknown = null;
  const state: State = {
    jobs: [rssJob()],
    runs: [],
    running: false,
    stoppedAt: null,
    settings: [
      enabledSetting("jobs.rss_sync_enabled"),
      intervalSetting("jobs.rss_sync_interval_seconds"),
    ],
  };
  stub = installFetch((call) => {
    if (call.method === "PATCH" && call.url === "/api/settings") {
      sent = (call.body as { updates: unknown }).updates;
      return json({
        changed: ["jobs.rss_sync_interval_seconds"],
        settings: settingsResponse([
          enabledSetting("jobs.rss_sync_enabled"),
          intervalSetting("jobs.rss_sync_interval_seconds", 86_400),
        ]).settings,
      });
    }
    return baseHandler(state)(call);
  });

  render(<SettingsPage />);
  await openSchedule();

  const card = await screen.findByRole("region", { name: "RSS sync" });
  fireEvent.click(within(card).getByRole("button", { name: "Show RSS sync details" }));
  const interval = (await within(card).findByLabelText<HTMLInputElement>("RSS sync interval"));
  assert.equal(interval.value, "15");
  assert.equal(
    (within(card).getByLabelText<HTMLSelectElement>("RSS sync interval unit")).value,
    "minutes",
  );
  act(() => interval.focus());
  fireEvent.click(await within(card).findByRole("button", { name: "1 day" }));
  const save = screen.getByRole("button", { name: /^Save/ });
  await waitFor(() => assert.equal(save.hasAttribute("disabled"), false));
  fireEvent.click(save);
  await waitFor(() =>
    assert.deepEqual(sent, [{ key: "jobs.rss_sync_interval_seconds", value: 86_400 }]),
  );
  assertNoForbiddenText();
});
