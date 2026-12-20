import type { CommandDefinition } from "../../command.js";
import type {
  LibraryEntriesResponse,
  LibraryEntryResponse,
  LibraryStatsResponse,
} from "../../api-types.js";
import { keyValues, requirePositional } from "../helpers.js";

const LIST_PATH = "/api/library";

export const libraryListCommand: CommandDefinition = {
  name: "library list",
  summary: "List owned files with their media type, quality and page window.",
  mutates: false,
  endpoint: `GET ${LIST_PATH}`,
  args: [
    { name: "--media-type", required: false, type: "string", description: "tv, movie or music" },
    { name: "--query", required: false, type: "string", description: "text match on the subject" },
    { name: "--quality", required: false, type: "string", description: "quality label" },
    { name: "--limit", required: false, type: "number", description: "page size" },
    { name: "--offset", required: false, type: "number", description: "page offset" },
  ],
  example: "freebootarr library list --media-type tv --limit 20 --json",
  async run({ client }, args) {
    const payload = await client.get<LibraryEntriesResponse>(LIST_PATH, {
      mediaType: args.string("--media-type"),
      q: args.string("--query"),
      quality: args.string("--quality"),
      limit: args.number("--limit"),
      offset: args.number("--offset"),
    });
    return {
      data: payload,
      table: {
        columns: ["id", "mediaType", "subject", "quality", "sizeBytes", "path"],
        rows: payload.entries.map((entry) => [
          entry.id,
          entry.mediaType,
          entry.subjectName,
          entry.quality?.label ?? "",
          entry.sizeBytes ?? "",
          entry.path,
        ]),
      },
      quiet: payload.entries.map((entry) => String(entry.id)),
    };
  },
};

export const libraryShowCommand: CommandDefinition = {
  name: "library show",
  summary: "Show one library entry, including the decision that placed it.",
  mutates: false,
  endpoint: `GET ${LIST_PATH}/:id`,
  args: [{ name: "id", required: true, type: "string", positional: true, description: "entry id" }],
  example: "freebootarr library show 12 --json",
  async run({ client }, args) {
    const id = requirePositional(args, 0, "id");
    const payload = await client.get<LibraryEntryResponse>(`${LIST_PATH}/${encodeURIComponent(id)}`);
    return {
      data: payload,
      table: keyValues([["id", payload.entry.id], ["path", payload.entry.path]]),
      quiet: [String(payload.entry.id)],
    };
  },
};

export const libraryStatsCommand: CommandDefinition = {
  name: "library stats",
  summary: "Counts per media type for the owned library.",
  mutates: false,
  endpoint: `GET ${LIST_PATH}/stats`,
  args: [],
  example: "freebootarr library stats --json",
  async run({ client }) {
    const payload = await client.get<LibraryStatsResponse>(`${LIST_PATH}/stats`);
    const { stats } = payload;
    return {
      data: payload,
      table: {
        columns: ["mediaType", "entries"],
        rows: Object.entries(stats.byMediaType).map(([mediaType, entries]) => [mediaType, entries]),
      },
      quiet: [String(stats.total)],
    };
  },
};
