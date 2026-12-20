/**
 * End-to-end CLI tests against a `node:http` fake.
 *
 * The fake records the method, path, query and parsed body of every request, so
 * a test can assert the wire contract without a database or a real server.
 * `runCli` is imported rather than spawned: it keeps stdout, stderr and the
 * exit code observable as values, with no shell in between.
 */

import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runCli, type CliIo } from "../src/main.js";
import { ApiClient, DryRunError, readCapped } from "../src/client.js";
import { ApiError } from "../src/errors.js";
import { COMMANDS } from "../src/registry.js";
import { ParsedArgs } from "../src/command.js";
import { setupClientPathsCommand, setupLibrariesCommand } from "../src/commands/setup.js";

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
const DECISION_FILE = path.join(FIXTURES, "decision.json");
const CANDIDATE_FILE = path.join(FIXTURES, "candidate.json");
const DEFINITION_FILE = path.join(FIXTURES, "definition.json");
const PLUGIN_DIR = path.join(FIXTURES, "plugin");
const SETTINGS_FILE = path.join(FIXTURES, "settings.json");

/** The one plaintext the token fake ever hands out, so a leak is greppable. */
const ISSUED_SECRET = "fbk_0123456789ab_s3cr3t-not-a-real-token";

/** The public key id the encryption fake reports; it is safe to print. */
const ENCRYPTION_FINGERPRINT = "sha256:6f0c1d9a2b7e4358";
const NEXT_ENCRYPTION_FINGERPRINT = "sha256:0a9b8c7d6e5f4321";
const ENCRYPTION_KEY_FILE = "/var/lib/freebootarr/encryption.key";
/** A raw key no route returns; a table that prints named fields cannot leak it. */
const ENCRYPTION_KEY_MATERIAL = "9f2c7b1e4d6a8053b7c1e2f4a6d8b0c3e5f70912a4b6c8d0e";

/** The Jellyfin `setup libraries` cases talk to; the fake stands in for it. */
const JELLYFIN_URL = "http://jellyfin.lan:8096";
const JELLYFIN_KEY = "jellyfin-cli-fixture-key";

interface CapturedRequest {
  method: string;
  path: string;
  search: URLSearchParams;
  url: string;
  body: unknown;
  headers: Record<string, string | string[] | undefined>;
}

interface FakeResult {
  status?: number;
  body?: unknown;
  /** Raw response chunks for a streaming route; written in order, then ended. */
  chunks?: readonly string[];
  contentType?: string;
}

type Handler = (request: CapturedRequest) => FakeResult | Promise<FakeResult>;

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function decision(id: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    at: "2026-12-04T10:00:00.000Z",
    mediaType: "tv",
    subjectKind: "episode",
    subjectId: "show-1",
    subjectName: "Show",
    action: "grab",
    outcome: "rejected",
    gate: "quality_unknown",
    reasons: [
      { code: "quality_unknown", severity: "reject", message: "no quality", source: null },
    ],
    quality: { raterId: "test.rater", raterVersion: 1, rank: 2, label: "1080p" },
    components: { quality: 1 },
    score: 1,
    reason: null,
    runId: "run-1",
    ...overrides,
  };
}

function tasteBody(): Record<string, unknown> {
  return {
    genres: [
      { genre: "power metal", weight: 4.5, origin: "default" },
      { genre: "gothic", weight: 5, origin: "default" },
      { genre: "doom metal", weight: 1, origin: "extra" },
    ],
    seedArtists: ["27617f1f-2a7b-44df-b345-0aedde68d28a"],
    blockedArtists: [],
    extraGenres: ["doom metal"],
    excludeGenres: ["black metal"],
    genreTopN: 20,
    catalogue: [
      { id: "metal", label: "Metal", genres: ["power metal", "doom metal", "black metal"] },
    ],
  };
}

function candidateBody(status = "pending"): Record<string, unknown> {
  return {
    id: 1,
    source: "jellyfin",
    instanceId: "jellyfin-1",
    mediaType: "music",
    subjectKind: "artist",
    provider: "musicbrainz",
    subjectId: "27617f1f-2a7b-44df-b345-0aedde68d28a",
    mbid: "27617f1f-2a7b-44df-b345-0aedde68d28a",
    name: "Opeth",
    disambiguation: null,
    status,
    relation: status === "pending" ? "new" : status,
    reason: null,
    createdAt: "2026-12-13T00:00:00.000Z",
    updatedAt: "2026-12-13T00:00:00.000Z",
    decidedAt: status === "accepted" || status === "rejected" ? "2026-12-13T00:01:00.000Z" : null,
    decidedBy: status === "accepted" || status === "rejected" ? "ui:test" : null,
    evidence: [
      {
        userId: "user-1",
        itemId: "track-1",
        itemType: "track",
        itemName: "The Drapery Falls",
        albumName: "Blackwater Park",
        observedAt: "2026-12-13T00:00:00.000Z",
      },
    ],
  };
}

function candidateCounts(overrides: Record<string, number> = {}): Record<string, number> {
  return { pending: 0, accepted: 0, rejected: 0, ignored: 0, ...overrides };
}

function settingsBody(): Record<string, unknown> {
  const settings = [
    {
      key: "logging.level",
      value: "info",
      default: "info",
      isOverride: false,
      note: null,
      help: null,
      updatedAt: null,
      updatedBy: null,
    },
    {
      key: "min_score",
      value: 0.15,
      default: 0.15,
      isOverride: false,
      note: null,
      help: null,
      updatedAt: null,
      updatedBy: null,
    },
    {
      key: "media.movie.indexers.tiers",
      value: [],
      default: [],
      kind: "tiers",
      isOverride: false,
      note: null,
      help: null,
      updatedAt: null,
      updatedBy: null,
    },
  ];
  return {
    settings,
    values: { "logging.level": "info", min_score: 0.15, "media.movie.indexers.tiers": [] },
    defaults: { "logging.level": "info", min_score: 0.15, "media.movie.indexers.tiers": [] },
    leafKeys: settings.map((setting) => setting.key),
    actor: "ui:local",
  };
}

function pluginAnalysis(): Record<string, unknown> {
  return { findings: [], risk: "low", blocking: false, summary: [] };
}

function wantedItem(
  id: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    domainId: "music.release",
    mediaType: "music",
    subjectKind: "release",
    subjectId: "rel-1",
    subjectName: "Album",
    state: "wanted",
    reason: null,
    createdAt: "2026-12-04T10:00:00.000Z",
    updatedAt: "2026-12-04T10:00:00.000Z",
    runId: null,
    ...overrides,
  };
}

function discoverCard(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "movie:movie:tmdb:603",
    mediaType: "movie",
    subjectKind: "movie",
    provider: "tmdb",
    providerId: "603",
    subjectId: "tmdb:603",
    catalogKey: "movie:movie:tmdb:603",
    title: "The Matrix",
    originalTitle: "The Matrix",
    year: 1999,
    date: "1999-03-24",
    overview: "A hacker learns the truth.",
    posterPath: "/poster.jpg",
    backdropPath: "/backdrop.jpg",
    genreIds: [28, 878],
    genres: ["Action", "Science Fiction"],
    popularity: 80,
    voteAverage: 8.2,
    voteCount: 24000,
    originalLanguage: "en",
    state: "new",
    ...overrides,
  };
}

/** The document `POST /api/definitions` is handed; the route validates it. */
function definitionDocument(): Record<string, unknown> {
  return {
    version: 1,
    id: "stub-site",
    name: "Stub Site",
    protocol: "torrent",
    privacy: "public",
    baseUrl: "https://stub.example.test",
    capabilities: {
      modes: { search: true, movie: true },
      defaultLimit: 10,
      maxLimit: 50,
      categories: [2000],
    },
    request: { path: "/search?q={query}&limit={limit}&cat={categories}" },
    categories: [{ canonical: 2000, site: "movies" }],
    rows: {
      at: "data.results",
      fields: {
        title: { path: "name" },
        downloadUrl: { path: "link" },
        size: { path: "size", transform: "size" },
      },
    },
  };
}

/** The listing's row for one definition: enough to render it, not the document. */
function definitionSummary(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "stub-site",
    name: "Stub Site",
    protocol: "torrent",
    privacy: "public",
    modes: ["search", "movie"],
    categories: [2000],
    file: "/state/definitions/stub-site.json",
    ...overrides,
  };
}

function definitionRefusal(): Record<string, unknown> {
  return {
    field: "rows.fields.title",
    code: "missing-title",
    message: "rows.fields.title is required",
  };
}

function integrationInstance(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "jellyfin-1",
    kind: "jellyfin",
    name: "Jellyfin",
    baseUrl: "http://jellyfin.lan:8096",
    enabled: true,
    createdAt: "2026-12-04T10:00:00.000Z",
    createdBy: "ui:local",
    hasApiKey: true,
    source: "store",
    secretLabel: "API key",
    available: true,
    unavailableReason: null,
    ...overrides,
  };
}

function providerView(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "qbt-1",
    kind: "download-client",
    implementation: "qbittorrent",
    name: "qBittorrent",
    enabled: true,
    archived: false,
    settings: { baseUrl: "http://qbt.lan:8080", category: "tv" },
    available: true,
    unavailableReason: null,
    // The registry stores the mask beside the ciphertext; the fake mirrors it.
    secrets: { password: "••••f9bc" },
    hasSecrets: true,
    createdAt: "2026-12-04T10:00:00.000Z",
    updatedAt: "2026-12-04T10:00:00.000Z",
    archivedAt: null,
    ...overrides,
  };
}

function implementationView(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "qbittorrent",
    kind: "download-client",
    label: "qBittorrent",
    available: true,
    unavailableReason: null,
    adapter: "qbittorrent",
    settings: [
      { field: "baseUrl", kind: "url", required: true, help: "Absolute http or https URL." },
    ],
    secrets: [
      { field: "password", required: false, requiredWith: "username", help: "Web UI password." },
    ],
    defaults: {},
    protocol: "torrent",
    privacy: null,
    catalogueId: null,
    suggestedDomains: [],
    requiresDefinition: false,
    ...overrides,
  };
}

function qbitQueueItem(): Record<string, unknown> {
  return {
    id: "torrent-1",
    name: "Show.S01E01.1080p",
    state: "downloading",
    progress: 0.5,
    sizeBytes: 1024,
    seeds: 4,
    peers: 9,
  };
}

/** A listable token; the helper deliberately has no secret field. */
function token(id: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: `tok-${id}`,
    name: `token-${id}`,
    prefix: "fbk_0123456789ab",
    scopes: ["read"],
    createdAt: "2026-12-04T10:00:00.000Z",
    expiresAt: null,
    revokedAt: null,
    lastUsedAt: null,
    ...overrides,
  };
}

function pluginState(enabled = false): Record<string, unknown> {
  return {
    id: "org.example.rater",
    folder: "org.example.rater",
    enabled,
    installedAt: "2026-12-04T10:00:00.000Z",
    installedBy: "cli:local",
    activatedAt: enabled ? "2026-12-04T10:01:00.000Z" : null,
    activatedBy: enabled ? "cli:local" : null,
    manifestHash: "abc123",
    modified: false,
  };
}

function pluginHostStatus(
  id = "org.example.rater",
  state: "stopped" | "ready" = "stopped",
): Record<string, unknown> {
  return {
    id,
    state,
    code: null,
    reason: null,
    restarts: 0,
    since: state === "stopped" ? null : 1764835200000,
    registrations:
      state === "ready"
        ? [{ kind: "rater", id, version: 1, mediaType: "tv", ladder: ["1080p", "720p"] }]
        : [],
  };
}

function pluginEntry(enabled = true): Record<string, unknown> {
  return {
    folder: "org.example.rater",
    manifestPath: `${PLUGIN_DIR}/plugin.json`,
    status: "valid",
    manifest: {
      id: "org.example.rater",
      name: "Example rater",
      version: "1.0.0",
      coreApi: 1,
      kinds: ["rater"],
      mediaTypes: ["tv"],
      components: [],
      protocol: null,
      capabilities: { network: [], readPaths: [], writePaths: [], secrets: [], events: [] },
    },
    error: null,
    enabled,
    modified: false,
    risk: "low",
    blocking: false,
    findings: [],
    grants: { network: [], readPaths: [], writePaths: [], secrets: [], events: [] },
  };
}

function scanView(state: string): Record<string, unknown> {
  return {
    id: "scan-1",
    state,
    startedAt: "2026-12-01T00:00:00.000Z",
    finishedAt: state === "running" ? null : "2026-12-01T00:01:00.000Z",
    roots: [{ path: "/music", mediaType: "music", realPath: "/music", error: null }],
    mediaTypes: ["music"],
    fingerprint: false,
    warnings: [],
    counts: {
      total: 0,
      byConfidence: { confirmed: 0, possible: 0, unmatched: 0 },
      byAction: { adopt: 0, none: 0 },
      byMediaType: { music: 0, movie: 0, tv: 0 },
    },
    reason: null,
  };
}

function defaultHandler(request: CapturedRequest): FakeResult {
  const { method, path: route } = request;

  if (method === "GET" && route === "/health") {
    return { body: { ok: true, schema: 7, version: "0.1.0", commit: "deadbeef" } };
  }

  if (method === "GET" && route === "/api") {
    return {
      body: {
        name: "freebootarr-api",
        schema: 7,
        endpoints: [
          "/health",
          "/api/features",
          "/api/overview",
          "/api/diagnostics",
          "/api/policies",
          "/api/decisions",
          "/api/events",
          "/api/evaluate",
          "/api/settings",
          "/api/plugins",
          "/api/plugins/validate",
        ],
      },
    };
  }

  if (method === "GET" && route === "/api/features") {
    return {
      body: {
        counts: { ready: 1, partial: 0, planned: 1 },
        features: [
          {
            id: "overview",
            area: "monitor",
            label: "Overview",
            status: "ready",
            summary: "Counts and policy summary.",
          },
          {
            id: "wanted",
            area: "monitor",
            label: "Wanted list",
            status: "planned",
            summary: "Missing subjects.",
            blockedBy: "the subject model",
          },
        ],
      },
    };
  }

  if (method === "GET" && route === "/api/overview") {
    return {
      body: {
        schema: 7,
        decisions: {
          total: 2,
          byOutcome: { rejected: 2 },
          byMediaType: { tv: 2 },
          byGate: [{ gate: "quality_unknown", count: 2 }],
          byReasonCode: [{ code: "quality_unknown", count: 2 }],
          latestAt: "2026-12-04T10:00:00.000Z",
          since: null,
        },
        events: { total: 3, latestId: 3, latestAt: "2026-12-04T10:00:00.000Z" },
        policies: [
          {
            mediaType: "tv",
            activeRater: "test.rater",
            raters: [{ id: "test.rater", version: 1, priority: 0 }],
            scorers: [],
            validators: [],
          },
        ],
        features: { ready: 1, partial: 0, planned: 1 },
        generatedAt: "2026-12-04T10:00:00.000Z",
      },
    };
  }

  if (method === "GET" && route === "/api/dashboard") {
    const media = (evaluated: number) => ({
      evaluated,
      approved: evaluated,
      filtered: 0,
      discovered: 0,
      wantedTotal: 0,
      wantedByState: {},
      libraryItems: 0,
      libraryBytes: 0,
    });
    return {
      body: {
        generatedAt: "2026-12-04T10:00:00.000Z",
        window: {
          key: "today",
          days: 1,
          since: "2026-12-04T00:00:00.000Z",
          until: "2026-12-04T10:00:00.000Z",
          timezone: "UTC",
        },
        releases: { evaluated: 2, approved: 2, filtered: 0 },
        media: { music: media(1), movie: media(0), tv: media(1) },
        grabs: { total: 1, byState: { finished: 1 } },
        imports: {
          total: 1,
          byState: { committed: 1 },
          committed: 1,
          failed: 0,
          refused: 0,
          files: 1,
          bytes: 100,
        },
        library: {
          items: 1,
          bytes: 100,
          byMediaType: {
            music: { items: 1, bytes: 100 },
            movie: { items: 0, bytes: 0 },
            tv: { items: 0, bytes: 0 },
          },
          added: { items: 1, bytes: 100 },
        },
        logs: {
          total: 2,
          errors: 0,
          warnings: 1,
          byLevel: { warn: 1, info: 1 },
          modules: [{ module: "core.downloads", errors: 0, warnings: 1 }],
        },
        jobs: { running: true, enabled: 1, failed: 0, jobs: [] },
        storage: [
          {
            path: "/library",
            kind: "library",
            mediaTypes: ["music", "movie", "tv"],
            items: 1,
            bytes: 100,
            accessible: true,
            freeBytes: 1000,
            totalBytes: 2000,
            lastScanAt: null,
            lastScanState: null,
            lastScanWarnings: null,
          },
        ],
        series: [
          {
            day: "2026-12-04",
            decisions: { music: 1, movie: 0, tv: 1 },
            approved: { music: 1, movie: 0, tv: 1 },
            wantedAdded: { music: 0, movie: 0, tv: 0 },
            libraryAdded: { music: 0, movie: 0, tv: 0 },
            grabs: 1,
            importsCommitted: 1,
            importedBytes: 100,
          },
        ],
      },
    };
  }

  if (method === "GET" && route === "/api/diagnostics") {
    return {
      body: {
        system: {
          schema: 7,
          latestSchema: 7,
          migrations: [{ version: 1, name: "initial" }],
          dbPath: "/state/app.db",
          stateDir: "/state",
          pending: false,
        },
        decisions: { total: 2, byOutcome: {}, byMediaType: {}, byGate: [], byReasonCode: [], latestAt: null, since: null },
        events: { total: 3, latestId: 3, latestAt: null },
      },
    };
  }

  if (method === "GET" && route === "/api/policies") {
    return {
      body: {
        policies: [
          {
            mediaType: "tv",
            activeRater: "test.rater",
            raters: [{ id: "test.rater", version: 1, priority: 0 }],
            scorers: [{ id: "test.scorer", version: 1, component: "quality", priority: 0 }],
            validators: [{ id: "test.validator", version: 1, priority: 0 }],
          },
          {
            mediaType: "movie",
            activeRater: null,
            raters: [],
            scorers: [],
            validators: [],
          },
        ],
      },
    };
  }

  if (method === "GET" && route === "/api/decisions") {
    return { body: { decisions: [decision(42), decision(43)] } };
  }

  if (method === "POST" && route === "/api/decisions") {
    return { status: 201, body: { decision: decision(100, asRecord(request.body)) } };
  }

  const decisionMatch = /^\/api\/decisions\/([^/]+)$/.exec(route);
  if (method === "GET" && decisionMatch !== null) {
    const id = Number(decisionMatch[1]);
    if (id === 42) return { body: { decision: decision(42) } };
    return { status: 404, body: { error: { message: "decision not found" } } };
  }

  if (method === "GET" && route === "/api/events") {
    return {
      body: {
        events: [
          {
            id: 3,
            at: "2026-12-04T10:00:00.000Z",
            type: "settings.changed",
            actor: "ui:local",
            mediaType: null,
            subjectKind: null,
            subjectId: null,
            runId: null,
            payload: { key: "logging.level" },
          },
        ],
      },
    };
  }

  if (method === "POST" && route === "/api/evaluate") {
    const input = asRecord(request.body);
    const rating = {
      raterId: "test.rater",
      raterVersion: 1,
      rank: 2,
      label: "1080p",
      components: { quality: 1 },
    };
    const validation = { outcome: "approved", gate: null, reasons: [] };
    if (input.record === true) {
      return {
        status: 201,
        body: {
          decision: decision(101, {
            mediaType: input.mediaType,
            subjectKind: input.subjectKind,
            subjectId: input.subjectId,
            outcome: "approved",
            gate: null,
          }),
          rating,
          validation,
        },
      };
    }
    return { body: { rating, validation } };
  }

  if (method === "GET" && route === "/api/settings/history") {
    return {
      body: {
        changes: [
          {
            id: 1,
            at: "2026-12-04T10:00:00.000Z",
            by: "ui:local",
            key: "logging.level",
            before: "info",
            after: "debug",
            note: null,
          },
        ],
      },
    };
  }

  if (method === "POST" && route === "/api/backup/export") {
    const body = asRecord(request.body);
    if (body.level === "overrides") {
      return {
        body: {
          format: "freebootarr.settings",
          version: 1,
          exportedAt: "2026-12-05T00:00:00.000Z",
          settings: { "logs.level": "debug" },
        },
      };
    }
    return {
      body: {
        format: "freebootarr.backup",
        version: 1,
        exportedAt: "2026-12-05T00:00:00.000Z",
        kdf: { name: "scrypt", salt: "c2FsdA==", N: 2, r: 1, p: 1, keyLen: 32 },
        cipher: { name: "aes-256-gcm", iv: "aXY=", tag: "dGFn" },
        ciphertext: "Y2lwaGVydGV4dA==",
      },
    };
  }

  if (method === "POST" && route === "/api/backup/import") {
    const body = asRecord(request.body);
    const dryRun = body.dryRun === true;
    return {
      body: {
        dryRun,
        level: "overrides",
        settings: {
          added: ["logs.level"],
          changed: [],
          unchanged: [],
          applied: dryRun ? [] : ["logs.level"],
        },
        providers: { added: [], changed: [], unchanged: [], applied: [] },
        integrations: { added: [], changed: [], unchanged: [], applied: [] },
        definitions: { added: [], changed: [], unchanged: [], applied: [] },
        warnings: [],
      },
    };
  }

  if (method === "POST" && route === "/api/backup/state/import") {
    const dryRun = request.search.get("dryRun") === "true";
    return {
      body: {
        dryRun,
        level: "full",
        summary: {
          createdAt: "2026-12-14T00:00:00.000Z",
          schemaVersion: 4,
          files: 2,
          bytes: 1234,
          omitted: ["artwork/ (artwork cache)"],
          environmentNotes: [],
          notes: [],
        },
        staged: !dryRun,
        restartRequired: !dryRun,
      },
    };
  }

  if (method === "GET" && route === "/api/settings/export") {
    return {
      body: {
        format: "freebootarr.settings",
        version: 1,
        exportedAt: "2026-12-05T00:00:00.000Z",
        settings: { "logs.level": "debug" },
      },
    };
  }

  if (method === "POST" && route === "/api/settings/apply") {
    const body = asRecord(request.body);
    const settings = asRecord(body.settings);
    const keys = Object.keys(settings);
    const dryRun = request.search.get("dryRun") === "true";
    return { body: { dryRun, added: keys, changed: [], unchanged: [], applied: dryRun ? [] : keys } };
  }

  if (method === "GET" && route === "/api/settings") {
    return { body: settingsBody() };
  }

  if (method === "PATCH" && route === "/api/settings") {
    const body = asRecord(request.body);
    const updates = Array.isArray(body.updates) ? body.updates : [];
    const changed = updates
      .map((update) => asRecord(update).key)
      .filter((key): key is string => typeof key === "string");
    return { body: { changed, settings: asRecord(settingsBody()).settings } };
  }

  const settingResetMatch = /^\/api\/settings\/([^/]+)$/.exec(route);
  if (method === "DELETE" && settingResetMatch !== null) {
    const key = decodeURIComponent(settingResetMatch[1] ?? "");
    return { body: { reset: true, key, settings: asRecord(settingsBody()).settings } };
  }

  if (method === "GET" && route === "/api/taste/inbox") {
    return {
      body: {
        candidates: [candidateBody()],
        counts: candidateCounts({ pending: 1 }),
        relations: { new: 1, accepted: 0, "in-taste": 0, blocked: 0, rejected: 0, ignored: 0 },
        mediaCounts: { music: 1, movie: 0, tv: 0 },
        page: { limit: 100, offset: 0, total: 1, returned: 1 },
      },
    };
  }

  const candidateDecisionMatch = /^\/api\/taste\/inbox\/(\d+)\/(accept|reject)$/.exec(route);
  if (method === "POST" && candidateDecisionMatch !== null) {
    const status = candidateDecisionMatch[2] === "accept" ? "accepted" : "rejected";
    return {
      body: {
        candidate: candidateBody(status),
        changed: true,
        counts: candidateCounts({ [status]: 1 }),
      },
    };
  }

  if (method === "GET" && route === "/api/taste") {
    return { body: tasteBody() };
  }

  if (method === "PATCH" && (route === "/api/taste" || route === "/api/taste/genres")) {
    return { body: { changed: ["preferred_genres"], ...tasteBody() } };
  }

  if (method === "GET" && route === "/api/taste/artists") {
    const mbid = request.search.get("mbid");
    if (mbid !== null) {
      return {
        body: {
          artist: {
            mbid,
            name: "Opeth",
            type: "Group",
            area: "SE",
            genres: ["progressive metal"],
            tags: ["progressive metal"],
          },
        },
      };
    }
    return {
      body: {
        provider: "musicbrainz",
        artists: [
          {
            mbid: "27617f1f-2a7b-44df-b345-0aedde68d28a",
            name: "Opeth",
            sortName: "Opeth",
            disambiguation: null,
            type: "Group",
            score: 100,
            confidence: 1,
            provider: "musicbrainz",
          },
        ],
      },
    };
  }

  if (method === "POST" && route === "/api/taste/artists") {
    const role = asRecord(request.body).role;
    const seed = role === "seed" ? ["27617f1f-2a7b-44df-b345-0aedde68d28a"] : [];
    const blocked = role === "blocked" ? ["9acaf734-b380-4c48-954c-a2cf1d7990a9"] : [];
    return {
      body: {
        added: true,
        changed: [role === "seed" ? "seed_artists" : "blocked_artists"],
        seed_artists: seed,
        blocked_artists: blocked,
      },
    };
  }

  const tasteArtistMatch = /^\/api\/taste\/artists\/(seed|blocked)\/([^/]+)$/.exec(route);
  if (method === "DELETE" && tasteArtistMatch !== null) {
    return {
      body: {
        removed: true,
        changed: [tasteArtistMatch[1] === "seed" ? "seed_artists" : "blocked_artists"],
        seed_artists: [],
        blocked_artists: [],
      },
    };
  }

  if (method === "GET" && route === "/api/logs/stats") {
    return { body: { byLevel: { info: 1 }, byModule: { "core.test": 1 }, total: 1 } };
  }

  if (method === "GET" && route === "/api/logs") {
    return {
      body: {
        logs: [
          {
            at: "2026-12-04T10:00:00.000Z",
            level: "info",
            module: "core.test",
            message: "hello",
            source: { file: "src/x.ts", line: 1, method: "run" },
          },
        ],
      },
    };
  }

  if (method === "GET" && route === "/api/plugins/host") {
    return { body: { plugins: [pluginHostStatus()] } };
  }

  if (method === "GET" && route === "/api/plugins") {
    return { body: { dir: PLUGIN_DIR, plugins: [pluginEntry()] } };
  }

  if (method === "POST" && route === "/api/plugins") {
    return { status: 201, body: { plugin: pluginState(), analysis: pluginAnalysis() } };
  }

  if (method === "POST" && route === "/api/plugins/validate") {
    return { body: { valid: true, manifest: { id: "org.example.rater" } } };
  }

  const pluginHostMatch = /^\/api\/plugins\/([^/]+)\/(run|stop|host)$/.exec(route);
  if (pluginHostMatch !== null) {
    const id = decodeURIComponent(pluginHostMatch[1] ?? "");
    const action = pluginHostMatch[2];
    if (action === "host" && method === "GET") {
      return { body: { status: pluginHostStatus(id) } };
    }
    if (action === "run" && method === "POST") {
      return { status: 201, body: { status: pluginHostStatus(id, "ready") } };
    }
    if (action === "stop" && method === "POST") {
      return { body: { status: pluginHostStatus(id) } };
    }
  }

  const pluginActionMatch = /^\/api\/plugins\/([^/]+)\/(activate|deactivate|analysis)$/.exec(route);
  if (pluginActionMatch !== null) {
    const id = decodeURIComponent(pluginActionMatch[1] ?? "");
    const action = pluginActionMatch[2];
    if (action === "activate" && method === "POST") {
      return { body: { plugin: pluginState(true), analysis: pluginAnalysis() } };
    }
    if (action === "deactivate" && method === "POST") {
      return { body: { plugin: pluginState(false) } };
    }
    if (action === "analysis" && method === "GET") {
      return {
        body: {
          id,
          folder: id,
          enabled: true,
          modified: false,
          manifest: asRecord(pluginEntry()).manifest,
          analysis: pluginAnalysis(),
        },
      };
    }
  }

  const pluginRemoveMatch = /^\/api\/plugins\/([^/]+)$/.exec(route);
  if (method === "DELETE" && pluginRemoveMatch !== null) {
    const id = decodeURIComponent(pluginRemoveMatch[1] ?? "");
    return {
      body: { removed: { id, folder: id, forced: request.search.get("force") === "true" } },
    };
  }

  if (method === "GET" && route === "/api/discover") {
    return {
      body: {
        media: request.search.get("media") ?? "movie",
        shelves: [
          {
            id: "trending",
            label: "Trending movies",
            description: "What people are watching this week.",
            cards: [discoverCard()],
            error: null,
            stale: false,
          },
        ],
        genres: [{ id: 28, name: "Action" }],
        selectedGenre: null,
        region: "",
        language: "en-US",
        tvWantDefault: "latest",
        generatedAt: "2026-12-04T10:00:00.000Z",
        provider: { available: true, reason: null },
      },
    };
  }

  if (method === "GET" && route === "/api/discover/shelf") {
    const page = Number(request.search.get("page") ?? "1");
    return {
      body: {
        media: request.search.get("media") ?? "movie",
        shelfId: request.search.get("shelf") ?? "trending",
        label: "Trending movies",
        description: "Most viewed and searched on TMDB worldwide this week.",
        cards: [discoverCard()],
        error: null,
        stale: false,
        page,
        totalPages: 2,
        hasMore: page < 2,
        genres: [{ id: 28, name: "Action" }],
        selectedGenre: null,
        region: "",
        language: "en-US",
        generatedAt: "2026-12-04T10:00:00.000Z",
        provider: { available: true, reason: null },
      },
    };
  }

  if (method === "GET" && route === "/api/discover/search") {
    return {
      body: {
        media: request.search.get("media") ?? "movie",
        query: request.search.get("q") ?? "",
        selectedGenre: null,
        cards: [discoverCard()],
        page: 1,
        totalPages: 1,
        hasMore: false,
        generatedAt: "2026-12-04T10:00:00.000Z",
        provider: { available: true, reason: null },
      },
    };
  }

  if (method === "POST" && route === "/api/discover/availability") {
    const body = asRecord(request.body);
    const media = body.media === "tv" ? "tv" : "movie";
    return {
      body: {
        media,
        tmdbId: String(body.tmdbId),
        catalogKey: media === "tv" ? "tv:series:tmdb:1399" : "movie:movie:tmdb:603",
        title: media === "tv" ? "Game of Thrones" : "The Matrix",
        releaseDate: media === "tv" ? "2011-04-17" : "1999-03-31",
        released: true,
        outcome: "below-quality",
        items: [{
          season: media === "tv" ? 1 : null,
          subjectId: media === "tv" ? "tmdb:1399:s1" : "tmdb:603",
          subjectName: media === "tv" ? "Game of Thrones S1" : "The Matrix (1999)",
          outcome: "below-quality",
          considered: 1,
          approved: 0,
          rejected: 1,
          deferred: 0,
          candidates: [{
            indexerId: "torznab-a",
            indexerName: "Site A",
            guid: "guid-1",
            infoHash: null,
            title: "The.Matrix.1999.GRP",
            sizeBytes: 1_000_000_000,
            seeders: 5,
            quality: {},
            rating: { label: "Unknown", rank: -1 },
            outcome: "rejected",
            gate: "quality_unknown",
            reason: "quality could not be determined from the candidate",
            grabbed: null,
            inClient: false,
          }],
          note: null,
        }],
        note: null,
        generatedAt: "2026-12-04T10:00:00.000Z",
      },
    };
  }

  if (method === "POST" && route === "/api/discover/fetch") {
    const body = asRecord(request.body);
    const applied = body.dryRun === false;
    return {
      status: applied ? 201 : 200,
      body: {
        dryRun: !applied,
        decisionId: applied ? 7 : null,
        overrideUsed: body.override === true,
        preview: {
          title: "The.Matrix.1999.GRP",
          qualityLabel: "Unknown",
          approved: false,
          overrideRequired: true,
          gate: "quality_unknown",
          reason: "quality could not be determined from the candidate",
          grabbed: null,
          inClient: false,
        },
        grab: applied
          ? {
              id: "grab-1",
              state: "downloading",
              clientId: "client-1",
              clientItemId: "item-1",
              endReason: null,
              decisionId: 7,
            }
          : null,
        wantedId: "movie-1",
        catalogKey: "movie:movie:tmdb:603",
      },
    };
  }

  if (method === "GET" && route === "/api/discover/music") {
    return {
      body: {
        runId: "music-run",
        generatedAt: "2026-12-04T10:00:00.000Z",
        cards: [{
          subjectId: "release-1", catalogKey: "music:release:release-1",
          title: "Test Record", score: 4, tasteMatch: true, explanation: "Scored on chart placement.", coverId: null,
        }],
      },
    };
  }

  if (method === "GET" && route === "/api/discover/details") {
    return {
      body: {
        catalogKey: request.search.get("catalogKey"), title: "The Matrix", year: 1999,
        overview: "A hacker learns the truth.", genres: ["Action"], runtimeMinutes: 136,
        cast: [{ name: "Keanu Reeves", character: "Neo" }], imdbId: "tt0133093",
        ratings: [{ source: "IMDb", value: 8.7, scale: 10 }], ratingsWarning: null,
      },
    };
  }

  if (method === "POST" && route === "/api/discover/want") {
    const body = asRecord(request.body);
    const media = body.media === "tv" ? "tv" : "movie";
    const catalogKey = media === "tv" ? "tv:series:tmdb:1399" : "movie:movie:tmdb:603";
    const policy = {
      catalogKey,
      mediaType: media,
      subjectKind: media === "tv" ? "series" : "movie",
      subjectId: media === "tv" ? "tmdb:1399" : "tmdb:603",
      tracking: media === "tv" ? (body.mode === "all" ? "all" : "future") : "all",
      favourite: false,
      priority: 0,
      origin: "manual",
      reason: "wanted from Discover",
      createdAt: "2026-12-04T10:00:00.000Z",
      updatedAt: "2026-12-04T10:00:00.000Z",
      updatedBy: "ui:local",
    };
    return {
      body: {
        media,
        tmdbId: String(body.tmdbId),
        catalogKey,
        title: media === "tv" ? "Game of Thrones" : "The Matrix",
        year: media === "tv" ? 2011 : 1999,
        mode: media === "tv" ? (body.mode ?? "latest") : null,
        tracking: policy.tracking,
        seasons: media === "tv" ? [1] : [],
        policy,
        before: null,
        metadata: {
          catalogKey,
          mediaType: media,
          subjectKind: media === "tv" ? "series" : "movie",
          subjectId: media === "tv" ? "tmdb:1399" : "tmdb:603",
          name: media === "tv" ? "Game of Thrones" : "The Matrix",
          sortName: null,
          year: media === "tv" ? 2011 : 1999,
          overview: null,
          provider: "tmdb",
          providerId: media === "tv" ? "1399" : "603",
          poster: null,
          backdrop: null,
          state: "online",
          updatedAt: "2026-12-04T10:00:00.000Z",
        },
        items: [wantedItem(media === "tv" ? "tv-1" : "movie-1", {
          domainId: media === "tv" ? "tv.episode" : "movie.feature",
          mediaType: media,
          subjectKind: media === "tv" ? "episode" : "movie",
          subjectId: media === "tv" ? "tmdb:1399:s1" : "tmdb:603",
        })],
        created: 1,
        createdIds: [media === "tv" ? "tv-1" : "movie-1"],
      },
    };
  }

  if (method === "POST" && route === "/api/discover/dismiss") {
    const body = asRecord(request.body);
    const media = body.media === "tv" ? "tv" : "movie";
    const catalogKey = media === "tv" ? "tv:series:tmdb:1399" : "movie:movie:tmdb:603";
    return {
      body: {
        media,
        tmdbId: String(body.tmdbId),
        catalogKey,
        title: media === "tv" ? "Game of Thrones" : "The Matrix",
        dismissed: true,
        policy: {
          catalogKey,
          mediaType: media,
          subjectKind: media === "tv" ? "series" : "movie",
          subjectId: media === "tv" ? "tmdb:1399" : "tmdb:603",
          tracking: "never",
          favourite: false,
          priority: 0,
          origin: "manual",
          reason: "not interested from Discover",
          createdAt: "2026-12-04T10:00:00.000Z",
          updatedAt: "2026-12-04T10:00:00.000Z",
          updatedBy: "ui:local",
        },
        before: null,
      },
    };
  }

  if (method === "GET" && route === "/api/wanted/domains") {
    return {
      body: {
        domains: [
          {
            id: "music.release",
            mediaType: "music",
            subjectKind: "release",
            label: "Music releases",
            description: "Albums to look for.",
            unit: "release",
            sources: [],
            sourceCount: 0,
            hasSources: false,
            ownership: "not wired",
            note: "no sources configured",
            counts: { total: 1, byState: { wanted: 1 } },
          },
        ],
        states: ["wanted", "found", "grabbed", "imported", "ignored"],
        transitions: { wanted: ["found", "ignored"] },
        actor: "ui:local",
      },
    };
  }

  if (method === "POST" && route === "/api/wanted/run") {
    return {
      body: {
        report: {
          runId: "run-1",
          domainId: "music.release",
          mediaType: "music",
          startedAt: "2026-12-04T10:00:00.000Z",
          finishedAt: "2026-12-04T10:00:01.000Z",
          durationMs: 1000,
          floor: 0.15,
          considered: 0,
          published: 0,
          belowFloor: 0,
          rejected: 0,
          deferred: 0,
          promoted: 0,
          weights: {},
          byGate: {},
          byReason: {},
          sources: [],
          errors: [],
          note: "no sources configured",
        },
      },
    };
  }

  if (method === "GET" && route === "/api/wanted") {
    return { body: { items: [wantedItem("wanted-1")] } };
  }

  if (method === "POST" && route === "/api/wanted") {
    const body = asRecord(request.body);
    return {
      status: 201,
      body: {
        item: wantedItem("wanted-2", {
          subjectId: body.subjectId,
          subjectName: body.subjectName,
          ...(body.quality === undefined ? {} : { quality: body.quality }),
        }),
        created: true,
      },
    };
  }

  const wantedAcquireMatch = /^\/api\/wanted\/([^/]+)\/acquire$/.exec(route);
  if (method === "POST" && wantedAcquireMatch !== null) {
    const body = asRecord(request.body);
    return {
      body: {
        report: {
          wired: true,
          runId: "acquire-run-1",
          dryRun: body.dryRun !== false,
          totals: { processed: 1, grabbed: 0, previewed: 1, noMatch: 0, refused: 0, errors: 0, skipped: 0 },
          items: [
            {
              wantedId: decodeURIComponent(wantedAcquireMatch[1] ?? ""),
              subjectId: "deezer:1",
              subjectName: "The Band — Blue Album",
              mediaType: "music",
              outcome: "preview",
              reason: "would grab",
              considered: 1,
              approved: 1,
              rejected: 0,
              deferred: 0,
              decisionId: null,
              grabId: null,
              release: "The Band - Blue Album [FLAC]",
              selected: null,
              candidates: [],
            },
          ],
        },
      },
    };
  }

  const wantedGrabMatch = /^\/api\/wanted\/([^/]+)\/grab$/.exec(route);
  if (method === "POST" && wantedGrabMatch !== null) {
    const body = asRecord(request.body);
    const dryRun = body.dryRun !== false;
    const candidate = asRecord(body.candidate);
    return {
      status: dryRun ? 200 : 201,
      body: {
        dryRun,
        decisionId: dryRun ? null : 77,
        overrideUsed: body.override === true,
        preview: {
          title: typeof candidate.title === "string" ? candidate.title : "",
          qualityLabel: "unknown",
          approved: false,
          overrideRequired: true,
          gate: "quality_unknown",
          reason: "quality could not be determined from the candidate",
        },
        grab: dryRun
          ? null
          : { id: "grab-1", state: "sent", clientId: "memory", decisionId: 77 },
      },
    };
  }

  if (method === "POST" && route === "/api/wanted/bulk") {
    const body = asRecord(request.body);
    return {
      body: {
        report: {
          dryRun: body.dryRun !== false,
          action: body.action,
          state: body.state ?? null,
          matched: 1,
          changed: 1,
          unchanged: 0,
          refused: 0,
          changedIds: ["wanted-1"],
          refusals: [],
        },
      },
    };
  }

  const wantedQualityMatch = /^\/api\/wanted\/([^/]+)\/quality$/.exec(route);
  if (method === "POST" && wantedQualityMatch !== null) {
    const id = decodeURIComponent(wantedQualityMatch[1] ?? "");
    const quality = asRecord(request.body).quality;
    return {
      body: { item: wantedItem(id, quality === "best" ? { quality: "best" } : {}) },
    };
  }

  const wantedStateMatch = /^\/api\/wanted\/([^/]+)\/state$/.exec(route);
  if (method === "POST" && wantedStateMatch !== null) {
    const id = decodeURIComponent(wantedStateMatch[1] ?? "");
    return { body: { item: wantedItem(id, { state: asRecord(request.body).state }) } };
  }

  const wantedItemMatch = /^\/api\/wanted\/([^/]+)$/.exec(route);
  if (method === "DELETE" && wantedItemMatch !== null) {
    const id = decodeURIComponent(wantedItemMatch[1] ?? "");
    return { body: { removed: true, id } };
  }

  if (method === "GET" && route === "/api/jobs") {
    return {
      body: {
        running: true,
        jobs: [
          {
            id: "rss-sync",
            label: "RSS sync",
            description: "Search every indexer for wanted releases",
            schedule: { kind: "interval", everyMs: 900000, cron: null },
            enabled: true,
            settings: {
              enabled: "jobs.rss_sync_enabled",
              intervalSeconds: "jobs.rss_sync_interval_seconds",
            },
            timeoutMs: null,
            nextDue: "2026-12-04T10:15:00.000Z",
            running: false,
            lastRun: {
              id: "run-1",
              jobId: "rss-sync",
              status: "ok",
              startedAt: "2026-12-04T10:00:00.000Z",
              finishedAt: "2026-12-04T10:00:01.000Z",
              durationMs: 1000,
              error: null,
              summary: null,
            },
          },
        ],
      },
    };
  }

  if (method === "GET" && route === "/api/jobs/runs") {
    return {
      body: {
        runs: [
          {
            id: "run-1",
            jobId: "rss-sync",
            status: "ok",
            startedAt: "2026-12-04T10:00:00.000Z",
            finishedAt: "2026-12-04T10:00:01.000Z",
            durationMs: 1000,
            error: null,
            summary: null,
          },
        ],
      },
    };
  }

  const jobActionMatch = /^\/api\/jobs\/([^/]+)\/run$/.exec(route);
  if (method === "POST" && jobActionMatch !== null) {
    const id = decodeURIComponent(jobActionMatch[1] ?? "");
    return {
      body: {
        run: {
          id: "run-2",
          jobId: id,
          status: "ok",
          startedAt: "2026-12-04T10:00:00.000Z",
          finishedAt: "2026-12-04T10:00:00.000Z",
          durationMs: 0,
          error: null,
          summary: null,
        },
      },
    };
  }

  if (method === "POST" && (route === "/api/jobs/start" || route === "/api/jobs/stop")) {
    return { body: { running: route.endsWith("start") } };
  }

  if (method === "GET" && route === "/api/integrations/implementations") {
    return {
      body: {
        implementations: [
          {
            id: "jellyfin",
            label: "Jellyfin",
            available: true,
            unavailableReason: null,
            secretLabel: "api-key",
            settings: [
              {
                field: "baseUrl",
                label: "Base URL",
                kind: "url",
                required: true,
                help: "Absolute http or https URL.",
              },
            ],
            secrets: [
              {
                field: "apiKey",
                label: "API key",
                required: true,
                help: "Created in the server's dashboard.",
              },
            ],
            defaults: { baseUrl: "http://127.0.0.1:8096" },
            capabilities: {
              search: true,
              item: true,
              recentlyAdded: true,
              refresh: true,
              libraries: true,
              users: true,
              favourites: true,
              playlists: true,
            },
          },
        ],
      },
    };
  }

  if (method === "GET" && route === "/api/integrations") {
    return { body: { instances: [integrationInstance()], envFallback: false } };
  }

  if (method === "POST" && route === "/api/integrations") {
    const body = asRecord(request.body);
    return {
      status: 201,
      body: {
        instance: integrationInstance(
          typeof body.name === "string" ? { name: body.name } : {},
        ),
      },
    };
  }

  const integrationPlaylistsMatch = /^\/api\/integrations\/([^/]+)\/playlists$/.exec(route);
  if (method === "GET" && integrationPlaylistsMatch !== null) {
    return {
      body: {
        integrationId: decodeURIComponent(integrationPlaylistsMatch[1] ?? ""),
        integrationName: "Jellyfin",
        playlistUserId: "Admin",
        enabled: false,
        capabilities: { playlists: true },
        playlists: [
          {
            id: 1,
            integrationId: "jellyfin-1",
            kind: "new_this_month",
            period: "rolling",
            name: "New this month",
            remotePlaylistId: "remote-1",
            ownerUserId: "admin-id",
            itemCount: 2,
            lastSyncedAt: "2026-12-16T12:00:00.000Z",
            lastError: null,
            createdAt: "2026-12-16T12:00:00.000Z",
            updatedAt: "2026-12-16T12:00:00.000Z",
          },
        ],
      },
    };
  }

  const integrationPlaylistSyncMatch = /^\/api\/integrations\/([^/]+)\/playlists\/sync$/.exec(route);
  if (method === "POST" && integrationPlaylistSyncMatch !== null) {
    const body = asRecord(request.body);
    const dryRun = body.dryRun !== false;
    const id = decodeURIComponent(integrationPlaylistSyncMatch[1] ?? "");
    return {
      body: {
        dryRun,
        enabled: dryRun ? false : true,
        runId: "run-1",
        startedAt: "2026-12-16T12:00:00.000Z",
        finishedAt: "2026-12-16T12:00:00.000Z",
        integrations: [
          {
            integrationId: id,
            integrationName: "Jellyfin",
            implementation: "jellyfin",
            ownerUserId: "admin-id",
            ownerName: "Admin",
            ownerSource: "administrator",
            status: dryRun ? "preview" : "synced",
            message: null,
            playlists: [
              {
                kind: "new_this_month",
                period: "rolling",
                name: "New this month",
                action: "create",
                remotePlaylistId: null,
                desiredCount: 2,
                currentCount: 0,
                addCount: 2,
                removeCount: 0,
                pendingAlbums: 0,
                pendingFiles: 0,
                message: null,
              },
            ],
          },
        ],
        totals: {
          integrations: 1,
          created: 1,
          updated: 0,
          deleted: 0,
          unchanged: 0,
          pendingAlbums: 0,
          pendingFiles: 0,
          errors: 0,
        },
      },
    };
  }

  const integrationUsersMatch = /^\/api\/integrations\/([^/]+)\/users$/.exec(route);
  if (method === "GET" && integrationUsersMatch !== null) {
    return { body: { users: [{ id: "user-1", name: "Ada" }] } };
  }

  const integrationFavouritesMatch = /^\/api\/integrations\/([^/]+)\/favourites\/sync$/.exec(route);
  if (method === "POST" && integrationFavouritesMatch !== null) {
    return {
      body: {
        sync: {
          source: "jellyfin",
          instanceId: integrationFavouritesMatch[1],
          userId: "user-1",
          dryRun: false,
          considered: 2,
          resolved: 1,
          unresolved: [],
          candidates: 1,
          pending: 1,
          accepted: 0,
          rejected: 0,
          ignored: 0,
          alreadySeed: 0,
          alreadyBlocked: 0,
          evidence: 2,
        },
      },
    };
  }

  const integrationActionMatch = /^\/api\/integrations\/([^/]+)\/(test|refresh|search|musicbrainz-tenant)$/.exec(route);
  if (integrationActionMatch !== null) {
    const action = integrationActionMatch[2];
    if (action === "test" && method === "POST") {
      return { body: { ok: true, kind: "jellyfin" } };
    }
    if (action === "refresh" && method === "POST") {
      return { body: { ok: true, kind: "jellyfin" } };
    }
    if (action === "musicbrainz-tenant" && method === "GET") {
      return {
        body: { tenant: { verdict: "uses", plugins: ["MusicBrainz"], libraries: ["Music"] } },
      };
    }
    if (action === "search" && method === "GET") {
      return {
        body: {
          items: [
            { id: "item-1", name: "Show", type: "Series", providerIds: { tmdb: "1" } },
          ],
        },
      };
    }
  }

  const integrationMatch = /^\/api\/integrations\/([^/]+)$/.exec(route);
  if (method === "DELETE" && integrationMatch !== null) {
    const id = decodeURIComponent(integrationMatch[1] ?? "");
    return { body: { removed: true, id } };
  }

  if (method === "GET" && route === "/api/setup/discoverable") {
    return {
      body: {
        apps: [
          { id: "jellyfin", label: "Jellyfin", kind: "media-server", addable: true, addRoute: "/api/integrations" },
          { id: "plex", label: "Plex", kind: "media-server", addable: false, addRoute: null },
          { id: "qbittorrent", label: "qBittorrent", kind: "download-client", addable: true, addRoute: "/api/providers" },
          { id: "sonarr", label: "Sonarr", kind: "manager", addable: false, addRoute: null },
        ],
      },
    };
  }

  if (method === "GET" && route === "/api/setup/network") {
    return {
      body: {
        target: "192.168.1.0/24",
        source: "opened-on",
        useful: true,
        detail: "You opened this page on 192.168.1.0/24, so that is your network.",
        candidates: [
          {
            target: "192.168.1.0/24",
            source: "opened-on",
            detail: "You opened this page on 192.168.1.0/24, so that is your network.",
            useful: true,
          },
        ],
        commonTargets: [
          { target: "192.168.1.0/24", label: "most home routers" },
          { target: "192.168.178.0/24", label: "AVM FRITZ!Box" },
        ],
      },
    };
  }

  if (method === "POST" && route === "/api/setup/network/detect") {
    return {
      body: {
        probed: ["192.168.1.1:80"],
        answers: [
          { host: "192.168.1.1", port: 80, via: "open", label: "most home routers" },
        ],
        gateway: {
          host: "192.168.1.1",
          port: 80,
          via: "open",
          label: "most home routers",
        },
        target: "192.168.1.0/24",
        source: "gateway",
        useful: true,
        detail: "192.168.1.1:80 answered, so your devices are on 192.168.1.0/24.",
        summary: "Found 192.168.1.0/24 through your router at 192.168.1.1.",
        candidates: [
          {
            target: "192.168.1.0/24",
            source: "gateway",
            detail: "192.168.1.1:80 answered, so your devices are on 192.168.1.0/24.",
            useful: true,
          },
        ],
        commonTargets: [
          { target: "192.168.1.0/24", label: "most home routers" },
        ],
        durationMs: 12,
      },
    };
  }

  if (method === "POST" && route === "/api/setup/import/arr") {
    const body = asRecord(request.body);
    const dryRun = body.dryRun === true;
    return {
      body: {
        dryRun,
        app: {
          kind: body.kind,
          appName: "Sonarr",
          version: "4.0.14",
          instanceName: "Sonarr",
          address: body.baseUrl,
          apiRoot: "/api/v3",
          keySource: body.apiKey === undefined ? "initialize" : "pasted",
        },
        plan: {
          roots: [
            {
              key: "media.tv.library_root",
              mediaType: "tv",
              from: "/tv",
              to: "/media/tv",
              exists: true,
              match: "basename",
              current: "",
              action: "set",
            },
          ],
          mediaTypes: [
            { key: "media.tv.enabled", mediaType: "tv", value: true, current: true, action: "keep" },
          ],
          clients: [
            {
              key: "sonarr:downloadClient:1",
              providerId: "qbittorrent-fixture",
              name: "qBittorrent",
              implementation: "qbittorrent",
              from: "QBittorrent",
              settings: { baseUrl: "http://qbt.lan:8080" },
              needs: [],
              action: "create",
              reason: null,
            },
          ],
          indexers: [],
          pathMappings: [],
          needs: [],
          skipped: [],
          warnings: [],
        },
        result: dryRun
          ? null
          : {
              counts: { set: 1, kept: 1, created: 1, already: 0, skipped: 0, failed: 0 },
              items: [
                {
                  key: "media.tv.library_root",
                  name: "/tv",
                  result: "set",
                  providerId: null,
                  detail: "set to /media/tv",
                },
                {
                  key: "sonarr:downloadClient:1",
                  name: "qBittorrent",
                  result: "created",
                  providerId: "qbittorrent-fixture",
                  detail: "created and enabled",
                },
              ],
            },
      },
    };
  }

  if (method === "POST" && route === "/api/setup/scan") {
    return {
      body: {
        hosts: ["192.168.1.50"],
        ports: [8096, 8080],
        candidates: [
          {
            host: "192.168.1.50",
            port: 8096,
            app: "jellyfin",
            label: "Jellyfin",
            kind: "media-server",
            evidence: [
              { app: "jellyfin", seen: "/System/Info/Public named Jellyfin 10.9.1", strength: "confirm" },
            ],
            confidence: "confirmed",
          },
          {
            host: "192.168.1.50",
            port: 8080,
            app: "qbittorrent",
            label: "qBittorrent",
            kind: "download-client",
            evidence: [
              { app: "qbittorrent", seen: "the login page names qBittorrent", strength: "hint" },
            ],
            confidence: "possible",
          },
        ],
        answers: [{ host: "192.168.1.50", port: 8080, status: 400 }],
        probes: 30,
        durationMs: 1200,
        hint: null,
      },
    };
  }

  if (method === "POST" && route === "/api/setup/libraries") {
    return {
      body: {
        app: "jellyfin",
        libraries: [
          {
            name: "Music",
            collectionType: "music",
            mediaType: "music",
            locations: ["/media/music"],
          },
          {
            name: "Movies",
            collectionType: "movies",
            mediaType: "movie",
            locations: ["/media/movies"],
          },
        ],
        suggestions: [
          {
            key: "media.music.library_root",
            mediaType: "music",
            path: "/media/music",
            library: "Music",
          },
          {
            key: "media.movie.library_root",
            mediaType: "movie",
            path: "/media/movies",
            library: "Movies",
          },
        ],
        hint: null,
      },
    };
  }

  if (method === "POST" && route === "/api/setup/client-paths") {
    // The generic registered-command pass reads a provider row first; this
    // answer has nothing to propose, which is a legitimate read.
    return {
      body: {
        providerId: "qbt-1",
        downloadRoot: "/data/downloads",
        reported: [],
        proposals: [],
        alreadyLocal: [],
        refused: [],
        hint: null,
      },
    };
  }

  if (method === "POST" && route === "/api/setup/verify") {
    return {
      body: {
        ok: true,
        roots: [
          {
            key: "import.library_root",
            path: "/library",
            exists: true,
            directory: true,
            writable: true,
            mount: true,
            ephemeral: false,
            probe: { ok: true },
          },
        ],
        problems: [],
      },
    };
  }

  if (method === "GET" && route === "/api/setup/storage/suggestions") {
    return {
      body: {
        suggestions: [
          {
            purpose: "movie",
            path: "/mnt/nas/movies",
            source: "//nas.lan/media",
            share: { protocol: "smb", host: "nas.lan", name: "media" },
            mountTarget: "/mnt/nas",
            writable: false,
            readOnly: true,
            matchedBy: "share-name",
            reason: 'the share "media" is mounted at /mnt/nas and its name suggests movie',
          },
        ],
      },
    };
  }

  if (method === "GET" && route === "/api/setup/roots") {
    return {
      body: {
        roots: [
          { path: "/", mount: false, ephemeral: true, writable: true, children: ["/data"] },
          { path: "/data", mount: true, ephemeral: false, writable: true, children: [] },
        ],
      },
    };
  }

  if (method === "GET" && route === "/api/setup/folders") {
    const path = request.search.get("path") ?? "";
    return {
      body: {
        listing: {
          path: path.length > 0 ? path : "/",
          parent: null,
          origins: path.length === 0,
          entries:
            path.length === 0
              ? [
                  {
                    name: "Filmer",
                    path: "/mnt/nas/Filmer",
                    mount: true,
                    ephemeral: false,
                    writable: true,
                    source: "//192.168.77.71/Filmer",
                    share: { protocol: "smb", host: "192.168.77.71", name: "Filmer" },
                  },
                ]
              : [],
          total: 1,
          truncated: false,
          unreadable: null,
        },
      },
    };
  }

  if (method === "GET" && route === "/api/setup") {
    return {
      body: {
        firstRun: false,
        checks: [
          {
            id: "roots",
            ok: true,
            detail: "import.download_root and import.library_root are set and absolute.",
          },
          { id: "provider", ok: true, detail: "1 enabled download client." },
          {
            id: "site",
            ok: false,
            detail: "No enabled site row; a disabled row does not count.",
          },
          {
            id: "library",
            ok: false,
            detail: "No library rows yet; informational only — a fresh install legitimately has none.",
          },
        ],
        ready: false,
        next: "site",
        search: { enabled: 0, direct: 0, generic: 0, unavailable: 0 },
      },
    };
  }

  if (method === "GET" && route === "/api/media") {
    return {
      body: {
        media: [
          {
            mediaType: "music",
            enabled: true,
            domains: ["music.release"],
            library: 3,
            wanted: 2,
            settings: 8,
          },
          {
            mediaType: "movie",
            enabled: false,
            domains: ["movie.feature"],
            library: 4,
            wanted: 0,
            settings: 8,
          },
          {
            mediaType: "tv",
            enabled: true,
            domains: ["tv.episode"],
            library: 0,
            wanted: 1,
            settings: 8,
          },
        ],
        enabled: ["music", "tv"],
        count: 3,
      },
    };
  }

  if (method === "GET" && route === "/api/sites") {
    const withCaps = request.search.get("capabilities") === "true";
    return {
      body: {
        sites: [
          {
            id: "idx-1",
            name: "Indexer One",
            implementation: "torznab",
            implementationLabel: "Torznab (any endpoint)",
            enabled: true,
            archived: false,
            available: true,
            unavailableReason: null,
            protocol: "torrent",
            privacy: "public",
            catalogueId: null,
            requiresDefinition: false,
            suggestedDomains: [],
            settings: {},
            hasSecrets: true,
            updatedAt: "2026-12-04T10:00:00.000Z",
            ...(withCaps
              ? {
                  capabilitiesStatus: {
                    status: "stale",
                    capabilities: {
                      modes: { search: true, "tv-search": true, "movie-search": false, "music-search": false },
                      parameters: ["q"],
                      limits: { max: 100, default: 50 },
                      categories: [2000],
                      pagination: "offset",
                    },
                    fetchedAt: 1_764_849_600_000,
                    lastError: "restored from the previous process",
                  },
                }
              : {}),
          },
        ],
        count: 1,
        probe: { method: "POST", path: "/api/providers/:id/test", note: "the list does not probe" },
        search: { method: "GET", path: "/api/search" },
      },
    };
  }

  if (method === "GET" && route === "/api/definitions") {
    return {
      body: {
        definitions: [definitionSummary()],
        count: 1,
        // A stored file that no longer validates; the listing reports it with
        // its refusals rather than dropping it.
        broken: [{ file: "/state/definitions/old-site.json", errors: [definitionRefusal()] }],
      },
    };
  }

  if (method === "POST" && route === "/api/definitions") {
    return { status: 201, body: { definition: definitionSummary() } };
  }

  const definitionProbe = /^\/api\/definitions\/([^/]+)\/test$/.exec(route);
  if (method === "POST" && definitionProbe !== null) {
    const id = decodeURIComponent(definitionProbe[1] ?? "");
    return { body: { id, ok: true } };
  }

  const definitionItem = /^\/api\/definitions\/([^/]+)$/.exec(route);
  if (definitionItem !== null) {
    const id = decodeURIComponent(definitionItem[1] ?? "");
    if (method === "GET") {
      return { body: { definition: { ...definitionDocument(), id } } };
    }
    if (method === "DELETE") {
      return { body: { removed: id } };
    }
  }

  if (method === "GET" && route === "/api/providers") {
    const kind = request.search.get("kind");
    const providers = [
      providerView(),
      providerView({
        id: "idx-1",
        kind: "site",
        implementation: "torznab",
        name: "Indexer One",
        settings: { baseUrl: "https://idx.test" },
        secrets: { apiKey: "••••9d2a" },
      }),
    ].filter((provider) => kind === null || provider.kind === kind);
    return { body: { providers, count: providers.length } };
  }

  if (method === "POST" && route === "/api/providers") {
    const body = asRecord(request.body);
    // A write answer carries the mask, never the submitted value.
    return {
      status: 201,
      body: {
        provider: providerView({
          id: typeof body.id === "string" ? body.id : "new-1",
          kind: typeof body.kind === "string" ? body.kind : "download-client",
          implementation:
            typeof body.implementation === "string" ? body.implementation : "qbittorrent",
          name: typeof body.name === "string" ? body.name : "Provider",
        }),
      },
    };
  }

  if (method === "GET" && route === "/api/providers/implementations") {
    const kind = request.search.get("kind");
    const implementations = [
      implementationView(),
      implementationView({
        id: "torznab",
        kind: "site",
        label: "Torznab (any endpoint)",
        adapter: "torznab",
        defaults: { protocol: "torrent", privacy: "public" },
      }),
    ].filter((implementation) => kind === null || implementation.kind === kind);
    return { body: { implementations } };
  }

  const providerActionMatch = /^\/api\/providers\/([^/]+)\/(enable|disable|test)$/.exec(route);
  if (providerActionMatch !== null) {
    const id = decodeURIComponent(providerActionMatch[1] ?? "");
    const action = providerActionMatch[2];
    if (action === "test" && method === "POST") {
      return {
        body: {
          result: {
            ok: true,
            providerId: id,
            kind: "download-client",
            protocol: "torrent",
            probe: { hash: "0".repeat(40), lookup: "absent" },
            states: ["queued", "downloading", "paused", "finished", "failed"],
            elapsedMs: 12,
          },
        },
      };
    }
    if ((action === "enable" || action === "disable") && method === "POST") {
      return { body: { provider: providerView({ id, enabled: action === "enable" }) } };
    }
  }

  const folderMatch = /^\/api\/providers\/([^/]+)\/folders$/.exec(route);
  if (folderMatch !== null) {
    const id = decodeURIComponent(folderMatch[1] ?? "");
    const folders = [
      {
        mediaType: "music",
        label: "Music",
        category: "music",
        path: "/downloads/music",
        existingName: "Music",
        existingPath: "/downloads/music",
        state: "present",
        repairable: false,
        localPath: "/srv/downloads/music",
        localExists: true,
      },
      {
        mediaType: "movie",
        label: "Movies",
        category: "movies",
        path: "/downloads/movies",
        existingName: null,
        existingPath: null,
        state: "missing",
        repairable: false,
        localPath: "/srv/downloads/movies",
        localExists: false,
      },
      {
        mediaType: "tv",
        label: "TV",
        category: "tv",
        path: "/downloads/tv",
        existingName: "tv",
        existingPath: null,
        state: "no-folder",
        repairable: true,
        localPath: "/srv/downloads/tv",
        localExists: false,
      },
    ];
    const plan = {
      providerId: id,
      name: "qBittorrent",
      implementation: "qbittorrent",
      mode: "categories",
      basePath: "/downloads",
      baseSource: "configured",
      note: "Categories on this client own their folder.",
      folders,
    };
    if (method === "GET") return { body: plan };
    if (method === "POST") {
      const body = asRecord(request.body);
      const dryRun = body.dryRun === true;
      return {
        body: {
          ...plan,
          dryRun,
          repair: body.repair === true,
          folders: folders.map((folder) => ({
            ...folder,
            clientAction:
              folder.state === "missing" ? (dryRun ? "would-create" : "created") : "none",
            clientDetail: null,
            localAction:
              folder.localExists === true ? "exists" : dryRun ? "would-create" : "created",
            localDetail: null,
          })),
          created: dryRun ? 0 : 1,
          repaired: 0,
          localCreated: dryRun ? 0 : 2,
          failed: 0,
          changed: !dryRun,
        },
      };
    }
  }

  const providerMatch = /^\/api\/providers\/([^/]+)$/.exec(route);
  if (providerMatch !== null) {
    const id = decodeURIComponent(providerMatch[1] ?? "");
    if (method === "GET") {
      if (id === "qbt-1" || id === "idx-1") {
        return { body: { provider: providerView({ id }) } };
      }
      return { status: 404, body: { error: { message: `provider ${id} does not exist` } } };
    }
    if (method === "PATCH") {
      const body = asRecord(request.body);
      return {
        body: {
          provider: providerView({
            id,
            ...(typeof body.name === "string" ? { name: body.name } : {}),
          }),
        },
      };
    }
    if (method === "DELETE") {
      return {
        body: {
          archived: true,
          provider: providerView({
            id,
            archived: true,
            archivedAt: "2026-12-04T11:00:00.000Z",
          }),
        },
      };
    }
  }

  const qbitTorrentCategory = /^\/api\/qbit\/([^/]+)\/torrents\/([^/]+)\/category$/.exec(route);
  if (qbitTorrentCategory !== null && method === "POST") {
    const body = asRecord(request.body);
    return {
      body: {
        ok: true,
        hash: qbitTorrentCategory[2],
        name: "Ebenezer.2026.HC.1080p.WEB-DL.mkv",
        previousCategory: "music",
        category: body.category,
      },
    };
  }

  const qbitMatch = /^\/api\/qbit\/([^/]+)\/(probe|categories|queue|category\/ensure)$/.exec(route);
  if (qbitMatch !== null) {
    const action = qbitMatch[2];
    if (action === "probe" && method === "GET") {
      return {
        body: {
          ok: true,
          kind: "qbittorrent",
          version: "5.0.3",
          apiVersion: "2.9.3",
          categories: ["tv"],
          defaultSavePath: "/downloads",
          queueingEnabled: true,
        },
      };
    }
    if (action === "categories" && method === "GET") {
      return { body: { categories: ["tv", "movies"] } };
    }
    if (action === "categories" && method === "POST") {
      return { body: { ok: true, name: asRecord(request.body).name, created: true } };
    }
    if (action === "category/ensure" && method === "POST") {
      return { body: { ok: true, name: asRecord(request.body).name, created: false } };
    }
    if (action === "queue" && method === "GET") {
      return {
        body: { total: 1, byState: { downloading: 1 }, items: [qbitQueueItem()] },
      };
    }
  }

  // The four routes mounted after this suite was written. They answer shapes the
  // commands were built against; without them every one of those tests would be
  // asserting a 404 and calling it a pass.
  if (route === "/api/search" && method === "GET") {
    return {
      body: {
        candidates: [
          {
            id: "c1",
            key: "infohash:abc",
            indexerCount: 1,
            origin: { indexerId: "idx-1" },
            release: {
              title: "The Show S02E03 1080p",
              sizeBytes: 1234,
              seeders: 12,
              peers: 3,
              protocol: "torrent",
              downloadUrl: "https://idx.test/dl/1",
              infoHash: "abc",
              guid: "g1",
              publishedAt: "2026-12-01T00:00:00.000Z",
              categories: [211],
              indexerCategories: ["5000"],
            },
            sources: [{ indexerId: "idx-1" }],
          },
        ],
        outcomes: [
          {
            indexerId: "idx-1",
            indexerName: "Indexer One",
            status: "ok",
            releaseCount: 1,
            durationMs: 12,
            errorKind: null,
            error: null,
          },
        ],
        deadlineExceeded: false,
      },
    };
  }

  if (route === "/api/parse" && method === "GET") {
    return {
      body: {
        input: { name: "The.Show.S02E03.1080p" },
        ok: true,
        release: { raw: "The.Show.S02E03.1080p", title: "The Show", seasons: [2], episodes: [3] },
      },
    };
  }

  if (route === "/api/metadata" && method === "GET") {
    return { body: { providers: ["musicbrainz"] } };
  }

  if (route === "/api/subtitles/providers" && method === "GET") {
    return {
      body: {
        providers: [{ id: "opensubtitles", label: "OpenSubtitles", available: true, reason: null }],
        configured: ["opensubtitles"],
        unavailable: [],
      },
    };
  }

  if (route === "/api/subtitles/lookup" && method === "GET") {
    return {
      body: {
        candidates: [
          {
            provider: "opensubtitles",
            providerFileId: "42",
            language: "en",
            score: 0.8,
            hashMatch: true,
            forced: false,
            hearingImpaired: false,
            releaseName: "Example.2020",
            reasons: ["moviehash-match"],
          },
        ],
        providers: ["opensubtitles"],
        unavailable: [],
        language: "en",
        mediaPath: "/library/Example.mkv",
        catalogKey: "movie:movie:tmdb:603",
      },
    };
  }

  if (route === "/api/subtitles/fetch" && method === "POST") {
    return {
      body: {
        runId: "run-1",
        dryRun: false,
        enabled: true,
        writeEnabled: true,
        scanned: 1,
        planned: 0,
        written: 1,
        skipped: 0,
        refused: 0,
        failed: 0,
        items: [
          {
            catalogKey: "movie:movie:tmdb:603",
            mediaPath: "/library/Example.mkv",
            language: "en",
            targetPath: "/library/Example.en.srt",
            outcome: "written",
            code: null,
            reason: null,
            provider: "opensubtitles",
            score: 0.8,
            reasons: ["moviehash-match"],
            remaining: 99,
          },
        ],
        providers: ["opensubtitles"],
        unavailable: [],
        languages: ["en"],
        reason: null,
      },
    };
  }

  if (route === "/api/subtitles/runs" && method === "GET") {
    return {
      body: {
        runs: [
          {
            id: "run-1",
            actor: "ui:local",
            dry_run: 0,
            started_at: "2026-12-17T20:00:00.000Z",
            finished_at: "2026-12-17T20:01:00.000Z",
            summary_json: "{}",
          },
        ],
      },
    };
  }

  if (/^\/api\/subtitles\/runs\/[^/]+\/undo$/.test(route) && method === "POST") {
    return {
      body: {
        runId: "run-1",
        dryRun: false,
        items: [
          {
            id: 1,
            mediaPath: "/library/Example.mkv",
            language: "en",
            targetPath: "/library/Example.en.srt",
            outcome: "undone",
            reason: null,
          },
        ],
        undone: 1,
        refused: 0,
        failed: 0,
      },
    };
  }

  if (route === "/api/artwork/cache" && method === "GET") {
    return {
      body: {
        cache: {
          dir: "/artwork",
          enabled: true,
          writable: true,
          images: 3,
          bytes: 1024,
          oldestFetchedAt: "2026-12-01T00:00:00.000Z",
          newestFetchedAt: "2026-12-12T00:00:00.000Z",
          totalBytes: 2048,
          freeBytes: 1024,
          maxTotalBytes: 4096,
          retentionDays: 365,
        },
      },
    };
  }

  if (route === "/api/artwork/cache/fetch" && method === "POST") {
    return { body: { dryRun: false, requested: 2, fetched: 2, failed: 0, bytes: 512, limit: 200 } };
  }

  if (route === "/api/artwork/cache/prune" && method === "POST") {
    return {
      body: { dryRun: false, images: 3, bytes: 1024, removed: 1, bytesFreed: 256, keptReferenced: 2 },
    };
  }

  if (/^\/api\/metadata\/[^/]+\/search$/.test(route) && method === "GET") {
    return { body: { candidates: [{ providerId: "mb-1", title: "Homogenic" }] } };
  }

  if (/^\/api\/metadata\/[^/]+\/entity$/.test(route) && method === "GET") {
    return { body: { providerId: "mb-1", title: "Homogenic", kind: "release" } };
  }

  if (/^\/api\/metadata\/[^/]+\/aliases$/.test(route) && method === "GET") {
    return { body: { aliases: [{ name: "Björk", kind: "artist" }] } };
  }

  if (route === "/api/decide/comparator" && method === "GET") {
    return { body: { steps: [{ index: 0, step: "quality" }, { index: 1, step: "score" }] } };
  }

  if (route === "/api/library/organise" && method === "POST") {
    return {
      body: {
        scanId: "scan-1",
        dryRun: true,
        steps: [],
        refusals: [],
        bulk: null,
        runId: null,
        counts: { moves: 0, holds: 0, skipped: 0, refused: 0 },
        templates: [],
      },
    };
  }

  if (route === "/api/library/organise/run-1/undo" && method === "POST") {
    return {
      body: {
        runId: "run-1",
        dryRun: true,
        steps: [],
        refusals: [],
        counts: { undone: 0, refused: 0 },
      },
    };
  }

  if (/^\/api\/library\/scans\/[^/]+\/import$/.test(route) && method === "POST") {
    return {
      body: {
        scanId: "scan-1",
        dryRun: false,
        counts: { imported: 0, wouldImport: 0, skipped: 0, refused: 0, artwork: 0 },
        items: [],
      },
    };
  }

  if (route === "/api/library/adopt" && method === "POST") {
    return {
      body: {
        scanId: "scan-1",
        dryRun: false,
        items: [],
        counts: { adopted: 0, wouldAdopt: 0, alreadyOwned: 0, refused: 0 },
      },
    };
  }

  if (route === "/api/library/tag-repair" && method === "POST") {
    return {
      body: {
        runId: "repair-1",
        scanId: "scan-1",
        dryRun: true,
        writeTags: false,
        items: [],
        counts: { planned: 0, written: 0, skipped: 0, refused: 0, failed: 0 },
      },
    };
  }

  if (route === "/api/library/scan" && method === "POST") {
    return { status: 202, body: { scan: scanView("running") } };
  }

  if (route === "/api/library/scans" && method === "GET") {
    return { body: { scans: [scanView("done")], page: { limit: 100, offset: 0, returned: 1 } } };
  }

  if (/^\/api\/library\/scans\/[^/]+$/.test(route) && method === "GET") {
    return {
      body: { scan: scanView("done"), items: [], page: { limit: 100, offset: 0, returned: 0 } },
    };
  }

  if (route === "/api/library" && method === "GET") {
    return {
      body: {
        entries: [
          {
            id: 1,
            recordedAt: "2026-12-01T00:00:00.000Z",
            decidedAt: "2026-12-01T00:00:00.000Z",
            decisionId: 7,
            mediaType: "tv",
            subjectKind: "episode",
            subjectId: "s01e01",
            subjectName: "The Show S01E01",
            path: "/library/The Show/S01E01.mkv",
            sizeBytes: 1234,
            placedHow: "link",
            quality: { raterId: "tv-ladder", raterVersion: 1, rank: 3, label: "1080p" },
            origin: "import",
            components: null,
            revision: null,
            updatedAt: null,
          },
        ],
        page: { limit: 100, offset: 0, returned: 1 },
      },
    };
  }

  if (route === "/api/library/catalog" && method === "GET") {
    return {
      body: {
        titles: [
          {
            catalogKey: "movie:movie:tmdb:603",
            mediaType: "movie",
            subjectKind: "movie",
            subjectId: "tmdb:603",
            name: "The Matrix",
            sortName: "Matrix, The",
            year: 1999,
            overview: "A hacker learns the truth.",
            status: "owned",
            tracking: "owned",
            favourite: false,
            priority: 0,
            fileCount: 1,
            totalBytes: 1234,
            qualityLabels: ["1080p"],
            wantedCount: 0,
            poster: { kind: "provider", provider: "tmdb", id: "603", size: "w342" },
            backdrop: null,
            metadataState: "online",
            lastAddedAt: "2026-12-01T00:00:00.000Z",
          },
        ],
        page: { limit: 100, offset: 0, returned: 1 },
        counts: { titles: 1, owned: 1, partial: 0, wanted: 0, missing: 0, never: 0 },
      },
    };
  }

  if (/^\/api\/library\/catalog\/[^/]+$/.test(route) && method === "GET") {
    return {
      body: {
        title: {
          catalogKey: "movie:movie:tmdb:603",
          mediaType: "movie",
          subjectKind: "movie",
          subjectId: "tmdb:603",
          name: "The Matrix",
          sortName: "Matrix, The",
          year: 1999,
          overview: "A hacker learns the truth.",
          status: "owned",
          tracking: "owned",
          favourite: false,
          priority: 0,
          fileCount: 1,
          totalBytes: 1234,
          qualityLabels: ["1080p"],
          wantedCount: 0,
          poster: { kind: "provider", provider: "tmdb", id: "603", size: "w342" },
          backdrop: null,
          metadataState: "online",
          lastAddedAt: "2026-12-01T00:00:00.000Z",
        },
        files: [],
        candidates: [],
      },
    };
  }

  if (/^\/api\/library\/policy\/[^/]+$/.test(route) && (method === "PATCH" || method === "POST")) {
    const body = asRecord(request.body);
    return {
      body: {
        policy: {
          catalogKey: "movie:movie:tmdb:603",
          mediaType: "movie",
          subjectKind: "movie",
          subjectId: "tmdb:603",
          tracking: body.tracking ?? "owned",
          favourite: body.favourite === true,
          priority: body.priority ?? 0,
          origin: "manual",
          reason: body.reason ?? null,
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z",
          updatedBy: "ui:local",
        },
        before: null,
        dryRun: body.dryRun === true,
      },
    };
  }

  if (route === "/api/library/review" && method === "GET") {
    return {
      body: {
        candidates: [
          {
            id: 1,
            catalogKey: "movie:movie:tmdb:603",
            mediaType: "movie",
            subjectName: "The Matrix",
            provider: "tmdb",
            providerId: "603",
            kind: "movie",
            name: "The Matrix",
            year: 1999,
            score: 0.98,
            source: "local",
            evidence: { nfo: "tmdbid" },
            state: "pending",
            createdAt: "2026-12-01T00:00:00.000Z",
          },
        ],
        page: { limit: 100, offset: 0, returned: 1 },
      },
    };
  }

  if (/^\/api\/library\/review\/\d+\/search$/.test(route) && method === "POST") {
    const body = asRecord(request.body);
    return {
      body: {
        candidate: {
          id: 1,
          catalogKey: "movie:movie:tmdb:603",
          mediaType: "movie",
          subjectName: "The Matrix",
          provider: "tmdb",
          providerId: "603",
          kind: "movie",
          name: "The Matrix",
          year: 1999,
          score: 0.98,
          source: "local",
          evidence: {},
          state: "pending",
          createdAt: "2026-12-01T00:00:00.000Z",
        },
        dryRun: body.dryRun === true,
        query: typeof body.query === "string" ? body.query : "The Matrix",
        year: typeof body.year === "number" ? body.year : 1999,
        found: 2,
        written: body.dryRun === true ? 0 : 1,
        warnings: [],
      },
    };
  }

  if (/^\/api\/library\/review\/\d+\/(accept|reject|never)$/.test(route) && method === "POST") {
    const state = route.endsWith("/accept") ? "accepted" : route.endsWith("/reject") ? "rejected" : "never";
    return {
      body: {
        candidate: {
          id: 1,
          catalogKey: "movie:movie:tmdb:603",
          mediaType: "movie",
          subjectName: "The Matrix",
          provider: "tmdb",
          providerId: "603",
          kind: "movie",
          name: "The Matrix",
          year: 1999,
          score: 0.98,
          source: "local",
          evidence: {},
          state,
          createdAt: "2026-12-01T00:00:00.000Z",
        },
        dryRun: asRecord(request.body).dryRun === true,
      },
    };
  }

  if (route === "/api/library/episodes" && method === "GET") {
    return {
      body: {
        items: [
          {
            subjectId: "tvdb:81189:s01e01",
            seriesKey: "tvdb:81189",
            seriesName: "Breaking Bad",
            seasonNumber: 1,
            episodeNumber: 1,
            absolute: null,
            absoluteRange: null,
            special: false,
            seasonPack: false,
            entryIds: [1],
            path: "/library/Breaking Bad/Season 01/Breaking Bad - S01E01.mkv",
            sizeBytes: 1000,
            qualityLabels: ["1080p"],
            recordedAt: "2026-12-01T00:00:00.000Z",
            monitored: true,
          },
        ],
        page: { limit: 100, offset: 0, returned: 1, total: 1 },
      },
    };
  }

  if (route === "/api/library/music/enrich" && method === "GET") {
    return {
      body: {
        rows: [],
        counts: { pending: 0, running: 0, review: 0, done: 0, failed: 0, skipped: 0 },
        albums: 0,
        untracked: 0,
        writeTags: false,
        writeMetadata: false,
      },
    };
  }
  if (route === "/api/library/music/enrich/revert" && method === "POST") {
    const body = asRecord(request.body);
    const dryRun = body.dryRun !== false;
    return {
      body: {
        catalogKey: body.catalogKey,
        runId: body.runId ?? "enrich-run-1",
        dryRun,
        steps: [
          {
            kind: "tag",
            catalogKey: body.catalogKey,
            path: "/music/The Band/Blue Album (2001)/01 - First Song.mp3",
            backupPath: "/music/.held/tag-repair/The Band/Blue Album (2001)/01 - First Song.mp3.1",
            outcome: dryRun ? "planned" : "reverted",
            reason: null,
          },
        ],
        counts: dryRun
          ? { planned: 1, reverted: 0, refused: 0, failed: 0 }
          : { planned: 0, reverted: 1, refused: 0, failed: 0 },
      },
    };
  }
  if (route === "/api/library/music/enrich" && method === "POST") {
    const body = asRecord(request.body);
    const dryRun = body.dryRun !== false;
    if (body.mode === "backfill") {
      return {
        body: {
          dryRun,
          runId: dryRun ? null : "enrich-run-1",
          scanned: 1,
          matched: 1,
          eligible: 1,
          wouldQueue: dryRun ? 1 : 0,
          queued: dryRun ? 0 : 1,
          keys: [body.catalogKey ?? "music:release:deezer:123"],
          complete: true,
          nextOffset: null,
        },
      };
    }
    return {
      body: {
        runId: dryRun ? null : "enrich-run-1",
        result: {
          status: dryRun ? "preview" : "done",
          reason: null,
          catalogKey: body.catalogKey ?? "music:release:deezer:123",
          release: {
            id: "11111111-1111-1111-1111-111111111111",
            title: "Blue Album",
            artist: "The Band",
            date: "2001-05-15",
            trackCount: 2,
          },
          releaseMbid: "11111111-1111-1111-1111-111111111111",
          albumDirectory: "/music/The Band/Blue Album (2001)",
          files: [],
          artifacts: [],
          counts: {
            files: 0,
            matched: 0,
            tagsPlanned: 0,
            tagsWritten: 0,
            tagsSkipped: 0,
            tagsRefused: 0,
            tagsFailed: 0,
            artifactsWritten: 0,
            artifactsPlanned: 0,
            artifactsSkipped: 0,
            artifactsRefused: 0,
            artifactsFailed: 0,
          },
        },
      },
    };
  }

  if (route === "/api/library/backfill" && method === "POST") {
    const body = asRecord(request.body);
    const dryRun = body.dryRun !== false;
    return {
      body: {
        runId: dryRun ? null : "backfill-1",
        dryRun,
        scanned: 1,
        matched: 1,
        wouldCreate: 1,
        created: dryRun ? 0 : 1,
        skipped: 0,
        complete: true,
        nextOffset: null,
        items: [
          {
            catalogKey: "movie:movie:tmdb:603",
            mediaType: "movie",
            subjectKind: "movie",
            subjectId: "tmdb:603",
            subjectName: "The Matrix",
            action: dryRun ? "would-create" : "created",
            reason: null,
            wantedId: "wanted-1",
          },
        ],
      },
    };
  }

  if (route === "/api/library/metadata/write" && method === "POST") {
    const body = asRecord(request.body);
    const dryRun = body.dryRun !== false;
    return {
      body: {
        runId: dryRun ? null : "metadata-write-1",
        dryRun,
        writeMetadata: true,
        includeArtwork: body.includeArtwork !== false,
        scanned: 1,
        matched: 1,
        planned: dryRun ? 1 : 0,
        written: dryRun ? 0 : 1,
        skipped: 0,
        refused: 0,
        failed: 0,
        complete: true,
        nextOffset: null,
        items: [
          {
            catalogKey: "movie:movie:tmdb:603",
            mediaType: "movie",
            name: "The Matrix",
            kind: "nfo",
            targetPath: "/library/The Matrix (1999)/The Matrix.nfo",
            action: "write",
            outcome: dryRun ? "planned" : "written",
            code: null,
            message: null,
            bytes: 120,
            backupPath: null,
            replacesExisting: false,
          },
        ],
      },
    };
  }

  if (/^\/api\/library\/metadata\/write\/[^/]+\/undo$/.test(route) && method === "POST") {
    const body = asRecord(request.body);
    const dryRun = body.dryRun !== false;
    const scoped = typeof body.catalogKey === "string" && body.catalogKey !== "movie:movie:tmdb:603";
    const steps = scoped
      ? []
      : [
          {
            writeId: 1,
            catalogKey: "movie:movie:tmdb:603",
            kind: "nfo",
            targetPath: "/library/The Matrix (1999)/The Matrix.nfo",
            backupPath: null,
            outcome: dryRun ? "planned" : "undone",
            reason: null,
          },
        ];
    return {
      body: {
        runId: decodeURIComponent(route.split("/")[5] ?? "metadata-write-1"),
        dryRun,
        steps,
        counts: { undone: !dryRun && !scoped ? 1 : 0, refused: 0, failed: 0 },
      },
    };
  }

  if (route === "/api/library/metadata/refresh" && method === "POST") {
    return {
      body: {
        dryRun: false,
        scanned: 1,
        written: 1,
        local: 1,
        online: 0,
        review: 0,
        missing: 0,
        skipped: 0,
        errors: 0,
        complete: true,
        nextOffset: null,
        write: {
          enabled: false,
          scanned: 0,
          written: 0,
          skipped: 0,
          refused: 0,
          failed: 0,
          pages: 0,
          complete: true,
          nextOffset: null,
        },
        items: [
          {
            catalogKey: "movie:movie:tmdb:603",
            mediaType: "movie",
            name: "The Matrix",
            source: "local",
            state: "local",
            warnings: [],
          },
        ],
      },
    };
  }

  if (route === "/api/library/metadata" && method === "GET") {
    return {
      body: {
        counts: { local: 0, online: 1, partial: 0, stale: 0, missing: 0, review: 0 },
        providers: [{ id: "tmdb", available: true, reason: null }],
        missingArtwork: 0,
        pendingCandidates: 1,
      },
    };
  }

  if (route === "/api/library/stats" && method === "GET") {
    return {
      body: {
        stats: {
          total: 1,
          byMediaType: { music: 0, movie: 0, tv: 1 },
          byQuality: [{ quality: "1080p", entries: 1 }],
        },
      },
    };
  }

  if (/^\/api\/library\/\d+$/.test(route) && method === "GET") {
    const id = Number(route.split("/").pop());
    return {
      body: {
        entry: {
          id,
          recordedAt: "2026-12-01T00:00:00.000Z",
          decidedAt: "2026-12-01T00:00:00.000Z",
          decisionId: 7,
          mediaType: "tv",
          subjectKind: "episode",
          subjectId: "s01e01",
          subjectName: "The Show S01E01",
          path: "/library/The Show/S01E01.mkv",
          sizeBytes: 1234,
          placedHow: "link",
          quality: { raterId: "tv-ladder", raterVersion: 1, rank: 3, label: "1080p" },
          origin: "import",
          components: null,
          revision: null,
          updatedAt: null,
        },
      },
    };
  }

  if (route === "/api/notifications" && method === "GET") {
    return {
      body: {
        notifications: {
          configured: true,
          webhook: { configured: true, host: "hooks.example.test" },
          events: ["job.failed"],
          cursor: {
            lastEventId: 12,
            updatedAt: "2026-12-05T10:00:00.000Z",
            ageMs: 60_000,
            delivered: 9,
            failed: 1,
          },
          lastFailure: {
            eventId: 11,
            at: "2026-12-05T09:59:00.000Z",
            reason: "POST [webhook] answered 500",
          },
          pending: 2,
        },
      },
    };
  }

  if (route === "/api/notifications/test" && method === "POST") {
    return {
      body: { ok: false, at: "2026-12-05T10:01:00.000Z", reason: "POST [webhook] answered 500" },
    };
  }

  const grab = {
    id: "grab-1",
    releaseId: "rel-1",
    state: "downloading",
    attempts: 1,
    clientId: "qbit-1",
    clientItemId: "hash-1",
    createdAt: "2026-12-01T00:00:00.000Z",
    lastSeenAt: "2026-12-01T00:01:00.000Z",
    ageMs: 60000,
    unseenForMs: 0,
    endReason: null,
    decisionId: null,
  };

  if (route === "/api/downloads/queue" && method === "GET") {
    return { body: { grabs: [grab], counts: { total: 1 }, generatedAt: "2026-12-01T00:01:00.000Z" } };
  }

  if (route === "/api/acquisition/clients" && method === "GET") {
    return {
      body: {
        clients: [
          { id: "qbit-1", implementation: "qbittorrent", name: "qBittorrent", available: true },
        ],
        unavailable: [{ providerId: "transmission-1", reason: "the row is disabled" }],
      },
    };
  }

  if (route === "/api/acquisition/grab" && method === "POST") {
    return {
      status: 201,
      body: {
        grab: {
          id: "grab-1",
          releaseId: "rel-1",
          state: "sent",
          clientId: "qbit-1",
          clientItemId: "item-1",
          attempts: 1,
          endReason: null,
        },
      },
    };
  }

  if (route === "/api/downloads/history" && method === "GET") {
    return {
      body: {
        grabs: [
          {
            ...grab,
            state: "finished",
            outcome: "imported",
            chain: [{
              intentId: "intent-1",
              clientId: "qbit-1",
              state: "resolved",
              expectedId: grab.clientItemId,
              createdAt: grab.createdAt,
              resolvedAt: grab.createdAt,
              waitedMs: 0,
              current: true,
            }],
          },
        ],
        counts: { total: 1 },
        returned: 1,
        generatedAt: "2026-12-01T00:01:00.000Z",
        note: "no decision id on a grab",
      },
    };
  }

  if (/^\/api\/downloads\/[^/]+$/.test(route) && method === "GET") {
    return {
      body: {
        grab,
        chain: [],
        attemptsRecorded: 0,
        generatedAt: grab.lastSeenAt,
      },
    };
  }

  if (method === "GET" && route === "/api/auth/status") {
    // The client sends the key as `?apikey=`, which is the only credential
    // location this fake has to model.
    const authenticated = (request.search.get("apikey") ?? "").length > 0;
    return {
      body: {
        enabled: true,
        authenticated,
        actor: authenticated ? "token:fbk_0000000000bb" : "anonymous",
        scope: authenticated ? "read" : null,
        scopes: authenticated ? ["read"] : [],
        tokens: null,
      },
    };
  }

  if (method === "GET" && route === "/api/tokens/scopes") {
    return { body: { scopes: ["read", "write"] } };
  }

  if (method === "GET" && route === "/api/tokens") {
    return {
      body: {
        tokens: [token(1), token(2, { scopes: ["write"], revokedAt: "2026-12-04T11:00:00.000Z" })],
      },
    };
  }

  if (method === "POST" && route === "/api/tokens") {
    const input = asRecord(request.body);
    const scopes = Array.isArray(input.scopes) ? input.scopes : [];
    // The real store refuses anything outside the vocabulary and never echoes
    // the submitted value; the fake refuses the same way.
    if (scopes.length === 0 || scopes.some((scope) => scope !== "read" && scope !== "write")) {
      return {
        status: 400,
        body: { error: { message: "scopes must be a non-empty array of read, write" } },
      };
    }
    return {
      status: 201,
      body: {
        token: token(3, {
          name: typeof input.name === "string" ? input.name : "token-3",
          scopes,
          expiresAt: typeof input.expiresAt === "string" ? input.expiresAt : null,
        }),
        secret: ISSUED_SECRET,
        shownOnce: true,
        notice: "store this secret now; it is not retrievable again",
      },
    };
  }

  const tokenMatch = /^\/api\/tokens\/([^/]+)$/.exec(route);
  if (method === "DELETE" && tokenMatch !== null) {
    if (tokenMatch[1] !== "tok-1") {
      return {
        status: 404,
        body: {
          error: { message: `token ${tokenMatch[1]} does not exist`, tokenId: tokenMatch[1] },
        },
      };
    }
    return { body: { token: token(1, { revokedAt: "2026-12-04T11:00:00.000Z" }) } };
  }

  if (method === "GET" && route === "/api/security/encryption") {
    return {
      body: {
        key: {
          source: "file",
          fingerprint: ENCRYPTION_FINGERPRINT,
          keyFile: ENCRYPTION_KEY_FILE,
          createdAt: "2026-12-01T10:00:00.000Z",
          archivedKeys: 1,
        },
        coverage: { sealed: 4, plaintext: 1, unreadable: 0, legacy: 0 },
        trouble: [],
      },
    };
  }

  if (method === "POST" && route === "/api/security/encryption/verify") {
    return {
      body: {
        fingerprint: ENCRYPTION_FINGERPRINT,
        source: "file",
        keyFile: ENCRYPTION_KEY_FILE,
        createdAt: "2026-12-01T10:00:00.000Z",
        archivedKeys: 1,
        coverage: { sealed: 4, plaintext: 1, unreadable: 1, legacy: 0 },
        plaintext: [
          {
            scope: "setting",
            id: "notifications.webhook_url",
            reason: "stored before encryption at rest; seal it to protect it",
          },
        ],
        unreadable: [
          {
            scope: "provider",
            id: "jellyfin-1",
            reason: "the envelope names a key that is not in the keyring",
          },
        ],
        checkedAt: "2026-12-04T10:00:00.000Z",
      },
    };
  }

  if (method === "POST" && route === "/api/security/encryption/seal") {
    return { body: { sealed: ["notifications.webhook_url"] } };
  }

  if (method === "POST" && route === "/api/security/encryption/rotate") {
    const dryRun = asRecord(request.body).dryRun === true;
    return {
      body: {
        dryRun,
        previousFingerprint: ENCRYPTION_FINGERPRINT,
        fingerprint: NEXT_ENCRYPTION_FINGERPRINT,
        rewrapped: { provider: 2, setting: 1 },
        retiredKeys: dryRun ? [] : [ENCRYPTION_FINGERPRINT],
        unreadable: [],
      },
    };
  }

  if (method === "POST" && route === "/api/security/encryption/adopt") {
    return {
      body: {
        keyFile: ENCRYPTION_KEY_FILE,
        fingerprint: ENCRYPTION_FINGERPRINT,
        variableStillWins: true,
      },
    };
  }

  if (method === "GET" && route === "/api/recovery") {
    return {
      body: {
        items: [
          {
            id: "tag-repair:1",
            kind: "tag-repair",
            targetPath: "/library/music/Artist/Album/01.flac",
            backupPath: "/library/music/.held/tag-repair/Artist/Album/01.flac.1700000000000",
            sizeBytes: 2048,
            createdAt: "2026-12-01T10:00:00.000Z",
            expiresAt: "2026-12-31T10:00:00.000Z",
            expired: false,
            restorable: true,
            reason: null,
            changes: [{ field: "TITLE", before: "Old", after: "New" }],
          },
        ],
        total: 1,
        limit: 100,
        offset: 0,
        retentionDays: 30,
        generatedAt: "2026-12-14T10:00:00.000Z",
        actions: [
          {
            id: 1,
            at: "2026-12-14T09:00:00.000Z",
            actor: "ui:test",
            action: "restore",
            kind: "tag-repair",
            itemId: "tag-repair:1",
            fromPath: "/library/music/.held/tag-repair/Artist/Album/01.flac.1700000000000",
            toPath: "/library/music/Artist/Album/01.flac",
            outcome: "restored",
            detail: null,
          },
        ],
      },
    };
  }

  if (method === "POST" && route === "/api/recovery/restore") {
    const input = asRecord(request.body);
    const dryRun = input.dryRun !== false;
    return {
      body: {
        id: typeof input.id === "string" ? input.id : "tag-repair:1",
        kind: "tag-repair",
        dryRun,
        fromPath: "/library/music/.held/tag-repair/Artist/Album/01.flac.1700000000000",
        toPath: "/library/music/Artist/Album/01.flac",
        sizeBytes: 2048,
        replacesExisting: true,
        displacedTo: "/library/music/.held/Artist/Album/01.flac/1700000000001-2048",
        outcome: dryRun ? "planned" : "restored",
        reason: null,
      },
    };
  }

  if (method === "POST" && route === "/api/recovery/prune") {
    const input = asRecord(request.body);
    const dryRun = input.dryRun !== false;
    const entry = {
      id: "tag-repair:1",
      kind: "tag-repair",
      targetPath: "/library/music/Artist/Album/01.flac",
      backupPath: "/library/music/.held/tag-repair/Artist/Album/01.flac.1700000000000",
      sizeBytes: 2048,
      createdAt: "2026-12-01T10:00:00.000Z",
      expiresAt: "2026-12-31T10:00:00.000Z",
      reason: "expired",
      detail: null,
    };
    return {
      body: {
        dryRun,
        retentionDays: 30,
        now: "2026-12-14T10:00:00.000Z",
        removed: [entry],
        kept: [],
        refused: [],
        bytesFreed: 2048,
      },
    };
  }

  if (method === "POST" && route === "/api/events/prune") {
    const input = asRecord(request.body);
    const dryRun = input.dryRun !== false;
    const matched = 12;
    return {
      body: {
        dryRun,
        scope: typeof input.scope === "string" ? input.scope : "retention",
        retentionDays: 120,
        cutoff: "2026-08-18T12:00:00.000Z",
        eventClass: typeof input.eventClass === "string" ? input.eventClass : null,
        matched,
        deleted: dryRun ? 0 : matched,
        remaining: dryRun ? 0 : 100,
        oldestAt: "2026-01-01T00:00:00.000Z",
        newestAt: "2026-08-01T00:00:00.000Z",
        byClass: [{ eventClass: "jobs", count: matched }],
        prunedAt: "2026-12-16T12:00:00.000Z",
        markerEventId: dryRun ? null : 501,
      },
    };
  }

  if (method === "GET" && route === "/api/import/held") {
    return {
      body: {
        libraryRoot: "/library",
        retentionDays: 30,
        disabled: false,
        holds: [
          { path: "/library/.held/music/Artist/Album/1700000000000-4", target: "/library/music/Artist/Album", mtimeMs: 1_700_000_000_000, sizeBytes: 4 },
        ],
        count: 1,
        bytes: 4,
      },
    };
  }

  if (method === "POST" && route === "/api/import/held/sweep") {
    const input = asRecord(request.body);
    const applied = input.apply === true;
    return {
      body: {
        libraryRoot: "/library",
        retentionDays: 30,
        dryRun: !applied,
        removed: applied
          ? [
              {
                path: "/library/.held/music/Artist/Album/1700000000000-4",
                target: "/library/music/Artist/Album",
                mtimeMs: 1_700_000_000_000,
                sizeBytes: 4,
                reason: "expired",
              },
            ]
          : [],
        kept: [],
        refused: [],
        warnings: [],
      },
    };
  }

  if (method === "POST" && (route === "/api/import/plan" || route === "/api/import")) {
    const input = asRecord(request.body);
    // The plan route is dry-run by construction; only the apply route and an
    // explicit `apply: true` execute, which is the server's own rule.
    const applied = route === "/api/import" && input.apply === true;
    return {
      body: {
        applied,
        dryRun: !applied,
        plan: {
          steps: [
            {
              kind: "link",
              from: "/downloads/a.mkv",
              to: "/library/Movies/a.mkv",
              because: "same device",
            },
          ],
          refusals: [
            {
              path: "/downloads/b.mkv",
              code: "target-exists",
              message: "the target already exists",
            },
          ],
          roots: { downloadRoot: "/downloads", libraryRoot: "/library" },
          summary: { link: 1, copy: 0, move: 0, sidecar: 0 },
        },
        placed: applied
          ? [{ path: "/library/Movies/a.mkv", how: "link", bytes: 1024, adopted: false }]
          : [],
        refused: [
          { path: "/downloads/b.mkv", code: "target-exists", message: "the target already exists" },
        ],
        // An applied request that placed a file records its library row; the
        // "placed but not recorded" case is a 409 and has its own tests in
        // `tests/import.test.ts`.
        recording: applied
          ? {
              status: "recorded",
              entries: [{ id: 11, path: "/library/Movies/a.mkv", created: true }],
            }
          : {
              status: "skipped",
              reason: "a dry run places nothing, so there is nothing to record",
            },
      },
    };
  }

  if (method === "GET" && route === "/api/events/stream") {
    // The stream's own test installs a handler with frames; an empty one still
    // terminates instead of hanging if a future sweep reaches this command.
    return { chunks: [] };
  }

  // The saved-device family. One device with two shares answers every route the
  // seven commands call; a test that needs a refusal or a different bundle
  // replaces this handler rather than growing a switch here.
  const storageDevice = {
    id: "nas-1",
    name: "Lab NAS",
    vendor: "synology",
    product: "DS220+",
    host: "192.168.1.50",
    addresses: ["192.168.1.50"],
    protocols: ["smb"],
    shares: [
      { protocol: "smb", name: "Filmer", path: "/mnt/nas/Filmer", access: "anonymous" },
      { protocol: "smb", name: "homes", access: "restricted" },
    ],
    evidence: [{ seen: "SMB share list names Filmer", strength: "confirm" }],
    confidence: "confirmed",
    discoveredAt: "2026-12-07T10:00:00.000Z",
    lastSeenAt: "2026-12-07T10:00:00.000Z",
  };

  if (method === "GET" && route === "/api/storage") {
    return { body: { devices: [storageDevice] } };
  }

  if (method === "GET" && route === "/api/storage/mounts/visible") {
    return { body: { mounts: [{
      path: "/movies",
      source: "//192.168.77.71/Filmer",
      share: { protocol: "smb", host: "192.168.77.71", name: "Filmer" },
      mode: "ro",
      usedBy: ["movie"],
      matches: [{ deviceId: "nas-1", protocol: "smb", name: "Filmer" }],
    }, {
      path: "/music",
      source: "//192.168.77.71/musik",
      share: { protocol: "smb", host: "192.168.77.71", name: "musik" },
      mode: "rw",
      usedBy: [],
      suggestedPurpose: "music",
      matches: [],
    }] } };
  }

  if (method === "GET" && route === "/api/storage/mounts/check") {
    return { body: {
      path: "/movies", identity: { uid: 1000, gid: 1000 }, mode: "ro",
      access: { read: { status: "allowed" }, write: { status: "read-only" } },
      command: "sh -s -- 'CONTAINER_NAME' <<'CHECK'\n#!/bin/sh\n# check access without writing\nCHECK\n",
      script: { name: "check-storage-access.sh", content: "#!/bin/sh\n# check access without writing\n" },
    } };
  }

  if (method === "POST" && route === "/api/storage") {
    return { status: 201, body: { device: { ...storageDevice, ...asRecord(request.body) } } };
  }

  if (method === "POST" && /^\/api\/storage\/[^/]+\/refresh$/.test(route)) {
    return {
      body: {
        device: storageDevice,
        found: { candidates: [], answers: [], probes: 4 },
      },
    };
  }

  if (method === "POST" && /^\/api\/storage\/[^/]+\/browse$/.test(route)) {
    return { body: { shares: storageDevice.shares } };
  }

  if (method === "GET" && /^\/api\/storage\/[^/]+\/mount-plan$/.test(route)) {
    return {
      body: {
        plan: {
          environment: "linux",
          style: "compose-volume",
          files: [
            {
              name: "compose.override.yaml",
              mediaType: "text/yaml",
              language: "yaml",
              content:
                "services:\n  api:\n    volumes:\n      - freebootarr-filmer:/media/movies\n",
            },
            {
              name: "README.md",
              mediaType: "text/plain",
              language: "text",
              content: "# Apply the mount\n",
            },
          ],
          steps: ["Keep the override beside compose.yaml", "Run docker compose up -d"],
          warnings: [],
          refusals: [],
        },
      },
    };
  }

  if (method === "GET" && /^\/api\/storage\/[^/]+$/.test(route)) {
    return { body: { device: storageDevice } };
  }

  if (method === "DELETE" && /^\/api\/storage\/[^/]+$/.test(route)) {
    return {
      body: { device: { ...storageDevice, archivedAt: "2026-12-07T11:00:00.000Z" } },
    };
  }

  return { status: 404, body: { error: { message: "not found" } } };
}

let server: http.Server;
let base: string;
let handler: Handler = defaultHandler;
let requests: CapturedRequest[] = [];

before(async () => {
  server = http.createServer((request, response) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const text = Buffer.concat(chunks).toString("utf8");
      let body: unknown;
      if (text.length > 0) {
        try {
          body = JSON.parse(text) as unknown;
        } catch {
          body = text;
        }
      }

      const url = new URL(request.url ?? "/", "http://localhost");
      const captured: CapturedRequest = {
        method: request.method ?? "GET",
        path: url.pathname,
        search: url.searchParams,
        url: request.url ?? "/",
        body,
        headers: request.headers,
      };
      requests.push(captured);

      try {
        const result = await handler(captured);
        if (result.chunks !== undefined) {
          response.writeHead(result.status ?? 200, {
            "content-type": result.contentType ?? "text/event-stream; charset=utf-8",
            "cache-control": "no-store",
          });
          for (const chunk of result.chunks) response.write(chunk);
          response.end();
          return;
        }
        const payload = result.body === undefined ? "" : JSON.stringify(result.body);
        response.writeHead(result.status ?? 200, { "content-type": "application/json" });
        response.end(payload);
      } catch {
        response.writeHead(500, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: "fake handler failed" } }));
      }
    })();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("fake server did not bind");
  base = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  handler = defaultHandler;
  requests = [];
});

interface Capture {
  io: CliIo;
  stdout: () => string;
  stderr: () => string;
}

function capture(options: {
  env?: Readonly<Record<string, string | undefined>>;
  stdin?: string;
} = {}): Capture {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: {
      stdout: (text) => out.push(text),
      stderr: (text) => err.push(text),
      env: options.env ?? {},
      readStdin: async () => options.stdin ?? "",
      color: false,
    },
    stdout: () => out.join(""),
    stderr: () => err.join(""),
  };
}

async function run(
  args: readonly string[],
  options: { env?: Readonly<Record<string, string | undefined>>; stdin?: string } = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  const output = capture(options);
  const code = await runCli(args, output.io);
  return { code, stdout: output.stdout(), stderr: output.stderr() };
}

function runApi(
  args: readonly string[],
  options: { env?: Readonly<Record<string, string | undefined>>; stdin?: string } = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  return run([...args, "--api-url", base], options);
}

const COMMAND_ARGS: Record<string, readonly string[]> = {
  commands: [],
  help: [],
  health: [],
  version: [],
  features: [],
  overview: [],
  dashboard: [],
  diagnostics: [],
  "policies list": [],
  "library list": [],
  "library catalog": [],
  "library episodes": ["--series-key", "tvdb:81189"],
  "library title": ["movie:movie:tmdb:603"],
  "library track": ["movie:movie:tmdb:603", "--tracking", "never"],
  "library review": [],
  "library review search": ["1", "--query", "The Matrix", "--year", "1999", "--dry-run"],
  "library review accept": ["1"],
  "library review reject": ["1"],
  "library review never": ["1"],
  "library metadata": [],
  "library metadata refresh": ["--limit", "5"],
  "library metadata write": ["--limit", "5", "--apply"],
  "library metadata undo": [
    "--run",
    "metadata-write-1",
    "--dry-run",
    "--catalog-key",
    "movie:movie:tmdb:603",
  ],
  "library backfill": ["--limit", "5", "--apply"],
  "library enrich": ["--key", "music:release:deezer:123"],
  "library show": ["1"],
  "library stats": [],
  "library scan": ["--media-type", "music", "--no-wait"],
  "library scans": [],
  "library adopt": ["--scan", "scan-1", "--item", "1"],
  "library import": ["--scan", "scan-1"],
  "library organise": ["--scan", "scan-1", "--item", "1", "--dry-run"],
  "library tag-repair": ["--scan", "scan-1", "--item", "1", "--dry-run"],
  "library undo": ["--run", "run-1", "--dry-run"],
  "downloads queue": [],
  "downloads history": [],
  "downloads show": ["grab-1"],
  "downloads grab": [
    "--release-id",
    "rel-1",
    "--title",
    "Album",
    "--link",
    "https://indexer.example.test/download/1.torrent",
    "--protocol",
    "torrent",
  ],
  "downloads clients": [],
  "policies show": ["tv"],
  "wanted domains": [],
  "wanted list": [],
  "wanted add": ["--domain", "music.release", "--subject-id", "rel-1", "--subject-name", "Album"],
  "wanted run": ["--domain", "music.release"],
  "wanted acquire": ["wanted-1"],
  "wanted grab": [
    "wanted-1",
    "--indexer",
    "torznab-a",
    "--guid",
    "guid-1",
    "--title",
    "Album",
    "--override",
  ],
  "wanted set-state": ["wanted-1", "--state", "found"],
  "wanted set-quality": ["wanted-1", "--quality", "best"],
  "wanted bulk": ["--action", "state", "--state", "ignored", "--id", "wanted-1"],
  "wanted remove": ["wanted-1"],
  "discover browse": [],
  "discover shelf": ["--shelf", "trending", "--page", "2"],
  "discover availability": ["--media", "movie", "--tmdb-id", "603"],
  "discover fetch": [
    "--media",
    "movie",
    "--tmdb-id",
    "603",
    "--indexer",
    "torznab-a",
    "--guid",
    "guid-1",
    "--title",
    "The.Matrix.1999.GRP",
  ],
  "discover details": ["--catalog-key", "movie:movie:tmdb:603"],
  "discover music": [],
  "discover search": ["--query", "Matrix"],
  "discover want": ["--media", "movie", "--tmdb-id", "603"],
  "discover dismiss": ["--media", "movie", "--tmdb-id", "603"],
  "integrations list": [],
  "integrations implementations": [],
  "integrations add": [
    "--kind",
    "jellyfin",
    "--name",
    "Jellyfin",
    "--base-url",
    "http://jellyfin.lan:8096",
    "--secret",
    "fixture-secret",
  ],
  "integrations update": ["jellyfin-1", "--name", "Jellyfin"],
  "integrations test": ["jellyfin-1"],
  "integrations musicbrainz": ["jellyfin-1"],
  "integrations refresh": ["jellyfin-1"],
  "integrations search": ["jellyfin-1", "--term", "Show"],
  "integrations users": ["jellyfin-1"],
  "integrations playlists": ["jellyfin-1"],
  "integrations playlists sync": ["jellyfin-1"],
  "integrations remove": ["jellyfin-1"],
  "jobs list": [],
  "jobs configure": ["rss-sync", "--enabled", "false"],
  "jobs runs": ["--job", "rss-sync", "--status", "ok", "--limit", "5"],
  "jobs run": ["rss-sync"],
  "jobs start": [],
  "jobs stop": [],
  "sites list": [],
  "definitions list": [],
  "definitions show": ["stub-site"],
  "definitions add": [DEFINITION_FILE],
  "definitions remove": ["stub-site"],
  "definitions test": ["stub-site"],
  "notifications status": [],
  "notifications test": [],
  "setup status": [],
  "setup roots": [],
  "setup folders": [],
  "setup storage": [],
  "setup verify": ["--library-root", "/library"],
  "setup scan": ["--target", "192.168.1.50", "--consent"],
  "setup client-paths": ["--provider", "qbt-1"],
  "media list": [],
  "providers list": [],
  "providers show": ["qbt-1"],
  "providers add": [
    "--id",
    "qbt-2",
    "--kind",
    "download-client",
    "--implementation",
    "qbittorrent",
    "--name",
    "qBittorrent",
    "--base-url",
    "http://qbt.lan:8080",
    "--secret",
    "password=fixture-provider-secret",
  ],
  "providers update": ["qbt-1", "--name", "qBittorrent"],
  "providers enable": ["qbt-1"],
  "providers disable": ["qbt-1"],
  "providers archive": ["qbt-1"],
  "providers test": ["qbt-1"],
  "providers implementations": [],
  "downloads folders": ["qbt-1"],
  "downloads apply-folders": ["qbt-1"],
  "qbit probe": ["qbit-1"],
  "qbit queue": ["qbit-1"],
  "qbit categories": ["qbit-1"],
  "qbit create-category": ["qbit-1", "--name", "tv"],
  "qbit ensure-category": ["qbit-1", "--name", "tv"],
  "qbit set-category": ["qbit-1", "940062700c2f08049e2c9db1594fac24221eaab1", "--category", "movies"],
  search: ["--mode", "text", "--query", "Show"],
  parse: ["Show.S01E02.1080p.WEB-DL"],
  "metadata providers": [],
  "subtitles providers": [],
  "subtitles lookup": ["--catalog-key", "movie:movie:tmdb:603"],
  "subtitles fetch": ["--catalog-key", "movie:movie:tmdb:603", "--apply"],
  "subtitles runs": [],
  "subtitles undo": ["--id", "run-1", "--apply"],
  "artwork cache": [],
  "artwork fetch": [],
  "artwork prune": [],
  "metadata search": ["musicbrainz", "--kind", "artist", "--title", "Björk"],
  "metadata entity": ["musicbrainz", "--kind", "artist", "--id", "abc"],
  "metadata aliases": ["musicbrainz", "--kind", "artist", "--id", "abc"],
  "decide comparator": [],
  "decisions list": [],
  "decisions show": ["42"],
  "decisions record": ["--file", DECISION_FILE],
  "decisions evaluate": ["--media-type", "tv", "--file", CANDIDATE_FILE],
  "events list": [],
  "events stream": [],
  "events prune": [],
  "import plan": [
    "--file",
    "a.mkv",
    "--download-root",
    "/downloads",
    "--library-root",
    "/library",
  ],
  "import apply": [
    "--file",
    "a.mkv",
    "--download-root",
    "/downloads",
    "--library-root",
    "/library",
    "--decision",
    "42",
  ],
  "import held": ["--library-root", "/library"],
  "import sweep": ["--library-root", "/library"],
  "recovery list": [],
  "recovery restore": ["tag-repair:1"],
  "recovery prune": [],
  "auth status": [],
  "tokens list": [],
  "tokens create": ["--name", "cli-test", "--scope", "write"],
  "tokens revoke": ["tok-1"],
  "tokens scopes": [],
  "security encryption status": [],
  "security encryption verify": [],
  "security encryption seal": [],
  "security encryption rotate": [],
  "security encryption adopt": [],
  "settings list": [],
  "settings get": ["logging.level"],
  "settings set": ["logging.level", "debug"],
  "settings reset": ["logging.level"],
  "settings history": [],
  "settings export": [],
  "settings apply": [SETTINGS_FILE],
  "settings preview": [SETTINGS_FILE],
  "backup export": [],
  "backup preview": [SETTINGS_FILE],
  "backup import": [SETTINGS_FILE],
  "logs list": [],
  "logs stats": [],
  "plugins list": [],
  "plugins validate": [PLUGIN_DIR],
  "plugins install": [PLUGIN_DIR],
  "plugins activate": ["org.example.rater"],
  "plugins deactivate": ["org.example.rater"],
  "plugins status": [],
  "plugins run": ["org.example.rater"],
  "plugins stop": ["org.example.rater"],
  "plugins remove": ["org.example.rater"],
  "plugins analysis": ["org.example.rater"],
  "taste show": [],
  "taste catalogue": [],
  "taste add-genre": ["power metal", "--weight", "4.5"],
  "taste remove-genre": ["gothic"],
  "taste set": [
    "--extra-genres",
    "doom metal",
    "--exclude-genres",
    "black metal",
    "--genre-top-n",
    "20",
    "--lookback-days",
    "14",
  ],
  "taste lookup": ["opeth"],
  "taste artist": ["27617f1f-2a7b-44df-b345-0aedde68d28a"],
  "taste seed": ["27617f1f-2a7b-44df-b345-0aedde68d28a"],
  "taste unseed": ["27617f1f-2a7b-44df-b345-0aedde68d28a"],
  "taste block": ["9acaf734-b380-4c48-954c-a2cf1d7990a9"],
  "taste unblock": ["9acaf734-b380-4c48-954c-a2cf1d7990a9"],
  "taste inbox": [],
  "taste accept": ["1"],
  "taste reject": ["1"],
  "taste sync-jellyfin": ["--instance", "jellyfin-1", "--user", "user-1"],
  "setup libraries": ["--url", JELLYFIN_URL, "--secret", JELLYFIN_KEY],
  "setup network": [],
  "setup detect": ["--consent"],
  "setup discoverable": [],
  "setup import preview": [
    "--kind",
    "sonarr",
    "--base-url",
    "http://sonarr.lan:8989",
    "--source-key",
    "fixture-arr-key",
  ],
  "setup import": [
    "--kind",
    "sonarr",
    "--base-url",
    "http://sonarr.lan:8989",
    "--source-key",
    "fixture-arr-key",
    "--secret",
    "sonarr:downloadClient:1/password=fixture-arr-secret",
  ],
  "storage list": [],
  "storage check": ["/movies"],
  "storage mounts": [],
  "storage show": ["nas-1"],
  "storage add": [
    "--host",
    "192.168.1.50",
    "--name",
    "Lab NAS",
    "--vendor",
    "synology",
    "--confidence",
    "confirmed",
  ],
  "storage refresh": ["nas-1"],
  "storage forget": ["nas-1"],
  "storage browse": [
    "nas-1",
    "--secret",
    "username=media",
    "--secret",
    "password=fixture-storage-secret",
  ],
  "storage mount-plan": [
    "nas-1",
    "--share",
    "Filmer",
    "--environment",
    "linux",
    "--style",
    "compose-volume",
    "--container-path",
    "/media/movies",
  ],
};

interface Envelope {
  ok: boolean;
  data?: Record<string, unknown>;
  error?: { message: string; status: number };
}

function envelope(text: string): Envelope {
  return JSON.parse(text) as Envelope;
}

test("health --json prints the success envelope and exits 0", async () => {
  const result = await runApi(["health", "--json"]);

  assert.equal(result.code, 0);
  assert.equal(result.stderr, "");
  const body = envelope(result.stdout);
  assert.equal(body.ok, true);
  assert.equal(asRecord(body.data).ok, true);
  assert.equal(asRecord(body.data).schema, 7);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.path, "/health");
});

test("a 404 prints the error envelope on stderr and exits 1", async () => {
  const result = await runApi(["decisions", "show", "999", "--json"]);

  assert.equal(result.code, 1);
  assert.equal(result.stdout, "");
  const body = envelope(result.stderr);
  assert.equal(body.ok, false);
  assert.equal(body.error?.status, 404);
  assert.match(body.error?.message ?? "", /not found/);
});

test("an unknown flag exits 2 without sending a request", async () => {
  const result = await runApi(["decisions", "list", "--nope", "--json"]);

  assert.equal(result.code, 2);
  assert.equal(result.stdout, "");
  assert.equal(requests.length, 0);
  const body = envelope(result.stderr);
  assert.equal(body.ok, false);
  assert.equal(body.error?.status, 2);
  assert.match(body.error?.message ?? "", /unknown option --nope/);
});

test("a non-numeric decision id is a usage error without a request", async () => {
  const result = await runApi(["decisions", "show", "abc", "--json"]);

  assert.equal(result.code, 2);
  assert.equal(requests.length, 0);
  assert.match(envelope(result.stderr).error?.message ?? "", /positive integer/);
});

test("an unreachable server exits 3 with status 0 in the envelope", async () => {
  const probe = http.createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const address = probe.address();
  if (address === null || typeof address === "string") throw new Error("probe did not bind");
  const port = address.port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));

  const result = await run([
    "health",
    "--api-url",
    `http://127.0.0.1:${port}`,
    "--timeout",
    "500",
    "--json",
  ]);

  assert.equal(result.code, 3);
  assert.equal(result.stdout, "");
  const body = envelope(result.stderr);
  assert.equal(body.ok, false);
  assert.equal(body.error?.status, 0);
  assert.match(body.error?.message ?? "", /cannot reach the API server/);
});

test("sites list is a plain read until --capabilities is asked for", async () => {
  const plain = await runApi(["sites", "list", "--json"]);
  assert.equal(plain.code, 0);
  assert.equal(requests[0]?.url, "/api/sites");
  assert.equal(asRecord(envelope(plain.stdout).data).count, 1);

  requests = [];
  const withCaps = await runApi(["sites", "list", "--capabilities", "--json"]);
  assert.equal(withCaps.code, 0);
  assert.equal(requests[0]?.url, "/api/sites?capabilities=true");
  const data = asRecord(envelope(withCaps.stdout).data);
  const rows = data.sites as Record<string, unknown>[];
  const status = asRecord(rows[0]?.capabilitiesStatus);
  assert.equal(status.status, "stale");
  assert.equal(asRecord(status.capabilities).pagination, "offset");
});

test("definitions list reports a broken file with its first error", async () => {
  const plain = await runApi(["definitions", "list"]);
  assert.equal(plain.code, 0);
  assert.equal(requests[0]?.url, "/api/definitions");
  // A stored file that does not validate is in the table, not silently dropped.
  assert.match(plain.stdout, /stub-site/);
  assert.match(plain.stdout, /old-site/);
  assert.match(plain.stdout, /missing-title/);

  requests = [];
  const jsonRun = await runApi(["definitions", "list", "--json"]);
  assert.equal(jsonRun.code, 0);
  const data = asRecord(envelope(jsonRun.stdout).data);
  assert.equal(data.count, 1);
  const broken = data.broken as Record<string, unknown>[];
  assert.equal(broken.length, 1);
  const errors = broken[0]?.errors as Record<string, unknown>[];
  assert.equal(errors[0]?.code, "missing-title");

  const quiet = await runApi(["definitions", "list", "--quiet"]);
  assert.equal(quiet.code, 0);
  assert.equal(quiet.stdout.trim(), "stub-site");
});

test("definitions show prints the document the route returns", async () => {
  const jsonRun = await runApi(["definitions", "show", "stub-site", "--json"]);
  assert.equal(jsonRun.code, 0);
  assert.equal(requests[0]?.path, "/api/definitions/stub-site");
  const definition = asRecord(asRecord(envelope(jsonRun.stdout).data).definition);
  assert.equal(definition.id, "stub-site");
  assert.equal(definition.baseUrl, "https://stub.example.test");

  const human = await runApi(["definitions", "show", "stub-site"]);
  assert.equal(human.code, 0);
  assert.match(human.stdout, /"version": 1/);
});

test("definitions add posts the named document and --dry-run sends nothing", async () => {
  const added = await runApi(["definitions", "add", DEFINITION_FILE, "--json"]);
  assert.equal(added.code, 0, added.stderr);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.method, "POST");
  assert.equal(requests[0]?.path, "/api/definitions");
  const sent = asRecord(requests[0]?.body);
  assert.equal(sent.id, "stub-site");
  assert.equal(sent.version, 1);
  assert.deepEqual(asRecord(envelope(added.stdout).data).definition, definitionSummary());

  requests = [];
  const dry = await runApi(["definitions", "add", DEFINITION_FILE, "--dry-run", "--json"]);
  assert.equal(dry.code, 0, dry.stderr);
  assert.equal(requests.length, 0, "a dry run must send nothing");
  const preview = asRecord(envelope(dry.stdout).data);
  assert.equal(preview.dryRun, true);
  assert.equal(asRecord(preview.body).id, "stub-site");
});

test("definitions add reads stdin when the source is -", async () => {
  const result = await runApi(["definitions", "add", "-", "--json"], {
    stdin: JSON.stringify(definitionDocument()),
  });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(requests[0]?.path, "/api/definitions");
  assert.equal(asRecord(requests[0]?.body).id, "stub-site");
});

test("definitions remove names the id the route removed", async () => {
  const result = await runApi(["definitions", "remove", "stub-site", "--json"]);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(requests[0]?.method, "DELETE");
  assert.equal(requests[0]?.path, "/api/definitions/stub-site");
  assert.deepEqual(envelope(result.stdout).data, { removed: "stub-site" });
});

test("a probe the site refuses exits 1 with its kind and reason", async () => {
  handler = (request) => {
    if (request.method === "POST" && request.path === "/api/definitions/stub-site/test") {
      return {
        body: { id: "stub-site", ok: false, kind: "http", reason: "HTTP 403 from the site" },
      };
    }
    return defaultHandler(request);
  };

  const result = await runApi(["definitions", "test", "stub-site", "--json"]);
  assert.equal(result.code, 1);
  assert.equal(result.stdout, "");
  const body = envelope(result.stderr);
  assert.equal(body.ok, false);
  assert.match(body.error?.message ?? "", /http/);
  assert.match(body.error?.message ?? "", /HTTP 403/);
});

test("a probe the definition answers is a success", async () => {
  const result = await runApi(["definitions", "test", "stub-site", "--json"]);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(requests[0]?.path, "/api/definitions/stub-site/test");
  assert.deepEqual(envelope(result.stdout).data, { id: "stub-site", ok: true });
});

test("setup status reads /api/setup and --quiet prints the next check", async () => {
  const jsonRun = await runApi(["setup", "status", "--json"]);
  assert.equal(jsonRun.code, 0);
  assert.equal(requests[0]?.url, "/api/setup");
  const data = asRecord(envelope(jsonRun.stdout).data);
  assert.equal(data.next, "site");
  assert.equal(data.ready, false);
  assert.equal(data.firstRun, false);
  assert.equal((data.checks as unknown[]).length, 4);

  requests = [];
  const quiet = await runApi(["setup", "status", "--quiet"]);
  assert.equal(quiet.code, 0);
  assert.equal(quiet.stdout.trim(), "site");
});

test("setup detect posts consent and --quiet prints the answering range", async () => {
  const jsonRun = await runApi(["setup", "detect", "--consent", "--json"]);
  assert.equal(jsonRun.code, 0, jsonRun.stderr);
  assert.deepEqual(requests[0]?.body, { consent: true });
  assert.equal(requests[0]?.path, "/api/setup/network/detect");
  const data = asRecord(envelope(jsonRun.stdout).data);
  assert.equal(data.target, "192.168.1.0/24");
  assert.match(String(data.summary), /through your router/);

  requests = [];
  const quiet = await runApi(["setup", "detect", "--consent", "--quiet"]);
  assert.equal(quiet.code, 0);
  assert.equal(quiet.stdout.trim(), "192.168.1.0/24");
  assert.deepEqual(requests[0]?.body, { consent: true });
});

test("setup scan accepts several networks in one --target", async () => {
  const run = await runApi([
    "setup",
    "scan",
    "--target",
    "192.168.1.0/24, 10.0.0.0/24",
    "--consent",
    "--json",
  ]);
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(requests[0]?.body, {
    targets: ["192.168.1.0/24", "10.0.0.0/24"],
    consent: true,
  });
  assert.equal(requests[0]?.path, "/api/setup/scan");
});

test("setup scan sends the backend and thorough choices, and names the silent hosts", async () => {
  const flags = await runApi([
    "setup",
    "scan",
    "--target",
    "192.168.1.0/24",
    "--consent",
    "--backend",
    "naabu",
    "--scan-type",
    "syn",
    "--thorough",
    "--json",
  ]);
  assert.equal(flags.code, 0, flags.stderr);
  assert.deepEqual(requests[0]?.body, {
    target: "192.168.1.0/24",
    consent: true,
    backend: "naabu",
    scanType: "syn",
    thorough: true,
  });
  assert.equal(requests[0]?.path, "/api/setup/scan");

  // A fast report that left silent hosts alone says how to check them, and a
  // backend that omitted host/port checks is never reported as "closed".
  requests = [];
  handler = (call) =>
    call.path === "/api/setup/scan"
      ? {
          body: {
            hosts: ["192.168.1.1"],
            ports: [8096],
            candidates: [],
            answers: [],
            probes: 16,
            durationMs: 900,
            backend: "naabu",
            liveHosts: ["192.168.1.1"],
            silentHosts: ["192.168.1.2", "192.168.1.3"],
            requested: 32,
            reported: 16,
            attempted: 32,
            notReported: 16,
            thorough: false,
            hint: null,
          },
        }
      : defaultHandler(call);
  const fast = await runApi(["setup", "scan", "--target", "192.168.1.0/24", "--consent"]);
  assert.equal(fast.code, 0, fast.stderr);
  assert.match(fast.stdout, /2 hosts did not answer on any port; rerun with --thorough/);
  assert.match(fast.stdout, /16 requested host\/port checks were not reported/);
});

test("setup scan --storage asks for the storage pass and names the devices in the text", async () => {
  const truenas = {
    host: "192.168.77.71",
    name: "truenas.local",
    vendor: "truenas",
    label: "TrueNAS",
    product: "TrueNAS",
    confidence: "confirmed",
    protocols: ["nfs"],
    shares: [
      {
        protocol: "nfs",
        name: "/mnt/storage/Filmer",
        path: "/mnt/storage/Filmer",
        access: "anonymous",
      },
    ],
    evidence: [{ seen: 'TLS certificate subject "CN=*, O=iXsystems, C=US"', strength: "confirm" }],
  };
  handler = (call) =>
    call.path === "/api/setup/scan"
      ? {
          body: {
            hosts: ["192.168.77.10"],
            ports: [8096],
            candidates: [
              {
                host: "192.168.77.10",
                port: 8096,
                app: "jellyfin",
                label: "Jellyfin",
                kind: "media-server",
                evidence: [{ app: "jellyfin", seen: "Jellyfin Server", strength: "confirm" }],
                confidence: "confirmed",
              },
            ],
            answers: [],
            storage: [truenas],
            storageProbes: 4,
            probes: 16,
            durationMs: 900,
            hint: null,
          },
        }
      : defaultHandler(call);

  const asked = await runApi([
    "setup",
    "scan",
    "--target",
    "192.168.77.0/24",
    "--consent",
    "--storage",
    "--json",
  ]);
  assert.equal(asked.code, 0, asked.stderr);
  assert.deepEqual(requests[0]?.body, {
    target: "192.168.77.0/24",
    consent: true,
    includeStorage: true,
  });
  assert.deepEqual(asRecord(envelope(asked.stdout).data).storage, [truenas]);

  // The table stays app rows; the device is one line of text beside them.
  const text = await runApi([
    "setup",
    "scan",
    "--target",
    "192.168.77.0/24",
    "--consent",
    "--storage",
  ]);
  assert.equal(text.code, 0, text.stderr);
  assert.match(text.stdout, /TrueNAS at 192\.168\.77\.71 \(confirmed, nfs\)/);

  // Quiet stays the confirmed app ids: a storage device is not an app id, and a
  // script must not read a NAS address as one.
  const quiet = await runApi([
    "setup",
    "scan",
    "--target",
    "192.168.77.0/24",
    "--consent",
    "--storage",
    "--quiet",
  ]);
  assert.equal(quiet.code, 0, quiet.stderr);
  assert.equal(quiet.stdout.trim(), "192.168.77.10:8096");
});

test("setup scan --save asks the server to record and prints what it wrote", async () => {
  const truenas = {
    host: "192.168.77.71",
    name: "truenas.local",
    vendor: "truenas",
    label: "TrueNAS",
    confidence: "confirmed",
    protocols: ["nfs"],
    shares: [],
    evidence: [{ seen: "NFS exports /mnt/storage/Filmer", strength: "confirm" }],
  };
  let recorded: unknown = { saved: 1, names: ["truenas.local"] };
  handler = (call) =>
    call.path === "/api/setup/scan"
      ? {
          body: {
            hosts: ["192.168.77.10"],
            ports: [],
            candidates: [],
            answers: [],
            storage: [truenas],
            storageProbes: 4,
            recorded,
            probes: 16,
            durationMs: 900,
            hint: null,
          },
        }
      : defaultHandler(call);

  const asked = await runApi([
    "setup",
    "scan",
    "--target",
    "192.168.77.0/24",
    "--consent",
    "--storage",
    "--save",
    "--json",
  ]);
  assert.equal(asked.code, 0, asked.stderr);
  assert.deepEqual(requests[0]?.body, {
    target: "192.168.77.0/24",
    consent: true,
    includeStorage: true,
    persist: true,
  });
  assert.deepEqual(asRecord(envelope(asked.stdout).data).recorded, {
    saved: 1,
    names: ["truenas.local"],
  });

  const text = await runApi([
    "setup",
    "scan",
    "--target",
    "192.168.77.0/24",
    "--consent",
    "--storage",
    "--save",
  ]);
  assert.equal(text.code, 0, text.stderr);
  assert.match(text.stdout, /recorded 1 file server/);

  // Nothing confirmed is a real result: the line says zero rather than vanishing.
  recorded = { saved: 0, names: [], refusals: ["storage device generic-nas is archived"] };
  const none = await runApi([
    "setup",
    "scan",
    "--target",
    "192.168.77.0/24",
    "--consent",
    "--storage",
    "--save",
  ]);
  assert.equal(none.code, 0, none.stderr);
  assert.match(none.stdout, /recorded 0 file servers/);
  assert.match(none.stdout, /not recorded: storage device generic-nas is archived/);
});

test("setup scan --save without --storage is a usage error and sends nothing", async () => {
  const result = await runApi([
    "setup",
    "scan",
    "--target",
    "192.168.77.0/24",
    "--consent",
    "--save",
  ]);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /--save needs --storage/);
  assert.equal(requests.length, 0);
});

/**
 * These cases drive the command value directly through the same real
 * `ApiClient` and fake server every other case uses; the registry table above
 * covers the dispatch half, so the envelope and the exit codes are pinned by
 * the shared machinery `setup scan` already exercises.
 */
async function runSetupLibraries() {
  const client = new ApiClient({ baseUrl: base });
  return setupLibrariesCommand.run(
    {
      client,
      readStdin: async () => "",
      commands: COMMANDS,
      dryRun: false,
      json: true,
      quiet: false,
      emit: () => {},
    },
    new ParsedArgs(
      new Map<string, string | boolean | readonly string[]>([
        ["--url", JELLYFIN_URL],
        ["--secret", JELLYFIN_KEY],
      ]),
      [],
    ),
  );
}

test("setup libraries reads the folders and prints the command that applies each root", async () => {
  assert.equal(setupLibrariesCommand.mutates, false);
  assert.equal(setupLibrariesCommand.endpoint, "POST /api/setup/libraries");
  // Missing required options are a usage error (exit 2) before the command runs.
  for (const name of ["--url", "--secret"]) {
    assert.equal(
      setupLibrariesCommand.args.find((arg) => arg.name === name)?.required,
      true,
      `${name} must be required`,
    );
  }

  const result = await runSetupLibraries();

  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.method, "POST");
  assert.equal(requests[0]?.path, "/api/setup/libraries");
  assert.deepEqual(requests[0]?.body, { baseUrl: JELLYFIN_URL, apiKey: JELLYFIN_KEY });

  const data = asRecord(result.data);
  assert.equal(data.app, "jellyfin");
  assert.equal((data.suggestions as unknown[]).length, 2);
  assert.equal(
    result.text,
    [
      'media.music.library_root = /media/music   (library "Music")   freebootarr settings set media.music.library_root /media/music',
      'media.movie.library_root = /media/movies   (library "Movies")   freebootarr settings set media.movie.library_root /media/movies',
    ].join("\n"),
    "each suggestion prints the exact settings command that would apply it",
  );
  assert.deepEqual(result.quiet, ["media.music.library_root", "media.movie.library_root"]);
  assert.equal(JSON.stringify(result).includes(JELLYFIN_KEY), false, "the key is never printed");
});

test("setup libraries prints the server's hint when there is nothing to suggest", async () => {
  handler = (request) => {
    if (request.method === "POST" && request.path === "/api/setup/libraries") {
      return {
        body: {
          app: "jellyfin",
          libraries: [],
          suggestions: [],
          hint: "Jellyfin answered but has no libraries configured yet.",
        },
      };
    }
    return defaultHandler(request);
  };

  const result = await runSetupLibraries();

  assert.equal(result.text, "Jellyfin answered but has no libraries configured yet.");
  assert.deepEqual(result.quiet, []);
});

test("setup libraries surfaces a refused Jellyfin key as the API's 401", async () => {
  handler = (request) => {
    if (request.method === "POST" && request.path === "/api/setup/libraries") {
      return {
        status: 401,
        body: {
          error: { message: "the library listing: the server refused the API key (HTTP 401)" },
        },
      };
    }
    return defaultHandler(request);
  };

  await assert.rejects(runSetupLibraries(), (error: unknown) => {
    assert.ok(error instanceof ApiError, "a 4xx is the shared client's ApiError (exit 1)");
    assert.equal(error.status, 401);
    assert.match(error.message, /refused the API key/);
    assert.equal(error.message.includes(JELLYFIN_KEY), false);
    return true;
  });
});

test("setup storage reads the mounted shares, marks a read-only one and names no fix when empty", async () => {
  const jsonRun = await runApi(["setup", "storage", "--json"]);
  assert.equal(jsonRun.code, 0, jsonRun.stderr);
  assert.equal(requests[0]?.method, "GET");
  assert.equal(requests[0]?.path, "/api/setup/storage/suggestions");

  const data = asRecord(envelope(jsonRun.stdout).data);
  const suggestions = data.suggestions as Record<string, unknown>[];
  assert.equal(suggestions.length, 1);
  assert.equal(suggestions[0]?.purpose, "movie");
  assert.equal(suggestions[0]?.path, "/mnt/nas/movies");
  assert.deepEqual(suggestions[0]?.share, { protocol: "smb", host: "nas.lan", name: "media" });
  assert.equal(
    suggestions[0]?.reason,
    'the share "media" is mounted at /mnt/nas and its name suggests movie',
  );

  const human = await runApi(["setup", "storage"]);
  assert.equal(human.code, 0, human.stderr);
  assert.match(human.stdout, /^purpose\s+path\s+source\s+status\s*$/m);
  assert.match(human.stdout, /^movie\s+\/mnt\/nas\/movies\s+\/\/nas\.lan\/media\s+read-only$/m);

  requests = [];
  const quiet = await runApi(["setup", "storage", "--quiet"]);
  assert.equal(quiet.code, 0, quiet.stderr);
  assert.equal(quiet.stdout.trim(), "movie=/mnt/nas/movies");

  // Nothing mounted is not "no NAS": the empty answer points at the scan
  // instead of inventing a suggestion.
  handler = (request) =>
    request.method === "GET" && request.path === "/api/setup/storage/suggestions"
      ? { body: { suggestions: [] } }
      : defaultHandler(request);
  const empty = await runApi(["setup", "storage"]);
  assert.equal(empty.code, 0, empty.stderr);
  assert.equal(
    empty.stdout.trim(),
    "nothing mounted looks like a library; a NAS that is not mounted yet is what `setup scan` finds.",
  );
});

test("media list reads /api/media and --quiet prints only the enabled types", async () => {
  const jsonRun = await runApi(["media", "list", "--json"]);
  assert.equal(jsonRun.code, 0);
  assert.equal(requests[0]?.url, "/api/media");

  const data = asRecord(envelope(jsonRun.stdout).data);
  assert.equal(data.count, 3);
  assert.deepEqual(data.enabled, ["music", "tv"]);
  const rows = data.media as Record<string, unknown>[];
  const movie = rows.find((row) => row.mediaType === "movie");
  assert.equal(movie?.enabled, false, "a disabled type is still a row, with its switch off");
  assert.equal(movie?.library, 4, "a disabled type keeps reporting its rows");

  requests = [];
  const quiet = await runApi(["media", "list", "--quiet"]);
  assert.equal(quiet.code, 0);
  assert.deepEqual(quiet.stdout.trim().split("\n"), ["music", "tv"]);
});

test("notifications status reads the state route and never prints the URL", async () => {
  const result = await runApi(["notifications", "status", "--json"]);

  assert.equal(result.code, 0);
  assert.deepEqual(
    requests.map((request) => `${request.method} ${request.path}`),
    ["GET /api/notifications"],
  );
  const data = asRecord(envelope(result.stdout).data);
  const state = asRecord(data.notifications);
  assert.equal(asRecord(state.webhook).host, "hooks.example.test");
  assert.equal(state.pending, 2);
  assert.equal(asRecord(state.cursor).lastEventId, 12);
  assert.ok(!result.stdout.includes("hooks.example.test/hooks"), "the path is not published");
});

test("notifications test posts to the test route and prints a refusal as an outcome", async () => {
  const result = await runApi(["notifications", "test", "--json"]);

  assert.equal(result.code, 0, "a refused webhook is an outcome, not a CLI failure");
  assert.deepEqual(
    requests.map((request) => `${request.method} ${request.path}`),
    ["POST /api/notifications/test"],
  );
  const data = asRecord(envelope(result.stdout).data);
  assert.equal(data.ok, false);
  assert.match(String(data.reason), /answered 500/);
});

test("auth status answers without a key, and says who the caller is", async () => {
  const anonymous = await runApi(["auth", "status", "--json"]);

  assert.equal(anonymous.code, 0);
  const body = envelope(anonymous.stdout);
  assert.equal(asRecord(body.data).enabled, true);
  assert.equal(asRecord(body.data).actor, "anonymous");
  assert.equal(asRecord(body.data).scope, null);

  requests = [];
  const withKey = await runApi(["auth", "status", "--json", "--api-key", "fbk_presented_key"]);
  assert.equal(withKey.code, 0);
  const presented = asRecord(envelope(withKey.stdout).data);
  assert.equal(presented.authenticated, true);
  assert.equal(presented.actor, "token:fbk_0000000000bb");
  assert.deepEqual(presented.scopes, ["read"]);
  // A census the caller may not read is null, never a zero.
  assert.equal(presented.tokens, null);
});

test("decisions list sends exactly the query the API expects", async () => {
  const result = await runApi(["decisions", "list", "--limit", "5", "--json"]);

  assert.equal(result.code, 0);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.url, "/api/decisions?limit=5");
  assert.equal(requests[0]?.search.get("limit"), "5");
});

test("decisions list maps every filter option to its API parameter", async () => {
  await runApi([
    "decisions",
    "list",
    "--media-type",
    "tv",
    "--outcome",
    "rejected",
    "--gate",
    "quality_unknown",
    "--reason",
    "language_not_allowed",
    "--subject",
    "show-1",
    "--run",
    "run-1",
    "--release-identity",
    "4a2c9e",
    "--limit",
    "5",
    "--offset",
    "10",
    "--json",
  ]);

  assert.equal(
    requests[0]?.url,
    "/api/decisions?mediaType=tv&outcome=rejected&gate=quality_unknown&reasonCode=language_not_allowed&subjectId=show-1&runId=run-1&releaseIdentity=4a2c9e&limit=5&offset=10",
  );
});

test("decisions record overlays release flags on the body it read", async () => {
  const result = await runApi([
    "decisions",
    "record",
    "--file",
    DECISION_FILE,
    "--indexer-id",
    "my-tracker",
    "--guid",
    "abc-123",
    "--info-hash",
    "0f1e2d",
    "--size-bytes",
    "734003200",
    "--json",
  ]);

  assert.equal(result.code, 0);
  const post = requests.find((request) => request.method === "POST");
  assert.ok(post);
  const body = asRecord(post.body);
  assert.equal(body.subjectId, "show-1");
  assert.deepEqual(body.release, {
    indexerId: "my-tracker",
    guid: "abc-123",
    infoHash: "0f1e2d",
    sizeBytes: 734003200,
  });
});

test("a release flag without --indexer-id is a usage error", async () => {
  const result = await runApi([
    "decisions",
    "record",
    "--file",
    DECISION_FILE,
    "--guid",
    "abc-123",
  ]);

  assert.equal(result.code, 2);
  assert.match(result.stderr, /--indexer-id is required/);
  assert.equal(requests.length, 0);
});

test("events list maps --after-id to afterId", async () => {
  await runApi([
    "events",
    "list",
    "--after-id",
    "7",
    "--type",
    "settings.changed",
    "--limit",
    "9",
    "--json",
  ]);

  assert.equal(requests[0]?.url, "/api/events?type=settings.changed&afterId=7&limit=9");
});

test("events list maps class and decision filters", async () => {
  await runApi([
    "events",
    "list",
    "--class",
    "decisions",
    "--media-type",
    "music",
    "--outcome",
    "rejected",
    "--gate",
    "quality_unknown",
    "--reason",
    "language_not_allowed",
    "--release-identity",
    "idx:guid",
    "--subject",
    "rel-1",
    "--run",
    "run-1",
    "--json",
  ]);

  const url = new URL(requests[0]?.url ?? "", "http://localhost");
  assert.equal(url.pathname, "/api/events");
  assert.equal(url.searchParams.get("eventClass"), "decisions");
  assert.equal(url.searchParams.get("mediaType"), "music");
  assert.equal(url.searchParams.get("outcome"), "rejected");
  assert.equal(url.searchParams.get("gate"), "quality_unknown");
  assert.equal(url.searchParams.get("reasonCode"), "language_not_allowed");
  assert.equal(url.searchParams.get("releaseIdentity"), "idx:guid");
  assert.equal(url.searchParams.get("subjectId"), "rel-1");
  assert.equal(url.searchParams.get("runId"), "run-1");
});

test("events prune previews by default and maps scope, class and confirmation flags", async () => {
  requests = [];
  const preview = await runApi(["events", "prune", "--json"]);
  assert.equal(preview.code, 0, preview.stderr);
  assert.equal(requests[0]?.path, "/api/events/prune");
  assert.deepEqual(requests[0]?.body, { scope: "retention", dryRun: true });
  assert.equal(asRecord(envelope(preview.stdout).data).dryRun, true);

  requests = [];
  const applied = await runApi(["events", "prune", "--class", "jobs", "--apply", "--json"]);
  assert.equal(applied.code, 0, applied.stderr);
  assert.deepEqual(requests[0]?.body, {
    scope: "retention",
    dryRun: false,
    eventClass: "jobs",
  });

  requests = [];
  await runApi(["events", "prune", "--before", "2026-12-01T00:00:00.000Z", "--json"]);
  assert.deepEqual(requests[0]?.body, {
    scope: "before",
    dryRun: true,
    before: "2026-12-01T00:00:00.000Z",
  });

  requests = [];
  await runApi(["events", "prune", "--older-than-days", "30", "--json"]);
  const older = asRecord(requests[0]?.body);
  assert.equal(older.scope, "before");
  assert.equal(older.dryRun, true);
  assert.match(String(older.before), /^\d{4}-\d{2}-\d{2}T/);

  requests = [];
  const all = await runApi([
    "events",
    "prune",
    "--all",
    "--apply",
    "--confirm-delete-all",
    "--json",
  ]);
  assert.equal(all.code, 0, all.stderr);
  assert.deepEqual(requests[0]?.body, {
    scope: "all",
    dryRun: false,
    confirm: "DELETE ALL EVENTS",
  });
});

test("events prune --all --apply needs --confirm-delete-all and rejects conflicting scopes", async () => {
  requests = [];
  const missingConfirm = await runApi(["events", "prune", "--all", "--apply", "--json"]);
  assert.equal(missingConfirm.code, 2);
  assert.match(missingConfirm.stderr, /--confirm-delete-all/);
  assert.equal(requests.length, 0);

  const conflicting = await runApi(["events", "prune", "--all", "--before", "2026-12-01", "--json"]);
  assert.equal(conflicting.code, 2);
  assert.match(conflicting.stderr, /--all cannot be combined/);
  assert.equal(requests.length, 0);
});

test("settings set sends the typed PATCH body the server expects", async () => {
  const result = await runApi(["settings", "set", "logging.level", "debug", "--json"]);

  assert.equal(result.code, 0);
  const patch = requests.find((request) => request.method === "PATCH");
  assert.ok(patch, "expected a PATCH request");
  assert.equal(patch.path, "/api/settings");
  assert.deepEqual(patch.body, {
    updates: [{ key: "logging.level", value: "debug" }],
  });

  assert.equal(requests.filter((request) => request.method === "GET")[0]?.path, "/api/settings");
});

test("settings set keeps a numeric setting numeric", async () => {
  await runApi(["settings", "set", "min_score", "0.25", "--json"]);

  const patch = requests.find((request) => request.method === "PATCH");
  assert.ok(patch);
  assert.deepEqual(patch.body, { updates: [{ key: "min_score", value: 0.25 }] });
});

test("settings set parses a tiers value as nested JSON rather than a flat list", async () => {
  const result = await runApi([
    "settings",
    "set",
    "media.movie.indexers.tiers",
    '[["site-a"],["site-b"]]',
    "--json",
  ]);
  assert.equal(result.code, 0, result.stderr);
  const patch = requests.find((request) => request.method === "PATCH");
  assert.ok(patch);
  assert.deepEqual(patch.body, {
    updates: [
      { key: "media.movie.indexers.tiers", value: [["site-a"], ["site-b"]] },
    ],
  });

  requests = [];
  const refused = await runApi([
    "settings",
    "set",
    "media.movie.indexers.tiers",
    "site-a,site-b",
    "--json",
  ]);
  assert.equal(refused.code, 2);
  assert.match(refused.stderr, /JSON array of site-id tiers/);
  assert.equal(requests.some((request) => request.method === "PATCH"), false);
});

test("--dry-run sends nothing and prints the mutating request", async () => {
  const result = await runApi([
    "settings",
    "set",
    "logging.level",
    "debug",
    "--dry-run",
  ]);

  assert.equal(result.code, 0);
  assert.equal(requests.length, 0);
  assert.equal(result.stderr, "");
  assert.match(result.stdout, /DRY RUN PATCH \/api\/settings/);
  assert.match(result.stdout, /logging\.level/);
});

test("settings export prints the portable document and --out writes it", async () => {
  const result = await runApi(["settings", "export", "--json"]);

  assert.equal(result.code, 0);
  const data = asRecord(envelope(result.stdout).data);
  assert.equal(data.format, "freebootarr.settings");
  assert.equal(asRecord(data.settings)["logs.level"], "debug");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-cli-settings-"));
  try {
    const out = path.join(dir, "export.json");
    const written = await runApi(["settings", "export", "--out", out, "--json"]);
    assert.equal(written.code, 0);
    const parsed = JSON.parse(fs.readFileSync(out, "utf8")) as Record<string, unknown>;
    assert.equal(parsed.format, "freebootarr.settings");
    assert.equal(parsed.version, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("backup export levels use the backup route and never print the passphrase", async () => {
  const overrides = await runApi(["backup", "export", "--level", "overrides", "--json"]);
  assert.equal(overrides.code, 0, overrides.stderr);
  assert.equal(requests[0]?.method, "POST");
  assert.equal(requests[0]?.path, "/api/backup/export");
  assert.deepEqual(requests[0]?.body, { level: "overrides" });
  assert.equal(asRecord(envelope(overrides.stdout).data).format, "freebootarr.settings");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-cli-backup-"));
  try {
    const passFile = path.join(dir, "pass.txt");
    const passphrase = "correct horse battery staple";
    fs.writeFileSync(passFile, `${passphrase}\n`, "utf8");
    requests = [];
    const config = await runApi([
      "backup",
      "export",
      "--level",
      "configuration",
      "--passphrase-file",
      passFile,
      "--json",
    ]);
    assert.equal(config.code, 0, config.stderr);
    assert.equal(requests[0]?.path, "/api/backup/export");
    assert.deepEqual(requests[0]?.body, { level: "configuration", passphrase });
    assert.equal(config.stdout.includes(passphrase), false);
    assert.equal(config.stderr.includes(passphrase), false);
    assert.equal(asRecord(envelope(config.stdout).data).format, "freebootarr.backup");

    const out = path.join(dir, "backup.json");
    requests = [];
    const written = await runApi([
      "backup",
      "export",
      "--level",
      "configuration",
      "--passphrase-file",
      passFile,
      "--out",
      out,
      "--json",
    ]);
    assert.equal(written.code, 0, written.stderr);
    assert.equal(requests.length, 1);
    assert.equal(
      (JSON.parse(fs.readFileSync(out, "utf8")) as Record<string, unknown>).format,
      "freebootarr.backup",
    );

    requests = [];
    const dry = await runApi(
      [
        "backup",
        "export",
        "--level",
        "configuration",
        "--passphrase-stdin",
        "--dry-run",
        "--json",
      ],
      { stdin: `${passphrase}\n` },
    );
    assert.equal(dry.code, 0, dry.stderr);
    assert.equal(requests.length, 0, "a dry run must send nothing");
    assert.equal(dry.stdout.includes(passphrase), false, "the dry-run preview leaked the passphrase");
    assert.equal(dry.stderr.includes(passphrase), false);
    assert.match(dry.stdout, /\[redacted\]/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  requests = [];
  const missing = await runApi(["backup", "export", "--level", "configuration", "--json"]);
  assert.equal(missing.code, 2);
  assert.equal(requests.length, 0);
});

test("backup preview, import and state upload carry the passphrase in body or header", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-cli-backup-import-"));
  const passphrase = "correct horse battery staple";
  try {
    const encryptedFile = path.join(dir, "backup.json");
    const document = {
      format: "freebootarr.backup",
      version: 1,
      exportedAt: "2026-12-14T00:00:00.000Z",
      kdf: { name: "scrypt", salt: "c2FsdA==", N: 2, r: 1, p: 1, keyLen: 32 },
      cipher: { name: "aes-256-gcm", iv: "aXY=", tag: "dGFn" },
      ciphertext: "Y2lwaGVydGV4dA==",
    };
    fs.writeFileSync(encryptedFile, JSON.stringify(document), "utf8");

    const preview = await runApi(
      ["backup", "preview", encryptedFile, "--passphrase-stdin", "--json"],
      { stdin: `${passphrase}\n` },
    );
    assert.equal(preview.code, 0, preview.stderr);
    assert.equal(requests[0]?.path, "/api/backup/import");
    assert.equal(asRecord(requests[0]?.body).dryRun, true);
    assert.equal(asRecord(requests[0]?.body).passphrase, passphrase);
    assert.equal(preview.stdout.includes(passphrase), false);
    assert.equal(asRecord(envelope(preview.stdout).data).dryRun, true);

    requests = [];
    const applied = await runApi(
      ["backup", "import", encryptedFile, "--passphrase-stdin", "--json"],
      { stdin: `${passphrase}\n` },
    );
    assert.equal(applied.code, 0, applied.stderr);
    assert.equal(asRecord(requests[0]?.body).dryRun, false);
    assert.equal(asRecord(requests[0]?.body).passphrase, passphrase);
    assert.equal(asRecord(envelope(applied.stdout).data).dryRun, false);

    requests = [];
    const dry = await runApi(
      ["backup", "import", encryptedFile, "--passphrase-stdin", "--dry-run", "--json"],
      { stdin: `${passphrase}\n` },
    );
    assert.equal(dry.code, 0, dry.stderr);
    assert.equal(requests.length, 0, "a dry run must send nothing");
    assert.equal(dry.stdout.includes(passphrase), false);
    assert.equal(dry.stderr.includes(passphrase), false);
    assert.match(dry.stdout, /\[redacted\]/);

    const stateFile = path.join(dir, "state.fbbak");
    fs.writeFileSync(stateFile, '{"format":"freebootarr.state","version":1}\nPAYLOAD', "utf8");
    requests = [];
    const statePreview = await runApi(
      ["backup", "preview", stateFile, "--passphrase-stdin", "--json"],
      { stdin: `${passphrase}\n` },
    );
    assert.equal(statePreview.code, 0, statePreview.stderr);
    assert.equal(requests[0]?.path, "/api/backup/state/import");
    assert.equal(requests[0]?.search.get("dryRun"), "true");
    assert.equal(
      requests[0]?.headers["x-freebootarr-backup-passphrase"],
      Buffer.from(passphrase, "utf8").toString("base64"),
    );
    assert.equal(
      statePreview.stdout.includes(Buffer.from(passphrase).toString("base64")),
      false,
      "the encoded passphrase leaked into output",
    );
    assert.equal(asRecord(envelope(statePreview.stdout).data).staged, false);

    requests = [];
    const stateApply = await runApi(
      ["backup", "import", stateFile, "--passphrase-stdin", "--json"],
      { stdin: `${passphrase}\n` },
    );
    assert.equal(stateApply.code, 0, stateApply.stderr);
    assert.equal(requests[0]?.path, "/api/backup/state/import");
    assert.equal(requests[0]?.search.get("dryRun"), "false");
    assert.equal(asRecord(envelope(stateApply.stdout).data).staged, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("backup export full streams the archive to --out and requires it", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-cli-backup-full-"));
  const passphrase = "correct horse battery staple";
  try {
    const passFile = path.join(dir, "pass.txt");
    fs.writeFileSync(passFile, passphrase, "utf8");
    handler = (request) => {
      if (request.method === "POST" && request.path === "/api/backup/export") {
        return {
          chunks: ['{"format":"freebootarr.state"}\n', "BINARY-BODY"],
          contentType: "application/octet-stream",
        };
      }
      return defaultHandler(request);
    };
    requests = [];
    const out = path.join(dir, "state.fbbak");
    const result = await runApi([
      "backup",
      "export",
      "--level",
      "full",
      "--passphrase-file",
      passFile,
      "--out",
      out,
      "--json",
    ]);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(
      fs.readFileSync(out, "utf8"),
      '{"format":"freebootarr.state"}\nBINARY-BODY',
    );
    assert.deepEqual(requests[0]?.body, { level: "full", passphrase });
    assert.equal(result.stdout.includes(passphrase), false);
    assert.equal(asRecord(envelope(result.stdout).data).out, out);

    requests = [];
    const missingOut = await runApi([
      "backup",
      "export",
      "--level",
      "full",
      "--passphrase-file",
      passFile,
      "--json",
    ]);
    assert.equal(missingOut.code, 2);
    assert.equal(requests.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("settings apply posts the document and --dry-run sends nothing", async () => {
  const result = await runApi(["settings", "apply", SETTINGS_FILE, "--json"]);

  assert.equal(result.code, 0);
  const post = requests.find((request) => request.method === "POST");
  assert.ok(post);
  assert.equal(post.path, "/api/settings/apply");
  assert.equal(asRecord(post.body).format, "freebootarr.settings");
  assert.deepEqual(asRecord(envelope(result.stdout).data).applied, ["logs.level"]);

  requests = [];
  const dry = await runApi(["settings", "apply", SETTINGS_FILE, "--dry-run", "--json"]);
  assert.equal(dry.code, 0);
  assert.equal(requests.length, 0, "a dry run must send nothing");
  assert.equal(asRecord(envelope(dry.stdout).data).dryRun, true);
});

test("settings preview validates against the same server endpoint without applying", async () => {
  const result = await runApi(["settings", "preview", SETTINGS_FILE, "--json"]);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(requests[0]?.path, "/api/settings/apply");
  assert.equal(requests[0]?.search.get("dryRun"), "true");
  assert.equal(asRecord(requests[0]?.body).format, "freebootarr.settings");
  assert.deepEqual(asRecord(envelope(result.stdout).data).applied, []);
});

test("--dry-run on decisions record reads the file and sends nothing", async () => {
  const result = await runApi([
    "decisions",
    "record",
    "--file",
    DECISION_FILE,
    "--dry-run",
  ]);

  assert.equal(result.code, 0);
  assert.equal(requests.length, 0);
  assert.match(result.stdout, /DRY RUN POST \/api\/decisions/);
});

test("--dry-run --json returns a parseable dry-run envelope", async () => {
  const result = await runApi([
    "settings",
    "reset",
    "logging.level",
    "--dry-run",
    "--json",
  ]);

  assert.equal(result.code, 0);
  assert.equal(requests.length, 0);
  const body = envelope(result.stdout);
  assert.equal(body.ok, true);
  assert.equal(asRecord(body.data).dryRun, true);
  assert.equal(asRecord(body.data).method, "DELETE");
  assert.equal(asRecord(body.data).path, "/api/settings/logging.level");
});

test("--dry-run shows query values separately and never prints a query string", async () => {
  const result = await runApi([
    "plugins",
    "remove",
    "org.example.rater",
    "--force",
    "--dry-run",
    "--json",
  ]);

  assert.equal(result.code, 0);
  assert.equal(requests.length, 0);
  const data = asRecord(envelope(result.stdout).data);
  assert.equal(data.path, "/api/plugins/org.example.rater");
  assert.deepEqual(data.query, { force: true });
  assert.ok(!result.stdout.includes("?force"));
  assert.ok(!result.stderr.includes("?force"));
});

test("every registered command produces a parseable --json envelope", async () => {
  const registryNames = COMMANDS.map((command) => command.name).sort();
  assert.deepEqual(Object.keys(COMMAND_ARGS).sort(), registryNames);

  for (const command of COMMANDS) {
    const extra = COMMAND_ARGS[command.name];
    assert.ok(extra !== undefined, `missing fixture args for ${command.name}`);
    // A command with no mounted route refuses by design; its own test pins that.
    if (command.available === false) continue;
    // A stream writes one envelope per event instead of one closing envelope,
    // so its shape is pinned by its own test rather than parsed here.
    if (command.name === "events stream") continue;
    requests = [];

    const output = capture();
    const code = await runCli(
      [...command.name.split(" "), ...extra, "--json", "--api-url", base],
      output.io,
    );

    assert.equal(code, 0, `${command.name} exited ${code}: ${output.stderr()}`);
    assert.equal(output.stderr(), "", `${command.name} wrote to stderr`);
    const body = envelope(output.stdout());
    assert.equal(body.ok, true, `${command.name} did not return ok`);
    assert.ok(body.data !== undefined, `${command.name} returned no data`);
  }
});

test("commands --json lists every registry entry with discoverable metadata", async () => {
  const result = await run(["commands", "--json"]);

  assert.equal(result.code, 0);
  assert.equal(result.stderr, "");
  assert.equal(requests.length, 0);

  const body = envelope(result.stdout);
  const data = asRecord(body.data);
  const listed = data.commands as {
    name: string;
    summary: string;
    mutates: boolean;
    args: { name: string; required: boolean; type: string }[];
    example: string;
    endpoint: string | null;
    available: boolean;
    unavailableReason?: string;
  }[];

  assert.equal(listed.length, COMMANDS.length);
  assert.deepEqual(
    listed.map((command) => command.name).sort(),
    COMMANDS.map((command) => command.name).sort(),
  );

  for (const command of listed) {
    assert.ok(command.summary.trim().length > 0, `${command.name} has no summary`);
    assert.equal(typeof command.mutates, "boolean");
    assert.ok(Array.isArray(command.args));
    for (const arg of command.args) {
      assert.equal(typeof arg.name, "string");
      assert.equal(typeof arg.required, "boolean");
      assert.equal(typeof arg.type, "string");
    }
    assert.match(command.example, /^freebootarr /);
    assert.equal(typeof command.available, "boolean");
    if (command.name === "commands" || command.name === "help") {
      assert.equal(command.endpoint, null);
    } else {
      assert.match(command.endpoint ?? "", /^[A-Z]+ \//, `${command.name} has no endpoint`);
    }
  }

  // The last refusal got its route. The registry must not grow a second one
  // without a reason: the loop below still fails on an `available: false` that
  // explains nothing, and this asserts the count is zero today.
  const validate = listed.find((command) => command.name === "plugins validate");
  assert.equal(validate?.available, true);
  assert.equal(validate?.endpoint, "POST /api/plugins/validate");
  assert.equal(validate?.unavailableReason ?? null, null);

  for (const command of listed) {
    if (command.available) continue;
    assert.ok(
      (command.unavailableReason ?? "").length > 0,
      `${command.name} is unavailable without a reason`,
    );
  }

  const wantedAdd = listed.find((command) => command.name === "wanted add");
  assert.equal(wantedAdd?.available, true);
  assert.equal(wantedAdd?.mutates, true);
  assert.equal(wantedAdd?.endpoint, "POST /api/wanted");
  assert.deepEqual(
    wantedAdd?.args.map((arg) => arg.name),
    ["--domain", "--subject-id", "--subject-url", "--subject-name", "--reason", "--quality"],
  );

  const integrationSearch = listed.find((command) => command.name === "integrations search");
  assert.equal(integrationSearch?.endpoint, "GET /api/integrations/:id/search");
  assert.equal(integrationSearch?.mutates, false);

  const qbitProbe = listed.find((command) => command.name === "qbit probe");
  assert.equal(qbitProbe?.endpoint, "GET /api/qbit/:id/probe");

  const providersAdd = listed.find((command) => command.name === "providers add");
  assert.equal(providersAdd?.endpoint, "POST /api/providers");
  assert.equal(providersAdd?.mutates, true);
  assert.equal(providersAdd?.available, true);
  const providersTest = listed.find((command) => command.name === "providers test");
  assert.equal(providersTest?.endpoint, "POST /api/providers/:id/test");
  assert.equal(providersTest?.mutates, false);

  // These four were unavailable until app.ts mounted their routers. A command
  // that still refused after the route existed would be a worse lie than one
  // that was never written: it names a gap that has already been closed.
  const search = listed.find((command) => command.name === "search");
  assert.equal(search?.available, true);
  assert.equal(search?.unavailableReason, undefined);
  assert.equal(search?.endpoint, "GET /api/search");
  assert.ok(search?.args.some((arg) => arg.name === "--query"));

  const parse = listed.find((command) => command.name === "parse");
  assert.equal(parse?.available, true);

  const entity = listed.find((command) => command.name === "metadata entity");
  assert.equal(entity?.available, true);

  const comparator = listed.find((command) => command.name === "decide comparator");
  assert.equal(comparator?.available, true);

  const listedGroups = new Set(
    listed
      .filter((command) => command.available)
      .map((command) => command.name.split(" ")[0]),
  );
  for (const group of [
    "wanted",
    "discover",
    "integrations",
    "providers",
    "qbit",
    "search",
    "parse",
    "metadata",
    "decide",
  ]) {
    assert.ok(listedGroups.has(group), `commands --json does not list the ${group} group`);
  }

  const exitCodes = data.exitCodes as { code: number }[];
  assert.deepEqual(
    exitCodes.map((entry) => entry.code),
    [0, 1, 2, 3],
  );
  const globalOptions = data.globalOptions as { name: string }[];
  assert.ok(globalOptions.some((option) => option.name === "--json"));
  assert.ok(globalOptions.some((option) => option.name === "--api-key"));
});

test("help prints the example for a multi-word command", async () => {
  const viaHelp = await run(["help", "decisions", "list"]);
  assert.equal(viaHelp.code, 0);
  assert.match(viaHelp.stdout, /Example: freebootarr decisions list/);
  assert.equal(requests.length, 0);

  const viaFlag = await run(["decisions", "list", "--help"]);
  assert.equal(viaFlag.code, 0);
  assert.match(viaFlag.stdout, /Example: freebootarr decisions list/);
  assert.equal(requests.length, 0);
});

test("--quiet prints only identifiers", async () => {
  const result = await runApi(["decisions", "list", "--quiet"]);

  assert.equal(result.code, 0);
  assert.equal(result.stdout, "42\n43\n");
  assert.equal(result.stderr, "");
});

test("the API key travels as apikey and never appears in output", async () => {
  const key = "s3cr3t-api-key-9f8e7d";

  const success = await runApi(["health", "--api-key", key, "--json"]);
  assert.equal(success.code, 0);
  assert.equal(requests[0]?.search.get("apikey"), key);
  assert.ok(!success.stdout.includes(key));
  assert.ok(!success.stderr.includes(key));

  requests = [];
  const failure = await runApi(["decisions", "show", "999", "--api-key", key, "--json"]);
  assert.equal(failure.code, 1);
  assert.equal(requests[0]?.search.get("apikey"), key);
  assert.ok(!failure.stdout.includes(key));
  assert.ok(!failure.stderr.includes(key));

  requests = [];
  const envKey = "env-api-key-1a2b3c";
  const output = capture({ env: { FREEBOOTARR_API_KEY: envKey } });
  const code = await runCli(["health", "--json", "--api-url", base], output.io);
  assert.equal(code, 0);
  assert.equal(requests[0]?.search.get("apikey"), envKey);
  assert.ok(!output.stdout().includes(envKey));
  assert.ok(!output.stderr().includes(envKey));
});

test("decisions record accepts stdin", async () => {
  const payload = {
    mediaType: "music",
    subjectKind: "release",
    subjectId: "release-1",
    action: "monitor",
    outcome: "rejected",
    gate: "identity",
  };

  const result = await runApi(["decisions", "record", "--json"], {
    stdin: JSON.stringify(payload),
  });

  assert.equal(result.code, 0);
  const post = requests.find((request) => request.method === "POST");
  assert.ok(post);
  assert.equal(post.path, "/api/decisions");
  assert.deepEqual(post.body, payload);
  assert.equal(asRecord(envelope(result.stdout).data).decision !== undefined, true);
});

test("evaluate --record requires a subject and sends the record fields", async () => {
  const missing = await runApi([
    "decisions",
    "evaluate",
    "--media-type",
    "tv",
    "--file",
    CANDIDATE_FILE,
    "--record",
    "--json",
  ]);
  assert.equal(missing.code, 2);
  assert.equal(requests.length, 0);
  assert.match(envelope(missing.stderr).error?.message ?? "", /subject-kind/);

  const result = await runApi([
    "decisions",
    "evaluate",
    "--media-type",
    "tv",
    "--file",
    CANDIDATE_FILE,
    "--record",
    "--subject-kind",
    "episode",
    "--subject-id",
    "show-1",
    "--json",
  ]);

  assert.equal(result.code, 0);
  const post = requests.find((request) => request.method === "POST");
  assert.ok(post);
  const body = asRecord(post.body);
  assert.equal(body.mediaType, "tv");
  assert.equal(body.record, true);
  assert.equal(body.subjectKind, "episode");
  assert.equal(body.subjectId, "show-1");
  assert.equal(asRecord(body.candidate).title, "Show");
  assert.equal(asRecord(envelope(result.stdout).data).decision !== undefined, true);
});

test("version reports health plus the API index and any build fields", async () => {
  const result = await runApi(["version", "--json"]);

  assert.equal(result.code, 0);
  const data = asRecord(envelope(result.stdout).data);
  assert.equal(data.schema, 7);
  assert.equal(data.ok, true);
  assert.equal(data.version, "0.1.0");
  assert.equal(data.commit, "deadbeef");
  assert.equal(asRecord(data.api).name, "freebootarr-api");
});

test("overview passes the endpoint's since and top filters", async () => {
  const result = await runApi([
    "overview",
    "--since",
    "2026-12-01T00:00:00.000Z",
    "--top",
    "3",
    "--json",
  ]);

  assert.equal(result.code, 0);
  assert.equal(
    requests[0]?.url,
    "/api/overview?since=2026-12-01T00%3A00%3A00.000Z&top=3",
  );
});

test("dashboard passes the window to the overview endpoint", async () => {
  const result = await runApi(["dashboard", "--window", "7d", "--json"]);

  assert.equal(result.code, 0);
  assert.equal(result.stderr, "");
  assert.equal(requests[0]?.url, "/api/dashboard?window=7d");
  const data = asRecord(envelope(result.stdout).data);
  assert.equal(asRecord(data.window).key, "today");
});

test("an encoded key echoed by the server is redacted too", async () => {
  const key = "s3cr3t/key with space";
  const encoded = encodeURIComponent(key);
  handler = () => ({
    status: 400,
    body: { error: { message: `refused ${encoded}` } },
  });

  const result = await runApi(["health", "--api-key", key, "--json"]);

  assert.equal(result.code, 1);
  assert.ok(!result.stdout.includes(key));
  assert.ok(!result.stderr.includes(key));
  assert.ok(!result.stderr.includes(encoded));
  assert.match(result.stderr, /\[redacted\]/);
});

test("unknown commands and bare groups are usage errors", async () => {
  const unknown = await run(["frobnicate", "--json"]);
  assert.equal(unknown.code, 2);
  assert.match(envelope(unknown.stderr).error?.message ?? "", /unknown command "frobnicate"/);

  const group = await run(["policies", "--json"]);
  assert.equal(group.code, 2);
  assert.match(envelope(group.stderr).error?.message ?? "", /needs a subcommand/);
  assert.match(envelope(group.stderr).error?.message ?? "", /policies list/);
});

test("an old server without the validate route is a refusal, not a usage error", async () => {
  handler = (request) =>
    request.path === "/api"
      ? { status: 404, body: { error: { message: "not found" } } }
      : defaultHandler(request);

  const result = await runApi(["plugins", "validate", PLUGIN_DIR, "--json"]);

  assert.equal(result.code, 1);
  const body = envelope(result.stderr);
  assert.equal(body.ok, false);
  assert.equal(body.error?.status, 404);
  assert.match(body.error?.message ?? "", /POST \/api\/plugins\/validate/);
  assert.match(body.error?.message ?? "", /not exposed/);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.path, "/api");
});

test("a missing route on an older server is a clear refusal, not bad usage", async () => {
  handler = (request) =>
    request.path === "/api/logs"
      ? { status: 404, body: { error: { message: "not found" } } }
      : defaultHandler(request);

  const result = await runApi(["logs", "list", "--json"]);

  assert.equal(result.code, 1);
  const body = envelope(result.stderr);
  assert.equal(body.error?.status, 404);
  assert.match(body.error?.message ?? "", /did not match GET \/api\/logs/);
  assert.match(body.error?.message ?? "", /older than this CLI/);
});

test("wanted domains prints each domain's sources and item count", async () => {
  const result = await runApi(["wanted", "domains", "--json"]);

  assert.equal(result.code, 0);
  assert.equal(requests[0]?.path, "/api/wanted/domains");
  const domains = asRecord(envelope(result.stdout).data).domains as Record<string, unknown>[];
  assert.equal(domains[0]?.id, "music.release");
  assert.equal(domains[0]?.sourceCount, 0);
  assert.equal(asRecord(domains[0]?.counts).total, 1);

  requests = [];
  const quiet = await runApi(["wanted", "domains", "--quiet"]);
  assert.equal(quiet.stdout, "music.release\n");
});

test("wanted list maps its filters to the route's query names", async () => {
  const result = await runApi([
    "wanted",
    "list",
    "--domain",
    "music.release",
    "--state",
    "wanted",
    "--scope",
    "active",
    "--media-type",
    "music",
    "--json",
  ]);

  assert.equal(result.code, 0);
  assert.equal(
    requests[0]?.url,
    "/api/wanted?domainId=music.release&state=wanted&scope=active&mediaType=music",
  );
});

test("wanted add posts the manual item body and reports created", async () => {
  const result = await runApi([
    "wanted",
    "add",
    "--domain",
    "music.release",
    "--subject-id",
    "rel-9",
    "--subject-name",
    "Album",
    "--reason",
    "manual",
    "--json",
  ]);

  assert.equal(result.code, 0);
  const post = requests.find((request) => request.method === "POST");
  assert.ok(post);
  assert.equal(post.path, "/api/wanted");
  assert.deepEqual(post.body, {
    domainId: "music.release",
    subjectId: "rel-9",
    subjectName: "Album",
    reason: "manual",
  });
  assert.equal(asRecord(envelope(result.stdout).data).created, true);
});

test("wanted add sends a provider URL instead of an id, and refuses both", async () => {
  const url = "https://musicbrainz.org/release/6c1a0a9e-6d1f-4f2a-9a3b-2c3d4e5f6a7b";
  const result = await runApi([
    "wanted",
    "add",
    "--domain",
    "music.release",
    "--subject-url",
    url,
    "--json",
  ]);

  assert.equal(result.code, 0);
  const post = requests.find((request) => request.method === "POST");
  assert.ok(post);
  assert.deepEqual(post.body, { domainId: "music.release", subjectUrl: url });

  const both = await runApi([
    "wanted",
    "add",
    "--domain",
    "music.release",
    "--subject-id",
    "rel-9",
    "--subject-name",
    "Album",
    "--subject-url",
    url,
    "--json",
  ]);
  assert.equal(both.code, 2);
  assert.match(envelope(both.stderr).error?.message ?? "", /exactly one/);
});

test("wanted run sends the domain, the source list and the bounds the route reads", async () => {
  const result = await runApi([
    "wanted",
    "run",
    "--domain",
    "music.release",
    "--source",
    "musicbrainz,local",
    "--limit",
    "5",
    "--floor",
    "0.2",
    "--promote",
    "--json",
  ]);

  assert.equal(result.code, 0);
  assert.equal(requests[0]?.path, "/api/wanted/run");
  assert.deepEqual(requests[0]?.body, {
    domainId: "music.release",
    sources: ["musicbrainz", "local"],
    limit: 5,
    floor: 0.2,
    promote: true,
  });
  assert.equal(asRecord(envelope(result.stdout).data).report !== undefined, true);
});

test("wanted set-state encodes the id and posts the state and reason", async () => {
  const result = await runApi([
    "wanted",
    "set-state",
    "wanted/1",
    "--state",
    "ignored",
    "--reason",
    "duplicate",
    "--json",
  ]);

  assert.equal(result.code, 0);
  assert.equal(requests[0]?.path, "/api/wanted/wanted%2F1/state");
  assert.deepEqual(requests[0]?.body, { state: "ignored", reason: "duplicate" });
  assert.equal(asRecord(asRecord(envelope(result.stdout).data).item).id, "wanted/1");
});

test("wanted set-quality posts the override and wanted add can carry it", async () => {
  const add = await runApi([
    "wanted",
    "add",
    "--domain",
    "movie.feature",
    "--subject-id",
    "tmdb:1",
    "--subject-name",
    "Film (2026)",
    "--quality",
    "best",
    "--json",
  ]);
  assert.equal(add.code, 0);
  const added = requests.find((request) => request.method === "POST");
  assert.equal(asRecord(added?.body).quality, "best");

  const set = await runApi(["wanted", "set-quality", "wanted/1", "--quality", "best", "--json"]);
  assert.equal(set.code, 0);
  const posted = requests.find((request) => request.path === "/api/wanted/wanted%2F1/quality");
  assert.ok(posted);
  assert.deepEqual(posted.body, { quality: "best" });
  assert.equal(asRecord(asRecord(envelope(set.stdout).data).item).id, "wanted/1");

  const bad = await runApi(["wanted", "set-quality", "wanted-1", "--quality", "ultra", "--json"]);
  assert.equal(bad.code, 2);
});

test("wanted remove deletes by id and prints it under --quiet", async () => {
  const result = await runApi(["wanted", "remove", "wanted-1", "--quiet"]);

  assert.equal(result.code, 0);
  assert.equal(requests[0]?.method, "DELETE");
  assert.equal(requests[0]?.path, "/api/wanted/wanted-1");
  assert.equal(result.stdout, "wanted-1\n");
});

test("wanted bulk previews by default, maps filters and applies with --apply", async () => {
  const preview = await runApi([
    "wanted",
    "bulk",
    "--action",
    "state",
    "--state",
    "ignored",
    "--id",
    "wanted-1",
    "--json",
  ]);
  assert.equal(preview.code, 0);
  assert.equal(requests[0]?.method, "POST");
  assert.equal(requests[0]?.path, "/api/wanted/bulk");
  assert.deepEqual(requests[0]?.body, {
    action: "state",
    state: "ignored",
    ids: ["wanted-1"],
    dryRun: true,
  });
  const previewReport = asRecord(asRecord(envelope(preview.stdout).data).report);
  assert.equal(previewReport.dryRun, true);
  assert.equal(previewReport.changed, 1);

  requests = [];
  const applied = await runApi([
    "wanted",
    "bulk",
    "--action",
    "delete",
    "--media-type",
    "music",
    "--filter-state",
    "ignored",
    "--apply",
    "--quiet",
  ]);
  assert.equal(applied.code, 0);
  assert.equal(requests[0]?.path, "/api/wanted/bulk");
  assert.deepEqual(requests[0]?.body, {
    action: "delete",
    filter: { mediaType: "music", state: "ignored" },
    dryRun: false,
  });
  assert.equal(applied.stdout, "wanted-1\n");

  requests = [];
  const scoped = await runApi([
    "wanted",
    "bulk",
    "--action",
    "delete",
    "--filter-scope",
    "history",
    "--json",
  ]);
  assert.equal(scoped.code, 0);
  assert.deepEqual(requests[0]?.body, {
    action: "delete",
    filter: { scope: "history" },
    dryRun: true,
  });

  requests = [];
  const all = await runApi(["wanted", "bulk", "--action", "delete", "--all", "--json"]);
  assert.equal(all.code, 0);
  assert.deepEqual(requests[0]?.body, { action: "delete", filter: {}, dryRun: true });

  const missingState = await runApi([
    "wanted",
    "bulk",
    "--action",
    "state",
    "--id",
    "wanted-1",
    "--json",
  ]);
  assert.equal(missingState.code, 2);
  assert.match(missingState.stderr, /needs --state/);

  const both = await runApi([
    "wanted",
    "bulk",
    "--action",
    "delete",
    "--id",
    "wanted-1",
    "--domain",
    "music.release",
    "--json",
  ]);
  assert.equal(both.code, 2);
  assert.match(both.stderr, /not both/);
});

test("discover browse and search map media, genre and query to the route", async () => {
  const browse = await runApi(["discover", "browse", "--media", "tv", "--genre", "18", "--json"]);
  assert.equal(browse.code, 0);
  assert.equal(requests[0]?.path, "/api/discover");
  assert.equal(requests[0]?.search.get("media"), "tv");
  assert.equal(requests[0]?.search.get("genre"), "18");
  const browseData = asRecord(envelope(browse.stdout).data);
  assert.equal(browseData.media, "tv");
  const shelves = browseData.shelves as Record<string, unknown>[];
  assert.equal((shelves[0]?.cards as unknown[]).length, 1);

  requests = [];
  const search = await runApi([
    "discover",
    "search",
    "--media",
    "movie",
    "--query",
    "The Matrix",
    "--genre",
    "28",
    "--json",
  ]);
  assert.equal(search.code, 0);
  assert.equal(requests[0]?.path, "/api/discover/search");
  assert.equal(requests[0]?.search.get("q"), "The Matrix");
  assert.equal(requests[0]?.search.get("media"), "movie");
  assert.equal(requests[0]?.search.get("genre"), "28");
});

test("discover details reads cast and labeled ratings by catalog key", async () => {
  const key = "movie:movie:tmdb:603";
  const result = await runApi(["discover", "details", "--catalog-key", key, "--json"]);
  assert.equal(result.code, 0);
  assert.equal(requests[0]?.path, "/api/discover/details");
  assert.equal(requests[0]?.search.get("catalogKey"), key);
  const data = asRecord(envelope(result.stdout).data);
  assert.deepEqual(data.cast, [{ name: "Keanu Reeves", character: "Neo" }]);
  assert.deepEqual(data.ratings, [{ source: "IMDb", value: 8.7, scale: 10 }]);
});

test("discover want posts the media, id and mode and refuses to dry-run by sending", async () => {
  const result = await runApi([
    "discover",
    "want",
    "--media",
    "tv",
    "--tmdb-id",
    "1399",
    "--mode",
    "all",
    "--json",
  ]);
  assert.equal(result.code, 0);
  const post = requests.find((request) => request.method === "POST");
  assert.ok(post);
  assert.equal(post.path, "/api/discover/want");
  assert.deepEqual(post.body, { media: "tv", tmdbId: "1399", mode: "all" });
  const data = asRecord(envelope(result.stdout).data);
  assert.deepEqual(data.seasons, [1]);

  requests = [];
  const dry = await runApi([
    "discover",
    "want",
    "--media",
    "movie",
    "--tmdb-id",
    "603",
    "--dry-run",
    "--json",
  ]);
  assert.equal(dry.code, 0);
  assert.equal(requests.length, 0, "--dry-run must not send the mutation");
});

test("discover dismiss posts the media and id", async () => {
  const result = await runApi([
    "discover",
    "dismiss",
    "--media",
    "movie",
    "--tmdb-id",
    "603",
    "--json",
  ]);
  assert.equal(result.code, 0);
  const post = requests.find((request) => request.method === "POST");
  assert.ok(post);
  assert.equal(post.path, "/api/discover/dismiss");
  assert.deepEqual(post.body, { media: "movie", tmdbId: "603" });
});

test("discover shelf, availability and fetch map their arguments to the routes", async () => {
  const shelf = await runApi([
    "discover", "shelf", "--media", "movie", "--shelf", "trending", "--page", "2", "--genre", "18", "--json",
  ]);
  assert.equal(shelf.code, 0);
  assert.equal(requests[0]?.path, "/api/discover/shelf");
  assert.equal(requests[0]?.search.get("shelf"), "trending");
  assert.equal(requests[0]?.search.get("page"), "2");
  assert.equal(requests[0]?.search.get("genre"), "18");

  requests = [];
  const availability = await runApi([
    "discover", "availability", "--media", "movie", "--tmdb-id", "603", "--quality", "best", "--json",
  ]);
  assert.equal(availability.code, 0);
  assert.equal(requests[0]?.path, "/api/discover/availability");
  assert.deepEqual(requests[0]?.body, { media: "movie", tmdbId: "603", quality: "best" });

  requests = [];
  const fetch = await runApi([
    "discover", "fetch", "--media", "movie", "--tmdb-id", "603",
    "--indexer", "torznab-a", "--guid", "guid-1", "--title", "The.Matrix.1999.GRP",
    "--override", "--apply", "--json",
  ]);
  assert.equal(fetch.code, 0);
  const post = requests.find((request) => request.method === "POST");
  assert.equal(post?.path, "/api/discover/fetch");
  assert.deepEqual(post?.body, {
    media: "movie",
    tmdbId: "603",
    candidate: { indexerId: "torznab-a", guid: "guid-1", title: "The.Matrix.1999.GRP" },
    override: true,
    dryRun: false,
    confirm: true,
  });
  const data = asRecord(envelope(fetch.stdout).data);
  assert.equal(asRecord(data.grab).id, "grab-1");
});

test("integrations list never shows a secret", async () => {
  const result = await runApi(["integrations", "list", "--json"]);

  assert.equal(result.code, 0);
  const instances = asRecord(envelope(result.stdout).data).instances as Record<string, unknown>[];
  assert.equal(instances[0]?.hasApiKey, true);
  assert.equal(instances[0]?.apiKey, undefined);
});

test("integrations add sends the secret once and never prints it", async () => {
  const secret = "not-a-real-key-4f2b";
  const result = await runApi([
    "integrations",
    "add",
    "--kind",
    "jellyfin",
    "--name",
    "Jellyfin",
    "--base-url",
    "http://jellyfin.lan:8096",
    "--secret",
    secret,
    "--json",
  ]);

  assert.equal(result.code, 0);
  const post = requests.find((request) => request.method === "POST");
  assert.ok(post);
  assert.equal(post.path, "/api/integrations");
  assert.deepEqual(post.body, {
    kind: "jellyfin",
    name: "Jellyfin",
    baseUrl: "http://jellyfin.lan:8096",
    apiKey: secret,
  });
  assert.ok(!result.stdout.includes(secret));
  assert.ok(!result.stderr.includes(secret));
});

test("integrations add --dry-run redacts the secret instead of printing it", async () => {
  const secret = "not-a-real-key-9c1d";
  const result = await runApi([
    "integrations",
    "add",
    "--kind",
    "jellyfin",
    "--name",
    "Jellyfin",
    "--base-url",
    "http://jellyfin.lan:8096",
    "--secret",
    secret,
    "--dry-run",
  ]);

  assert.equal(result.code, 0);
  assert.equal(requests.length, 0);
  assert.match(result.stdout, /DRY RUN POST \/api\/integrations/);
  assert.match(result.stdout, /\[redacted\]/);
  assert.ok(!result.stdout.includes(secret));
});

test("integrations update refuses an empty patch without a request", async () => {
  const result = await runApi(["integrations", "update", "jellyfin-1", "--json"]);

  assert.equal(result.code, 2);
  assert.equal(requests.length, 0);
  assert.match(envelope(result.stderr).error?.message ?? "", /at least one/);
});

test("integrations search sends the term as an encoded query parameter", async () => {
  const result = await runApi([
    "integrations",
    "search",
    "jellyfin-1",
    "--term",
    "The Expanse",
    "--limit",
    "5",
    "--json",
  ]);

  assert.equal(result.code, 0);
  assert.equal(requests[0]?.path, "/api/integrations/jellyfin-1/search");
  assert.equal(requests[0]?.search.get("term"), "The Expanse");
  assert.match(requests[0]?.url ?? "", /term=The\+Expanse/);
  assert.equal(requests[0]?.search.get("limit"), "5");
  assert.equal(asRecord(envelope(result.stdout).data).items instanceof Array, true);
});

test("a refused search prints the server's message, not the request target", async () => {
  handler = (request) =>
    request.path.endsWith("/search")
      ? { status: 400, body: { error: { message: "term must be a non-empty string" } } }
      : defaultHandler(request);

  const result = await runApi([
    "integrations",
    "search",
    "jellyfin-1",
    "--term",
    "The Expanse",
    "--json",
  ]);

  assert.equal(result.code, 1);
  assert.match(result.stderr, /term must be a non-empty string/);
  assert.ok(!result.stderr.includes("?term"));
  assert.ok(!result.stderr.includes("The+Expanse"));
});

test("integrations test and refresh target the instance's action routes", async () => {
  const tested = await runApi(["integrations", "test", "jellyfin-1", "--json"]);
  assert.equal(tested.code, 0);
  assert.equal(requests[0]?.method, "POST");
  assert.equal(requests[0]?.path, "/api/integrations/jellyfin-1/test");
  assert.equal(asRecord(envelope(tested.stdout).data).ok, true);

  requests = [];
  const refreshed = await runApi(["integrations", "refresh", "jellyfin-1", "--json"]);
  assert.equal(refreshed.code, 0);
  assert.equal(requests[0]?.path, "/api/integrations/jellyfin-1/refresh");
});

test("integrations playlists lists tracked playlists and reports their names", async () => {
  const result = await runApi(["integrations", "playlists", "jellyfin-1", "--json"]);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(requests[0]?.method, "GET");
  assert.equal(requests[0]?.path, "/api/integrations/jellyfin-1/playlists");
  const data = asRecord(envelope(result.stdout).data);
  assert.equal(data.enabled, false);
  assert.equal((data.playlists as unknown[]).length, 1);

  requests = [];
  const quiet = await runApi(["integrations", "playlists", "jellyfin-1", "--quiet"]);
  assert.equal(quiet.code, 0, quiet.stderr);
  assert.equal(quiet.stdout, "New this month\n");
});

test("integrations playlists sync previews by default and applies only with --apply", async () => {
  const preview = await runApi(["integrations", "playlists", "sync", "jellyfin-1", "--json"]);
  assert.equal(preview.code, 0, preview.stderr);
  assert.equal(requests[0]?.method, "POST");
  assert.equal(requests[0]?.path, "/api/integrations/jellyfin-1/playlists/sync");
  assert.deepEqual(requests[0]?.body, { dryRun: true });
  assert.equal(asRecord(envelope(preview.stdout).data).dryRun, true);

  requests = [];
  const applied = await runApi([
    "integrations",
    "playlists",
    "sync",
    "jellyfin-1",
    "--apply",
    "--json",
  ]);
  assert.equal(applied.code, 0, applied.stderr);
  assert.deepEqual(requests[0]?.body, { dryRun: false, confirm: true });
  assert.equal(asRecord(envelope(applied.stdout).data).dryRun, false);
});

test("integrations add and update carry the playlist owner", async () => {
  const added = await runApi([
    "integrations",
    "add",
    "--kind",
    "jellyfin",
    "--name",
    "Jellyfin",
    "--base-url",
    "http://jellyfin.lan:8096",
    "--secret",
    "fixture-secret",
    "--playlist-user",
    "Ada",
    "--json",
  ]);
  assert.equal(added.code, 0, added.stderr);
  assert.equal(asRecord(requests[0]?.body).playlistUserId, "Ada");

  requests = [];
  const updated = await runApi([
    "integrations",
    "update",
    "jellyfin-1",
    "--playlist-user",
    "",
    "--json",
  ]);
  assert.equal(updated.code, 0, updated.stderr);
  assert.deepEqual(requests[0]?.body, { id: "jellyfin-1", playlistUserId: "" });
});

test("integrations remove deletes by id", async () => {
  const result = await runApi(["integrations", "remove", "jellyfin-1", "--quiet"]);

  assert.equal(result.code, 0);
  assert.equal(requests[0]?.method, "DELETE");
  assert.equal(requests[0]?.path, "/api/integrations/jellyfin-1");
  assert.equal(result.stdout, "jellyfin-1\n");
});

test("providers list sends kind and includeArchived as query values", async () => {
  const result = await runApi([
    "providers",
    "list",
    "--kind",
    "site",
    "--include-archived",
    "--json",
  ]);

  assert.equal(result.code, 0);
  assert.equal(result.stderr, "");
  assert.equal(requests[0]?.url, "/api/providers?kind=site&includeArchived=true");
  const providers = asRecord(envelope(result.stdout).data).providers as Record<string, unknown>[];
  assert.equal(providers.length, 1);
  assert.equal(providers[0]?.id, "idx-1");
});

test("providers show passes the masked secret through untouched", async () => {
  const result = await runApi(["providers", "show", "qbt-1", "--json"]);

  assert.equal(result.code, 0);
  assert.equal(requests[0]?.path, "/api/providers/qbt-1");
  const provider = asRecord(asRecord(envelope(result.stdout).data).provider);
  assert.equal(asRecord(provider.secrets).password, "••••f9bc");
  assert.equal(provider.hasSecrets, true);
});

test("providers add sends the secret once and never prints it", async () => {
  const secret = "not-a-real-password-77ab";

  const result = await runApi([
    "providers",
    "add",
    "--id",
    "qbt-2",
    "--kind",
    "download-client",
    "--implementation",
    "qbittorrent",
    "--name",
    "qBittorrent",
    "--base-url",
    "http://qbt.lan:8080",
    "--category",
    "tv",
    "--secret",
    `password=${secret}`,
    "--json",
  ]);

  assert.equal(result.code, 0);
  const post = requests.find((request) => request.method === "POST");
  assert.ok(post);
  assert.equal(post.path, "/api/providers");
  assert.deepEqual(post.body, {
    id: "qbt-2",
    kind: "download-client",
    implementation: "qbittorrent",
    name: "qBittorrent",
    settings: { baseUrl: "http://qbt.lan:8080", category: "tv" },
    secrets: { password: secret },
  });
  assert.ok(!result.stdout.includes(secret), "the added provider printed the secret");
  assert.ok(!result.stderr.includes(secret));
  assert.match(result.stdout, /••••f9bc/);
});

test("providers add --dry-run prints <redacted> instead of the secret and sends nothing", async () => {
  const secret = "not-a-real-password-8d3e";

  const result = await runApi([
    "providers",
    "add",
    "--id",
    "qbt-2",
    "--kind",
    "download-client",
    "--implementation",
    "qbittorrent",
    "--name",
    "qBittorrent",
    "--base-url",
    "http://qbt.lan:8080",
    "--secret",
    `password=${secret}`,
    "--dry-run",
    "--json",
  ]);

  assert.equal(result.code, 0);
  assert.equal(requests.length, 0);
  const data = asRecord(envelope(result.stdout).data);
  assert.equal(data.dryRun, true);
  assert.equal(data.path, "/api/providers");
  assert.deepEqual(asRecord(asRecord(data.body).secrets), { password: "<redacted>" });
  assert.ok(!result.stdout.includes(secret));

  const text = await runApi([
    "providers",
    "add",
    "--id",
    "qbt-2",
    "--kind",
    "download-client",
    "--implementation",
    "qbittorrent",
    "--name",
    "qBittorrent",
    "--secret",
    `password=${secret}`,
    "--dry-run",
  ]);

  assert.equal(text.code, 0);
  assert.equal(requests.length, 0);
  assert.match(text.stdout, /DRY RUN POST \/api\/providers/);
  assert.match(text.stdout, /<redacted>/);
  assert.ok(!text.stdout.includes(secret));
});

test("a login site takes one --secret per field, and a preview redacts both", async () => {
  const username = "not-a-real-user-3f21";
  const password = "not-a-real-password-9c4d";

  const result = await runApi([
    "providers",
    "add",
    "--id",
    "idx-tl",
    "--kind",
    "site",
    "--implementation",
    "torrentleech",
    "--name",
    "TorrentLeech",
    "--secret",
    `username=${username}`,
    "--secret",
    `password=${password}`,
    "--json",
  ]);

  assert.equal(result.code, 0);
  const post = requests.find((request) => request.method === "POST");
  assert.ok(post);
  assert.deepEqual(asRecord(post.body).secrets, { username, password });
  assert.ok(!result.stdout.includes(password), "the added provider printed the password");
  assert.ok(!result.stderr.includes(password));

  const preview = await runApi([
    "providers",
    "add",
    "--id",
    "idx-tl",
    "--kind",
    "site",
    "--implementation",
    "torrentleech",
    "--name",
    "TorrentLeech",
    "--secret",
    `username=${username}`,
    "--secret",
    `password=${password}`,
    "--dry-run",
    "--json",
  ]);

  assert.equal(preview.code, 0);
  assert.deepEqual(
    asRecord(asRecord(envelope(preview.stdout).data).body).secrets,
    { username: "<redacted>", password: "<redacted>" },
  );
  assert.ok(!preview.stdout.includes(password));
});

test("providers add refuses the same secret field twice without naming the value", async () => {
  const secret = "not-a-real-password-2b7f";

  const result = await runApi([
    "providers",
    "add",
    "--id",
    "idx-tl",
    "--kind",
    "site",
    "--implementation",
    "torrentleech",
    "--name",
    "TorrentLeech",
    "--secret",
    `password=${secret}`,
    "--secret",
    `password=${secret}`,
    "--json",
  ]);

  assert.equal(result.code, 2);
  assert.equal(requests.length, 0);
  assert.match(result.stderr, /--secret was given twice for password/);
  assert.ok(!result.stderr.includes(secret));
  assert.ok(!result.stdout.includes(secret));
});

test("a shipped site is added by its own id, with no definition id typed", async () => {
  const key = "not-a-real-api-key-51ba";

  const result = await runApi([
    "providers",
    "add",
    "--id",
    "idx-tl",
    "--kind",
    "site",
    "--implementation",
    "torrentleech",
    "--name",
    "TorrentLeech",
    "--secret",
    `apiKey=${key}`,
    "--json",
  ]);

  assert.equal(result.code, 0);
  const post = requests.find((request) => request.method === "POST");
  assert.ok(post);
  assert.deepEqual(post.body, {
    id: "idx-tl",
    kind: "site",
    implementation: "torrentleech",
    name: "TorrentLeech",
    secrets: { apiKey: key },
  });
  assert.ok(!("settings" in (post.body as object)), "the implementation supplies the settings");
  assert.ok(!result.stdout.includes(key));
});

test("providers implementations names the secret each type takes", async () => {
  const result = await runApi(["providers", "implementations", "--kind", "download-client"]);

  assert.equal(result.code, 0);
  assert.match(result.stdout, /secrets/);
  assert.match(result.stdout, /password\*?\s/, "the password field is named in the table");
});

test("a provider secret echoed by the server is redacted from the error", async () => {
  const secret = "not-a-real-password-3f7c";
  handler = () => ({
    status: 400,
    body: { error: { message: `refused password=${secret}` } },
  });

  const result = await runApi([
    "providers",
    "add",
    "--id",
    "qbt-3",
    "--kind",
    "download-client",
    "--implementation",
    "qbittorrent",
    "--name",
    "qBittorrent",
    "--secret",
    `password=${secret}`,
    "--json",
  ]);

  assert.equal(result.code, 1);
  assert.ok(!result.stdout.includes(secret));
  assert.ok(!result.stderr.includes(secret));
  assert.match(result.stderr, /\[redacted\]/);
});

test("providers update sends only the flags given and refuses an empty patch", async () => {
  const result = await runApi([
    "providers",
    "update",
    "qbt-1",
    "--enabled",
    "false",
    "--category",
    "movies",
    "--json",
  ]);

  assert.equal(result.code, 0);
  const patch = requests.find((request) => request.method === "PATCH");
  assert.ok(patch);
  assert.equal(patch.path, "/api/providers/qbt-1");
  assert.deepEqual(patch.body, { enabled: false, settings: { category: "movies" } });

  requests = [];
  const transmission = await runApi([
    "providers",
    "update",
    "trn-1",
    "--download-dir",
    "/data/downloads",
    "--json",
  ]);
  assert.equal(transmission.code, 0);
  const downloadDirPatch = requests.find((request) => request.method === "PATCH");
  assert.ok(downloadDirPatch);
  assert.deepEqual(downloadDirPatch.body, { settings: { downloadDir: "/data/downloads" } });

  requests = [];
  const empty = await runApi(["providers", "update", "qbt-1", "--json"]);
  assert.equal(empty.code, 2);
  assert.equal(requests.length, 0);
  assert.match(envelope(empty.stderr).error?.message ?? "", /at least one/);
});

test("providers enable, disable, archive and test target their own routes", async () => {
  const enable = await runApi(["providers", "enable", "qbt-1", "--json"]);
  assert.equal(enable.code, 0);
  assert.equal(requests[0]?.method, "POST");
  assert.equal(requests[0]?.path, "/api/providers/qbt-1/enable");
  assert.equal(asRecord(asRecord(envelope(enable.stdout).data).provider).enabled, true);

  requests = [];
  const disable = await runApi(["providers", "disable", "qbt-1", "--json"]);
  assert.equal(disable.code, 0);
  assert.equal(requests[0]?.path, "/api/providers/qbt-1/disable");
  assert.equal(asRecord(asRecord(envelope(disable.stdout).data).provider).enabled, false);

  requests = [];
  const archive = await runApi(["providers", "archive", "qbt-1", "--json"]);
  assert.equal(archive.code, 0);
  assert.equal(requests[0]?.method, "DELETE");
  assert.equal(requests[0]?.path, "/api/providers/qbt-1");
  assert.equal(asRecord(envelope(archive.stdout).data).archived, true);

  requests = [];
  const tested = await runApi(["providers", "test", "qbt-1", "--json"]);
  assert.equal(tested.code, 0);
  assert.equal(requests[0]?.method, "POST");
  assert.equal(requests[0]?.path, "/api/providers/qbt-1/test");
  const result = asRecord(asRecord(envelope(tested.stdout).data).result);
  assert.equal(result.ok, true);
  assert.equal(result.providerId, "qbt-1");
});

test("providers implementations lists the catalogue filtered by kind", async () => {
  const result = await runApi([
    "providers",
    "implementations",
    "--kind",
    "site",
    "--json",
  ]);

  assert.equal(result.code, 0);
  assert.equal(requests[0]?.url, "/api/providers/implementations?kind=site");
  const implementations = asRecord(envelope(result.stdout).data).implementations as Record<
    string,
    unknown
  >[];
  assert.equal(implementations.length, 1);
  assert.equal(implementations[0]?.id, "torznab");
  assert.equal(implementations[0]?.requiresDefinition, false);
});

test("qbit queue reads the instance's queue with the route's limit", async () => {
  const result = await runApi(["qbit", "queue", "qbit-1", "--limit", "10", "--json"]);

  assert.equal(result.code, 0);
  assert.equal(requests[0]?.url, "/api/qbit/qbit-1/queue?limit=10");
  assert.equal(asRecord(envelope(result.stdout).data).total, 1);

  requests = [];
  const quiet = await runApi(["qbit", "queue", "qbit-1", "--quiet"]);
  assert.equal(quiet.stdout, "torrent-1\n");

  requests = [];
  const filtered = await runApi([
    "qbit",
    "queue",
    "qbit-1",
    "--q",
    "Ebenezer",
    "--state",
    "finished",
    "--category",
    "movies",
    "--json",
  ]);
  assert.equal(filtered.code, 0);
  const url = new URL(`http://x${requests[0]?.url ?? ""}`);
  assert.equal(url.searchParams.get("q"), "Ebenezer");
  assert.equal(url.searchParams.get("state"), "finished");
  assert.equal(url.searchParams.get("category"), "movies");
});

test("qbit set-category posts the hash and category and prints the hash under --quiet", async () => {
  const hash = "940062700c2f08049e2c9db1594fac24221eaab1";
  const result = await runApi(["qbit", "set-category", "qbit-1", hash, "--category", "movies", "--json"]);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(requests[0]?.method, "POST");
  assert.equal(requests[0]?.path, `/api/qbit/qbit-1/torrents/${hash}/category`);
  assert.deepEqual(requests[0]?.body, { category: "movies" });
  const data = asRecord(envelope(result.stdout).data);
  assert.equal(data.previousCategory, "music");
  assert.equal(data.category, "movies");

  requests = [];
  const quiet = await runApi(["qbit", "set-category", "qbit-1", hash, "--category", "movies", "--quiet"]);
  assert.equal(quiet.stdout, `${hash}\n`);
});

test("qbit categories prints one category per line under --quiet", async () => {
  const result = await runApi(["qbit", "categories", "qbit-1", "--quiet"]);

  assert.equal(result.code, 0);
  assert.equal(result.stdout, "tv\nmovies\n");
});

test("qbit probe reports the version and the category count", async () => {
  const result = await runApi(["qbit", "probe", "qbit-1", "--json"]);

  assert.equal(result.code, 0);
  assert.equal(requests[0]?.path, "/api/qbit/qbit-1/probe");
  assert.equal(asRecord(envelope(result.stdout).data).version, "5.0.3");
});

test("downloads grab links a decision and never echoes the link", async () => {
  const result = await runApi([
    "downloads",
    "grab",
    "--release-id",
    "rel-1",
    "--title",
    "Album",
    "--link",
    "https://indexer.example.test/download/1.torrent?apikey=secret",
    "--protocol",
    "torrent",
    "--decision",
    "42",
    "--json",
  ]);

  assert.equal(result.code, 0);
  assert.equal(requests.length, 1);
  const body = asRecord(requests[0]?.body);
  assert.equal(body.decisionId, 42);
  assert.equal(asRecord(body.release).releaseId, undefined);
  assert.equal(asRecord(body.release).id, "rel-1");
  assert.ok(!result.stdout.includes("apikey"));
});

test("downloads grab --dry-run redacts the download link and sends nothing", async () => {
  const link = "https://indexer.example.test/download/1.torrent?apikey=not-a-real-key";
  const result = await runApi([
    "downloads",
    "grab",
    "--release-id",
    "rel-1",
    "--title",
    "Album",
    "--link",
    link,
    "--protocol",
    "torrent",
    "--dry-run",
  ]);

  assert.equal(result.code, 0);
  assert.equal(requests.length, 0);
  assert.match(result.stdout, /DRY RUN POST \/api\/acquisition\/grab/);
  assert.match(result.stdout, /<redacted/);
  assert.ok(!result.stdout.includes("apikey"));
});

test("downloads grab --indexer + --guid posts a candidate reference with no link", async () => {
  const result = await runApi([
    "downloads",
    "grab",
    "--indexer",
    "torznab-a",
    "--guid",
    "guid-1",
    "--title",
    "Album",
    "--json",
  ]);

  assert.equal(result.code, 0);
  assert.equal(requests.length, 1);
  assert.deepEqual(asRecord(requests[0]?.body).candidate, {
    indexerId: "torznab-a",
    guid: "guid-1",
    title: "Album",
  });
  assert.equal(("release" in asRecord(requests[0]?.body)), false);
  assert.ok(!result.stdout.includes("http"), "no URL is sent for a candidate");
});

test("downloads grab --approve records a manual approval and carries the media hint", async () => {
  const result = await runApi([
    "downloads",
    "grab",
    "--indexer",
    "torznab-a",
    "--guid",
    "guid-1",
    "--title",
    "Album",
    "--approve",
    "--media-type",
    "movie",
    "--json",
  ]);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(requests[0]?.path, "/api/acquisition/grab");
  assert.deepEqual(asRecord(requests[0]?.body), {
    candidate: { indexerId: "torznab-a", guid: "guid-1", title: "Album" },
    approve: true,
    mediaType: "movie",
  });

  requests = [];
  const both = await runApi([
    "downloads",
    "grab",
    "--indexer",
    "torznab-a",
    "--guid",
    "guid-1",
    "--title",
    "Album",
    "--approve",
    "--decision",
    "42",
    "--json",
  ]);
  assert.equal(both.code, 2);
  assert.equal(requests.length, 0);
  assert.match(envelope(both.stderr).error?.message ?? "", /mutually exclusive/);
});

test("downloads grab refuses both shapes and neither, before sending", async () => {
  const both = await runApi([
    "downloads",
    "grab",
    "--release-id",
    "rel-1",
    "--title",
    "Album",
    "--link",
    "magnet:?xt=urn:btih:" + "a".repeat(40),
    "--protocol",
    "torrent",
    "--indexer",
    "torznab-a",
    "--guid",
    "guid-1",
    "--json",
  ]);
  assert.equal(both.code, 2);
  assert.equal(requests.length, 0);

  const neither = await runApi(["downloads", "grab", "--title", "Album", "--json"]);
  assert.equal(neither.code, 2);
  assert.equal(requests.length, 0);
  assert.match(envelope(neither.stderr).error?.message ?? "", /either --link/);

  const half = await runApi([
    "downloads", "grab", "--indexer", "torznab-a", "--title", "Album", "--json",
  ]);
  assert.equal(half.code, 2);
  assert.match(envelope(half.stderr).error?.message ?? "", /--guid/);
});

test("qbit create-category --dry-run sends nothing and prints the body", async () => {
  const result = await runApi([
    "qbit",
    "create-category",
    "qbit-1",
    "--name",
    "tv",
    "--dry-run",
  ]);

  assert.equal(result.code, 0);
  assert.equal(requests.length, 0);
  assert.match(result.stdout, /DRY RUN POST \/api\/qbit\/qbit-1\/categories/);
  assert.match(result.stdout, /"name": "tv"/);
});

test("qbit ensure-category posts to the ensure route", async () => {
  const result = await runApi(["qbit", "ensure-category", "qbit-1", "--name", "tv", "--json"]);

  assert.equal(result.code, 0);
  assert.equal(requests[0]?.path, "/api/qbit/qbit-1/category/ensure");
  assert.deepEqual(requests[0]?.body, { name: "tv" });
});

test("no command is unavailable", () => {
  // Every router module is mounted and the last refusal, `plugins validate`,
  // got its route. If this set grows, a command was written against a route
  // nobody mounted — which is the drift this suite exists to catch.
  const unavailable = COMMANDS.filter((command) => command.available === false);
  assert.deepEqual(
    unavailable.map((command) => command.name),
    [],
    "a command claims its route is missing; mount it or fix the registry",
  );
});

test("every mutating command accepts --dry-run and sends nothing", async () => {
  const mutating = COMMANDS.filter((command) => command.mutates === true);
  assert.ok(mutating.length >= 15, "expected the registry to declare its mutating commands");

  for (const command of mutating) {
    const extra = COMMAND_ARGS[command.name];
    assert.ok(extra !== undefined, `missing fixture args for ${command.name}`);
    requests = [];

    const result = await runApi([...command.name.split(" "), ...extra, "--dry-run", "--json"]);

    assert.equal(result.code, 0, `${command.name} --dry-run exited ${result.code}`);
    assert.equal(requests.length, 0, `${command.name} --dry-run sent a request`);
    assert.equal(asRecord(envelope(result.stdout).data).dryRun, true);
  }
});

test("a repeated query parameter is sent once per value", async () => {
  handler = () => ({ body: { ok: true } });

  const client = new ApiClient({ baseUrl: base });
  const payload = await client.get<Record<string, unknown>>("/api/metadata/x/entity", {
    include: ["aliases", "artist-credits"],
  });

  assert.deepEqual(payload, { ok: true });
  assert.deepEqual(requests[0]?.search.getAll("include"), ["aliases", "artist-credits"]);
});

test("a repeated query parameter survives the dry-run preview", async () => {
  const client = new ApiClient({ baseUrl: base, dryRun: true });

  await assert.rejects(
    () => client.get("/api/metadata/x/entity", { include: ["aliases", "artist-credits"] }),
    (error: unknown) => {
      assert.ok(error instanceof DryRunError);
      assert.deepEqual(error.preview.query?.include, ["aliases", "artist-credits"]);
      return true;
    },
  );
  assert.equal(requests.length, 0);
});

function streamEvent(id: number, type: string): Record<string, unknown> {
  return {
    id,
    at: `2026-12-04T10:0${id}:00.000Z`,
    type,
    actor: "ui:local",
    mediaType: null,
    subjectKind: null,
    subjectId: null,
    runId: null,
    payload: { key: "logging.level" },
  };
}

test("events stream prints one JSON object per line and ends when the server does", async () => {
  const fourth = streamEvent(4, "settings.changed");
  const fifth = streamEvent(5, "tags.assigned");
  const fourthFrame = `id: 4\nevent: settings.changed\ndata: ${JSON.stringify(fourth)}\n\n`;
  const fifthFrame = `id: 5\nevent: tags.assigned\ndata: ${JSON.stringify(fifth)}\n\n`;

  handler = () => ({
    chunks: [
      "retry: 3000\n\n: connected after id 3\n\n",
      // Deliberately split mid-field, so the parser has to hold a partial line.
      fourthFrame.slice(0, 30),
      fourthFrame.slice(30) + fifthFrame,
    ],
  });

  const result = await runApi(["events", "stream", "--after-id", "3", "--json"]);

  assert.equal(result.code, 0);
  assert.equal(result.stderr, "");
  assert.equal(requests[0]?.path, "/api/events/stream");
  assert.equal(requests[0]?.search.get("afterId"), "3");

  const lines = result.stdout.trimEnd().split("\n");
  assert.equal(lines.length, 2, `expected one line per event, got: ${result.stdout}`);
  const bodies = lines.map((line) => asRecord(envelope(line).data));
  assert.deepEqual(
    bodies.map((body) => body.id),
    [4, 5],
  );
  assert.equal(lines[0]?.startsWith('{"ok":true,"data":'), true);
});

test("events stream prints ids under --quiet", async () => {
  handler = () => ({
    chunks: [
      `id: 7\nevent: settings.changed\ndata: ${JSON.stringify(streamEvent(7, "settings.changed"))}\n\n`,
      `id: 8\nevent: tags.assigned\ndata: ${JSON.stringify(streamEvent(8, "tags.assigned"))}\n\n`,
    ],
  });

  const result = await runApi(["events", "stream", "--quiet"]);

  assert.equal(result.code, 0);
  assert.equal(result.stdout, "7\n8\n");
});

test("a stream-error frame fails the command instead of looking like a short feed", async () => {
  handler = () => ({
    chunks: [
      'event: stream-error\ndata: {"message":"the event log could not be read; reconnect or poll /api/events"}\n\n',
    ],
  });

  const result = await runApi(["events", "stream", "--json"]);

  assert.equal(result.code, 1);
  assert.equal(result.stdout, "");
  const body = envelope(result.stderr);
  assert.equal(body.ok, false);
  assert.equal(body.error?.status, 502);
  assert.match(body.error?.message ?? "", /could not be read/);
});

test("events stream --help says that the stream does not end", async () => {
  const result = await run(["help", "events", "stream"]);

  assert.equal(result.code, 0);
  assert.match(result.stdout, /until interrupted/);
});

test("tokens create prints the secret exactly once and list never prints it", async () => {
  const human = await runApi(["tokens", "create", "--name", "cli", "--scope", "write"]);

  assert.equal(human.code, 0);
  assert.equal(human.stdout.split(ISSUED_SECRET).length - 1, 1);
  assert.match(human.stdout, /cannot be shown again/);

  const created = await runApi([
    "tokens",
    "create",
    "--name",
    "cli",
    "--scope",
    "write",
    "--json",
  ]);

  assert.equal(created.code, 0);
  const data = asRecord(envelope(created.stdout).data);
  assert.equal(data.secret, ISSUED_SECRET);
  assert.equal(data.shownOnce, true);
  assert.equal(asRecord(data.token).prefix, "fbk_0123456789ab");

  const listed = await runApi(["tokens", "list", "--json"]);
  assert.equal(listed.code, 0);
  assert.ok(!listed.stdout.includes(ISSUED_SECRET));
  assert.ok(!listed.stdout.includes("s3cr3t"));

  const humanList = await runApi(["tokens", "list"]);
  assert.equal(humanList.code, 0);
  assert.ok(!humanList.stdout.includes(ISSUED_SECRET));
});

test("tokens create sends the server's CreateTokenInput shape", async () => {
  const result = await runApi([
    "tokens",
    "create",
    "--name",
    "nightly",
    "--scope",
    "read",
    "--expires-at",
    "2027-01-01T00:00:00Z",
    "--json",
  ]);

  assert.equal(result.code, 0);
  assert.equal(requests[0]?.method, "POST");
  assert.equal(requests[0]?.path, "/api/tokens");
  assert.deepEqual(requests[0]?.body, {
    name: "nightly",
    scopes: ["read"],
    expiresAt: "2027-01-01T00:00:00Z",
  });
});

test("tokens create --dry-run mints nothing and previews a body with no secret", async () => {
  const result = await runApi([
    "tokens",
    "create",
    "--name",
    "cli",
    "--scope",
    "read",
    "--dry-run",
    "--json",
  ]);

  assert.equal(result.code, 0);
  assert.equal(requests.length, 0);
  const data = asRecord(envelope(result.stdout).data);
  assert.equal(data.method, "POST");
  assert.equal(data.path, "/api/tokens");
  const body = asRecord(data.body);
  assert.deepEqual(body, { name: "cli", scopes: ["read"] });
  assert.ok(!("secret" in body));
  assert.ok(!result.stdout.includes("s3cr3t"));
  assert.ok(!result.stderr.includes("s3cr3t"));
});

test("a refused --scope prints the server's message without echoing the value", async () => {
  const result = await runApi([
    "tokens",
    "create",
    "--name",
    "cli",
    "--scope",
    "super-secret-scope",
    "--json",
  ]);

  // The vocabulary is the server's, so the refusal is a 400, not a local
  // usage error; what matters is that the message names the field, not the
  // value a caller typed.
  assert.equal(result.code, 1);
  assert.equal(requests.length, 1);
  assert.ok(!result.stderr.includes("super-secret-scope"));
  assert.match(envelope(result.stderr).error?.message ?? "", /read, write/);
});

test("tokens list, scopes and revoke target their mounted routes", async () => {
  await runApi(["tokens", "list", "--json"]);
  await runApi(["tokens", "scopes", "--json"]);
  const revoked = await runApi(["tokens", "revoke", "tok-1", "--quiet"]);

  assert.equal(requests[0]?.method, "GET");
  assert.equal(requests[0]?.path, "/api/tokens");
  assert.equal(requests[1]?.path, "/api/tokens/scopes");
  assert.equal(requests[2]?.method, "DELETE");
  assert.equal(requests[2]?.path, "/api/tokens/tok-1");
  assert.equal(revoked.stdout, "tok-1\n");
});

test("security encryption status reads the GET route and prints the fingerprint, not a key", async () => {
  const result = await runApi(["security", "encryption", "status", "--json"]);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.method, "GET");
  assert.equal(requests[0]?.path, "/api/security/encryption");
  const data = asRecord(envelope(result.stdout).data);
  assert.equal(asRecord(data.key).fingerprint, ENCRYPTION_FINGERPRINT);
  assert.equal(asRecord(data.key).source, "file");
  assert.ok(!result.stdout.includes(ENCRYPTION_KEY_MATERIAL));
  assert.ok(!result.stderr.includes(ENCRYPTION_KEY_MATERIAL));
});

test("security encryption status prints only the fields it names, so a reply carrying key material leaks nothing", async () => {
  // The route never returns the key; the table still lists named fields, so a
  // reply that did would not turn the human output into a way to read it.
  handler = (request) =>
    request.method === "GET" && request.path === "/api/security/encryption"
      ? {
          body: {
            key: {
              source: "file",
              fingerprint: ENCRYPTION_FINGERPRINT,
              keyFile: ENCRYPTION_KEY_FILE,
              createdAt: "2026-12-01T10:00:00.000Z",
              archivedKeys: 1,
              material: ENCRYPTION_KEY_MATERIAL,
            },
            coverage: { sealed: 4, plaintext: 1, unreadable: 0, legacy: 0 },
            trouble: [
              {
                scope: "provider",
                id: "jellyfin-1",
                reason: "the envelope names a key that is not in the keyring",
              },
            ],
          },
        }
      : { status: 404, body: { error: { message: "not found" } } };

  const result = await runApi(["security", "encryption", "status"]);

  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, new RegExp(ENCRYPTION_FINGERPRINT));
  assert.match(result.stdout, /coverage\.sealed\s+4/);
  assert.match(result.stdout, /trouble\.provider\/jellyfin-1/);
  assert.ok(!result.stdout.includes(ENCRYPTION_KEY_MATERIAL), "the table must not print the reply verbatim");
  assert.ok(!result.stdout.includes("material"));
  assert.ok(!result.stdout.includes("secret"));
});

test("security encryption verify POSTs and names both kinds of unreadable value", async () => {
  const result = await runApi(["security", "encryption", "verify", "--json"]);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.method, "POST");
  assert.equal(requests[0]?.path, "/api/security/encryption/verify");
  assert.equal(requests[0]?.body, undefined);
  const data = asRecord(envelope(result.stdout).data);
  assert.equal(data.fingerprint, ENCRYPTION_FINGERPRINT);
  const ids = (entries: unknown): string[] =>
    (Array.isArray(entries) ? entries : []).map((entry) => String(asRecord(entry).id));
  assert.deepEqual(ids(data.plaintext), ["notifications.webhook_url"]);
  assert.deepEqual(ids(data.unreadable), ["jellyfin-1"]);
});

test("security encryption rotate --dry-run previews {dryRun:true} and sends nothing", async () => {
  const result = await runApi(["security", "encryption", "rotate", "--dry-run", "--json"]);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(requests.length, 0, "a dry run must send nothing");
  const data = asRecord(envelope(result.stdout).data);
  assert.equal(data.method, "POST");
  assert.equal(data.path, "/api/security/encryption/rotate");
  assert.deepEqual(data.body, { dryRun: true });
});

test("security encryption rotate --quiet prints the new fingerprint", async () => {
  const result = await runApi(["security", "encryption", "rotate", "--quiet"]);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout, `${NEXT_ENCRYPTION_FINGERPRINT}\n`);
  assert.equal(requests[0]?.method, "POST");
  assert.equal(requests[0]?.path, "/api/security/encryption/rotate");
});

test("import plan posts the plan body and prints steps and refusals", async () => {
  const args = [
    "--file",
    "a.mkv",
    "--file",
    "b.mkv",
    "--target",
    "a.mkv=Movies/a.mkv",
    "--download-root",
    "/downloads",
    "--library-root",
    "/library",
    "--decision",
    "42",
  ];

  const result = await runApi(["import", "plan", ...args, "--json"]);

  assert.equal(result.code, 0);
  assert.equal(requests[0]?.method, "POST");
  assert.equal(requests[0]?.path, "/api/import/plan");
  assert.deepEqual(requests[0]?.body, {
    downloadRoot: "/downloads",
    libraryRoot: "/library",
    files: [
      { relativeName: "a.mkv", target: "Movies/a.mkv" },
      { relativeName: "b.mkv" },
    ],
    decisionId: 42,
  });
  assert.equal(asRecord(envelope(result.stdout).data).applied, false);

  const human = await runApi(["import", "plan", ...args]);
  assert.equal(human.code, 0);
  assert.match(human.stdout, /link/);
  assert.match(human.stdout, /\/library\/Movies\/a\.mkv/);
  assert.match(human.stdout, /refused/);
  assert.match(human.stdout, /target-exists/);
});

test("import apply --dry-run places nothing and sends no request", async () => {
  const result = await runApi([
    "import",
    "apply",
    "--file",
    "a.mkv",
    "--download-root",
    "/downloads",
    "--library-root",
    "/library",
    "--place-only",
    "--dry-run",
  ]);

  assert.equal(result.code, 0);
  assert.equal(requests.length, 0);
  assert.match(result.stdout, /DRY RUN POST \/api\/import/);
  assert.match(result.stdout, /"apply": true/);
  assert.match(result.stdout, /"placeOnly": true/);
  assert.match(result.stdout, /"downloadRoot": "\/downloads"/);
});

test("import apply posts apply:true and prints the placed paths under --quiet", async () => {
  const result = await runApi([
    "import",
    "apply",
    "--file",
    "a.mkv",
    "--download-root",
    "/downloads",
    "--library-root",
    "/library",
    "--decision",
    "42",
    "--quiet",
  ]);

  assert.equal(result.code, 0);
  assert.equal(requests[0]?.path, "/api/import");
  const body = asRecord(requests[0]?.body);
  assert.equal(body.apply, true);
  assert.equal(body.decisionId, 42);
  assert.equal(result.stdout, "/library/Movies/a.mkv\n");
});

test("a --target for a file that was not listed is a usage error", async () => {
  const result = await runApi([
    "import",
    "plan",
    "--file",
    "a.mkv",
    "--target",
    "b.mkv=Movies/b.mkv",
    "--download-root",
    "/downloads",
    "--library-root",
    "/library",
    "--json",
  ]);

  assert.equal(result.code, 2);
  assert.equal(requests.length, 0);
  assert.match(envelope(result.stderr).error?.message ?? "", /does not match any --file/);
});

test("import plan omits the roots when the server has them configured", async () => {
  const result = await runApi(["import", "plan", "--file", "a.mkv", "--json"]);

  assert.equal(result.code, 0);
  // The route owns the configured roots; a body that repeats them is harmless
  // but a body that names a different one is refused, so the CLI sends none
  // unless the caller supplies them.
  assert.deepEqual(requests[0]?.body, { files: [{ relativeName: "a.mkv" }] });
});

test("import apply reports an adopted placement as adopted, not as new work", async () => {
  handler = () => ({
    body: {
      applied: true,
      dryRun: false,
      plan: {
        steps: [],
        refusals: [],
        roots: { downloadRoot: "/downloads", libraryRoot: "/library" },
        summary: { link: 0, copy: 0, move: 0, sidecar: 0 },
      },
      // The route's own word for "the target already held this file".
      placed: [{ path: "/library/Movies/a.mkv", how: "link", bytes: 1024, adopted: true }],
      refused: [],
      // An adopted placement still gets a library row: it is evidence the
      // decision's file is in place, and an apply that leaves no row is a
      // failure even when it wrote nothing (Sonarr/Sonarr#9385).
      recording: {
        status: "recorded",
        entries: [{ id: 7, path: "/library/Movies/a.mkv", created: false }],
      },
    },
  });

  const human = await runApi([
    "import",
    "apply",
    "--file",
    "a.mkv",
    "--download-root",
    "/downloads",
    "--library-root",
    "/library",
  ]);

  assert.equal(human.code, 0);
  assert.match(human.stdout, /adopted/);
  assert.equal(requests[0]?.path, "/api/import");
});

test("setup verify reports mount warnings in human and JSON output without failing", async () => {
  const warnings = [{
    key: "import.library_root",
    path: "/library",
    code: "separate-mounts",
    downloadMount: "/downloads",
    libraryMount: "/library",
    reason: "Imports will copy files instead of hardlinking them.",
  }];
  handler = (request) => {
    if (request.method === "POST" && request.path === "/api/setup/verify") {
      return { body: { ok: true, roots: [], problems: [], warnings } };
    }
    return defaultHandler(request);
  };

  const args = ["setup", "verify", "--download-root", "/downloads", "--library-root", "/library"];
  const human = await runApi(args);
  assert.equal(human.code, 0);
  assert.match(human.stdout, /Warning: Imports will copy files instead of hardlinking them/);

  const json = await runApi([...args, "--json"]);
  assert.equal(json.code, 0);
  assert.deepEqual(asRecord(envelope(json.stdout).data).warnings, warnings);
});

/**
 * `setup client-paths` is driven directly, like `setup libraries`: the registry
 * table above pins the dispatch half, and these cases pin the two-request
 * sequence and the command text a person copies.
 */
async function runSetupClientPaths(provider = "qbt-1") {
  const client = new ApiClient({ baseUrl: base });
  return setupClientPathsCommand.run(
    {
      client,
      readStdin: async () => "",
      commands: COMMANDS,
      dryRun: false,
      json: true,
      quiet: false,
      emit: () => {},
    },
    new ParsedArgs(new Map<string, string | boolean | readonly string[]>([["--provider", provider]]), []),
  );
}

/** A provider row as `GET /api/providers/:id` returns it; no plaintext secret in `settings`. */
const FULL_PROVIDER_SETTINGS: Record<string, unknown> = {
  baseUrl: "http://qbt.lan:8080",
  port: 8080,
  username: "admin",
  category: "tv",
  savePath: "/srv/my downloads",
  protocol: "torrent",
  privacy: "public",
  downloadHosts: ["tracker.example.test", "backup.example.test"],
  pathMappings: ["/old/downloads=/mnt/old downloads", "/tv=/mnt/tv"],
};

/** A plaintext the fake provider holds as a mask only; it must never be printed. */
const PROVIDER_SECRET = "qbt-fixture-secret-never-printed";

test("setup client-paths restates every setting and every existing mapping", async () => {
  handler = (request) => {
    if (request.method === "GET" && request.path === "/api/providers/qbt-1") {
      return {
        body: {
          provider: providerView({
            settings: FULL_PROVIDER_SETTINGS,
            secrets: { password: "••••f9bc" },
          }),
        },
      };
    }
    if (request.method === "POST" && request.path === "/api/setup/client-paths") {
      return {
        body: {
          providerId: "qbt-1",
          downloadRoot: "/data/downloads",
          reported: ["/downloads/complete"],
          proposals: [
            {
              clientPath: "/downloads/complete",
              mapping: "/downloads/complete=/data/downloads",
              resolved: "/data/downloads",
            },
          ],
          alreadyLocal: [],
          refused: [],
          hint: null,
        },
      };
    }
    return defaultHandler(request);
  };

  assert.equal(setupClientPathsCommand.mutates, false);
  assert.equal(setupClientPathsCommand.endpoint, "POST /api/setup/client-paths");
  assert.equal(
    setupClientPathsCommand.args.find((arg) => arg.name === "--provider")?.required,
    true,
  );

  const result = await runSetupClientPaths();

  assert.equal(requests.length, 2, "the provider is read before anything is proposed");
  assert.equal(requests[0]?.method, "GET");
  assert.equal(requests[0]?.path, "/api/providers/qbt-1");
  assert.equal(requests[1]?.method, "POST");
  assert.equal(requests[1]?.path, "/api/setup/client-paths");
  assert.deepEqual(requests[1]?.body, { providerId: "qbt-1" });

  assert.equal(
    result.text,
    [
      "freebootarr providers update qbt-1" +
        " --base-url http://qbt.lan:8080" +
        " --port 8080" +
        " --username admin" +
        " --category tv" +
        ' --save-path "/srv/my downloads"' +
        " --protocol torrent" +
        " --privacy public" +
        " --download-hosts tracker.example.test,backup.example.test" +
        ' --path-mapping "/old/downloads=/mnt/old downloads"' +
        " --path-mapping /tv=/mnt/tv" +
        " --path-mapping /downloads/complete=/data/downloads",
    ].join("\n"),
    "the line is the exact update command, and settings replace whole, so every key is restated",
  );
  assert.ok(result.text.includes("--base-url http://qbt.lan:8080"), "the existing baseUrl survives");
  assert.ok(result.text.includes('--path-mapping "/old/downloads=/mnt/old downloads"'));
  assert.ok(result.text.includes("--path-mapping /tv=/mnt/tv"));
  assert.ok(result.text.includes("--path-mapping /downloads/complete=/data/downloads"));
  assert.deepEqual(result.quiet, ["/downloads/complete=/data/downloads"]);

  // A secret is not in `settings`, and the mask is not printed either.
  assert.equal(
    Object.keys(FULL_PROVIDER_SETTINGS).some((key) => /secret|password|apikey|token/i.test(key)),
    false,
    "a provider's settings must never hold a credential",
  );
  assert.equal(JSON.stringify(result).includes(PROVIDER_SECRET), false);
  assert.equal(result.text.includes("••••"), false, "the stored secret mask is not printed");
});

test("setup client-paths prints a bare mapping when a setting has no flag", async () => {
  handler = (request) => {
    if (request.method === "GET" && request.path === "/api/providers/qbt-1") {
      return {
        body: {
          provider: providerView({
            settings: { baseUrl: "http://qbt.lan:8080", requestIntervalMs: 2_000 },
          }),
        },
      };
    }
    if (request.method === "POST" && request.path === "/api/setup/client-paths") {
      return {
        body: {
          providerId: "qbt-1",
          downloadRoot: "/data/downloads",
          reported: ["/downloads/complete"],
          proposals: [
            {
              clientPath: "/downloads/complete",
              mapping: "/downloads/complete=/data/downloads",
              resolved: "/data/downloads",
            },
          ],
          alreadyLocal: [],
          refused: [],
          hint: null,
        },
      };
    }
    return defaultHandler(request);
  };

  const result = await runSetupClientPaths();

  assert.equal(
    result.text,
    [
      "/downloads/complete=/data/downloads",
      "The CLI has no flag for settings.requestIntervalMs, so the mapping is printed " +
        "alone; applying it needs that key preserved by hand.",
    ].join("\n"),
    "an unrepresentable setting is named, never silently dropped from a runnable-looking command",
  );
  assert.equal(result.text.includes("freebootarr providers update"), false);
});

test("setup client-paths prints the server's hint when nothing was proposed", async () => {
  handler = (request) => {
    if (request.method === "POST" && request.path === "/api/setup/client-paths") {
      return {
        body: {
          providerId: "qbt-1",
          downloadRoot: "/data/downloads",
          reported: [],
          proposals: [],
          alreadyLocal: [],
          refused: [],
          hint: "The client reported no downloads, so it named no save path to map.",
        },
      };
    }
    return defaultHandler(request);
  };

  const result = await runSetupClientPaths();

  assert.equal(
    result.text,
    "The client reported no downloads, so it named no save path to map.",
  );
  assert.deepEqual(result.quiet, []);
});

test("jobs list reads the nested schedule and prints enablement and a cadence", async () => {
  const result = await runApi(["jobs", "list"]);

  assert.equal(result.code, 0);
  assert.equal(result.stderr, "");
  assert.match(result.stdout, /rss-sync\s+yes\s+900 s/);
  assert.equal(result.stdout.includes("—"), false, "the cadence printed an em dash");
});

test("jobs configure writes the keys the jobs route publishes", async () => {
  const result = await runApi([
    "jobs",
    "configure",
    "rss-sync",
    "--enabled",
    "false",
    "--interval-seconds",
    "45",
  ]);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(requests[0]?.url, "/api/jobs");
  assert.equal(requests[1]?.method, "PATCH");
  assert.equal(requests[1]?.url, "/api/settings");
  assert.deepEqual(asRecord(requests[1]?.body).updates, [
    { key: "jobs.rss_sync_enabled", value: false },
    { key: "jobs.rss_sync_interval_seconds", value: 45 },
  ]);
});

test("jobs runs sends each filter as the query parameter the route reads", async () => {
  const result = await runApi([
    "jobs",
    "runs",
    "--job",
    "rss-sync",
    "--status",
    "failed",
    "--limit",
    "5",
    "--json",
  ]);

  assert.equal(result.code, 0);
  assert.equal(result.stderr, "");
  assert.equal(requests[0]?.url, "/api/jobs/runs?jobId=rss-sync&status=failed&limit=5");
  assert.equal(requests[0]?.search.get("jobId"), "rss-sync");
  assert.equal(requests[0]?.search.get("status"), "failed");
  assert.equal(requests[0]?.search.get("limit"), "5");
});

test("setup import preview posts the read-only plan and never prints the source key", async () => {
  const result = await runApi([
    "setup", "import", "preview",
    "--kind", "sonarr",
    "--base-url", "http://sonarr.lan:8989",
    "--source-key", "fixture-arr-key",
    "--json",
  ]);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(requests.length, 1);
  const body = asRecord(requests[0]?.body);
  assert.equal(body.kind, "sonarr");
  assert.equal(body.baseUrl, "http://sonarr.lan:8989");
  assert.equal(body.dryRun, true);
  assert.equal(body.apiKey, "fixture-arr-key");
  assert.deepEqual(body.include, {
    roots: true,
    mediaTypes: true,
    clients: true,
    indexers: true,
  });
  assert.deepEqual(body.secrets, {});
  const data = asRecord(envelope(result.stdout).data);
  assert.equal(asRecord(data.app).appName, "Sonarr");
  assert.equal(result.stdout.includes("fixture-arr-key"), false);
});

test("setup import sends the apply body and parses item-scoped secrets", async () => {
  const result = await runApi([
    "setup", "import",
    "--kind", "sonarr",
    "--base-url", "http://sonarr.lan:8989",
    "--source-key", "fixture-arr-key",
    "--secret", "sonarr:downloadClient:1/password=fixture-arr-secret",
    "--only", "media,clients",
    "--json",
  ]);

  assert.equal(result.code, 0, result.stderr);
  const body = asRecord(requests[0]?.body);
  assert.equal(body.dryRun, false);
  assert.equal(body.apiKey, "fixture-arr-key");
  assert.deepEqual(body.include, {
    roots: false,
    mediaTypes: true,
    clients: true,
    indexers: false,
  });
  assert.deepEqual(body.secrets, {
    "sonarr:downloadClient:1": { password: "fixture-arr-secret" },
  });
  assert.equal(result.stdout.includes("fixture-arr-key"), false);
  assert.equal(result.stdout.includes("fixture-arr-secret"), false);
  const data = asRecord(envelope(result.stdout).data);
  assert.equal(asRecord(asRecord(data.result).counts).created, 1);
});

test("setup import --dry-run sends nothing and redacts both kinds of secret", async () => {
  const result = await runApi([
    "setup", "import",
    "--kind", "sonarr",
    "--base-url", "http://sonarr.lan:8989",
    "--source-key", "fixture-arr-key",
    "--secret", "sonarr:downloadClient:1/password=fixture-arr-secret",
    "--dry-run",
    "--json",
  ]);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(requests.length, 0, "the preview must not send a write");
  assert.equal(result.stdout.includes("fixture-arr-key"), false);
  assert.equal(result.stdout.includes("fixture-arr-secret"), false);
  assert.match(result.stdout, /<redacted>/);
  const data = asRecord(envelope(result.stdout).data);
  assert.equal(data.dryRun, true);
  assert.equal(data.path, "/api/setup/import/arr");
});

test("storage list asks for archived rows only when asked and prints the saved devices", async () => {
  const jsonRun = await runApi(["storage", "list", "--json"]);
  assert.equal(jsonRun.code, 0, jsonRun.stderr);
  assert.equal(requests[0]?.method, "GET");
  assert.equal(requests[0]?.path, "/api/storage");
  assert.equal(requests[0]?.search.has("includeArchived"), false);
  const devices = asRecord(envelope(jsonRun.stdout).data).devices as Record<string, unknown>[];
  assert.equal(devices.length, 1);
  assert.equal(devices[0]?.id, "nas-1");
  assert.equal((devices[0]?.shares as unknown[]).length, 2);

  requests = [];
  const archived = await runApi(["storage", "list", "--include-archived", "--json"]);
  assert.equal(archived.code, 0, archived.stderr);
  assert.equal(requests[0]?.search.get("includeArchived"), "1");

  const human = await runApi(["storage", "list"]);
  assert.equal(human.code, 0, human.stderr);
  assert.match(human.stdout, /^id\s+name\s+vendor\s+host\s+confidence\s+shares$/m);
  assert.match(human.stdout, /^nas-1\s+Lab NAS\s+synology\s+192\.168\.1\.50\s+confirmed\s+2\s*$/m);

  const quiet = await runApi(["storage", "list", "--quiet"]);
  assert.equal(quiet.code, 0, quiet.stderr);
  assert.equal(quiet.stdout.trim(), "nas-1");
});

test("storage show prints the device fields and one row per share", async () => {
  const jsonRun = await runApi(["storage", "show", "nas-1", "--json"]);
  assert.equal(jsonRun.code, 0, jsonRun.stderr);
  assert.equal(requests[0]?.path, "/api/storage/nas-1");
  const device = asRecord(asRecord(envelope(jsonRun.stdout).data).device);
  assert.equal(device.host, "192.168.1.50");
  assert.equal((device.shares as unknown[]).length, 2);

  const human = await runApi(["storage", "show", "nas-1"]);
  assert.equal(human.code, 0, human.stderr);
  assert.match(human.stdout, /^field\s+value$/m);
  assert.match(human.stdout, /^host\s+192\.168\.1\.50$/m);
  assert.match(human.stdout, /^protocol\s+name\s+path\s+access$/m);
  assert.match(human.stdout, /^smb\s+Filmer\s+\/mnt\/nas\/Filmer\s+anonymous$/m);
  assert.match(human.stdout, /^smb\s+homes\s+—\s+restricted$/m);

  const quiet = await runApi(["storage", "show", "nas-1", "--quiet"]);
  assert.equal(quiet.code, 0, quiet.stderr);
  assert.equal(quiet.stdout.trim(), "nas-1");
});

test("storage add --dry-run prints the body and sends nothing", async () => {
  const result = await runApi([
    "storage",
    "add",
    "--host",
    "192.168.1.50",
    "--id",
    "nas-2",
    "--vendor",
    "truenas",
    "--confidence",
    "confirmed",
    "--dry-run",
    "--json",
  ]);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(requests.length, 0, "the preview must not send a write");
  const data = asRecord(envelope(result.stdout).data);
  assert.equal(data.dryRun, true);
  assert.equal(data.method, "POST");
  assert.equal(data.path, "/api/storage");
  assert.deepEqual(data.body, {
    host: "192.168.1.50",
    confidence: "confirmed",
    id: "nas-2",
    vendor: "truenas",
  });

  const added = await runApi([
    "storage", "add", "--host", "192.168.1.50", "--confidence", "possible", "--json",
  ]);
  assert.equal(added.code, 0, added.stderr);
  assert.equal(requests[0]?.method, "POST");
  assert.deepEqual(requests[0]?.body, { host: "192.168.1.50", confidence: "possible" });
  assert.equal(asRecord(asRecord(envelope(added.stdout).data).device).id, "nas-1");
});

test("storage add refuses an unknown confidence before sending", async () => {
  const result = await runApi([
    "storage", "add", "--host", "192.168.1.50", "--confidence", "likely", "--json",
  ]);

  assert.equal(result.code, 2);
  assert.equal(requests.length, 0, "a usage error must not reach the server");
  const body = envelope(result.stderr);
  assert.equal(body.error?.status, 2);
  assert.match(body.error?.message ?? "", /confirmed or possible/);
});

test("storage refresh prints the probe counts and the shares after the probe", async () => {
  const result = await runApi(["storage", "refresh", "nas-1"]);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(requests[0]?.method, "POST");
  assert.equal(requests[0]?.path, "/api/storage/nas-1/refresh");
  assert.match(
    result.stdout,
    /^4 probe\(s\): 0 device candidate\(s\), 0 unnamed answer\(s\); 2 share\(s\) after the probe$/m,
  );
  assert.match(result.stdout, /^smb\s+Filmer\s+\/mnt\/nas\/Filmer\s+anonymous$/m);

  const jsonRun = await runApi(["storage", "refresh", "nas-1", "--json"]);
  assert.equal(jsonRun.code, 0, jsonRun.stderr);
  assert.equal(asRecord(asRecord(envelope(jsonRun.stdout).data).found).probes, 4);
});

test("storage forget archives the row, says what it did and touches no root", async () => {
  const human = await runApi(["storage", "forget", "nas-1"]);
  assert.equal(human.code, 0, human.stderr);
  assert.equal(requests[0]?.method, "DELETE");
  assert.equal(requests[0]?.path, "/api/storage/nas-1");
  assert.match(human.stdout, /archived nas-1: the row stays/);
  assert.match(human.stdout, /no root, mount or file on the device was touched/);

  const jsonRun = await runApi(["storage", "forget", "nas-1", "--json"]);
  assert.equal(jsonRun.code, 0, jsonRun.stderr);
  const device = asRecord(asRecord(envelope(jsonRun.stdout).data).device);
  assert.equal(typeof device.archivedAt, "string");
});

test("storage mount-plan --output writes the named file's content", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-cli-storage-"));
  const args = [
    "storage",
    "mount-plan",
    "nas-1",
    "--share",
    "Filmer",
    "--environment",
    "linux",
    "--style",
    "compose-volume",
    "--container-path",
    "/media/movies",
  ];
  try {
    const out = path.join(dir, "compose.override.yaml");
    const result = await runApi([...args, "--output", out, "--json"]);

    assert.equal(result.code, 0, result.stderr);
    assert.equal(requests[0]?.path, "/api/storage/nas-1/mount-plan");
    assert.equal(requests[0]?.search.get("share"), "Filmer");
    assert.equal(requests[0]?.search.get("environment"), "linux");
    assert.equal(requests[0]?.search.get("style"), "compose-volume");
    assert.equal(requests[0]?.search.get("containerPath"), "/media/movies");
    assert.equal(
      fs.readFileSync(out, "utf8"),
      "services:\n  api:\n    volumes:\n      - freebootarr-filmer:/media/movies\n",
      "the written bytes are the plan file's own content",
    );
    const written = asRecord(asRecord(envelope(result.stdout).data).written);
    assert.equal(written.name, "compose.override.yaml");
    assert.equal(written.path, out);

    const human = await runApi(args);
    assert.equal(human.code, 0, human.stderr);
    assert.match(human.stdout, /^--- compose\.override\.yaml$/m);
    assert.match(human.stdout, /^--- README\.md$/m);
    assert.match(human.stdout, /^steps:$/m);
    assert.match(human.stdout, /^  1\. Keep the override beside compose\.yaml$/m);

    const quiet = await runApi([...args, "--quiet"]);
    assert.equal(quiet.code, 0, quiet.stderr);
    assert.equal(quiet.stdout.trim(), "compose.override.yaml\nREADME.md");

    const unknown = await runApi([...args, "--output", path.join(dir, "nope.yaml"), "--json"]);
    assert.equal(unknown.code, 2);
    assert.match(
      envelope(unknown.stderr).error?.message ?? "",
      /no file named nope\.yaml; it produced compose\.override\.yaml, README\.md/,
    );

    const conflict = await runApi([...args, "--quiet", "--output", out, "--json"]);
    assert.equal(conflict.code, 2);
    assert.match(envelope(conflict.stderr).error?.message ?? "", /cannot be combined/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("storage mount-plan forwards the account, mode and mount IDs", async () => {
  const args = [
    "storage",
    "mount-plan",
    "nas-1",
    "--share",
    "Filmer",
    "--environment",
    "linux",
    "--style",
    "host-mount",
    "--container-path",
    "/media/movies",
    "--uid",
    "1000",
    "--gid",
    "0",
    "--mode",
    "rw",
    "--auth",
    "account",
    "--username",
    "media",
    "--json",
  ];
  const result = await runApi(args);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(requests[0]?.path, "/api/storage/nas-1/mount-plan");
  assert.equal(requests[0]?.search.get("uid"), "1000");
  assert.equal(requests[0]?.search.get("gid"), "0");
  assert.equal(requests[0]?.search.get("mode"), "rw");
  assert.equal(requests[0]?.search.get("auth"), "account");
  assert.equal(requests[0]?.search.get("username"), "media");
  assert.equal(requests[0]?.search.has("password"), false);
  const requestCount = requests.length;
  for (const flag of ["--uid", "--gid", "--lxc-id"]) {
    const index = args.indexOf(flag);
    const without = index === -1 ? args : [...args.slice(0, index), ...args.slice(index + 2)];
    const invalid = await runApi([...without, flag, "not-an-integer"]);
    assert.equal(invalid.code, 2, invalid.stderr);
    assert.match(invalid.stderr, /must be an integer/u);
    assert.equal(requests.length, requestCount, "invalid IDs are refused before contacting the server");
  }
});

test("storage mounts returns visible paths and mount mode on the shared inventory route", async () => {
  const result = await runApi(["storage", "mounts", "--json"]);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(requests[0]?.path, "/api/storage/mounts/visible");
  const data = asRecord(envelope(result.stdout).data);
  assert.deepEqual((data.mounts as { path: string; mode: string; suggestedPurpose?: string }[])
    .map(({ path, mode, suggestedPurpose }) => [path, mode, suggestedPurpose]), [["/movies", "ro", undefined], ["/music", "rw", "music"]]);
  const human = await runApi(["storage", "mounts"]);
  assert.match(human.stdout, /Not configured; suggested: music/);
  const quiet = await runApi(["storage", "mounts", "--quiet"]);
  assert.equal(quiet.stdout.trim(), "/movies\n/music");
});

test("storage check reads the shared permissions route and can print the host diagnostic", async () => {
  const result = await runApi(["storage", "check", "/movies", "--json"]);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(requests[0]?.method, "GET");
  assert.equal(requests[0]?.path, "/api/storage/mounts/check");
  assert.equal(requests[0]?.search.get("path"), "/movies");
  assert.deepEqual(asRecord(envelope(result.stdout).data).access, {
    read: { status: "allowed" }, write: { status: "read-only" },
  });
  const script = await runApi(["storage", "check", "/movies", "--script"]);
  assert.equal(script.stdout.trim(), "#!/bin/sh\n# check access without writing");
  const human = await runApi(["storage", "check", "/movies"]);
  assert.match(human.stdout, /write: read-only \(no write attempted\)/);
  assert.match(human.stdout, /On the Docker host:\nsh -s -- 'CONTAINER_NAME'/);
});

test("storage browse prints the device's refusal and exits 1", async () => {
  handler = (request) =>
    request.method === "POST" && request.path === "/api/storage/nas-1/browse"
      ? {
          body: {
            shares: [],
            refusal: "the device refused the sign-in (Synology error 400)",
          },
        }
      : defaultHandler(request);

  const result = await runApi([
    "storage",
    "browse",
    "nas-1",
    "--secret",
    "username=media",
    "--secret",
    "password=fixture-storage-secret",
  ]);

  assert.equal(result.code, 1, "a refusal from the device is not success");
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /the device refused the sign-in \(Synology error 400\)/);
  assert.equal(asRecord(requests[0]?.body).password, "fixture-storage-secret");
});

test("a storage browse secret never appears in stdout, stderr or a dry-run preview", async () => {
  const secret = "storage-fixture-password";
  const args = [
    "storage",
    "browse",
    "nas-1",
    "--secret",
    "username=media",
    "--secret",
    `password=${secret}`,
  ];

  const result = await runApi([...args, "--json"]);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(
    asRecord(requests[0]?.body).password,
    secret,
    "the credential is sent exactly once, in the body",
  );
  assert.equal(result.stdout.includes(secret), false, "stdout must not carry the secret");
  assert.equal(result.stderr.includes(secret), false, "stderr must not carry the secret");

  requests = [];
  const dry = await runApi([...args, "--dry-run", "--json"]);
  assert.equal(dry.code, 0, dry.stderr);
  assert.equal(requests.length, 0);
  assert.equal(dry.stdout.includes(secret), false);
  const body = asRecord(asRecord(envelope(dry.stdout).data).body);
  assert.equal(body.username, "<redacted>");
  assert.equal(body.password, "<redacted>");

  requests = [];
  const unknown = await runApi([
    "storage", "browse", "nas-1", "--secret", "token=nope", "--json",
  ]);
  assert.equal(unknown.code, 2);
  assert.equal(requests.length, 0);
  assert.match(
    envelope(unknown.stderr).error?.message ?? "",
    /username, password, domain, apiKey/,
  );
});

test("library scan posts the roots and media types it was asked for and waits for the preview", async () => {
  requests = [];
  const result = await runApi([
    "library", "scan",
    "--media-type", "music",
    "--root", "music=/mnt/music",
    "--json",
  ]);
  assert.equal(result.code, 0, result.stderr);
  const post = requests.find((request) => request.method === "POST");
  assert.ok(post !== undefined);
  assert.equal(post.path, "/api/library/scan");
  assert.deepEqual(post.body, {
    mediaTypes: ["music"],
    roots: [{ path: "/mnt/music", mediaType: "music" }],
  });
  assert.ok(requests.some((request) => request.method === "GET" && request.path === "/api/library/scans/scan-1"));
  const data = asRecord(envelope(result.stdout).data);
  assert.equal(asRecord(data.scan).state, "done");
});

test("library scan --no-wait returns the run id without polling", async () => {
  requests = [];
  const result = await runApi(["library", "scan", "--no-wait", "--quiet"]);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(requests.filter((request) => request.method === "GET").length, 0);
  assert.equal(result.stdout.trim(), "scan-1");
});

test("--all-confirmed collects every page, not the server's first thousand", async () => {
  // The preview route clamps a page to its own maximum, and a real scan holds
  // tens of thousands of items. The stub answers two pages of two, so the third
  // read is the one that proves the loop stops on a short page.
  requests = [];
  const page = (limit: number, offset: number) => {
    const items = Array.from({ length: limit }, (_, index) => ({
      id: offset + index + 1,
      scanId: "scan-1",
      path: `/music/Artist/Album/${String(offset + index + 1).padStart(2, "0")}.flac`,
      mediaType: "music",
      sizeBytes: 1024,
      identity: { dev: 1, ino: offset + index + 1, mtimeMs: 3, sizeBytes: 1024 },
      rung: 1,
      confidence: "confirmed",
      subject: { kind: "release", id: "mbid", name: "Album" },
      action: "adopt",
      reason: "musicbrainz-release-id",
      facts: { tags: {}, audio: null, quality: null, components: null, revision: null, template: {} },
    }));
    return {
      body: { scan: scanView("done"), items, page: { limit: 2, offset, returned: items.length } },
    };
  };
  handler = (request) => {
    if (request.path === "/api/library/scans/scan-1") {
      const offset = Number(request.search.get("offset") ?? "0");
      return page(offset >= 4 ? 1 : 2, offset);
    }
    if (request.path === "/api/library/organise") {
      return {
        body: {
          scanId: "scan-1",
          dryRun: true,
          steps: [],
          refusals: [],
          bulk: null,
          runId: null,
          counts: { moves: 0, holds: 0, skipped: 0, refused: 0 },
          templates: [],
        },
      };
    }
    return { status: 404, body: { error: "unexpected" } };
  };

  const result = await runApi(["library", "organise", "--scan", "scan-1", "--all-confirmed", "--json"]);
  assert.equal(result.code, 0, result.stderr);

  const offsets = requests
    .filter((request) => request.path === "/api/library/scans/scan-1")
    .map((request) => request.search.get("offset"));
  assert.deepEqual(offsets, ["0", "2", "4"], "it walks the pages in order");

  const post = requests.find((request) => request.path === "/api/library/organise");
  assert.deepEqual(asRecord(post?.body).items, [1, 2, 3, 4, 5], "and every id from every page is in the plan");
});

test("library scans --id shows the preview rows", async () => {
  handler = (request) => {
    if (request.path === "/api/library/scans/scan-1") {
      return {
        body: {
          scan: scanView("done"),
          items: [
            {
              id: 4,
              scanId: "scan-1",
              path: "/music/Artist/Album/01 - One.flac",
              mediaType: "music",
              sizeBytes: 1024,
              identity: { dev: 1, ino: 2, mtimeMs: 3, sizeBytes: 1024 },
              rung: 1,
              confidence: "confirmed",
              subject: { kind: "release", id: "mbid", name: "Album" },
              action: "adopt",
              reason: "musicbrainz-release-id",
              facts: {
                tags: {},
                audio: null,
                quality: null,
                components: null,
                revision: null,
                template: {},
              },
            },
          ],
          page: { limit: 100, offset: 0, returned: 1 },
        },
      };
    }
    return defaultHandler(request);
  };
  const result = await runApi(["library", "scans", "--id", "scan-1", "--json"]);
  assert.equal(result.code, 0, result.stderr);
  const data = asRecord(envelope(result.stdout).data);
  assert.equal((data.items as unknown[]).length, 1);
});

test("plugins install refuses an over-budget file from its size, before reading it", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "freebootarr-cli-bundle-"));
  try {
    fs.writeFileSync(
      path.join(directory, "plugin.json"),
      JSON.stringify({ id: "org.example.big", name: "Big", version: "1.0.0" }),
    );
    // Larger than the whole budget: `stat` can refuse this without the file
    // ever entering the process, which is the point of checking first.
    fs.writeFileSync(path.join(directory, "main.js"), "x".repeat(1024 * 1024 + 1));

    const result = await runApi(["plugins", "install", directory, "--json"]);
    assert.equal(result.code, 1, result.stderr);
    assert.match(result.stderr, /plugin bundle exceeds 1048576 bytes and was not sent/);
    assert.equal(requests.length, 0, "nothing was sent to the server");
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("an oversized frame is dropped and reported without ending the stream", async () => {
  const event = streamEvent(9, "settings.changed");
  const frame = `id: 9\nevent: settings.changed\ndata: ${JSON.stringify(event)}\n\n`;
  const encoder = new TextEncoder();
  const encoded = [
    // No newline: the parser cannot know the frame is over, so the buffer
    // must be capped rather than growing with the connection.
    encoder.encode(`data: ${"x".repeat(1024 * 1024 + 1)}`),
    encoder.encode(`\n\n${frame}`),
  ];
  const original = globalThis.fetch;
  // A stream of the test's own chunks, so the drop does not depend on how the
  // loopback transport happens to coalesce two writes.
  globalThis.fetch = (async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          for (const chunk of encoded) controller.enqueue(chunk);
          controller.close();
        },
      }),
      { status: 200, headers: { "content-type": "text/event-stream" } },
    ));
  try {
    const result = await runApi(["events", "stream", "--json"]);
    assert.equal(result.code, 0);
    assert.equal(result.stderr, "");
    const lines = result.stdout
      .trimEnd()
      .split("\n")
      .map((line) => asRecord(envelope(line).data));
    assert.deepEqual(
      // A synthetic drop frame names the stream event `event`; a real event
      // document names its record type `type`.
      lines.map((line) => line.event ?? line.type),
      ["frame-dropped", "settings.changed"],
      `expected a drop notice and the frame after it, got: ${result.stdout}`,
    );
    assert.match(String(lines[0]?.data), /larger than \d+ characters was dropped/);
    assert.equal(lines[1]?.id, 9, "the stream keeps parsing after the drop");
  } finally {
    globalThis.fetch = original;
  }
});

test("a reply body is read under a byte cap instead of into an unbounded string", async () => {
  assert.equal(await readCapped(new Response("01234567"), 8), "01234567", "the cap itself is allowed");
  await assert.rejects(
    () => readCapped(new Response("012345678"), 8),
    /the reply is larger than 8 bytes/,
  );
  assert.equal(await readCapped(new Response(null), 8), "", "an empty body is not a failure");
});

test("recovery list, restore and prune follow the preview/apply contract", async () => {
  const listed = await runApi(["recovery", "list", "--json"]);
  assert.equal(listed.code, 0, listed.stderr);
  assert.equal(requests[0]?.method, "GET");
  assert.equal(requests[0]?.path, "/api/recovery");
  assert.equal(asRecord(envelope(listed.stdout).data).total, 1);

  requests = [];
  const preview = await runApi(["recovery", "restore", "tag-repair:1", "--json"]);
  assert.equal(preview.code, 0, preview.stderr);
  assert.deepEqual(requests[0]?.body, { id: "tag-repair:1", dryRun: true });
  assert.equal(asRecord(envelope(preview.stdout).data).outcome, "planned");

  requests = [];
  const restored = await runApi(["recovery", "restore", "tag-repair:1", "--apply", "--json"]);
  assert.equal(restored.code, 0, restored.stderr);
  assert.deepEqual(requests[0]?.body, { id: "tag-repair:1", dryRun: false });
  assert.equal(asRecord(envelope(restored.stdout).data).outcome, "restored");

  requests = [];
  const prunePreview = await runApi(["recovery", "prune", "--json"]);
  assert.equal(prunePreview.code, 0, prunePreview.stderr);
  assert.deepEqual(requests[0]?.body, { dryRun: true });
  assert.equal(asRecord(envelope(prunePreview.stdout).data).dryRun, true);

  requests = [];
  const pruned = await runApi(["recovery", "prune", "--apply", "--json"]);
  assert.equal(pruned.code, 0, pruned.stderr);
  assert.deepEqual(requests[0]?.body, { dryRun: false });
  assert.equal(asRecord(envelope(pruned.stdout).data).dryRun, false);

  requests = [];
  const dry = await runApi(["recovery", "prune", "--dry-run", "--json"]);
  assert.equal(dry.code, 0, dry.stderr);
  assert.equal(requests.length, 0, "the global dry run sends nothing");
});

test("wanted acquire previews by default and sends confirm with --apply", async () => {
  const preview = await runApi(["wanted", "acquire", "wanted-9", "--json"]);
  assert.equal(preview.code, 0);
  assert.equal(requests[0]?.method, "POST");
  assert.equal(requests[0]?.path, "/api/wanted/wanted-9/acquire");
  assert.deepEqual(requests[0]?.body, { dryRun: true });
  assert.equal(asRecord(envelope(preview.stdout).data).report !== undefined, true);

  requests = [];
  const applied = await runApi(["wanted", "acquire", "wanted-9", "--apply", "--json"]);
  assert.equal(applied.code, 0);
  assert.deepEqual(requests[0]?.body, { dryRun: false, confirm: true });
});

test("wanted grab previews by default, sends the chosen candidate, and --apply confirms", async () => {
  const preview = await runApi([
    "wanted",
    "grab",
    "wanted-9",
    "--indexer",
    "torznab-a",
    "--guid",
    "guid-1",
    "--title",
    "Album",
    "--override",
    "--json",
  ]);
  assert.equal(preview.code, 0, preview.stderr);
  assert.equal(requests[0]?.method, "POST");
  assert.equal(requests[0]?.path, "/api/wanted/wanted-9/grab");
  assert.deepEqual(requests[0]?.body, {
    candidate: { indexerId: "torznab-a", guid: "guid-1", title: "Album" },
    override: true,
    dryRun: true,
  });

  requests = [];
  const applied = await runApi([
    "wanted",
    "grab",
    "wanted-9",
    "--indexer",
    "torznab-a",
    "--guid",
    "guid-1",
    "--title",
    "Album",
    "--override",
    "--apply",
    "--json",
  ]);
  assert.equal(applied.code, 0, applied.stderr);
  assert.deepEqual(requests[0]?.body, {
    candidate: { indexerId: "torznab-a", guid: "guid-1", title: "Album" },
    override: true,
    dryRun: false,
    confirm: true,
  });
});

test("library enrich maps album keys, queue backfill and confirmation", async () => {
  const preview = await runApi([
    "library",
    "enrich",
    "--key",
    "music:release:deezer:123",
    "--release-mbid",
    "11111111-1111-1111-1111-111111111111",
    "--json",
  ]);
  assert.equal(preview.code, 0, preview.stderr);
  assert.equal(requests[0]?.path, "/api/library/music/enrich");
  assert.deepEqual(requests[0]?.body, {
    mode: "album",
    catalogKey: "music:release:deezer:123",
    dryRun: true,
    releaseMbid: "11111111-1111-1111-1111-111111111111",
  });

  requests = [];
  const queued = await runApi(["library", "enrich", "--all", "--limit", "5", "--apply", "--json"]);
  assert.equal(queued.code, 0, queued.stderr);
  assert.deepEqual(requests[0]?.body, {
    mode: "backfill",
    dryRun: false,
    confirm: true,
    limit: 5,
  });

  requests = [];
  const requeued = await runApi([
    "library",
    "enrich",
    "--all",
    "--requeue",
    "--apply",
    "--json",
  ]);
  assert.equal(requeued.code, 0, requeued.stderr);
  assert.deepEqual(requests[0]?.body, {
    mode: "backfill",
    dryRun: false,
    confirm: true,
    requeue: true,
  });

  requests = [];
  const revertPreview = await runApi([
    "library",
    "enrich",
    "--key",
    "music:release:deezer:123",
    "--revert",
    "--json",
  ]);
  assert.equal(revertPreview.code, 0, revertPreview.stderr);
  assert.equal(requests[0]?.path, "/api/library/music/enrich/revert");
  assert.deepEqual(requests[0]?.body, {
    catalogKey: "music:release:deezer:123",
    dryRun: true,
  });

  requests = [];
  const revertApplied = await runApi([
    "library",
    "enrich",
    "--key",
    "music:release:deezer:123",
    "--revert",
    "--apply",
    "--json",
  ]);
  assert.equal(revertApplied.code, 0, revertApplied.stderr);
  assert.deepEqual(requests[0]?.body, {
    catalogKey: "music:release:deezer:123",
    dryRun: false,
  });
});

test("downloads folders plans a client's media folders", async () => {
  const result = await runApi(["downloads", "folders", "qbt-1", "--json"]);

  assert.equal(result.code, 0);
  assert.equal(requests[0]?.method, "GET");
  assert.equal(requests[0]?.path, "/api/providers/qbt-1/folders");
  assert.deepEqual(asRecord(envelope(result.stdout).data).mode, "categories");

  requests = [];
  const quiet = await runApi(["downloads", "folders", "qbt-1", "--quiet"]);
  assert.equal(quiet.code, 0);
  assert.equal(quiet.stdout, "music\nmovies\ntv\n");
});

test("downloads apply-folders previews by default and applies only with --apply", async () => {
  const preview = await runApi(["downloads", "apply-folders", "qbt-1", "--json"]);

  assert.equal(preview.code, 0);
  assert.equal(requests[0]?.path, "/api/providers/qbt-1/folders");
  assert.deepEqual(requests[0]?.body, { dryRun: true, repair: false });
  assert.equal(asRecord(envelope(preview.stdout).data).dryRun, true);

  requests = [];
  const applied = await runApi([
    "downloads",
    "apply-folders",
    "qbt-1",
    "--apply",
    "--repair",
    "--json",
  ]);
  assert.equal(applied.code, 0);
  assert.deepEqual(requests[0]?.body, { dryRun: false, repair: true });
  assert.equal(asRecord(envelope(applied.stdout).data).dryRun, false);
});
