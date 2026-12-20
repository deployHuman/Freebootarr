/**
 * The wanted list and the discovery run.
 *
 * `run` writes: a source's candidates become wanted items and `--promote` moves
 * items already in the list, so it is mutating and takes `--dry-run`. `add` is
 * the manual route the dashboard uses for a subject no source found; the server
 * answers 201 when it created the row and 200 when it already existed, and the
 * command reports `created` rather than deciding for itself.
 */

import type { CommandDefinition } from "../command.js";
import type {
  DiscoveryRunReportView,
  WantedBulkResponse,
  WantedCandidateGrabResponse,
  WantedDomainsResponse,
  WantedItemResponse,
  WantedItemView,
  WantedListResponse,
  WantedRemoval,
  WantedRunResponse,
} from "../api-types.js";
import { UsageError } from "../errors.js";
import {
  csvList,
  decimalText,
  keyValues,
  requireOption,
  requirePositional,
} from "./helpers.js";

const WANTED_QUALITY_BEST = "best";
const WANTED_QUALITY_DEFAULT = "default";

function itemRows(item: WantedItemView): (readonly [string, unknown])[] {
  return [
    ["id", item.id],
    ["domainId", item.domainId],
    ["mediaType", item.mediaType],
    ["subjectKind", item.subjectKind],
    ["subjectId", item.subjectId],
    ["subjectName", item.subjectName],
    ["state", item.state],
    ["quality", item.quality ?? WANTED_QUALITY_DEFAULT],
    ["status", item.status?.summary ?? ""],
    ["reason", item.reason],
    ["runId", item.runId],
    ["createdAt", item.createdAt],
    ["updatedAt", item.updatedAt],
  ];
}

function reportRows(report: DiscoveryRunReportView): (readonly [string, unknown])[] {
  return [
    ["runId", report.runId],
    ["domainId", report.domainId],
    ["mediaType", report.mediaType],
    ["considered", report.considered],
    ["published", report.published],
    ["belowFloor", report.belowFloor],
    ["rejected", report.rejected],
    ["deferred", report.deferred],
    ["promoted", report.promoted],
    ["held", report.held ?? 0],
    ["floor", report.floor],
    ["durationMs", report.durationMs],
    ["sources", report.sources.length],
    ["errors", report.errors.length],
    ["note", report.note],
  ];
}

export const wantedDomainsCommand: CommandDefinition = {
  name: "wanted domains",
  summary: "List the discovery domains, their sources and how many items each holds.",
  mutates: false,
  endpoint: "GET /api/wanted/domains",
  args: [],
  example: "freebootarr wanted domains --json",
  async run({ client }) {
    const payload = await client.get<WantedDomainsResponse>("/api/wanted/domains");
    return {
      data: payload,
      table: {
        columns: ["id", "mediaType", "subjectKind", "sources", "items", "label"],
        rows: payload.domains.map((domain) => [
          domain.id,
          domain.mediaType,
          domain.subjectKind,
          domain.sourceCount,
          domain.counts.total,
          domain.label,
        ]),
      },
      quiet: payload.domains.map((domain) => domain.id),
    };
  },
};

export const wantedListCommand: CommandDefinition = {
  name: "wanted list",
  summary: "List wanted items, filtered by domain, state, media type or catalog key.",
  mutates: false,
  endpoint: "GET /api/wanted",
  args: [
    { name: "--domain", required: false, type: "string", target: "domainId" },
    {
      name: "--state",
      required: false,
      type: "string",
      description: "wanted, found, grabbed, imported or ignored",
    },
    {
      name: "--scope",
      required: false,
      type: "string",
      description: "all, active (wanted, found, grabbed) or history (imported, ignored)",
    },
    { name: "--media-type", required: false, type: "string", target: "mediaType" },
    { name: "--catalog-key", required: false, type: "string", target: "catalogKey" },
    { name: "--limit", required: false, type: "number" },
    { name: "--offset", required: false, type: "number" },
  ],
  example: "freebootarr wanted list --domain music.release --limit 50 --json",
  async run({ client }, args) {
    const payload = await client.get<WantedListResponse>("/api/wanted", {
      domainId: args.string("--domain"),
      state: args.string("--state"),
      scope: args.string("--scope"),
      mediaType: args.string("--media-type"),
      catalogKey: args.string("--catalog-key"),
      limit: args.number("--limit"),
      offset: args.number("--offset"),
    });
    return {
      data: payload,
      table: {
        columns: ["id", "domain", "media", "subject", "state", "reason", "updatedAt"],
        rows: payload.items.map((item) => [
          item.id,
          item.domainId,
          item.mediaType,
          item.subjectName || item.subjectId,
          item.state,
          item.reason ?? "",
          item.updatedAt,
        ]),
      },
      quiet: payload.items.map((item) => item.id),
    };
  },
};

export const wantedAddCommand: CommandDefinition = {
  name: "wanted add",
  summary: "Add a subject to the wanted list by hand.",
  mutates: true,
  endpoint: "POST /api/wanted",
  args: [
    { name: "--domain", required: true, type: "string", target: "domainId" },
    {
      name: "--subject-id",
      required: false,
      type: "string",
      target: "subjectId",
      description: "the provider id a source produced; needs --subject-name",
    },
    {
      name: "--subject-url",
      required: false,
      type: "string",
      target: "subjectUrl",
      description: "a MusicBrainz entity URL; the server resolves the id and name",
    },
    {
      name: "--subject-name",
      required: false,
      type: "string",
      target: "subjectName",
      description: "required with --subject-id; overrides the resolved name for a URL",
    },
    { name: "--reason", required: false, type: "string", description: "why it is wanted" },
    {
      name: "--quality",
      required: false,
      type: "string",
      description: 'best accepts any quality and picks the highest, even above the media ceiling',
    },
  ],
  example:
    'freebootarr wanted add --domain music.release --subject-url https://musicbrainz.org/release/<id> --json',
  async run({ client }, args) {
    const reason = args.string("--reason");
    const quality = args.string("--quality");
    const subjectId = args.string("--subject-id");
    const subjectUrl = args.string("--subject-url");
    const subjectName = args.string("--subject-name");
    if (quality !== undefined && quality !== WANTED_QUALITY_BEST) {
      throw new UsageError(`--quality must be "${WANTED_QUALITY_BEST}"`);
    }
    if ((subjectId === undefined) === (subjectUrl === undefined)) {
      throw new UsageError("wanted add needs exactly one of --subject-id or --subject-url");
    }
    if (subjectId !== undefined && subjectName === undefined) {
      throw new UsageError("--subject-id needs --subject-name; a URL resolves its own name");
    }
    const payload = await client.request<WantedItemResponse>("POST", "/api/wanted", {
      body: {
        domainId: requireOption(args, "--domain"),
        ...(subjectUrl === undefined ? {} : { subjectUrl }),
        ...(subjectId === undefined ? {} : { subjectId }),
        ...(subjectName === undefined ? {} : { subjectName }),
        ...(reason === undefined ? {} : { reason }),
        ...(quality === undefined ? {} : { quality }),
      },
    });
    return {
      data: payload,
      table: keyValues([["created", payload.created ?? null], ...itemRows(payload.item)]),
      quiet: [payload.item.id],
    };
  },
};

export const wantedRunCommand: CommandDefinition = {
  name: "wanted run",
  summary: "Run discovery for one domain and report what each source produced.",
  mutates: true,
  endpoint: "POST /api/wanted/run",
  args: [
    { name: "--domain", required: true, type: "string", target: "domainId" },
    {
      name: "--source",
      required: false,
      type: "string",
      description: "comma-separated source ids; default is every configured source",
    },
    {
      name: "--limit",
      required: false,
      type: "number",
      description: "per-source candidate bound",
    },
    {
      name: "--floor",
      required: false,
      type: "string",
      description: "score floor, 0..1; lower-scored candidates are counted, not stored",
    },
    {
      name: "--promote",
      required: false,
      type: "boolean",
      description: "move existing items whose score now clears the floor",
    },
  ],
  example: "freebootarr wanted run --domain music.release --limit 10 --json",
  async run({ client }, args) {
    const sources = csvList(args.string("--source"));
    const limit = args.number("--limit");
    const floor = decimalText(args.string("--floor"), "--floor");

    const body: Record<string, unknown> = { domainId: requireOption(args, "--domain") };
    if (sources !== undefined) body.sources = sources;
    if (limit !== undefined) body.limit = limit;
    if (floor !== undefined) body.floor = floor;
    if (args.boolean("--promote")) body.promote = true;

    const payload = await client.request<WantedRunResponse>("POST", "/api/wanted/run", {
      body,
    });
    return {
      data: payload,
      table: keyValues(reportRows(payload.report)),
      quiet: [payload.report.runId],
    };
  },
};

export const wantedSetStateCommand: CommandDefinition = {
  name: "wanted set-state",
  summary: "Move one wanted item to another state, with an optional reason.",
  mutates: true,
  endpoint: "POST /api/wanted/:id/state",
  args: [
    { name: "id", required: true, type: "string", positional: true },
    {
      name: "--state",
      required: true,
      type: "string",
      description: "wanted, found, grabbed, imported or ignored",
    },
    { name: "--reason", required: false, type: "string" },
  ],
  example: "freebootarr wanted set-state wanted-1 --state ignored --reason duplicate --json",
  async run({ client }, args) {
    const id = requirePositional(args, 0, "id");
    const reason = args.string("--reason");
    const payload = await client.request<WantedItemResponse>(
      "POST",
      `/api/wanted/${encodeURIComponent(id)}/state`,
      {
        body: {
          state: requireOption(args, "--state"),
          ...(reason === undefined ? {} : { reason }),
        },
      },
    );
    return {
      data: payload,
      table: keyValues(itemRows(payload.item)),
      quiet: [payload.item.id],
    };
  },
};

export const wantedSetQualityCommand: CommandDefinition = {
  name: "wanted set-quality",
  summary:
    "Let one wanted item fetch the best quality available, ignoring the media type's quality floor and ceiling, or return it to the media default.",
  mutates: true,
  endpoint: "POST /api/wanted/:id/quality",
  args: [
    { name: "id", required: true, type: "string", positional: true },
    {
      name: "--quality",
      required: true,
      type: "string",
      description: "best, or default to follow the media type's quality gate",
    },
  ],
  example: "freebootarr wanted set-quality wanted-1 --quality best --json",
  async run({ client }, args) {
    const id = requirePositional(args, 0, "id");
    const quality = requireOption(args, "--quality");
    if (quality !== WANTED_QUALITY_BEST && quality !== WANTED_QUALITY_DEFAULT) {
      throw new UsageError(
        `--quality must be "${WANTED_QUALITY_BEST}" or "${WANTED_QUALITY_DEFAULT}"`,
      );
    }
    const payload = await client.request<WantedItemResponse>(
      "POST",
      `/api/wanted/${encodeURIComponent(id)}/quality`,
      { body: { quality } },
    );
    return {
      data: payload,
      table: keyValues(itemRows(payload.item)),
      quiet: [payload.item.id],
    };
  },
};

export const wantedRemoveCommand: CommandDefinition = {
  name: "wanted remove",
  summary: "Remove one wanted item.",
  mutates: true,
  endpoint: "DELETE /api/wanted/:id",
  args: [{ name: "id", required: true, type: "string", positional: true }],
  example: "freebootarr wanted remove wanted-1 --json",
  async run({ client }, args) {
    const id = requirePositional(args, 0, "id");
    const payload = await client.request<WantedRemoval>(
      "DELETE",
      `/api/wanted/${encodeURIComponent(id)}`,
    );
    return {
      data: payload,
      table: keyValues([
        ["id", payload.id],
        ["removed", payload.removed],
      ]),
      quiet: [payload.id],
    };
  },
};

export const wantedBulkCommand: CommandDefinition = {
  name: "wanted bulk",
  summary:
    "Preview or apply a bulk state change (for example pause as ignored) or delete on wanted items. Previews by default; pass --apply to write and --all to select every matching item.",
  mutates: true,
  endpoint: "POST /api/wanted/bulk",
  args: [
    {
      name: "--action",
      required: true,
      type: "string",
      description: "state or delete",
    },
    {
      name: "--state",
      required: false,
      type: "string",
      description: "target state when --action state: wanted, found, grabbed, imported or ignored",
    },
    { name: "--reason", required: false, type: "string" },
    {
      name: "--id",
      required: false,
      type: "string",
      repeatable: true,
      description: "one item id; repeat --id for several items",
    },
    { name: "--domain", required: false, type: "string", description: "filter: domain id" },
    {
      name: "--media-type",
      required: false,
      type: "string",
      description: "filter: music, movie or tv",
    },
    {
      name: "--filter-state",
      required: false,
      type: "string",
      description: "filter: current wanted state",
    },
    {
      name: "--filter-scope",
      required: false,
      type: "string",
      description: "filter: all, active (wanted, found, grabbed) or history (imported, ignored)",
    },
    {
      name: "--all",
      required: false,
      type: "boolean",
      description: "select every wanted item with no further filter",
    },
    {
      name: "--apply",
      required: false,
      type: "boolean",
      description: "write the change; without it the server previews",
    },
  ],
  example:
    "freebootarr wanted bulk --action state --state ignored --domain music.release --apply --json",
  async run({ client }, args) {
    const action = requireOption(args, "--action");
    if (action !== "state" && action !== "delete") {
      throw new UsageError('--action must be "state" or "delete"');
    }
    const state = args.string("--state");
    if (action === "state" && state === undefined) {
      throw new UsageError("--action state needs --state");
    }
    if (action === "delete" && state !== undefined) {
      throw new UsageError("--state cannot be used with --action delete");
    }
    const ids = args.strings("--id");
    const all = args.boolean("--all");
    const filter: Record<string, string> = {};
    const domain = args.string("--domain");
    const mediaType = args.string("--media-type");
    const filterState = args.string("--filter-state");
    const filterScope = args.string("--filter-scope");
    if (domain !== undefined) filter.domainId = domain;
    if (mediaType !== undefined) filter.mediaType = mediaType;
    if (filterState !== undefined) filter.state = filterState;
    if (filterScope !== undefined) filter.scope = filterScope;
    const hasFilter = Object.keys(filter).length > 0;
    if (ids.length > 0 && (hasFilter || all)) {
      throw new UsageError("wanted bulk accepts --id or filter flags/--all, not both");
    }
    if (all && hasFilter) {
      throw new UsageError("--all cannot be combined with --domain, --media-type, --filter-state or --filter-scope");
    }
    if (ids.length === 0 && !hasFilter && !all) {
      throw new UsageError(
        "wanted bulk needs at least one --id, filter flags, or --all",
      );
    }
    const reason = args.string("--reason");
    const body: Record<string, unknown> = {
      action,
      ...(state === undefined ? {} : { state }),
      ...(reason === undefined ? {} : { reason }),
      ...(ids.length > 0 ? { ids } : { filter }),
      dryRun: args.boolean("--apply") !== true,
    };
    const payload = await client.request<WantedBulkResponse>("POST", "/api/wanted/bulk", {
      body,
    });
    const report = payload.report;
    return {
      data: payload,
      table: keyValues([
        ["dryRun", report.dryRun],
        ["action", report.action],
        ["state", report.state],
        ["matched", report.matched],
        ["changed", report.changed],
        ["unchanged", report.unchanged],
        ["refused", report.refused],
      ]),
      quiet: report.changedIds,
    };
  },
};

export interface WantedAcquireItemReport {
  readonly wantedId: string;
  readonly subjectName: string;
  readonly outcome: string;
  readonly reason: string | null;
  readonly considered: number;
  readonly approved: number;
  readonly rejected: number;
  readonly deferred: number;
  readonly decisionId: number | null;
  readonly grabId: string | null;
  readonly release: string | null;
}

export interface WantedAcquireResponse {
  readonly report: {
    readonly wired: boolean;
    readonly reason?: string;
    readonly runId: string;
    readonly dryRun: boolean;
    readonly totals: {
      readonly processed: number;
      readonly grabbed: number;
      readonly previewed: number;
      readonly noMatch: number;
      readonly refused: number;
      readonly errors: number;
      readonly skipped: number;
    };
    readonly items: readonly WantedAcquireItemReport[];
  };
}

export const wantedAcquireCommand: CommandDefinition = {
  name: "wanted acquire",
  summary:
    "Search indexers for one wanted item, record a decision per candidate and grab the best approved release. Dry-run by default; --apply sends the grab.",
  mutates: true,
  endpoint: "POST /api/wanted/:id/acquire",
  args: [
    { name: "id", required: true, type: "string", positional: true, description: "wanted item id" },
    {
      name: "--apply",
      required: false,
      type: "boolean",
      description: "send the selected release to the download client",
    },
    { name: "--dry-run", required: false, type: "boolean", description: "preview only; the default" },
  ],
  example: "freebootarr wanted acquire wanted-abc123 --json",
  async run({ client }, args) {
    const id = requirePositional(args, 0, "id");
    const apply = args.boolean("--apply") === true;
    const payload = await client.request<WantedAcquireResponse>(
      "POST",
      `/api/wanted/${encodeURIComponent(id)}/acquire`,
      { body: { dryRun: !apply, ...(apply ? { confirm: true } : {}) } },
    );
    const { report } = payload;
    return {
      data: payload,
      text:
        `${report.dryRun ? "dry run: " : "applied: "}${report.totals.grabbed} grabbed · ` +
        `${report.totals.previewed} previewed · ${report.totals.noMatch} no match · ` +
        `${report.totals.refused} refused · ${report.totals.errors} errors` +
        (report.reason === undefined ? "" : ` · ${report.reason}`),
      table: {
        columns: ["wanted", "subject", "outcome", "release", "decision", "grab", "reason"],
        rows: report.items.map((item) => [
          item.wantedId,
          item.subjectName,
          item.outcome,
          item.release ?? "",
          item.decisionId ?? "",
          item.grabId ?? "",
          item.reason ?? "",
        ]),
      },
      quiet: report.items
        .filter((item) => item.grabId !== null)
        .map((item) => item.grabId as string),
    };
  },
};

export const wantedGrabCommand: CommandDefinition = {
  name: "wanted grab",
  summary:
    "Grab one chosen search result for a wanted item. Records an approved manual decision so a finished download imports automatically. Dry-run by default; --apply sends the grab.",
  mutates: true,
  endpoint: "POST /api/wanted/:id/grab",
  args: [
    { name: "id", required: true, type: "string", positional: true, description: "wanted item id" },
    { name: "--indexer", required: true, type: "string", description: "site row id of the candidate" },
    { name: "--guid", required: true, type: "string", description: "release guid on that site" },
    { name: "--title", required: true, type: "string", description: "release title" },
    {
      name: "--override",
      required: false,
      type: "boolean",
      description: "grab even when the evaluation rejects the release; records a manual override",
    },
    {
      name: "--apply",
      required: false,
      type: "boolean",
      description: "send the grab to the download client",
    },
    { name: "--dry-run", required: false, type: "boolean", description: "preview only; the default" },
  ],
  example:
    'freebootarr wanted grab wanted-abc123 --indexer torrentleech --guid 123 --title "Movie.2026.1080p" --override --apply --json',
  async run({ client }, args) {
    const id = requirePositional(args, 0, "id");
    const apply = args.boolean("--apply") === true;
    const payload = await client.request<WantedCandidateGrabResponse>(
      "POST",
      `/api/wanted/${encodeURIComponent(id)}/grab`,
      {
        body: {
          candidate: {
            indexerId: requireOption(args, "--indexer"),
            guid: requireOption(args, "--guid"),
            title: requireOption(args, "--title"),
          },
          override: args.boolean("--override") === true,
          dryRun: !apply,
          ...(apply ? { confirm: true } : {}),
        },
      },
    );
    return {
      data: payload,
      text: payload.dryRun
        ? `dry run: ${payload.preview.title} · ${payload.preview.qualityLabel} · ` +
          (payload.preview.approved
            ? "matches settings"
            : payload.preview.overrideRequired
              ? `rejected (${payload.preview.reason ?? payload.preview.gate ?? "not approved"})` +
                (payload.overrideUsed ? "; --override would grab it" : "; pass --override to grab anyway")
              : "not approved")
        : `applied: grab ${payload.grab?.id ?? ""} · state ${payload.grab?.state ?? ""}` +
          (payload.overrideUsed ? " · manual override" : ""),
      table: keyValues([
        ["dryRun", payload.dryRun],
        ["title", payload.preview.title],
        ["quality", payload.preview.qualityLabel],
        ["approved", payload.preview.approved],
        ["overrideRequired", payload.preview.overrideRequired],
        ["overrideUsed", payload.overrideUsed],
        ["gate", payload.preview.gate ?? ""],
        ["reason", payload.preview.reason ?? ""],
        ["decisionId", payload.decisionId ?? ""],
        ["grabId", payload.grab?.id ?? ""],
        ["state", payload.grab?.state ?? ""],
      ]),
      quiet: payload.grab === null ? [] : [payload.grab.id],
    };
  },
};
