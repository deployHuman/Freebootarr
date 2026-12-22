/**
 * Shared fixtures for the UI tests.
 *
 * Nothing here imports a DOM or the testing library: `tests/dom.ts` owns the
 * browser globals and each interaction test imports it first.
 */

import { resetSharedApiCache } from "../lib/useApi";

export const FIXED_NOW = Date.parse("2026-12-04T12:00:00.000Z");

export interface FetchCall {
  url: string;
  method: string;
  body: unknown;
  init: RequestInit;
}

export type FetchHandler = (call: FetchCall) => Response | Promise<Response>;

export interface FetchStub {
  calls: FetchCall[];
  restore: () => void;
}

export function installFetch(handler: FetchHandler): FetchStub {
  // The shell's shared cache outlives a component; a test's stub must not.
  resetSharedApiCache();
  const original = globalThis.fetch;
  const calls: FetchCall[] = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    const body =
      typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : (init?.body ?? null);
    const call = { url, method, body, init: init ?? {} };
    calls.push(call);
    return handler(call);
  });

  return {
    calls,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

export function json(body: unknown, status = 200, statusText = ""): Response {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    statusText,
    headers: { "content-type": "application/json" },
  });
}

export function text(body: string, status = 200, statusText = ""): Response {
  return new Response(body, { status, statusText, headers: { "content-type": "text/plain" } });
}

export interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
}

export function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

/** Freeze `Date.now`; returns the restore function. */
export function freezeNow(now = FIXED_NOW): () => void {
  const original = Date.now;
  Date.now = () => now;
  return () => {
    Date.now = original;
  };
}

/** The shell fetches `/api/overview` on every page; tests answer it with this. */
export function overviewFixture(): Record<string, unknown> {
  return {
    schema: 7,
    decisions: {
      total: 4,
      byOutcome: { approved: 2, rejected: 2 },
      byMediaType: { tv: 4 },
      byGate: [],
      byReasonCode: [],
      latestAt: null,
      since: null,
    },
    events: { total: 4, latestId: 4, latestAt: null },
    policies: [],
    features: { ready: 5, partial: 1, planned: 2 },
    generatedAt: "2026-12-04T11:00:00.000Z",
  };
}

/** `GET /api/setup`, the checks the Settings overview shows. */
export function setupFixture(): Record<string, unknown> {
  return {
    firstRun: false,
    checks: [
      {
        id: "roots",
        ok: true,
        detail: "The download root and effective library roots are set and absolute.",
      },
      { id: "provider", ok: true, detail: "A download client is enabled." },
      { id: "site", ok: true, detail: "One site is enabled." },
      { id: "library", ok: true, detail: "One library row is recorded." },
      { id: "lookups", ok: false, detail: "No TMDB key is set; lookups that need it are off." },
    ],
    ready: true,
    next: null,
    search: { enabled: 1, direct: 0, generic: 1, unavailable: 0 },
  };
}

/** The Overview page's read; tests that render `/dashboard` answer it with this. */
export function dashboardFixture(): Record<string, unknown> {
  const series = Array.from({ length: 30 }, (_, index) => {
    const date = new Date(Date.UTC(2026, 10, 17 + index));
    const day = date.toISOString().slice(0, 10);
    const last = index === 29;
    return {
      day,
      decisions: {
        music: last ? 4 : index % 5 === 0 ? 1 : 0,
        movie: last ? 2 : 0,
        tv: last ? 1 : 0,
      },
      approved: {
        music: last ? 2 : 0,
        movie: last ? 1 : 0,
        tv: last ? 1 : 0,
      },
      wantedAdded: { music: last ? 2 : 0, movie: 0, tv: 0 },
      libraryAdded: { music: last ? 1 : 0, movie: 0, tv: 0 },
      grabs: last ? 3 : 0,
      importsCommitted: last ? 2 : 0,
      importedBytes: last ? 2_000_000_000 : 0,
    };
  });
  return {
    generatedAt: "2026-12-16T11:00:00.000Z",
    window: {
      key: "today",
      days: 1,
      since: "2026-12-15T23:00:00.000Z",
      until: "2026-12-16T11:00:00.000Z",
      timezone: "Europe/Stockholm",
    },
    releases: { evaluated: 12, approved: 5, filtered: 7 },
    media: {
      music: {
        evaluated: 6,
        approved: 3,
        filtered: 3,
        discovered: 2,
        wantedTotal: 8,
        wantedByState: { wanted: 5, found: 3 },
        libraryItems: 30,
        libraryBytes: 5_000_000_000,
      },
      movie: {
        evaluated: 4,
        approved: 1,
        filtered: 3,
        discovered: 1,
        wantedTotal: 2,
        wantedByState: { wanted: 2 },
        libraryItems: 15,
        libraryBytes: 3_000_000_000,
      },
      tv: {
        evaluated: 2,
        approved: 1,
        filtered: 1,
        discovered: 0,
        wantedTotal: 0,
        wantedByState: {},
        libraryItems: 5,
        libraryBytes: 1_000_000_000,
      },
    },
    grabs: { total: 3, byState: { finished: 2, queued: 1 } },
    imports: {
      total: 2,
      byState: { committed: 2 },
      committed: 2,
      failed: 0,
      refused: 0,
      files: 4,
      bytes: 2_000_000_000,
    },
    library: {
      items: 50,
      bytes: 9_000_000_000,
      byMediaType: {
        music: { items: 30, bytes: 5_000_000_000 },
        movie: { items: 15, bytes: 3_000_000_000 },
        tv: { items: 5, bytes: 1_000_000_000 },
      },
      added: { items: 2, bytes: 100_000_000 },
    },
    logs: {
      total: 40,
      errors: 1,
      warnings: 2,
      byLevel: { warn: 2, error: 1, info: 37 },
      modules: [
        { module: "core.import", errors: 1, warnings: 0 },
        { module: "core.downloads", errors: 0, warnings: 2 },
      ],
    },
    jobs: {
      running: true,
      enabled: 2,
      failed: 0,
      jobs: [
        {
          id: "rss-sync",
          label: "RSS sync",
          enabled: true,
          running: false,
          nextDue: null,
          lastStatus: "ok",
          lastFinishedAt: "2026-12-16T10:00:00.000Z",
          lastError: null,
        },
      ],
    },
    storage: [
      {
        path: "/library",
        kind: "library",
        mediaTypes: ["music", "movie", "tv"],
        items: 50,
        bytes: 9_000_000_000,
        accessible: true,
        freeBytes: 40_000_000_000,
        totalBytes: 100_000_000_000,
        lastScanAt: "2026-12-16T09:00:00.000Z",
        lastScanState: "done",
        lastScanWarnings: 0,
      },
    ],
    series,
  };
}

/**
 * A page that prints "undefined" or "NaN" is broken even when its layout looks
 * right; this is the cheap guard every page fixture runs.
 */
export function assertNoForbiddenText(): void {
  const rendered = document.body.textContent ?? "";
  if (/\bundefined\b/.test(rendered)) {
    throw new Error(`the page rendered "undefined":\n${rendered}`);
  }
  if (/\bNaN\b/.test(rendered)) {
    throw new Error(`the page rendered "NaN":\n${rendered}`);
  }
}

/** One page's worth of calls, all failing with the same message. */
export function failingHandler(message: string): FetchHandler {
  return () => json({ error: { message } }, 500);
}
