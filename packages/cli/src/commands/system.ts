/**
 * System commands: the answers an agent asks before it does anything else.
 *
 * `version` is deliberately two reads. `/health` is the liveness contract;
 * `/api` is the capability index. A server that answers health but not the
 * index is still reported as alive, with the missing index visible as null.
 */

import type { CommandDefinition } from "../command.js";
import type {
  ApiIndex,
  DashboardSummary,
  DiagnosticsResponse,
  FeaturesResponse,
  HealthPayload,
  OverviewResponse,
} from "../api-types.js";
import { ApiError } from "../errors.js";
import { keyValues } from "./helpers.js";

export const healthCommand: CommandDefinition = {
  name: "health",
  summary: "Check that the API is alive and report its schema version.",
  mutates: false,
  endpoint: "GET /health",
  args: [],
  example: "freebootarr health --json",
  async run({ client }) {
    const health = await client.get<HealthPayload>("/health");
    return {
      data: health,
      table: keyValues([
        ["ok", health.ok],
        ["schema", health.schema],
      ]),
      quiet: [],
    };
  },
};

export const versionCommand: CommandDefinition = {
  name: "version",
  summary: "Report the server's schema version and any build information it exposes.",
  mutates: false,
  endpoint: "GET /health + GET /api",
  args: [],
  example: "freebootarr version --json",
  async run({ client }) {
    const health = await client.get<HealthPayload>("/health");

    let api: ApiIndex | null = null;
    try {
      api = await client.get<ApiIndex>("/api");
    } catch (error) {
      // A liveness answer without an index is still a valid version report.
      if (!(error instanceof ApiError)) throw error;
    }

    const rows: (readonly [string, unknown])[] = [
      ["schema", health.schema],
      ["ok", health.ok],
    ];
    for (const key of ["version", "build", "commit"] as const) {
      if (health[key] !== undefined) rows.push([key, health[key]]);
    }
    if (api !== null) {
      if (api.name !== undefined) rows.push(["api.name", api.name]);
      if (api.schema !== undefined) rows.push(["api.schema", api.schema]);
    }

    return {
      data: { ...health, api },
      table: keyValues(rows),
      quiet: [],
    };
  },
};

export const featuresCommand: CommandDefinition = {
  name: "features",
  summary: "List what the server declares ready, partial or planned, and what blocks it.",
  mutates: false,
  endpoint: "GET /api/features",
  args: [],
  example: "freebootarr features --json",
  async run({ client }) {
    const payload = await client.get<FeaturesResponse>("/api/features");
    return {
      data: payload,
      table: {
        columns: ["id", "area", "status", "label", "blockedBy"],
        rows: payload.features.map((feature) => [
          feature.id,
          feature.area,
          feature.status,
          feature.label,
          feature.blockedBy ?? "",
        ]),
      },
      quiet: payload.features.map((feature) => feature.id),
    };
  },
};

export const overviewCommand: CommandDefinition = {
  name: "overview",
  summary: "Show decision and event totals, the policy registry and today's counts.",
  mutates: false,
  endpoint: "GET /api/overview",
  args: [
    { name: "--since", required: false, type: "string", description: "only decisions at or after this time" },
    { name: "--top", required: false, type: "number", description: "how many gate and reason rows to include" },
  ],
  example: "freebootarr overview --json",
  async run({ client }, args) {
    const since = args.string("--since");
    const top = args.number("--top");
    const payload = await client.get<OverviewResponse>("/api/overview", { since, top });
    const rows: (readonly [string, unknown])[] = [
      ["schema", payload.schema],
      ["generatedAt", payload.generatedAt],
      ["decisions.total", payload.decisions.total],
      ["decisions.latestAt", payload.decisions.latestAt],
    ];
    for (const [outcome, count] of Object.entries(payload.decisions.byOutcome)) {
      rows.push([`decisions.byOutcome.${outcome}`, count]);
    }
    for (const [mediaType, count] of Object.entries(payload.decisions.byMediaType)) {
      rows.push([`decisions.byMediaType.${mediaType}`, count]);
    }
    rows.push(["events.total", payload.events.total]);
    rows.push(["events.latestId", payload.events.latestId]);
    rows.push(["features.ready", payload.features.ready]);
    rows.push(["features.partial", payload.features.partial]);
    rows.push(["features.planned", payload.features.planned]);
    for (const policy of payload.policies) {
      rows.push([`policies.${policy.mediaType}.activeRater`, policy.activeRater]);
    }

    return { data: payload, table: keyValues(rows), quiet: [] };
  },
};

export const dashboardCommand: CommandDefinition = {
  name: "dashboard",
  summary: "Show the overview: window totals, health and the 30-day series.",
  mutates: false,
  endpoint: "GET /api/dashboard",
  args: [
    {
      name: "--window",
      required: false,
      type: "string",
      description: "summary range: today, 7d or 30d",
    },
  ],
  example: "freebootarr dashboard --window 7d",
  async run({ client }, args) {
    const window = args.string("--window");
    const payload = await client.get<DashboardSummary>("/api/dashboard", { window });
    const rows: (readonly [string, unknown])[] = [
      ["generatedAt", payload.generatedAt],
      ["window.key", payload.window.key],
      ["window.since", payload.window.since],
      ["window.until", payload.window.until],
      ["releases.evaluated", payload.releases.evaluated],
      ["releases.approved", payload.releases.approved],
      ["releases.filtered", payload.releases.filtered],
      ["grabs.total", payload.grabs.total],
      ["imports.committed", payload.imports.committed],
      ["imports.failed", payload.imports.failed],
      ["imports.bytes", payload.imports.bytes],
      ["library.items", payload.library.items],
      ["library.bytes", payload.library.bytes],
      ["logs.errors", payload.logs.errors],
      ["logs.warnings", payload.logs.warnings],
      ["jobs.failed", payload.jobs.failed],
    ];
    for (const type of ["music", "movie", "tv"] as const) {
      rows.push([`media.${type}.discovered`, payload.media[type].discovered]);
      rows.push([`media.${type}.wantedTotal`, payload.media[type].wantedTotal]);
      rows.push([`media.${type}.libraryItems`, payload.media[type].libraryItems]);
    }
    for (const root of payload.storage) {
      rows.push([`storage.${root.path}.bytes`, root.bytes]);
    }
    return { data: payload, table: keyValues(rows), quiet: [] };
  },
};

export const diagnosticsCommand: CommandDefinition = {
  name: "diagnostics",
  summary: "Show schema status, migration list, database location and record totals.",
  mutates: false,
  endpoint: "GET /api/diagnostics",
  args: [],
  example: "freebootarr diagnostics --json",
  async run({ client }) {
    const payload = await client.get<DiagnosticsResponse>("/api/diagnostics");
    return {
      data: payload,
      table: keyValues([
        ["system.schema", payload.system.schema],
        ["system.latestSchema", payload.system.latestSchema],
        ["system.pending", payload.system.pending],
        ["system.dbPath", payload.system.dbPath],
        ["system.stateDir", payload.system.stateDir],
        ["system.migrations", payload.system.migrations.length],
        ["decisions.total", payload.decisions.total],
        ["events.total", payload.events.total],
        ...(payload.runtime === undefined
          ? []
          : [
              ["runtime.container", payload.runtime.container] as [string, unknown],
              ["runtime.dockerDesktop", payload.runtime.dockerDesktop] as [string, unknown],
              ["runtime.evidence", payload.runtime.evidence.join(", ") || "none"] as [string, unknown],
            ]),
      ]),
      quiet: [],
    };
  },
};
