import type { CommandDefinition } from "../../command.js";
import type {
  LibraryMetadataSummaryResponse,
  MetadataRefreshReportView,
  MetadataWriteReportView,
  MetadataWriteUndoResponse,
  MusicEnrichBackfillResponse,
  MusicEnrichQueueResponse,
  MusicEnrichRevertReport,
} from "../../api-types.js";
import { UsageError } from "../../errors.js";

const METADATA_PATH = "/api/library/metadata";

export const libraryMetadataCommand: CommandDefinition = {
  name: "library metadata",
  summary: "Count cached titles by metadata state, pending candidates, missing artwork and provider health.",
  mutates: false,
  endpoint: `GET ${METADATA_PATH}`,
  args: [],
  example: "freebootarr library metadata --json",
  async run({ client }) {
    const payload = await client.get<LibraryMetadataSummaryResponse>(METADATA_PATH);
    const providers = payload.providers
      .map((provider) => `${provider.id}${provider.available ? "" : " (unavailable)"}`)
      .join(", ");
    return {
      data: payload,
      table: {
        columns: ["state", "titles"],
        rows: Object.entries(payload.counts).map(([state, count]) => [state, count]),
      },
      text:
        `pending candidates ${payload.pendingCandidates} · missing artwork ${payload.missingArtwork}` +
        (providers.length === 0 ? "" : ` · providers ${providers}`),
      quiet: [String(payload.pendingCandidates)],
    };
  },
};

export const libraryMetadataWriteCommand: CommandDefinition = {
  name: "library metadata write",
  summary:
    "Preview or write Kodi-style NFO files and cached artwork into the library. Off unless library.write_metadata is on; an apply backs up existing files first.",
  mutates: true,
  endpoint: `POST ${METADATA_PATH}/write`,
  args: [
    {
      name: "--media-type",
      required: false,
      type: "string",
      description: "limit the write to music, movie or tv",
    },
    {
      name: "--key",
      required: false,
      type: "string",
      repeatable: true,
      description: "catalog key to write; repeat to name several (default: every matching title)",
    },
    { name: "--limit", required: false, type: "number", description: "most titles to touch" },
    {
      name: "--offset",
      required: false,
      type: "number",
      description: "skip this many matching titles; use with --limit for batches",
    },
    {
      name: "--no-artwork",
      required: false,
      type: "boolean",
      description: "write NFO files only; do not copy cached artwork",
    },
    {
      name: "--apply",
      required: false,
      type: "boolean",
      description: "write the files and backups (needs library.write_metadata)",
    },
    { name: "--dry-run", required: false, type: "boolean", description: "preview; write nothing (default)" },
  ],
  example: "freebootarr library metadata write --limit 10 --apply --json",
  async run({ client }, args) {
    const keys = args.strings("--key");
    const apply = args.boolean("--apply") === true;
    const report = await client.request<MetadataWriteReportView>(
      "POST",
      `${METADATA_PATH}/write`,
      {
        body: {
          dryRun: !apply,
          ...(apply ? { confirm: true } : {}),
          ...(args.string("--media-type") === undefined
            ? {}
            : { mediaType: args.string("--media-type") }),
          ...(keys.length === 0 ? {} : { catalogKeys: keys }),
          ...(args.number("--limit") === undefined ? {} : { limit: args.number("--limit") }),
          ...(args.number("--offset") === undefined ? {} : { offset: args.number("--offset") }),
          ...(args.boolean("--no-artwork") ? { includeArtwork: false } : {}),
        },
      },
    );
    const writes = report.items.filter((item) => item.action === "write");
    return {
      data: report,
      table: {
        columns: ["catalogKey", "kind", "targetPath", "action", "outcome", "reason"],
        rows: report.items.map((item) => [
          item.catalogKey,
          item.kind,
          item.targetPath,
          item.action,
          item.outcome,
          item.message ?? item.code ?? "",
        ]),
      },
      text:
        `${report.dryRun ? "dry run: " : ""}` +
        `${report.scanned} scanned · ${report.planned} planned · ${report.written} written · ` +
        `${report.skipped} skipped · ${report.refused} refused · ${report.failed} failed` +
        (report.writeMetadata ? "" : " · library.write_metadata is off") +
        (report.runId === null ? "" : ` · undo with: library metadata undo --run ${report.runId}`) +
        (report.complete
          ? ""
          : ` · stopped early: continue with --offset ${String(report.nextOffset ?? 0)}`),
      quiet: [...new Set(writes.map((item) => item.catalogKey))],
    };
  },
};

export const libraryMetadataUndoCommand: CommandDefinition = {
  name: "library metadata undo",
  summary:
    "Reverse one metadata write run from its journal. Dry run by default; --apply restores backups or removes files the run created unchanged.",
  mutates: true,
  endpoint: `POST ${METADATA_PATH}/write/:runId/undo`,
  args: [
    { name: "--run", required: true, type: "string", description: "the metadata write run id" },
    { name: "--catalog-key", required: false, type: "string", description: "undo only this title's files in a run that covered several" },
    { name: "--apply", required: false, type: "boolean", description: "perform the undo" },
    { name: "--dry-run", required: false, type: "boolean", description: "preview only; the default" },
  ],
  example: "freebootarr library metadata undo --run <runId> --apply --json",
  async run({ client }, args) {
    const runId = args.string("--run");
    if (runId === undefined) throw new UsageError("--run is required");
    const catalogKey = args.string("--catalog-key");
    const report = await client.request<MetadataWriteUndoResponse>(
      "POST",
      `${METADATA_PATH}/write/${encodeURIComponent(runId)}/undo`,
      {
        body: {
          dryRun: args.boolean("--apply") !== true,
          ...(catalogKey === undefined ? {} : { catalogKey }),
        },
      },
    );
    return {
      data: report,
      text:
        `${report.dryRun ? "dry run: " : "undone: "}` +
        `${report.counts.undone} files · ${report.counts.refused} refused · ${report.counts.failed} failed`,
      table: {
        columns: ["writeId", "catalogKey", "kind", "targetPath", "outcome", "reason"],
        rows: report.steps.map((step) => [
          step.writeId,
          step.catalogKey,
          step.kind,
          step.targetPath,
          step.outcome,
          step.reason ?? "",
        ]),
      },
      quiet: [report.runId],
    };
  },
};

export const libraryMetadataRefreshCommand: CommandDefinition = {
  name: "library metadata refresh",
  summary:
    "Read local NFOs and sidecar art, fill gaps from TMDB, save the metadata cache and review matches, and write NFO/artwork when library.write_metadata is on.",
  mutates: true,
  endpoint: `POST ${METADATA_PATH}/refresh`,
  args: [
    {
      name: "--media-type",
      required: false,
      type: "string",
      description: "limit the sweep to music, movie or tv",
    },
    { name: "--limit", required: false, type: "number", description: "titles to inspect per page" },
    { name: "--offset", required: false, type: "number", description: "skip this many matching titles" },
    { name: "--force", required: false, type: "boolean", description: "re-read a title that already has metadata" },
  ],
  example: "freebootarr library metadata refresh --limit 25 --json",
  async run({ client }, args) {
    const report = await client.request<MetadataRefreshReportView>(
      "POST",
      `${METADATA_PATH}/refresh`,
      {
        body: {
          ...(args.string("--media-type") === undefined
            ? {}
            : { mediaType: args.string("--media-type") }),
          ...(args.number("--limit") === undefined ? {} : { limit: args.number("--limit") }),
          ...(args.number("--offset") === undefined ? {} : { offset: args.number("--offset") }),
          ...(args.boolean("--force") ? { force: true } : {}),
        },
      },
    );
    const write = report.write ?? null;
    const writeText =
      write === null
        ? ""
        : write.enabled
          ? ` · NFO/artwork: ${write.written} written, ${write.skipped} skipped, ${write.refused} refused, ${write.failed} failed`
          : " · NFO/artwork not written (library.write_metadata is off)";
    return {
      data: report,
      text:
        `${report.scanned} scanned · ${report.written} metadata written · ${report.local} local · ` +
        `${report.online} online · ${report.review} review · ${report.missing} missing · ` +
        `${report.skipped} skipped · ${report.errors} errors${writeText}` +
        (report.complete
          ? ""
          : ` · stopped early: continue with --offset ${String(report.nextOffset ?? 0)}`),
      quiet: report.items.map((item) => item.catalogKey),
    };
  },
};

const MUSIC_ENRICH_PATH = "/api/library/music/enrich";

interface MusicEnrichAlbumView {
  readonly status: string;
  readonly reason: string | null;
  readonly release: {
    readonly id: string;
    readonly title: string;
    readonly artist: string;
    readonly date: string | null;
    readonly trackCount: number;
  } | null;
  readonly releaseMbid: string | null;
  readonly note?: string | null;
  readonly counts: {
    readonly files: number;
    readonly matched: number;
    readonly tagsPlanned: number;
    readonly tagsWritten: number;
    readonly tagsSkipped: number;
    readonly tagsRefused: number;
    readonly tagsFailed: number;
    readonly artifactsWritten: number;
    readonly artifactsPlanned?: number;
    readonly artifactsSkipped: number;
    readonly artifactsRefused: number;
    readonly artifactsFailed: number;
  };
  readonly files: readonly {
    readonly path: string;
    readonly tag: {
      readonly outcome: string;
      readonly code: string | null;
      readonly message: string | null;
      readonly backupPath: string | null;
      readonly changes: readonly { readonly field: string; readonly before: string | null; readonly after: string }[];
    } | null;
  }[];
  readonly artifacts: readonly {
    readonly kind: string;
    readonly targetPath: string | null;
    readonly result: {
      readonly outcome: string;
      readonly code: string | null;
      readonly message: string | null;
      readonly backupPath: string | null;
      readonly bytes: number | null;
    };
  }[];
  readonly candidates?: readonly {
    readonly releaseId: string;
    readonly title: string;
    readonly artist: string;
    readonly date: string | null;
    readonly trackCount: number;
    readonly score: number;
  }[];
}

interface MusicEnrichAlbumResponse {
  readonly result: MusicEnrichAlbumView;
  readonly runId: string | null;
}

export const libraryEnrichCommand: CommandDefinition = {
  name: "library enrich",
  summary:
    "Resolve a music album on MusicBrainz, write canonical tags and add album.nfo, album.json and cover art according to settings. Dry-run by default; --all queues existing albums for the music-enrich job; --revert restores an album's previous enrichment writes.",
  mutates: true,
  endpoint: `POST ${MUSIC_ENRICH_PATH}`,
  args: [
    {
      name: "--key",
      required: false,
      type: "string",
      repeatable: true,
      description: "catalog key (music:release:<id>); repeat with --queue to enqueue several",
    },
    { name: "--all", required: false, type: "boolean", description: "queue music albums that have files and are not already tracked" },
    { name: "--requeue", required: false, type: "boolean", description: "with --all, reset albums already in the queue or finished" },
    {
      name: "--queue",
      required: false,
      type: "boolean",
      description: "enqueue the named keys for the music-enrich job instead of running one album now",
    },
    { name: "--release-mbid", required: false, type: "string", description: "pin a MusicBrainz release id" },
    { name: "--list", required: false, type: "boolean", description: "list the enrichment queue instead of running" },
    { name: "--status", required: false, type: "string", description: "filter --list by queue status" },
    { name: "--revert", required: false, type: "boolean", description: "preview or revert the latest enrichment run for --key" },
    { name: "--run", required: false, type: "string", description: "enrichment run id for --revert; defaults to the album's latest run" },
    { name: "--limit", required: false, type: "number" },
    { name: "--offset", required: false, type: "number" },
    { name: "--apply", required: false, type: "boolean", description: "write/queue; without it the server previews" },
    { name: "--dry-run", required: false, type: "boolean", description: "preview only; the default" },
  ],
  example:
    "freebootarr library enrich --key music:release:deezer:123 --apply --json",
  async run({ client }, args) {
    const keys = args.strings("--key");
    const limit = args.number("--limit");
    const offset = args.number("--offset");
    if (args.boolean("--revert")) {
      if (keys.length !== 1) throw new UsageError("library enrich --revert needs exactly one --key");
      const apply = args.boolean("--apply") === true;
      const run = args.string("--run");
      const payload = await client.request<MusicEnrichRevertReport>(
        "POST",
        `${MUSIC_ENRICH_PATH}/revert`,
        {
          body: {
            catalogKey: keys[0],
            dryRun: !apply,
            ...(run === undefined ? {} : { runId: run }),
          },
        },
      );
      return {
        data: payload,
        text:
          `${payload.dryRun ? "dry run: " : ""}${payload.counts.reverted} reverted · ` +
          `${payload.counts.planned} planned · ${payload.counts.refused} refused · ` +
          `${payload.counts.failed} failed`,
        table: {
          columns: ["kind", "path", "outcome", "reason"],
          rows: payload.steps.map((step) => [
            step.kind,
            step.path,
            step.outcome,
            step.reason ?? "",
          ]),
        },
        quiet: payload.steps.map((step) => step.path),
      };
    }
    if (args.boolean("--list")) {
      const payload = await client.get<MusicEnrichQueueResponse>(MUSIC_ENRICH_PATH, {
        status: args.string("--status"),
        limit,
      });
      return {
        data: payload,
        table: {
          columns: ["catalogKey", "status", "attempts", "releaseMbid", "updatedAt", "lastError"],
          rows: payload.rows.map((row) => [
            row.catalogKey,
            row.status,
            row.attempts,
            row.releaseMbid ?? "",
            row.updatedAt,
            row.lastError ?? "",
          ]),
        },
        quiet: payload.rows.map((row) => row.catalogKey),
      };
    }
    const apply = args.boolean("--apply") === true;
    const queue = args.boolean("--queue") || args.boolean("--all");
    if (queue || keys.length > 1) {
      const payload = await client.request<MusicEnrichBackfillResponse>("POST", MUSIC_ENRICH_PATH, {
        body: {
          mode: "backfill",
          dryRun: !apply,
          ...(apply ? { confirm: true } : {}),
          ...(keys.length === 0 ? {} : { catalogKeys: keys }),
          ...(args.boolean("--requeue") ? { requeue: true } : {}),
          ...(limit === undefined ? {} : { limit }),
          ...(offset === undefined ? {} : { offset }),
        },
      });
      return {
        data: payload,
        text:
          `${payload.dryRun ? "dry run: " : ""}${payload.scanned} scanned · ` +
          `${payload.eligible} eligible · ${payload.wouldQueue} would queue · ${payload.queued} queued` +
          (payload.complete
            ? ""
            : ` · continue with --offset ${String(payload.nextOffset ?? 0)}`),
        table: {
          columns: ["catalogKey"],
          rows: payload.keys.map((key) => [key]),
        },
        quiet: payload.keys,
      };
    }
    if (keys.length === 0) {
      throw new UsageError("library enrich needs --key, --all, --queue or --list");
    }
    const catalogKey = keys[0] as string;
    const releaseMbid = args.string("--release-mbid");
    const payload = await client.request<MusicEnrichAlbumResponse>("POST", MUSIC_ENRICH_PATH, {
      body: {
        mode: "album",
        catalogKey,
        dryRun: !apply,
        ...(apply ? { confirm: true } : {}),
        ...(releaseMbid === undefined ? {} : { releaseMbid }),
      },
    });
    const { result } = payload;
    return {
      data: payload,
      text:
        `${result.status}${result.reason === null ? "" : `: ${result.reason}`}` +
        (result.release === null
          ? ""
          : ` · ${result.release.artist} — ${result.release.title} (${result.release.date ?? "date unknown"})`) +
        ` · ${result.counts.tagsWritten} tags written · ${result.counts.artifactsWritten} sidecars written`,
      table: {
        columns: ["kind", "target", "outcome", "code", "message"],
        rows: [
          ...result.files.map((file) => [
            "tag",
            file.path,
            file.tag?.outcome ?? "",
            file.tag?.code ?? "",
            file.tag?.message ?? "",
          ]),
          ...result.artifacts.map((artifact) => [
            artifact.kind,
            artifact.targetPath ?? "",
            artifact.result.outcome,
            artifact.result.code ?? "",
            artifact.result.message ?? "",
          ]),
        ],
      },
      quiet: result.releaseMbid === null ? [catalogKey] : [catalogKey, result.releaseMbid],
    };
  },
};
