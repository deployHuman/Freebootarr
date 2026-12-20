/**
 * Subtitle lookup, fetch, runs and undo.
 *
 * The CLI is a thin client over the same `/api/subtitles` routes the dashboard
 * uses. `subtitles fetch` and `subtitles undo` preview unless `--apply` is
 * passed; applying sends the explicit confirmation the route requires.
 */

import type { CommandDefinition } from "../command.js";

interface SubtitleProviderView {
  readonly id: string;
  readonly label: string;
  readonly available: boolean;
  readonly reason: string | null;
}

interface SubtitleProvidersResponse {
  readonly providers: readonly SubtitleProviderView[];
  readonly configured: readonly string[];
}

interface SubtitleCandidateView {
  readonly provider: string;
  readonly providerFileId: string;
  readonly language: string;
  readonly score: number;
  readonly hashMatch: boolean;
  readonly forced: boolean;
  readonly hearingImpaired: boolean;
  readonly releaseName: string | null;
  readonly reasons: readonly string[];
}

interface SubtitleLookupResponse {
  readonly candidates: readonly SubtitleCandidateView[];
  readonly providers: readonly string[];
  readonly unavailable: readonly { readonly providerId: string; readonly reason: string }[];
  readonly language: string;
  readonly mediaPath: string;
  readonly catalogKey: string;
}

interface SubtitleFetchItemView {
  readonly catalogKey: string;
  readonly mediaPath: string;
  readonly language: string;
  readonly targetPath: string;
  readonly outcome: string;
  readonly code: string | null;
  readonly reason: string | null;
  readonly provider: string | null;
  readonly score: number | null;
  readonly reasons: readonly string[];
  readonly remaining: number | null;
}

interface SubtitleFetchResponse {
  readonly runId: string | null;
  readonly dryRun: boolean;
  readonly enabled: boolean;
  readonly writeEnabled: boolean;
  readonly scanned: number;
  readonly planned: number;
  readonly written: number;
  readonly skipped: number;
  readonly refused: number;
  readonly failed: number;
  readonly items: readonly SubtitleFetchItemView[];
  readonly providers: readonly string[];
  readonly languages: readonly string[];
  readonly reason: string | null;
}

interface SubtitleRunView {
  readonly run: {
    readonly id: string;
    readonly actor: string;
    readonly dry_run: number;
    readonly started_at: string;
    readonly finished_at: string | null;
    readonly summary_json: string;
  };
  readonly writes: readonly {
    readonly id: number;
    readonly media_path: string;
    readonly language: string;
    readonly target_path: string;
    readonly outcome: string;
    readonly code: string | null;
    readonly reason: string | null;
  }[];
}

export const subtitlesProvidersCommand: CommandDefinition = {
  name: "subtitles providers",
  summary: "List subtitle providers and whether each is configured.",
  mutates: false,
  endpoint: "GET /api/subtitles/providers",
  args: [],
  example: "freebootarr subtitles providers --json",
  async run({ client }) {
    const payload = await client.get<SubtitleProvidersResponse>("/api/subtitles/providers");
    return {
      data: payload,
      table: {
        columns: ["id", "label", "available", "reason"],
        rows: payload.providers.map((provider) => [
          provider.id,
          provider.label,
          provider.available,
          provider.reason ?? "",
        ]),
      },
      quiet: payload.providers.map((provider) => provider.id),
    };
  },
};

export const subtitlesLookupCommand: CommandDefinition = {
  name: "subtitles lookup",
  summary: "Search configured subtitle providers for one library file or title.",
  mutates: false,
  endpoint: "GET /api/subtitles/lookup",
  args: [
    { name: "--catalog-key", required: false, type: "string", description: "catalog title key" },
    { name: "--media-path", required: false, type: "string", description: "exact library file path" },
    { name: "--language", required: false, type: "string", description: "language tag such as en or sv-SE" },
  ],
  example: "freebootarr subtitles lookup --catalog-key 'movie:movie:tmdb:603' --language en --json",
  async run({ client }, args) {
    const catalogKey = args.string("--catalog-key");
    const mediaPath = args.string("--media-path");
    if (catalogKey === undefined && mediaPath === undefined) {
      throw new Error("subtitles lookup needs --catalog-key or --media-path");
    }
    const payload = await client.get<SubtitleLookupResponse>("/api/subtitles/lookup", {
      ...(catalogKey === undefined ? {} : { catalogKey }),
      ...(mediaPath === undefined ? {} : { mediaPath }),
      ...(args.string("--language") === undefined ? {} : { language: args.string("--language") }),
    });
    return {
      data: payload,
      table: {
        columns: ["provider", "fileId", "language", "score", "hash", "hi", "forced", "release"],
        rows: payload.candidates.map((candidate) => [
          candidate.provider,
          candidate.providerFileId,
          candidate.language,
          candidate.score,
          candidate.hashMatch,
          candidate.hearingImpaired,
          candidate.forced,
          candidate.releaseName ?? "",
        ]),
      },
      quiet: payload.candidates.map((candidate) => `${candidate.provider}:${candidate.providerFileId}`),
      text:
        payload.candidates.length === 0
          ? payload.unavailable.length > 0
            ? payload.unavailable.map((entry) => `${entry.providerId}: ${entry.reason}`).join("; ")
            : `no subtitle candidates for ${payload.language}`
          : undefined,
    };
  },
};

export const subtitlesFetchCommand: CommandDefinition = {
  name: "subtitles fetch",
  summary:
    "Plan or apply subtitle lookup and sidecar writing for library films and episodes. Preview is the default; --apply writes files and needs subtitles.write.",
  mutates: true,
  endpoint: "POST /api/subtitles/fetch",
  args: [
    { name: "--catalog-key", required: false, type: "string", repeatable: true, description: "catalog title key; repeatable" },
    { name: "--media-path", required: false, type: "string", repeatable: true, description: "exact media file path; repeatable" },
    { name: "--language", required: false, type: "string", repeatable: true, description: "language tag; repeatable" },
    { name: "--media-type", required: false, type: "string", description: "movie or tv" },
    { name: "--limit", required: false, type: "number", description: "most files to inspect" },
    { name: "--offset", required: false, type: "number", description: "skip this many files" },
    { name: "--max-downloads", required: false, type: "number", description: "cap downloads in this run" },
    { name: "--apply", required: false, type: "boolean", description: "write sidecars (needs subtitles.write)" },
    { name: "--dry-run", required: false, type: "boolean", description: "preview; write nothing (default)" },
  ],
  example: "freebootarr subtitles fetch --catalog-key 'movie:movie:tmdb:603' --language en --apply --json",
  async run({ client }, args) {
    const apply = args.boolean("--apply") === true;
    const catalogKeys = args.strings("--catalog-key");
    const mediaPaths = args.strings("--media-path");
    const languages = args.strings("--language");
    const report = await client.request<SubtitleFetchResponse>(
      "POST",
      "/api/subtitles/fetch",
      {
        body: {
          dryRun: !apply,
          ...(apply ? { confirm: true } : {}),
          ...(catalogKeys.length === 0 ? {} : { catalogKeys }),
          ...(mediaPaths.length === 0 ? {} : { mediaPaths }),
          ...(languages.length === 0 ? {} : { languages }),
          ...(args.string("--media-type") === undefined ? {} : { mediaType: args.string("--media-type") }),
          ...(args.number("--limit") === undefined ? {} : { limit: args.number("--limit") }),
          ...(args.number("--offset") === undefined ? {} : { offset: args.number("--offset") }),
          ...(args.number("--max-downloads") === undefined
            ? {}
            : { maxDownloads: args.number("--max-downloads") }),
        },
      },
    );
    return {
      data: report,
      table: {
        columns: ["mediaPath", "language", "outcome", "provider", "score", "code", "targetPath"],
        rows: report.items.map((item) => [
          item.mediaPath,
          item.language,
          item.outcome,
          item.provider ?? "",
          item.score ?? "",
          item.code ?? "",
          item.targetPath,
        ]),
      },
      quiet: report.items.map((item) => item.targetPath),
      text:
        `${report.dryRun ? "dry run: " : ""}` +
        `${report.scanned} scanned · ${report.planned} planned · ${report.written} written · ` +
        `${report.skipped} skipped · ${report.refused} refused · ${report.failed} failed` +
        (report.reason === null ? "" : ` · ${report.reason}`),
      always: report.dryRun,
    };
  },
};

export const subtitlesRunsCommand: CommandDefinition = {
  name: "subtitles runs",
  summary: "List recent subtitle fetch runs.",
  mutates: false,
  endpoint: "GET /api/subtitles/runs",
  args: [{ name: "--limit", required: false, type: "number" }],
  example: "freebootarr subtitles runs --limit 10 --json",
  async run({ client }, args) {
    const payload = await client.get<{ readonly runs: readonly SubtitleRunView["run"][] }>(
      "/api/subtitles/runs",
      args.number("--limit") === undefined ? {} : { limit: args.number("--limit") },
    );
    return {
      data: payload,
      table: {
        columns: ["id", "actor", "dryRun", "startedAt", "finishedAt", "summary"],
        rows: payload.runs.map((run) => [
          run.id,
          run.actor,
          run.dry_run === 1,
          run.started_at,
          run.finished_at ?? "",
          run.summary_json,
        ]),
      },
      quiet: payload.runs.map((run) => run.id),
    };
  },
};

interface SubtitleUndoItemView {
  readonly targetPath: string;
  readonly language: string;
  readonly outcome: string;
  readonly reason: string | null;
}

interface SubtitleUndoReportView {
  readonly dryRun: boolean;
  readonly items: readonly SubtitleUndoItemView[];
  readonly undone: number;
  readonly refused: number;
  readonly failed: number;
}

export const subtitlesUndoCommand: CommandDefinition = {
  name: "subtitles undo",
  summary: "Preview or undo one subtitle fetch run. An apply restores backups when the sidecar still matches the written hash.",
  mutates: true,
  endpoint: "POST /api/subtitles/runs/:id/undo",
  args: [
    { name: "--id", required: true, type: "string", description: "subtitle run id" },
    { name: "--apply", required: false, type: "boolean", description: "perform the undo" },
    { name: "--dry-run", required: false, type: "boolean", description: "preview (default)" },
  ],
  example: "freebootarr subtitles undo --id <run-id> --apply --json",
  async run({ client }, args) {
    const id = args.string("--id");
    if (id === undefined) throw new Error("subtitles undo needs --id");
    const apply = args.boolean("--apply") === true;
    const report = await client.request<SubtitleUndoReportView>(
      "POST",
      `/api/subtitles/runs/${encodeURIComponent(id)}/undo`,
      { body: { dryRun: !apply, ...(apply ? { confirm: true } : {}) } },
    );
    return {
      data: report,
      table: {
        columns: ["targetPath", "language", "outcome", "reason"],
        rows: report.items.map((item) => [
          item.targetPath,
          item.language,
          item.outcome,
          item.reason ?? "",
        ]),
      },
      text:
        `${report.dryRun === true ? "dry run: " : ""}` +
        `${report.undone} undone · ${report.refused} refused · ${report.failed} failed`,
      always: report.dryRun === true,
    };
  },
};
