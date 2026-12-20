import type { CommandDefinition } from "../../command.js";
import type { ApiClient } from "../../client.js";
import type {
  LibraryScanDetailResponse,
  LibraryScanListResponse,
  LibraryScanStartResponse,
  LibraryScanView,
} from "../../api-types.js";
import { UsageError } from "../../errors.js";

const SCAN_PATH = "/api/library/scan";
export const SCANS_PATH = "/api/library/scans";

/** The terminal states the poll stops on; a scan that says `running` is still walking. */
const SCAN_TERMINAL: ReadonlySet<string> = new Set(["done", "failed", "cancelled"]);
const SCAN_POLL_MS = 500;

function parseScanRoots(values: readonly string[]): { path: string; mediaType: string }[] {
  return values.map((value) => {
    const equals = value.indexOf("=");
    if (equals <= 0 || equals === value.length - 1) {
      throw new UsageError("--root must be <mediaType>=<absolute path>");
    }
    const mediaType = value.slice(0, equals).trim();
    const rootPath = value.slice(equals + 1).trim();
    if (mediaType !== "music" && mediaType !== "movie" && mediaType !== "tv") {
      throw new UsageError("--root media type must be music, movie or tv");
    }
    return { path: rootPath, mediaType };
  });
}

async function waitForScan(client: ApiClient, id: string): Promise<LibraryScanDetailResponse> {
  for (;;) {
    const detail = await client.get<LibraryScanDetailResponse>(`${SCANS_PATH}/${encodeURIComponent(id)}`);
    if (SCAN_TERMINAL.has(detail.scan.state)) return detail;
    await new Promise((resolve) => setTimeout(resolve, SCAN_POLL_MS));
  }
}

function scanRow(scan: LibraryScanView): readonly unknown[] {
  return [
    scan.id,
    scan.state,
    scan.counts.byConfidence.confirmed ?? 0,
    scan.counts.byConfidence.possible ?? 0,
    scan.counts.byConfidence.unmatched ?? 0,
    scan.counts.total,
    scan.startedAt,
  ];
}

export const libraryScanCommand: CommandDefinition = {
  name: "library scan",
  summary:
    "Walk the configured library roots and record what is already there. Writes a scan preview and never a media file; --import adds every matched file to the library when the walk finishes; waits unless --no-wait is given.",
  mutates: true,
  endpoint: `POST ${SCAN_PATH}`,
  args: [
    {
      name: "--media-type",
      required: false,
      type: "string",
      repeatable: true,
      description: "limit the scan to one or more media types (music, movie, tv)",
    },
    {
      name: "--root",
      required: false,
      type: "string",
      repeatable: true,
      description: "<mediaType>=<absolute path>; repeat to scan roots other than the configured ones",
    },
    {
      name: "--fingerprint",
      required: false,
      type: "boolean",
      description: "use the Chromaprint/AcoustID rung for this run (needs fpcalc and a key)",
    },
    {
      name: "--no-wait",
      required: false,
      type: "boolean",
      description: "return the run id immediately instead of polling until it finishes",
    },
    {
      name: "--import",
      required: false,
      type: "boolean",
      description: "add every matched file to the library when the walk finishes",
    },
  ],
  example: "freebootarr library scan --media-type music --json",
  async run({ client }, args) {
    const mediaTypes = args.strings("--media-type");
    const roots = parseScanRoots(args.strings("--root"));
    const started = await client.request<LibraryScanStartResponse>("POST", SCAN_PATH, {
      body: {
        ...(mediaTypes.length === 0 ? {} : { mediaTypes }),
        ...(roots.length === 0 ? {} : { roots }),
        ...(args.boolean("--fingerprint") ? { fingerprint: true } : {}),
        ...(args.boolean("--import") ? { autoImport: true } : {}),
      },
    });
    if (args.boolean("--no-wait")) {
      return {
        data: started,
        text: `scan ${started.scan.id} started (${started.scan.state}); read it with: library scans --id ${started.scan.id}`,
        quiet: [started.scan.id],
      };
    }
    const detail = await waitForScan(client, started.scan.id);
    return {
      data: detail,
      text:
        `scan ${detail.scan.id} ${detail.scan.state}: ` +
        `${detail.scan.counts.byConfidence.confirmed} confirmed, ` +
        `${detail.scan.counts.byConfidence.possible} possible, ` +
        `${detail.scan.counts.byConfidence.unmatched} unmatched` +
        (detail.scan.reason === null ? "" : ` (${detail.scan.reason})`),
      quiet: [detail.scan.id],
    };
  },
};

export const libraryImportCommand: CommandDefinition = {
  name: "library import",
  summary:
    "Import every matched row from an existing scan preview and refresh local/embedded artwork. Writes library rows only; online artwork is the metadata refresh command.",
  mutates: true,
  endpoint: "POST /api/library/scans/:id/import",
  args: [
    {
      name: "--scan",
      required: true,
      type: "string",
      description: "the scan id whose preview should be imported",
    },
  ],
  example: "freebootarr library import --scan <scanId> --json",
  async run({ client }, args) {
    const scanId = args.string("--scan");
    if (scanId === undefined || scanId.trim().length === 0) {
      throw new UsageError("--scan is required");
    }
    const result = await client.request<{
      imported: number;
      alreadyOwned: number;
      refused: number;
    }>("POST", `/api/library/scans/${encodeURIComponent(scanId)}/import`, { body: {} });
    return {
      data: result,
      text:
        `imported ${result.imported} file${result.imported === 1 ? "" : "s"}` +
        ` (${result.alreadyOwned} already owned, ${result.refused} refused)`,
      quiet: [scanId],
    };
  },
};

export const libraryScansCommand: CommandDefinition = {
  name: "library scans",
  summary:
    "List scan runs, or show one run's preview when --id is given. Filter by confidence, action or media type.",
  mutates: false,
  endpoint: `GET ${SCANS_PATH}`,
  args: [
    { name: "--id", required: false, type: "string", description: "show one run instead of the list" },
    {
      name: "--confidence",
      required: false,
      type: "string",
      description: "confirmed, possible or unmatched",
    },
    { name: "--action", required: false, type: "string", description: "adopt or none" },
    { name: "--media-type", required: false, type: "string", description: "music, movie or tv" },
    { name: "--limit", required: false, type: "number", description: "page size" },
    { name: "--offset", required: false, type: "number", description: "page offset" },
  ],
  example: "freebootarr library scans --id <scanId> --confidence confirmed --json",
  async run({ client }, args) {
    const id = args.string("--id");
    if (id !== undefined) {
      const detail = await client.get<LibraryScanDetailResponse>(
        `${SCANS_PATH}/${encodeURIComponent(id)}`,
        {
          confidence: args.string("--confidence"),
          action: args.string("--action"),
          mediaType: args.string("--media-type"),
          limit: args.number("--limit"),
          offset: args.number("--offset"),
        },
      );
      return {
        data: detail,
        table: {
          columns: ["id", "confidence", "rung", "mediaType", "action", "subject", "reason", "path"],
          rows: detail.items.map((item) => [
            item.id,
            item.confidence,
            item.rung ?? "",
            item.mediaType,
            item.action,
            item.subject?.name ?? "",
            item.reason,
            item.path,
          ]),
        },
        quiet: [detail.scan.id],
      };
    }
    const list = await client.get<LibraryScanListResponse>(SCANS_PATH, {
      limit: args.number("--limit"),
      offset: args.number("--offset"),
    });
    return {
      data: list,
      table: {
        columns: ["id", "state", "confirmed", "possible", "unmatched", "total", "startedAt"],
        rows: list.scans.map(scanRow),
      },
      quiet: list.scans.map((scan) => scan.id),
    };
  },
};
