import type { CommandDefinition } from "../../command.js";
import type {
  LibraryCatalogDetailResponse,
  LibraryCatalogResponse,
  LibraryEpisodesResponse,
  LibraryPolicyResponse,
} from "../../api-types.js";
import { UsageError } from "../../errors.js";
import { requirePositional } from "../helpers.js";

const CATALOG_PATH = "/api/library/catalog";

export const libraryCatalogCommand: CommandDefinition = {
  name: "library catalog",
  summary:
    "List titles grouped from placements, with wanted items and policies joined. A title can exist without a file; metadata alone does not create one.",
  mutates: false,
  endpoint: `GET ${CATALOG_PATH}`,
  args: [
    { name: "--media-type", required: false, type: "string", description: "tv, movie or music" },
    { name: "--with-files", required: false, type: "boolean", description: "only titles with local files" },
    {
      name: "--status",
      required: false,
      type: "string",
      description: "owned, partial, wanted, missing or never",
    },
    { name: "--query", required: false, type: "string", description: "title or subject text" },
    {
      name: "--sort",
      required: false,
      type: "string",
      description: "recent, title, year, priority or size",
    },
    { name: "--limit", required: false, type: "number", description: "page size" },
    { name: "--offset", required: false, type: "number", description: "page offset" },
  ],
  example: "freebootarr library catalog --status wanted --json",
  async run({ client }, args) {
    const payload = await client.get<LibraryCatalogResponse>(CATALOG_PATH, {
      mediaType: args.string("--media-type"),
      status: args.string("--status"),
      q: args.string("--query"),
      withFiles: args.boolean("--with-files") ? "true" : undefined,
      sort: args.string("--sort"),
      limit: args.number("--limit"),
      offset: args.number("--offset"),
    });
    return {
      data: payload,
      table: {
        columns: ["key", "media", "status", "name", "files", "wanted", "art"],
        rows: payload.titles.map((title) => [
          title.catalogKey,
          title.mediaType,
          title.status,
          title.name,
          title.fileCount,
          title.wantedCount,
          title.poster === null ? "" : title.poster.kind,
        ]),
      },
      quiet: payload.titles.map((title) => title.catalogKey),
    };
  },
};

export const libraryEpisodesCommand: CommandDefinition = {
  name: "library episodes",
  summary:
    "List the first-class TV episode inventory expanded from library placements, with season-pack and absolute-number coverage and the monitor state.",
  mutates: false,
  endpoint: "GET /api/library/episodes",
  args: [
    { name: "--series-key", required: false, type: "string", description: "provider series key such as tvdb:81189" },
    { name: "--season", required: false, type: "number", description: "season number" },
    { name: "--query", required: false, type: "string", description: "text match on the series name or subject id" },
    { name: "--limit", required: false, type: "number", description: "page size" },
    { name: "--offset", required: false, type: "number", description: "page offset" },
  ],
  example: "freebootarr library episodes --series-key tvdb:81189 --json",
  async run({ client }, args) {
    const payload = await client.get<LibraryEpisodesResponse>("/api/library/episodes", {
      seriesKey: args.string("--series-key"),
      season: args.number("--season"),
      q: args.string("--query"),
      limit: args.number("--limit"),
      offset: args.number("--offset"),
    });
    return {
      data: payload,
      table: {
        columns: ["seriesKey", "season", "episode", "absolute", "monitored", "path"],
        rows: payload.items.map((item) => [
          item.seriesKey,
          item.seasonNumber ?? "",
          item.episodeNumber ?? (item.seasonPack ? "pack" : ""),
          item.absolute ?? "",
          item.monitored ? "yes" : "no",
          item.path,
        ]),
      },
      text: `${payload.page.total} episode${payload.page.total === 1 ? "" : "s"} · ${payload.page.returned} shown`,
      quiet: payload.items.map((item) => item.subjectId),
    };
  },
};

export const libraryTitleCommand: CommandDefinition = {
  name: "library title",
  summary: "Show one catalog title, its files and its pending metadata candidates.",
  mutates: false,
  endpoint: `GET ${CATALOG_PATH}/:key`,
  args: [
    {
      name: "key",
      required: true,
      type: "string",
      positional: true,
      description: "the catalog key (URL-encode it when it is quoted in a shell)",
    },
  ],
  example: "freebootarr library title movie:movie:tmdb:603 --json",
  async run({ client }, args) {
    const key = requirePositional(args, 0, "key");
    const payload = await client.get<LibraryCatalogDetailResponse>(
      `${CATALOG_PATH}/${encodeURIComponent(key)}`,
    );
    const lines = [
      `${payload.title.name} (${payload.title.mediaType}, ${payload.title.status})`,
      `key      ${payload.title.catalogKey}`,
      `tracking ${payload.title.tracking}${payload.title.favourite ? " · favourite" : ""}`,
      `files    ${payload.title.fileCount}`,
      `metadata ${payload.title.metadataState}`,
      "",
      ...payload.files.map(
        (file) => `  ${file.quality?.label ?? "unrated"}  ${file.path}`,
      ),
    ];
    if (payload.candidates.length > 0) {
      lines.push("", "Candidates:");
      for (const candidate of payload.candidates) {
        lines.push(
          `  #${candidate.id} ${candidate.name}${candidate.year === null ? "" : ` (${candidate.year})`} ` +
            `[${candidate.provider}:${candidate.providerId}] ${candidate.state}`,
        );
      }
    }
    return { data: payload, text: lines.join("\n"), quiet: [payload.title.catalogKey] };
  },
};

function trackingArg(value: string | undefined): "never" | "owned" | "future" | "all" | undefined {
  if (value === undefined) return undefined;
  if (value === "forward") return "future";
  if (value === "never" || value === "owned" || value === "future" || value === "all") return value;
  throw new UsageError("--tracking must be never, owned, future (or forward) or all");
}

export const libraryTrackCommand: CommandDefinition = {
  name: "library track",
  summary:
    "Set how a catalog title is pursued: never, keep what exists, forward (TV series only: from the latest season onward), or all (TV: backfill missing seasons and episodes; movies and music: backfill a missing title). Favourite and priority are scheduling signals, not a bypass.",
  mutates: true,
  endpoint: "PATCH /api/library/policy/:key",
  args: [
    {
      name: "key",
      required: true,
      type: "string",
      positional: true,
      description: "the catalog key",
    },
    {
      name: "--tracking",
      required: false,
      type: "string",
      description: "never, owned, future (alias forward; TV series only) or all",
    },
    { name: "--favourite", required: false, type: "boolean", description: "raise recommendation priority" },
    { name: "--unfavourite", required: false, type: "boolean", description: "clear the favourite flag" },
    { name: "--priority", required: false, type: "number", description: "integer priority, higher first" },
    { name: "--reason", required: false, type: "string", description: "why this policy changed" },
    { name: "--dry-run", required: false, type: "boolean", description: "preview the policy; write nothing" },
  ],
  example: "freebootarr library track movie:movie:tmdb:603 --tracking all --favourite --json",
  async run({ client }, args) {
    const key = requirePositional(args, 0, "key");
    const tracking = trackingArg(args.string("--tracking"));
    const favourite = args.boolean("--unfavourite") ? false : args.boolean("--favourite") ? true : undefined;
    const priority = args.number("--priority");
    const reason = args.string("--reason");
    if (
      tracking === undefined &&
      favourite === undefined &&
      priority === undefined &&
      reason === undefined
    ) {
      throw new UsageError("name --tracking, --favourite, --unfavourite, --priority or --reason");
    }
    const payload = await client.request<LibraryPolicyResponse>(
      "PATCH",
      `/api/library/policy/${encodeURIComponent(key)}`,
      {
        body: {
          ...(tracking === undefined ? {} : { tracking }),
          ...(favourite === undefined ? {} : { favourite }),
          ...(priority === undefined ? {} : { priority }),
          ...(reason === undefined ? {} : { reason }),
          dryRun: args.boolean("--dry-run"),
        },
      },
    );
    return {
      data: payload,
      text:
        `${payload.dryRun === true ? "dry run: " : ""}` +
        `${payload.policy.catalogKey} → ${payload.policy.tracking}` +
        `${payload.policy.favourite ? " · favourite" : ""} · priority ${payload.policy.priority}`,
      quiet: [payload.policy.catalogKey],
    };
  },
};
